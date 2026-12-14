/* ═══════════════════════════════════════════════════════════════════════════
   Q-SIMUTRON — Original Stage 6: Shared Financial Data Contract
   Normalizes genuine financial market data from Finnhub and Alpha Vantage
   without fabricating missing prices, ratios, currencies, or timestamps.
   ═══════════════════════════════════════════════════════════════════════════ */

import type { EvidenceProvenanceRecord } from '../../utils/provenance.js';

export type FinancialProviderName = 'finnhub' | 'alpha_vantage';

export type FinancialDataStatus =
    | 'retrieved'
    | 'unavailable'
    | 'rate_limited'
    | 'invalid_symbol'
    | 'error';

export interface FinancialMetricPoint {
    symbol: string;
    companyName: string | null;
    metricKey: string;
    value: number | null;
    currency: string | null;
    unit: string;
    marketTimestamp: string | null;
    retrievalTimestamp: string;
    provider: FinancialProviderName;
    status: FinancialDataStatus;
    delayed: boolean | null;
    limitations: string[];
    provenance: EvidenceProvenanceRecord;
}

export interface FinancialTimeSeriesPoint {
    date: string;
    open: number | null;
    high: number | null;
    low: number | null;
    close: number;
    volume: number | null;
    currency: string | null;
}

export interface FinancialCompanySnapshot {
    provider: FinancialProviderName;
    symbol: string;
    companyName: string | null;
    currency: string | null;
    exchange: string | null;
    industry: string | null;
    status: FinancialDataStatus;
    retrievalTimestamp: string;
    marketTimestamp: string | null;
    metrics: FinancialMetricPoint[];
    timeSeries?: FinancialTimeSeriesPoint[];
    limitations: string[];
    provenanceRecords: EvidenceProvenanceRecord[];
}

export type FetchLike = (
    input: string | URL,
    init?: RequestInit
) => Promise<Response>;

const SYMBOL_REGEX = /^[A-Z0-9.\-^]{1,15}$/;

export function normalizeTickerSymbol(raw: unknown): string | null {
    if (typeof raw !== 'string') return null;
    const cleaned = raw.trim().toUpperCase();
    if (!SYMBOL_REGEX.test(cleaned)) return null;
    return cleaned;
}

export function parseFiniteMetricNumber(raw: unknown): number | null {
    if (typeof raw === 'number') {
        return Number.isFinite(raw) ? raw : null;
    }
    if (typeof raw === 'string') {
        const t = raw.trim();
        if (!t || t === 'None' || t === 'N/A' || t === '-') return null;
        const parsed = Number(t);
        return Number.isFinite(parsed) ? parsed : null;
    }
    return null;
}

export function redactSensitiveUrl(url: string): string {
    return url
        .replace(/([?&](?:apikey|api_key|token|key|secret)=)[^&]+/gi, '$1[REDACTED]');
}
