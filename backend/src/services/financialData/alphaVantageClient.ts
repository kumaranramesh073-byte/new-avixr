/* ═══════════════════════════════════════════════════════════════════════════
   Q-SIMUTRON — Original Stage 6: Alpha Vantage Financial API Connector
   Official REST API client:
     - function=GLOBAL_QUOTE (quote & latest trading day)
     - function=OVERVIEW (company overview, currency & fundamentals)
     - function=TIME_SERIES_DAILY (optional historical daily closes)
   Detects HTTP 200 throttling (`Note` / `Information`) and error payloads
   (`Error Message`), strips `apikey` from provenance/logs, and never invents data.
   ═══════════════════════════════════════════════════════════════════════════ */

import { config } from '../../config.js';
import { createProvenanceRecord, type EvidenceProvenanceRecord } from '../../utils/provenance.js';
import {
    normalizeTickerSymbol,
    parseFiniteMetricNumber,
    redactSensitiveUrl,
    type FetchLike,
    type FinancialCompanySnapshot,
    type FinancialDataStatus,
    type FinancialMetricPoint,
    type FinancialTimeSeriesPoint,
} from './types.js';

const ALPHA_VANTAGE_BASE_URL = 'https://www.alphavantage.co/query';
const DEFAULT_TIMEOUT_MS = 8000;
const DEFAULT_SERIES_LIMIT = 30;

export interface AlphaVantageFetchOptions {
    apiKey?: string;
    timeoutMs?: number;
    fetchImpl?: FetchLike;
    includeOverview?: boolean;
    includeTimeSeries?: boolean;
    timeSeriesLimit?: number;
    nowIso?: string;
}

interface AlphaVantageHttpResult {
    ok: boolean;
    statusCode: number;
    data: Record<string, unknown> | null;
    errorType?: 'rate_limited' | 'invalid_symbol' | 'timeout' | 'invalid_json' | 'http_error' | 'network_error';
    errorMessage?: string;
}

async function fetchAlphaVantageJson(
    params: Record<string, string>,
    apiKey: string,
    timeoutMs: number,
    fetchImpl: FetchLike
): Promise<AlphaVantageHttpResult> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    const qs = new URLSearchParams({ ...params, apikey: apiKey });
    const url = `${ALPHA_VANTAGE_BASE_URL}?${qs.toString()}`;

    try {
        const res = await fetchImpl(url, {
            method: 'GET',
            headers: { Accept: 'application/json' },
            signal: controller.signal,
        });

        if (res.status === 429) {
            return { ok: false, statusCode: 429, data: null, errorType: 'rate_limited', errorMessage: 'Alpha Vantage rate limit exceeded (HTTP 429).' };
        }
        if (!res.ok) {
            return { ok: false, statusCode: res.status, data: null, errorType: 'http_error', errorMessage: `Alpha Vantage HTTP ${res.status}.` };
        }

        let parsed: unknown;
        try {
            parsed = await res.json();
        } catch {
            return { ok: false, statusCode: res.status, data: null, errorType: 'invalid_json', errorMessage: 'Alpha Vantage returned invalid JSON.' };
        }

        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
            return { ok: false, statusCode: res.status, data: null, errorType: 'invalid_json', errorMessage: 'Alpha Vantage returned unexpected payload shape.' };
        }

        const record = parsed as Record<string, unknown>;

        // Alpha Vantage returns HTTP 200 with `Note` or `Information` when throttled or plan-gated
        if (typeof record.Note === 'string' && record.Note.trim()) {
            return { ok: false, statusCode: 200, data: record, errorType: 'rate_limited', errorMessage: `Alpha Vantage rate limit: ${record.Note.trim()}` };
        }
        if (typeof record.Information === 'string' && record.Information.trim()) {
            return { ok: false, statusCode: 200, data: record, errorType: 'rate_limited', errorMessage: `Alpha Vantage notice: ${record.Information.trim()}` };
        }
        if (typeof record['Error Message'] === 'string' && record['Error Message'].trim()) {
            return { ok: false, statusCode: 200, data: record, errorType: 'invalid_symbol', errorMessage: `Alpha Vantage error: ${record['Error Message'].trim()}` };
        }

        return { ok: true, statusCode: res.status, data: record };
    } catch (err: any) {
        if (err?.name === 'AbortError') {
            return { ok: false, statusCode: 0, data: null, errorType: 'timeout', errorMessage: `Alpha Vantage request timed out after ${timeoutMs}ms.` };
        }
        return {
            ok: false,
            statusCode: 0,
            data: null,
            errorType: 'network_error',
            errorMessage: err?.message ? redactSensitiveUrl(String(err.message)) : 'Alpha Vantage network error.',
        };
    } finally {
        clearTimeout(timer);
    }
}

