/* ═══════════════════════════════════════════════════════════════════════════
   Q-SIMUTRON — Real Historical Benchmark Data Pipeline (SEC EDGAR)
   - Fetches official SEC EDGAR XBRL companyfacts with User-Agent & retry/backoff.
   - Stores immutable point-in-time benchmark snapshots with deduplication.
   - Excludes synthetic entities and never fabricates missing observations.
   - Feeds verified records into historicalAccuracyFramework.ts.
   ═══════════════════════════════════════════════════════════════════════════ */

import {
    evaluatePointInTimeAccuracy,
    type HistoricalDataQuality,
    type PointInTimeRecord,
} from '../utils/historicalAccuracyFramework.js';

export interface SecEdgarEntityConfig {
    cik: string;
    entityName: string;
    ticker: string;
}

export interface HistoricalSnapshotRecord {
    snapshotId: string;
    cik: string;
    entityName: string;
    ticker: string;
    metricKey: string;
    value: number;
    unit: string;
    periodEnd: string;
    filedDate: string;
    form: string;
    accessionNumber: string;
    retrievedAt: string;
    sourceUrl: string;
    dataQuality: HistoricalDataQuality;
}

export interface BenchmarkCoverageReport {
    generatedAt: string;
    entities: Array<{
        cik: string;
        entityName: string;
        ticker: string;
        observationCount: number;
        earliestPeriodEnd: string | null;
        latestPeriodEnd: string | null;
        sourceStatus: 'retrieved' | 'failed';
        error?: string;
    }>;
    totalObservations: number;
    oldVsNewComparisonStatus: 'NOT_VERIFIED';
    note: string;
}

interface SecFactEntry {
    end?: string;
    val?: number;
    accn?: string;
    form?: string;
    filed?: string;
}

export interface PipelineOptions {
    fetchFn?: typeof fetch;
    userAgent?: string;
    maxRetries?: number;
    sleepFn?: (ms: number) => Promise<void>;
    timeoutMs?: number;
}

function padCik(cik: string): string {
    return cik.replace(/\D/g, '').padStart(10, '0');
}

export class HistoricalBenchmarkPipeline {
    private readonly snapshots = new Map<string, HistoricalSnapshotRecord>();
    private readonly fetchFn: typeof fetch;
    private readonly userAgent: string;
    private readonly maxRetries: number;
    private readonly sleepFn: (ms: number) => Promise<void>;
    private readonly timeoutMs: number;

    constructor(options: PipelineOptions = {}) {
        this.fetchFn = options.fetchFn ?? fetch;
        this.userAgent = options.userAgent ?? 'Q-Simutron-Benchmark/1.0 (contact@avixr.in)';
        this.maxRetries = options.maxRetries ?? 2;
        this.sleepFn = options.sleepFn ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
        this.timeoutMs = options.timeoutMs ?? 8000;
    }

    async ingestSecEdgarCompanyFacts(entity: SecEdgarEntityConfig): Promise<{
        status: 'retrieved' | 'failed';
        ingestedCount: number;
        deduplicatedCount: number;
        error?: string;
    }> {
        const cik10 = padCik(entity.cik);
        const sourceUrl = `https://data.sec.gov/api/xbrl/companyfacts/CIK${cik10}.json`;

        let lastError = 'Unknown SEC EDGAR error';
        for (let attempt = 0; attempt <= this.maxRetries; attempt++) {
            const controller = new AbortController();
            const timer = setTimeout(() => controller.abort(), this.timeoutMs);
            try {
                const res = await this.fetchFn(sourceUrl, {
                    headers: { 'User-Agent': this.userAgent, Accept: 'application/json' },
                    signal: controller.signal,
                });
                clearTimeout(timer);

                if (res.status === 429 || res.status >= 500) {
                    lastError = `SEC EDGAR HTTP ${res.status}`;
                    if (attempt < this.maxRetries) {
                        await this.sleepFn(250 * Math.pow(2, attempt));
                        continue;
                    }
                    return { status: 'failed', ingestedCount: 0, deduplicatedCount: 0, error: lastError };
                }

                if (!res.ok) {
                    return { status: 'failed', ingestedCount: 0, deduplicatedCount: 0, error: `SEC EDGAR HTTP ${res.status}` };
                }

                const json = (await res.json()) as Record<string, any>;
                const usGaap = json?.facts?.['us-gaap'] || {};
                const revNode =
                    usGaap.RevenueFromContractWithCustomerExcludingAssessedTax ||
                    usGaap.Revenues ||
                    usGaap.SalesRevenueNet;

                const entries: SecFactEntry[] = revNode?.units?.USD || [];
                const retrievedAt = new Date().toISOString();
                let ingestedCount = 0;
                let deduplicatedCount = 0;

                for (const entry of entries) {
                    if (
                        typeof entry.val !== 'number' ||
                        !Number.isFinite(entry.val) ||
                        !entry.end ||
                        !entry.filed ||
                        !entry.accn ||
                        !entry.form
                    ) {
                        continue;
                    }
                    if (entry.form !== '10-K' && entry.form !== '10-Q') continue;

                    const dedupeKey = `${cik10}:revenue_usd:${entry.end}:${entry.accn}`;
                    if (this.snapshots.has(dedupeKey)) {
                        deduplicatedCount += 1;
                        continue;
                    }

                    this.snapshots.set(dedupeKey, {
                        snapshotId: dedupeKey,
                        cik: cik10,
                        entityName: entity.entityName,
                        ticker: entity.ticker,
                        metricKey: 'revenue_usd',
                        value: entry.val,
                        unit: 'USD',
                        periodEnd: entry.end,
                        filedDate: entry.filed,
                        form: entry.form,
                        accessionNumber: entry.accn,
                        retrievedAt,
                        sourceUrl,
                        dataQuality: 'official_reported',
                    });
                    ingestedCount += 1;
                }

                return { status: 'retrieved', ingestedCount, deduplicatedCount };
            } catch (err) {
                clearTimeout(timer);
                lastError = err instanceof Error ? err.message : 'SEC EDGAR fetch error';
                if (attempt < this.maxRetries) {
                    await this.sleepFn(250 * Math.pow(2, attempt));
                    continue;
                }
            }
        }

        return { status: 'failed', ingestedCount: 0, deduplicatedCount: 0, error: lastError };
    }

