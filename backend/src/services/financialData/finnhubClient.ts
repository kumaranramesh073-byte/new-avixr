/* ═══════════════════════════════════════════════════════════════════════════
   Q-SIMUTRON — Original Stage 6: Finnhub Financial API Connector
   Official REST API v1 client:
     - /stock/profile2 (company profile & currency)
     - /quote (market quote & provider UNIX timestamp)
     - /stock/metric?metric=all (basic financial metrics, plan-dependent)
   Never embeds API tokens in provenance URLs or logs, and never fabricates data.
   ═══════════════════════════════════════════════════════════════════════════ */

import { config } from '../../config.js';
import { createProvenanceRecord, type EvidenceProvenanceRecord } from '../../utils/provenance.js';
import {
    normalizeTickerSymbol,
    parseFiniteMetricNumber,
    type FetchLike,
    type FinancialCompanySnapshot,
    type FinancialDataStatus,
    type FinancialMetricPoint,
} from './types.js';

const FINNHUB_BASE_URL = 'https://finnhub.io/api/v1';
const DEFAULT_TIMEOUT_MS = 8000;

export interface FinnhubFetchOptions {
    apiKey?: string;
    timeoutMs?: number;
    fetchImpl?: FetchLike;
    includeBasicMetrics?: boolean;
    nowIso?: string;
}

interface HttpJsonResult {
    ok: boolean;
    statusCode: number;
    data: Record<string, unknown> | null;
    errorType?: 'rate_limited' | 'unauthorized' | 'timeout' | 'invalid_json' | 'http_error' | 'network_error';
    errorMessage?: string;
}

async function fetchFinnhubJson(
    endpointPath: string,
    apiKey: string,
    timeoutMs: number,
    fetchImpl: FetchLike
): Promise<HttpJsonResult> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    const url = `${FINNHUB_BASE_URL}${endpointPath}`;
    try {
        const res = await fetchImpl(url, {
            method: 'GET',
            headers: {
                'X-Finnhub-Token': apiKey,
                Accept: 'application/json',
            },
            signal: controller.signal,
        });

        if (res.status === 429) {
            return { ok: false, statusCode: 429, data: null, errorType: 'rate_limited', errorMessage: 'Finnhub rate limit exceeded (HTTP 429).' };
        }
        if (res.status === 401 || res.status === 403) {
            return { ok: false, statusCode: res.status, data: null, errorType: 'unauthorized', errorMessage: `Finnhub authentication or plan restriction (HTTP ${res.status}).` };
        }
        if (!res.ok) {
            return { ok: false, statusCode: res.status, data: null, errorType: 'http_error', errorMessage: `Finnhub HTTP ${res.status}.` };
        }

        let parsed: unknown;
        try {
            parsed = await res.json();
        } catch {
            return { ok: false, statusCode: res.status, data: null, errorType: 'invalid_json', errorMessage: 'Finnhub returned invalid JSON.' };
        }

        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
            return { ok: false, statusCode: res.status, data: null, errorType: 'invalid_json', errorMessage: 'Finnhub returned unexpected payload shape.' };
        }

        const record = parsed as Record<string, unknown>;
        if (typeof record.error === 'string' && record.error.trim()) {
            return { ok: false, statusCode: res.status, data: record, errorType: 'http_error', errorMessage: `Finnhub error: ${record.error.trim()}` };
        }

        return { ok: true, statusCode: res.status, data: record };
    } catch (err: any) {
        if (err?.name === 'AbortError') {
            return { ok: false, statusCode: 0, data: null, errorType: 'timeout', errorMessage: `Finnhub request timed out after ${timeoutMs}ms.` };
        }
        return { ok: false, statusCode: 0, data: null, errorType: 'network_error', errorMessage: err?.message || 'Finnhub network error.' };
    } finally {
        clearTimeout(timer);
    }
}

