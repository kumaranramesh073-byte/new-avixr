/* ═══════════════════════════════════════════════════════════════════════════
   Q-SIMUTRON — Real Background News Ingestion & Durable Scheduler
   Adapters:
   - GDELT Doc 2.0 API (free, public, incremental timespan/startdatetime)
   - NewsAPI v2 (`/v2/everything`, requires NEWSAPI_KEY; never fabricates)
   Includes timeouts, rate-limit handling, exponential backoff retries,
   durable job state/history, retention pruning, and safe restart recovery.
   ═══════════════════════════════════════════════════════════════════════════ */

import crypto from 'node:crypto';
import { deduplicateAndClusterArticles, type IngestionProcessingResult } from './dedupAndClustering.js';
import { RssFeedAdapter } from './rssFeedAdapter.js';
import type { MarketIntelligenceStore } from './store.js';
import type {
    IngestionJobState,
    IngestionRunRecord,
    NewsProviderName,
    RawIngestedArticle,
} from './types.js';

export type FetchLike = (input: string | URL, init?: RequestInit) => Promise<Response>;

export interface NewsAdapterOptions {
    fetchFn?: FetchLike;
    sleepFn?: (ms: number) => Promise<void>;
    timeoutMs?: number;
    maxRetries?: number;
    apiKey?: string;
}

export interface NewsFetchRequest {
    query: string;
    sinceIso?: string | null;
    page?: number;
    pageSize?: number;
}

export interface NewsProviderAdapter {
    readonly sourceName: NewsProviderName;
    isConfigured(): boolean;
    fetchArticles(req: NewsFetchRequest): Promise<{
        articles: RawIngestedArticle[];
        nextCursor?: Record<string, unknown>;
    }>;
}

function defaultSleep(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

function parseRetryAfterMs(retryAfterHeader: string | null): number | null {
    if (!retryAfterHeader) return null;
    const trimmed = retryAfterHeader.trim();
    if (!trimmed) return null;
    const seconds = Number(trimmed);
    if (Number.isFinite(seconds) && seconds >= 0) {
        return Math.min(30_000, Math.max(5_000, Math.round(seconds * 1000)));
    }
    const parsedDate = Date.parse(trimmed);
    if (Number.isFinite(parsedDate)) {
        const delta = parsedDate - Date.now();
        if (delta > 0) return Math.min(30_000, Math.max(5_000, delta));
    }
    return null;
}

function computeRetryDelayMs(
    attempt: number,
    options: { isRateLimited: boolean; retryAfterMs?: number | null }
): number {
    if (options.isRateLimited) {
        if (typeof options.retryAfterMs === 'number' && options.retryAfterMs > 0) {
            return options.retryAfterMs;
        }
        const base = Math.min(30_000, 5_000 * 2 ** (attempt - 1));
        const jitter = Math.floor(Math.random() * 1_000);
        return Math.min(30_000, base + jitter);
    }
    const base = Math.min(15_000, 1_000 * 2 ** (attempt - 1));
    const jitter = Math.floor(Math.random() * 500);
    return Math.min(15_000, base + jitter);
}

async function fetchWithRetry(
    url: string,
    init: RequestInit,
    opts: { fetchFn: FetchLike; sleepFn: (ms: number) => Promise<void>; timeoutMs: number; maxRetries: number }
): Promise<Response> {
    let lastErr: unknown;
    let nextDelayMs = 0;

    for (let attempt = 0; attempt <= opts.maxRetries; attempt += 1) {
        if (attempt > 0) {
            await opts.sleepFn(nextDelayMs);
        }
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), opts.timeoutMs);
        try {
            const res = await opts.fetchFn(url, { ...init, signal: controller.signal });
            clearTimeout(timer);
            if (res.status === 429 || res.status >= 500) {
                const isRateLimited = res.status === 429;
                const retryAfterMs = isRateLimited
                    ? parseRetryAfterMs(res.headers.get('retry-after'))
                    : null;
                lastErr = new Error(`HTTP ${res.status} from news provider`);
                if (attempt < opts.maxRetries) {
                    nextDelayMs = computeRetryDelayMs(attempt + 1, {
                        isRateLimited,
                        retryAfterMs,
                    });
                    continue;
                }
                throw lastErr;
            }
            return res;
        } catch (err) {
            clearTimeout(timer);
            lastErr = err;
            if (attempt >= opts.maxRetries) throw lastErr;
            nextDelayMs = computeRetryDelayMs(attempt + 1, { isRateLimited: false });
        }
    }
    throw lastErr instanceof Error ? lastErr : new Error('News provider request failed');
}