    listSnapshots(cik?: string): HistoricalSnapshotRecord[] {
        const all = Array.from(this.snapshots.values());
        const filtered = cik ? all.filter((s) => s.cik === padCik(cik)) : all;
        return filtered.sort((a, b) => a.periodEnd.localeCompare(b.periodEnd));
    }

    buildPointInTimeEvaluationRecords(
        cik: string,
        predictions: Array<{ periodEnd: string; forecastTimestamp: string; forecastValue: number; lowerBound?: number; upperBound?: number }>,
    ): PointInTimeRecord[] {
        const snaps = this.listSnapshots(cik);
        const byPeriod = new Map<string, HistoricalSnapshotRecord>();
        for (const s of snaps) {
            if (!byPeriod.has(s.periodEnd)) byPeriod.set(s.periodEnd, s);
        }

        const out: PointInTimeRecord[] = [];
        for (let i = 0; i < predictions.length; i++) {
            const p = predictions[i];
            const snap = byPeriod.get(p.periodEnd);
            if (!snap) continue;
            const prev = snaps.find((s) => s.periodEnd < p.periodEnd);
            out.push({
                observationId: snap.snapshotId,
                forecastId: `fcst:${snap.cik}:${p.periodEnd}`,
                metricKey: snap.metricKey,
                forecastValue: p.forecastValue,
                actualValue: snap.value,
                previousActualValue: prev?.value,
                lowerBound: p.lowerBound,
                upperBound: p.upperBound,
                unit: snap.unit,
                scope: snap.entityName,
                timePeriod: snap.periodEnd,
                featureTimestamp: prev ? `${prev.filedDate}T00:00:00Z` : `${snap.periodEnd}T00:00:00Z`,
                forecastTimestamp: p.forecastTimestamp,
                observationTimestamp: `${snap.filedDate}T00:00:00Z`,
                entityType: 'real_public',
                dataQuality: snap.dataQuality,
                provenance: {
                    sourceUrl: snap.sourceUrl,
                    providerName: 'SEC EDGAR',
                    retrievalStatus: 'retrieved',
                    verificationOrigin: 'primary_source',
                    freshnessStatus: 'fresh',
                },
            });
        }
        return out;
    }

    evaluateEntityForecasts(
        cik: string,
        predictions: Array<{ periodEnd: string; forecastTimestamp: string; forecastValue: number; lowerBound?: number; upperBound?: number }>,
        minSamples = 3,
    ) {
        const records = this.buildPointInTimeEvaluationRecords(cik, predictions);
        return evaluatePointInTimeAccuracy(records, minSamples);
    }

    generateCoverageReport(
        entities: Array<SecEdgarEntityConfig & { sourceStatus: 'retrieved' | 'failed'; error?: string }>,
    ): BenchmarkCoverageReport {
        const entityRows = entities.map((e) => {
            const snaps = this.listSnapshots(e.cik);
            return {
                cik: padCik(e.cik),
                entityName: e.entityName,
                ticker: e.ticker,
                observationCount: snaps.length,
                earliestPeriodEnd: snaps.length > 0 ? snaps[0].periodEnd : null,
                latestPeriodEnd: snaps.length > 0 ? snaps[snaps.length - 1].periodEnd : null,
                sourceStatus: e.sourceStatus,
                ...(e.error ? { error: e.error } : {}),
            };
        });

        return {
            generatedAt: new Date().toISOString(),
            entities: entityRows,
            totalObservations: this.snapshots.size,
            oldVsNewComparisonStatus: 'NOT_VERIFIED',
            note: 'Old AVIXR archived point-in-time historical predictions are unavailable; comparison remains NOT_VERIFIED until shared historical predictions exist.',
        };
    }
}