function buildSafeAlphaVantageUrl(fn: string, symbol: string): string {
    const qs = new URLSearchParams({ function: fn, symbol });
    return `${ALPHA_VANTAGE_BASE_URL}?${qs.toString()}`;
}

function parseTradingDayIso(rawDate: unknown): string | null {
    if (typeof rawDate !== 'string' || !rawDate.trim()) return null;
    const trimmed = rawDate.trim();
    const ms = Date.parse(trimmed.length === 10 ? `${trimmed}T00:00:00.000Z` : trimmed);
    if (!Number.isFinite(ms)) return null;
    return new Date(ms).toISOString();
}

function buildAvProvenance(
    safeUrl: string,
    title: string,
    retrievalTimestamp: string,
    dataTimestamp: string | null,
    retrieved: boolean
): EvidenceProvenanceRecord {
    return createProvenanceRecord({
        sourceUrl: safeUrl,
        providerName: 'alpha_vantage',
        title,
        retrievalTimestamp,
        dataTimestamp,
        evidenceType: 'connector_record',
        retrievalStatus: retrieved ? 'retrieved' : 'failed',
        verificationOrigin: 'provider_metadata',
    });
}

export async function fetchAlphaVantageSnapshot(
    rawSymbol: unknown,
    options: AlphaVantageFetchOptions = {}
): Promise<FinancialCompanySnapshot> {
    const retrievalTimestamp = options.nowIso ?? new Date().toISOString();
    const symbol = normalizeTickerSymbol(rawSymbol);
    const apiKey = (options.apiKey ?? process.env.ALPHA_VANTAGE_API_KEY ?? config.alphaVantageApiKey).trim();
    const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    const fetchImpl: FetchLike = options.fetchImpl ?? (fetch as unknown as FetchLike);

    if (!symbol) {
        return {
            provider: 'alpha_vantage',
            symbol: typeof rawSymbol === 'string' ? rawSymbol.trim() : '',
            companyName: null,
            currency: null,
            exchange: null,
            industry: null,
            status: 'invalid_symbol',
            retrievalTimestamp,
            marketTimestamp: null,
            metrics: [],
            limitations: ['Invalid or empty ticker symbol.'],
            provenanceRecords: [],
        };
    }

    if (!apiKey) {
        return {
            provider: 'alpha_vantage',
            symbol,
            companyName: null,
            currency: null,
            exchange: null,
            industry: null,
            status: 'unavailable',
            retrievalTimestamp,
            marketTimestamp: null,
            metrics: [],
            limitations: ['ALPHA_VANTAGE_API_KEY is not configured; live Alpha Vantage data unavailable.'],
            provenanceRecords: [],
        };
    }

    const quoteRes = await fetchAlphaVantageJson(
        { function: 'GLOBAL_QUOTE', symbol },
        apiKey,
        timeoutMs,
        fetchImpl
    );

    if (quoteRes.errorType === 'rate_limited') {
        return {
            provider: 'alpha_vantage',
            symbol,
            companyName: null,
            currency: null,
            exchange: null,
            industry: null,
            status: 'rate_limited',
            retrievalTimestamp,
            marketTimestamp: null,
            metrics: [],
            limitations: [quoteRes.errorMessage!],
            provenanceRecords: [
                buildAvProvenance(buildSafeAlphaVantageUrl('GLOBAL_QUOTE', symbol), `Alpha Vantage GLOBAL_QUOTE (${symbol})`, retrievalTimestamp, null, false),
            ],
        };
    }

    const overviewRes =
        options.includeOverview === false
            ? null
            : await fetchAlphaVantageJson({ function: 'OVERVIEW', symbol }, apiKey, timeoutMs, fetchImpl);

    const seriesRes =
        options.includeTimeSeries
            ? await fetchAlphaVantageJson({ function: 'TIME_SERIES_DAILY', symbol }, apiKey, timeoutMs, fetchImpl)
            : null;

    const limitations: string[] = [];
    const provenanceRecords: EvidenceProvenanceRecord[] = [];
    const metrics: FinancialMetricPoint[] = [];

    for (const r of [quoteRes, overviewRes, seriesRes]) {
        if (r && !r.ok && r.errorMessage) {
            limitations.push(r.errorMessage);
        }
    }

    const overviewData = overviewRes?.ok ? overviewRes.data : null;
    const companyName =
        typeof overviewData?.Name === 'string' && overviewData.Name.trim() && overviewData.Name.trim() !== 'None'
            ? overviewData.Name.trim()
            : null;
    const currency =
        typeof overviewData?.Currency === 'string' && overviewData.Currency.trim() && overviewData.Currency.trim() !== 'None'
            ? overviewData.Currency.trim().toUpperCase()
            : null;
    const exchange =
        typeof overviewData?.Exchange === 'string' && overviewData.Exchange.trim() && overviewData.Exchange.trim() !== 'None'
            ? overviewData.Exchange.trim()
            : null;
    const industry =
        typeof overviewData?.Industry === 'string' && overviewData.Industry.trim() && overviewData.Industry.trim() !== 'None'
            ? overviewData.Industry.trim()
            : null;

    if (overviewData && (companyName || currency)) {
        const ovProv = buildAvProvenance(
            buildSafeAlphaVantageUrl('OVERVIEW', symbol),
            `Alpha Vantage OVERVIEW (${symbol})`,
            retrievalTimestamp,
            null,
            true
        );
        provenanceRecords.push(ovProv);

        const ovMetrics: Array<[string, unknown, string]> = [
            ['market_cap', overviewData.MarketCapitalization, currency ?? 'currency_unknown'],
            ['pe_ratio', overviewData.PERatio, 'ratio'],
            ['eps', overviewData.EPS, currency ?? 'currency_unknown'],
            ['profit_margin', overviewData.ProfitMargin, 'ratio'],
            ['52_week_high', overviewData['52WeekHigh'], currency ?? 'currency_unknown'],
            ['52_week_low', overviewData['52WeekLow'], currency ?? 'currency_unknown'],
        ];
        for (const [key, rawVal, unit] of ovMetrics) {
            const val = parseFiniteMetricNumber(rawVal);
            if (val !== null) {
                metrics.push({
                    symbol,
                    companyName,
                    metricKey: key,
                    value: val,
                    currency: unit === 'ratio' ? null : currency,
                    unit,
                    marketTimestamp: null,
                    retrievalTimestamp,
                    provider: 'alpha_vantage',
                    status: 'retrieved',
                    delayed: true,
                    limitations: [],
                    provenance: ovProv,
                });
            }
        }
    }

    const gq =
        quoteRes.ok && quoteRes.data && typeof quoteRes.data['Global Quote'] === 'object' && quoteRes.data['Global Quote'] !== null
            ? (quoteRes.data['Global Quote'] as Record<string, unknown>)
            : null;

    let marketTimestamp: string | null = null;
    const price = parseFiniteMetricNumber(gq?.['05. price']);
    const prevClose = parseFiniteMetricNumber(gq?.['08. previous close']);
    const pctStr = typeof gq?.['10. change percent'] === 'string' ? gq['10. change percent'].replace('%', '') : gq?.['10. change percent'];
    const pctChange = parseFiniteMetricNumber(pctStr);
    marketTimestamp = parseTradingDayIso(gq?.['07. latest trading day']);

    if (price !== null) {
        const qProv = buildAvProvenance(
            buildSafeAlphaVantageUrl('GLOBAL_QUOTE', symbol),
            `Alpha Vantage GLOBAL_QUOTE (${symbol})`,
            retrievalTimestamp,
            marketTimestamp,
            true
        );
        provenanceRecords.push(qProv);

        const pushGq = (key: string, val: number | null, unit: string) => {
            if (val === null) return;
            metrics.push({
                symbol,
                companyName,
                metricKey: key,
                value: val,
                currency: unit === 'percent' ? null : currency,
                unit,
                marketTimestamp,
                retrievalTimestamp,
                provider: 'alpha_vantage',
                status: 'retrieved',
                delayed: true,
                limitations: currency || unit === 'percent' ? [] : ['Currency unavailable without OVERVIEW response.'],
                provenance: qProv,
            });
        };

        pushGq('current_price', price, currency ?? 'currency_unknown');
        pushGq('previous_close', prevClose, currency ?? 'currency_unknown');
        pushGq('price_change_percent', pctChange, 'percent');
    } else if (quoteRes.ok) {
        limitations.push(`Alpha Vantage returned empty Global Quote for '${symbol}'.`);
    }

    let timeSeries: FinancialTimeSeriesPoint[] | undefined;
    if (seriesRes?.ok && seriesRes.data && typeof seriesRes.data['Time Series (Daily)'] === 'object' && seriesRes.data['Time Series (Daily)'] !== null) {
        const rawSeries = seriesRes.data['Time Series (Daily)'] as Record<string, Record<string, unknown>>;
        const rawLimit = options.timeSeriesLimit ?? DEFAULT_SERIES_LIMIT;
        const limit = Number.isFinite(rawLimit) ? Math.min(Math.max(1, Math.floor(rawLimit)), 100) : DEFAULT_SERIES_LIMIT;
        const dates = Object.keys(rawSeries).sort().reverse().slice(0, limit);
        const points: FinancialTimeSeriesPoint[] = [];
        for (const d of dates) {
            const bar = rawSeries[d];
            if (!bar || typeof bar !== 'object') continue;
            const close = parseFiniteMetricNumber(bar['4. close']);
            if (close === null) continue;
            points.push({
                date: d,
                open: parseFiniteMetricNumber(bar['1. open']),
                high: parseFiniteMetricNumber(bar['2. high']),
                low: parseFiniteMetricNumber(bar['3. low']),
                close,
                volume: parseFiniteMetricNumber(bar['5. volume']),
                currency,
            });
        }
        if (points.length > 0) {
            timeSeries = points;
            provenanceRecords.push(
                buildAvProvenance(
                    buildSafeAlphaVantageUrl('TIME_SERIES_DAILY', symbol),
                    `Alpha Vantage TIME_SERIES_DAILY (${symbol})`,
                    retrievalTimestamp,
                    parseTradingDayIso(points[0].date),
                    true
                )
            );
        }
    }

    let status: FinancialDataStatus = 'retrieved';
    if (metrics.length === 0 && (!timeSeries || timeSeries.length === 0)) {
        if (quoteRes.errorType === 'invalid_symbol') status = 'invalid_symbol';
        else if (overviewRes?.errorType === 'rate_limited' || seriesRes?.errorType === 'rate_limited') status = 'rate_limited';
        else if (quoteRes.errorType === 'timeout' || quoteRes.errorType === 'network_error' || quoteRes.errorType === 'invalid_json' || quoteRes.errorType === 'http_error') status = 'error';
        else status = 'unavailable';
    }

    return {
        provider: 'alpha_vantage',
        symbol,
        companyName,
        currency,
        exchange,
        industry,
        status,
        retrievalTimestamp,
        marketTimestamp,
        metrics,
        ...(timeSeries ? { timeSeries } : {}),
        limitations,
        provenanceRecords,
    };
}