function toGdeltDate(iso: string): string {
    return iso.replace(/[-:T]/g, '').slice(0, 14);
}

export class GdeltNewsAdapter implements NewsProviderAdapter {
    readonly sourceName = 'gdelt' as const;
    private readonly fetchFn: FetchLike;
    private readonly sleepFn: (ms: number) => Promise<void>;
    private readonly timeoutMs: number;
    private readonly maxRetries: number;

    constructor(opts: NewsAdapterOptions = {}) {
        this.fetchFn = opts.fetchFn ?? fetch;
        this.sleepFn = opts.sleepFn ?? defaultSleep;
        this.timeoutMs = opts.timeoutMs ?? 25_000;
        this.maxRetries = opts.maxRetries ?? 3;
    }

    isConfigured(): boolean {
        return true; // GDELT Doc 2.0 API is public and requires no API key
    }

    async fetchArticles(req: NewsFetchRequest): Promise<{
        articles: RawIngestedArticle[];
        nextCursor?: Record<string, unknown>;
    }> {
        const maxRecords = Math.min(100, Math.max(1, req.pageSize ?? 25));
        const sanitizedQuery = req.query
            .replace(/[-_/.,:;!?()[\]{}"']+/g, ' ')
            .replace(/\s+/g, ' ')
            .trim();
        const params = new URLSearchParams({
            query: `${sanitizedQuery || 'business'} sourcelang:english`,
            mode: 'ArtList',
            format: 'json',
            maxrecords: String(maxRecords),
            sort: 'DateDesc',
        });
        if (req.sinceIso) {
            params.set('startdatetime', toGdeltDate(req.sinceIso));
        } else {
            params.set('timespan', '3d');
        }

        const res = await fetchWithRetry(
            `https://api.gdeltproject.org/api/v2/doc/doc?${params.toString()}`,
            {
                method: 'GET',
                headers: {
                    'User-Agent': 'Q-Simutron-MarketIntel/1.0',
                    Accept: 'application/json',
                },
            },
            {
                fetchFn: this.fetchFn,
                sleepFn: this.sleepFn,
                timeoutMs: this.timeoutMs,
                maxRetries: this.maxRetries,
            }
        );

        if (!res.ok) {
            throw new Error(`GDELT request failed with HTTP ${res.status}`);
        }

        const rawText = await res.text();
        let payload: {
            articles?: Array<{
                url?: string;
                title?: string;
                seendate?: string;
                domain?: string;
                language?: string;
            }>;
        };
        try {
            payload = JSON.parse(rawText);
        } catch {
            throw new Error(`GDELT returned non-JSON response: ${rawText.slice(0, 120)}`);
        }

        const rawList = Array.isArray(payload?.articles) ? payload.articles : [];
        const articles: RawIngestedArticle[] = rawList
            .filter((a) => typeof a?.url === 'string' && typeof a?.title === 'string')
            .map((a) => {
                let publishedAt: string | null = null;
                if (typeof a.seendate === 'string' && /^\d{8}T\d{6}Z$/.test(a.seendate)) {
                    const s = a.seendate;
                    publishedAt = `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}T${s.slice(9, 11)}:${s.slice(11, 13)}:${s.slice(13, 15)}.000Z`;
                }
                return {
                    providerName: 'gdelt' as const,
                    providerItemId: a.url!,
                    title: a.title!,
                    summary: a.title!,
                    url: a.url!,
                    sourceDomain: a.domain ?? null,
                    publishedAt,
                    category: 'market_news',
                    rawLanguage: a.language ?? null,
                };
            });

        return {
            articles,
            nextCursor: {
                lastFetchedAt: new Date().toISOString(),
                lastCount: articles.length,
            },
        };
    }
}

export class NewsApiAdapter implements NewsProviderAdapter {
    readonly sourceName = 'newsapi' as const;
    private readonly apiKey: string;
    private readonly fetchFn: FetchLike;
    private readonly sleepFn: (ms: number) => Promise<void>;
    private readonly timeoutMs: number;
    private readonly maxRetries: number;

    constructor(opts: NewsAdapterOptions = {}) {
        this.apiKey = (opts.apiKey ?? process.env.NEWSAPI_KEY ?? '').trim();
        this.fetchFn = opts.fetchFn ?? fetch;
        this.sleepFn = opts.sleepFn ?? defaultSleep;
        this.timeoutMs = opts.timeoutMs ?? 12_000;
        this.maxRetries = opts.maxRetries ?? 2;
    }

    isConfigured(): boolean {
        return Boolean(this.apiKey);
    }

    async fetchArticles(req: NewsFetchRequest): Promise<{
        articles: RawIngestedArticle[];
        nextCursor?: Record<string, unknown>;
    }> {
        if (!this.apiKey) {
            throw new Error('NEWSAPI_KEY is not configured; skipping NewsAPI ingestion without fabricating articles.');
        }

        const page = Math.max(1, req.page ?? 1);
        const pageSize = Math.min(100, Math.max(1, req.pageSize ?? 25));
        const params = new URLSearchParams({
            q: req.query,
            language: 'en',
            sortBy: 'publishedAt',
            page: String(page),
            pageSize: String(pageSize),
        });
        if (req.sinceIso) params.set('from', req.sinceIso);

        const res = await fetchWithRetry(
            `https://newsapi.org/v2/everything?${params.toString()}`,
            {
                method: 'GET',
                headers: { 'X-Api-Key': this.apiKey },
            },
            {
                fetchFn: this.fetchFn,
                sleepFn: this.sleepFn,
                timeoutMs: this.timeoutMs,
                maxRetries: this.maxRetries,
            }
        );

        if (!res.ok) {
            throw new Error(`NewsAPI request failed with HTTP ${res.status}`);
        }

        const payload = (await res.json()) as {
            articles?: Array<{
                url?: string;
                title?: string;
                description?: string;
                publishedAt?: string;
                source?: { id?: string; name?: string };
            }>;
        };

        const rawList = Array.isArray(payload?.articles) ? payload.articles : [];
        const articles: RawIngestedArticle[] = rawList
            .filter((a) => typeof a?.url === 'string' && typeof a?.title === 'string')
            .map((a) => ({
                providerName: 'newsapi' as const,
                providerItemId: a.url!,
                title: a.title!,
                summary: a.description || a.title!,
                url: a.url!,
                sourceDomain: a.source?.name ?? null,
                publishedAt: a.publishedAt ?? null,
                category: 'market_news',
            }));

        return {
            articles,
            nextCursor: {
                lastFetchedAt: new Date().toISOString(),
                lastPage: page,
                lastCount: articles.length,
            },
        };
    }
}

export class MarketNewsIngestionService {
    private readonly store: MarketIntelligenceStore;
    private readonly adapters: NewsProviderAdapter[];
    private readonly fallbackAdapter: NewsProviderAdapter | null;
    private readonly retentionDays: number;
    private readonly intervalMinutes: number;

    constructor(options: {
        store: MarketIntelligenceStore;
        adapters?: NewsProviderAdapter[];
        fallbackAdapter?: NewsProviderAdapter | null;
        retentionDays?: number;
        intervalMinutes?: number;
    }) {
        this.store = options.store;
        this.adapters = options.adapters ?? [new GdeltNewsAdapter(), new NewsApiAdapter()];
        this.fallbackAdapter =
            options.fallbackAdapter === undefined ? new RssFeedAdapter() : options.fallbackAdapter;
        this.retentionDays = Math.max(1, options.retentionDays ?? 90);
        this.intervalMinutes = Math.max(5, options.intervalMinutes ?? 60);
    }

    async recoverOnStartup(): Promise<void> {
        const allAdapters = this.fallbackAdapter
            ? [...this.adapters, this.fallbackAdapter]
            : this.adapters;
        for (const adapter of allAdapters) {
            const existing = await this.store.getJobState(adapter.sourceName);
            if (!existing) {
                await this.store.saveJobState({
                    sourceName: adapter.sourceName,
                    enabled: adapter.isConfigured(),
                    intervalMinutes: this.intervalMinutes,
                    retentionDays: this.retentionDays,
                    status: 'idle',
                    lastRunAt: null,
                    lastSuccessAt: null,
                    lastError: null,
                    cursorState: {},
                });
            } else if (existing.status === 'running') {
                existing.status = 'degraded';
                existing.lastError = 'Recovered from interrupted run after backend restart.';
                await this.store.saveJobState(existing);
            }
        }
    }

    async ingestFromSource(
        adapter: NewsProviderAdapter,
        query: string,
        options: { organizationId?: string | null; page?: number; pageSize?: number; nowIso?: string } = {}
    ): Promise<{
        run: IngestionRunRecord;
        processing: IngestionProcessingResult | null;
        prunedExpiredCount: number;
    }> {
        const nowIso = options.nowIso ?? new Date().toISOString();
        const priorJob = (await this.store.getJobState(adapter.sourceName)) ?? {
            sourceName: adapter.sourceName,
            enabled: adapter.isConfigured(),
            intervalMinutes: this.intervalMinutes,
            retentionDays: this.retentionDays,
            status: 'idle' as const,
            lastRunAt: null,
            lastSuccessAt: null,
            lastError: null,
            cursorState: {},
        };

        priorJob.status = 'running';
        priorJob.lastRunAt = nowIso;
        await this.store.saveJobState(priorJob);

        const run: IngestionRunRecord = {
            id: crypto.randomUUID(),
            sourceName: adapter.sourceName,
            status: 'running',
            startedAt: nowIso,
            completedAt: null,
            articlesFetched: 0,
            articlesDeduplicated: 0,
            eventsCreated: 0,
            errorMessage: null,
        };
        await this.store.saveRun(run);

        try {
            const sinceIso =
                typeof priorJob.cursorState?.lastFetchedAt === 'string'
                    ? priorJob.cursorState.lastFetchedAt
                    : null;

            const fetched = await adapter.fetchArticles({
                query,
                sinceIso,
                page: options.page,
                pageSize: options.pageSize,
            });

            const processing = await deduplicateAndClusterArticles(
                fetched.articles,
                this.store,
                {
                    organizationId: options.organizationId ?? null,
                    nowIso,
                    retentionDays: this.retentionDays,
                }
            );
            const prunedExpiredCount = await this.store.pruneExpiredNews(nowIso);

            const completedAt = new Date().toISOString();
            run.status = 'completed';
            run.completedAt = completedAt;
            run.articlesFetched = fetched.articles.length;
            run.articlesDeduplicated = processing.deduplicatedCount;
            run.eventsCreated = processing.eventsCreatedCount;
            await this.store.saveRun(run);

            priorJob.status = 'healthy';
            priorJob.lastSuccessAt = completedAt;
            priorJob.lastError = null;
            priorJob.cursorState = {
                ...priorJob.cursorState,
                ...(fetched.nextCursor ?? { lastFetchedAt: completedAt }),
            };
            await this.store.saveJobState(priorJob);

            return { run, processing, prunedExpiredCount };
        } catch (err: any) {
            const errMsg = err instanceof Error ? err.message : 'Ingestion failed';
            const completedAt = new Date().toISOString();
            run.status = 'failed';
            run.completedAt = completedAt;
            run.errorMessage = errMsg;
            await this.store.saveRun(run);

            priorJob.status = 'error';
            priorJob.lastError = errMsg;
            await this.store.saveJobState(priorJob);

            return { run, processing: null, prunedExpiredCount: 0 };
        }
    }

    async ingestAllConfigured(
        query: string,
        options: { organizationId?: string | null; pageSize?: number; nowIso?: string } = {}
    ) {
        const results = [];
        for (const adapter of this.adapters) {
            if (!adapter.isConfigured()) continue;
            results.push(await this.ingestFromSource(adapter, query, options));
        }

        const gdeltResult = results.find((r) => r.run.sourceName === 'gdelt');
        if (
            gdeltResult?.run.status === 'failed' &&
            this.fallbackAdapter &&
            this.fallbackAdapter.isConfigured()
        ) {
            results.push(await this.ingestFromSource(this.fallbackAdapter, query, options));
        }

        return results;
    }

    async getHealthAndStatus() {
        const jobs = await this.store.listJobStates();
        const recentRuns = await this.store.listRuns(undefined, 15);
        return {
            schedulerEnabled: process.env.MARKET_INTEL_ENABLED === 'true',
            continuous24x7Guaranteed: false, // Render web services may sleep/restart; durable DB cursor enables safe recovery
            intervalMinutes: this.intervalMinutes,
            retentionDays: this.retentionDays,
            sources: jobs,
            recentRuns,
        };
    }
}