function buildFinnhubProvenance(
    safeUrl: string,
    title: string,
    retrievalTimestamp: string,
    dataTimestamp: string | null,
    retrieved: boolean
): EvidenceProvenanceRecord {
    return createProvenanceRecord({
        sourceUrl: safeUrl,
        providerName: 'finnhub',
        title,
        retrievalTimestamp,
        dataTimestamp,
        evidenceType: 'connector_record',
        retrievalStatus: retrieved ? 'retrieved' : 'failed',
        verificationOrigin: 'provider_metadata',
    });
}

export async function fetchFinnhubSnapshot(
    rawSymbol: unknown,
    options: FinnhubFetchOptions = {}
): Promise<FinancialCompanySnapshot> {
    const retrievalTimestamp = options.nowIso ?? new Date().toISOString();
    const symbol = normalizeTickerSymbol(rawSymbol);
    const apiKey = (options.apiKey ?? process.env.FINNHUB_API_KEY ?? config.finnhubApiKey).trim();
    const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    const fetchImpl: FetchLike = options.fetchImpl ?? (fetch as unknown as FetchLike);

    if (!symbol) {
        return {
            provider: 'finnhub',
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
            provider: 'finnhub',
            symbol,
            companyName: null,
            currency: null,
            exchange: null,
            industry: null,
            status: 'unavailable',
            retrievalTimestamp,
            marketTimestamp: null,
            metrics: [],
            limitations: ['FINNHUB_API_KEY is not configured; live Finnhub data unavailable.'],
            provenanceRecords: [],
        };
    }

    const encoded = encodeURIComponent(symbol);
    const quotePath = `/quote?symbol=${encoded}`;
    const profilePath = `/stock/profile2?symbol=${encoded}`;
    const metricPath = `/stock/metric?symbol=${encoded}&metric=all`;

    const [quoteRes, profileRes, metricRes] = await Promise.all([
        fetchFinnhubJson(quotePath, apiKey, timeoutMs, fetchImpl),
        fetchFinnhubJson(profilePath, apiKey, timeoutMs, fetchImpl),
        options.includeBasicMetrics === false
            ? Promise.resolve<HttpJsonResult | null>(null)
            : fetchFinnhubJson(metricPath, apiKey, timeoutMs, fetchImpl),
    ]);

    const limitations: string[] = [];
    const provenanceRecords: EvidenceProvenanceRecord[] = [];
    const metrics: FinancialMetricPoint[] = [];

    // Check rate limiting or auth failure
    for (const r of [quoteRes, profileRes, metricRes]) {
        if (r && !r.ok && r.errorMessage) {
            limitations.push(r.errorMessage);
        }
    }

    if (
        quoteRes.errorType === 'rate_limited' ||
        profileRes.errorType === 'rate_limited'
    ) {
        return {
            provider: 'finnhub',
            symbol,
            companyName: null,
            currency: null,
            exchange: null,
            industry: null,
            status: 'rate_limited',
            retrievalTimestamp,
            marketTimestamp: null,
            metrics: [],
            limitations,
            provenanceRecords: [
                buildFinnhubProvenance(`${FINNHUB_BASE_URL}${quotePath}`, `Finnhub Quote (${symbol})`, retrievalTimestamp, null, false),
            ],
        };
    }

    const profileData = profileRes.ok ? profileRes.data : null;
    const companyName =
        typeof profileData?.name === 'string' && profileData.name.trim()
            ? profileData.name.trim()
            : null;
    const currency =
        typeof profileData?.currency === 'string' && profileData.currency.trim()
            ? profileData.currency.trim().toUpperCase()
            : null;
    const exchange =
        typeof profileData?.exchange === 'string' && profileData.exchange.trim()
            ? profileData.exchange.trim()
            : null;
    const industry =
        typeof profileData?.finnhubIndustry === 'string' && profileData.finnhubIndustry.trim()
            ? profileData.finnhubIndustry.trim()
            : null;

    if (profileRes.ok && companyName) {
        provenanceRecords.push(
            buildFinnhubProvenance(
                `${FINNHUB_BASE_URL}${profilePath}`,
                `Finnhub Company Profile (${symbol})`,
                retrievalTimestamp,
                null,
                true
            )
        );
    }

    let marketTimestamp: string | null = null;
    const quoteData = quoteRes.ok ? quoteRes.data : null;
    const currentPrice = parseFiniteMetricNumber(quoteData?.c);
    const prevClose = parseFiniteMetricNumber(quoteData?.pc);
    const pctChange = parseFiniteMetricNumber(quoteData?.dp);
    const unixSec = parseFiniteMetricNumber(quoteData?.t);

    // Finnhub returns { c: 0, d: null, dp: null, h: 0, l: 0, o: 0, pc: 0, t: 0 } for unknown symbols
    const isEmptyZeroQuote =
        quoteData !== null &&
        (currentPrice === null || currentPrice === 0) &&
        (unixSec === null || unixSec === 0);

    if (isEmptyZeroQuote) {
        limitations.push(`Finnhub returned no active quote for symbol '${symbol}'.`);
    } else if (quoteData && currentPrice !== null) {
        if (unixSec !== null && unixSec > 0) {
            marketTimestamp = new Date(unixSec * 1000).toISOString();
        } else {
            limitations.push('Finnhub quote timestamp missing or zero.');
        }

        const quoteProv = buildFinnhubProvenance(
            `${FINNHUB_BASE_URL}${quotePath}`,
            `Finnhub Quote (${symbol})`,
            retrievalTimestamp,
            marketTimestamp,
            true
        );
        provenanceRecords.push(quoteProv);

        const pushQuoteMetric = (metricKey: string, value: number | null, unit: string) => {
            if (value === null) return;
            metrics.push({
                symbol,
                companyName,
                metricKey,
                value,
                currency: unit === 'percent' ? null : currency,
                unit,
                marketTimestamp,
                retrievalTimestamp,
                provider: 'finnhub',
                status: 'retrieved',
                delayed: null,
                limitations: currency || unit === 'percent' ? [] : ['Currency unavailable from Finnhub profile.'],
                provenance: quoteProv,
            });
        };

        pushQuoteMetric('current_price', currentPrice, currency ?? 'currency_unknown');
        pushQuoteMetric('previous_close', prevClose, currency ?? 'currency_unknown');
        pushQuoteMetric('price_change_percent', pctChange, 'percent');
    }

    if (metricRes?.ok && metricRes.data && typeof metricRes.data.metric === 'object' && metricRes.data.metric !== null) {
        const m = metricRes.data.metric as Record<string, unknown>;
        const metricProv = buildFinnhubProvenance(
            `${FINNHUB_BASE_URL}${metricPath}`,
            `Finnhub Basic Financials (${symbol})`,
            retrievalTimestamp,
            null,
            true
        );
        provenanceRecords.push(metricProv);

        const candidateMetrics: Array<[string, unknown, string]> = [
            ['pe_ttm', m.peBasicExclExtraTTM, 'ratio'],
            ['52_week_high', m['52WeekHigh'], currency ?? 'currency_unknown'],
            ['52_week_low', m['52WeekLow'], currency ?? 'currency_unknown'],
            ['beta', m.beta, 'ratio'],
        ];

        for (const [key, rawVal, unit] of candidateMetrics) {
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
                    provider: 'finnhub',
                    status: 'retrieved',
                    delayed: null,
                    limitations: [],
                    provenance: metricProv,
                });
            }
        }
    }

    let status: FinancialDataStatus = 'retrieved';
    if (metrics.length === 0) {
        if (isEmptyZeroQuote && !companyName) {
            status = 'invalid_symbol';
        } else if (!quoteRes.ok && (quoteRes.errorType === 'timeout' || quoteRes.errorType === 'network_error' || quoteRes.errorType === 'invalid_json' || quoteRes.errorType === 'http_error')) {
            status = 'error';
        } else {
            status = 'unavailable';
        }
    }

    return {
        provider: 'finnhub',
        symbol,
        companyName,
        currency,
        exchange,
        industry,
        status,
        retrievalTimestamp,
        marketTimestamp,
        metrics,
        limitations,
        provenanceRecords,
    };
}
