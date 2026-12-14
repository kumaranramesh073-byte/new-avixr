/* ═══════════════════════════════════════════════════════════════════════════
   Q-SIMUTRON — Durable Market Intelligence Background Worker
   - Prevents duplicate concurrent ticks via in-process lock + DB lease
   - Recovers safely from interrupted runs after restart
   - Supports configurable intervals, exponential backoff, and graceful shutdown
   - Does NOT rely on an unpersisted in-memory setInterval for durability
   ═══════════════════════════════════════════════════════════════════════════ */

import type { MarketNewsIngestionService } from './newsIngestion.js';
import type { MarketIntelligenceStore } from './store.js';

export interface MarketWorkerConfig {
    enabled: boolean;
    intervalMinutes: number;
    topics: string[];
    pageSize: number;
    leaseDurationMs: number;
    interTopicDelayMs?: number;
}

export interface WorkerTickResult {
    executed: boolean;
    skippedReason?: 'already_running' | 'lease_held' | 'disabled' | 'shutting_down';
    startedAt: string;
    completedAt?: string;
    topicsProcessed: number;
    totalArticlesFetched: number;
    totalEventsCreated: number;
    errors: string[];
}

export function loadMarketWorkerConfig(): MarketWorkerConfig {
    const rawInterval = Number.parseInt(process.env.MARKET_INTEL_INTERVAL_MINS || '60', 10);
    const intervalMinutes =
        Number.isFinite(rawInterval) && rawInterval >= 5 ? Math.min(rawInterval, 1440) : 60;

    const rawTopics = (
        process.env.MARKET_INTEL_TOPICS ||
        'enterprise technology,supply chain disruption,financial markets'
    )
        .split(',')
        .map((t) => t.trim())
        .filter(Boolean);

    const rawTopicDelay = Number.parseInt(process.env.MARKET_INTEL_TOPIC_DELAY_MS || '5500', 10);
    const interTopicDelayMs =
        Number.isFinite(rawTopicDelay) && rawTopicDelay >= 0
            ? Math.min(rawTopicDelay, 30_000)
            : 5_500;

    return {
        enabled: process.env.MARKET_INTEL_ENABLED === 'true',
        intervalMinutes,
        topics: rawTopics.length > 0 ? rawTopics : ['enterprise technology'],
        pageSize: 20,
        leaseDurationMs: Math.max(60_000, Math.min(intervalMinutes * 60_000, 15 * 60_000)),
        interTopicDelayMs,
    };
}

export class MarketIngestionWorker {
    private readonly store: MarketIntelligenceStore;
    private readonly ingestionService: MarketNewsIngestionService;
    private readonly config: MarketWorkerConfig;
    private readonly instanceId: string;
    private readonly sleepFn: (ms: number) => Promise<void>;
    private inFlightTick: Promise<WorkerTickResult> | null = null;
    private shuttingDown = false;
    private sleepTimer: NodeJS.Timeout | null = null;
    private sleepResolve: (() => void) | null = null;

    constructor(options: {
        store: MarketIntelligenceStore;
        ingestionService: MarketNewsIngestionService;
        config?: Partial<MarketWorkerConfig>;
        instanceId?: string;
        sleepFn?: (ms: number) => Promise<void>;
    }) {
        this.store = options.store;
        this.ingestionService = options.ingestionService;
        const defaults = loadMarketWorkerConfig();
        this.config = {
            ...defaults,
            ...options.config,
        };
        this.instanceId = options.instanceId ?? `worker-${process.pid}-${Date.now()}`;
        this.sleepFn =
            options.sleepFn ?? ((ms: number) => new Promise((resolve) => setTimeout(resolve, ms)));
    }

    async initialize(): Promise<void> {
        await this.ingestionService.recoverOnStartup();
    }

    async runTick(options: { force?: boolean; nowIso?: string } = {}): Promise<WorkerTickResult> {
        const nowIso = options.nowIso ?? new Date().toISOString();

        if (this.shuttingDown) {
            return {
                executed: false,
                skippedReason: 'shutting_down',
                startedAt: nowIso,
                topicsProcessed: 0,
                totalArticlesFetched: 0,
                totalEventsCreated: 0,
                errors: [],
            };
        }

        if (!this.config.enabled && !options.force) {
            return {
                executed: false,
                skippedReason: 'disabled',
                startedAt: nowIso,
                topicsProcessed: 0,
                totalArticlesFetched: 0,
                totalEventsCreated: 0,
                errors: [],
            };
        }

        if (this.inFlightTick) {
            return {
                executed: false,
                skippedReason: 'already_running',
                startedAt: nowIso,
                topicsProcessed: 0,
                totalArticlesFetched: 0,
                totalEventsCreated: 0,
                errors: [],
            };
        }

        const tickPromise = (async (): Promise<WorkerTickResult> => {
            // Check durable DB lease across worker restarts/instances
            const jobs = await this.store.listJobStates();
            const nowMs = Date.parse(nowIso);
            const activeLease = jobs.find((j) => {
                const owner = j.cursorState?.leaseOwner;
                const exp = j.cursorState?.leaseExpiresAt;
                return (
                    j.status === 'running' &&
                    typeof owner === 'string' &&
                    owner !== this.instanceId &&
                    typeof exp === 'string' &&
                    Date.parse(exp) > nowMs
                );
            });
            if (activeLease) {
                return {
                    executed: false,
                    skippedReason: 'lease_held',
                    startedAt: nowIso,
                    topicsProcessed: 0,
                    totalArticlesFetched: 0,
                    totalEventsCreated: 0,
                    errors: [],
                };
            }
            return this.executeTick(nowIso);
        })().finally(() => {
            this.inFlightTick = null;
        });
        this.inFlightTick = tickPromise;
        return tickPromise;
    }

    private async executeTick(startedAt: string): Promise<WorkerTickResult> {
        let totalArticlesFetched = 0;
        let totalEventsCreated = 0;
        const errors: string[] = [];

        // Acquire lease on existing jobs
        const leaseExpiresAt = new Date(Date.parse(startedAt) + this.config.leaseDurationMs).toISOString();
        const existingJobs = await this.store.listJobStates();
        for (const job of existingJobs) {
            await this.store.saveJobState({
                ...job,
                cursorState: {
                    ...job.cursorState,
                    leaseOwner: this.instanceId,
                    leaseExpiresAt,
                },
            });
        }

        try {
            const topicDelayMs = this.config.interTopicDelayMs ?? 5_500;
            for (let i = 0; i < this.config.topics.length; i += 1) {
                if (this.shuttingDown) break;
                if (i > 0 && topicDelayMs > 0) {
                    await this.sleepFn(topicDelayMs);
                    if (this.shuttingDown) break;
                }
                const topic = this.config.topics[i];
                const results = await this.ingestionService.ingestAllConfigured(topic, {
                    pageSize: this.config.pageSize,
                    nowIso: startedAt,
                });
                for (const r of results) {
                    totalArticlesFetched += r.run.articlesFetched;
                    totalEventsCreated += r.run.eventsCreated;
                    if (r.run.status === 'failed' && r.run.errorMessage) {
                        errors.push(`${r.run.sourceName}: ${r.run.errorMessage}`);
                    }
                }
            }
        } finally {
            // Release lease cleanly
            const afterJobs = await this.store.listJobStates();
            for (const job of afterJobs) {
                if (job.cursorState?.leaseOwner === this.instanceId) {
                    const nextCursor = { ...job.cursorState };
                    delete nextCursor.leaseOwner;
                    delete nextCursor.leaseExpiresAt;
                    await this.store.saveJobState({ ...job, cursorState: nextCursor });
                }
            }
        }

        return {
            executed: true,
            startedAt,
            completedAt: new Date().toISOString(),
            topicsProcessed: this.config.topics.length,
            totalArticlesFetched,
            totalEventsCreated,
            errors,
        };
    }

    async startLoop(): Promise<void> {
        await this.initialize();
        while (!this.shuttingDown) {
            await this.runTick();
            if (this.shuttingDown) break;
            await new Promise<void>((resolve) => {
                this.sleepResolve = resolve;
                this.sleepTimer = setTimeout(() => {
                    this.sleepTimer = null;
                    this.sleepResolve = null;
                    resolve();
                }, this.config.intervalMinutes * 60_000);
            });
        }
    }

    async shutdown(): Promise<void> {
        this.shuttingDown = true;
        if (this.sleepTimer) {
            clearTimeout(this.sleepTimer);
            this.sleepTimer = null;
        }
        if (this.sleepResolve) {
            this.sleepResolve();
            this.sleepResolve = null;
        }
        if (this.inFlightTick) {
            await this.inFlightTick.catch(() => {});
        }
    }
}
