/* ═══════════════════════════════════════════════════════════════════════════
   Q-SIMUTRON — Original Stage 6: Unified Real Financial Data Service
   Coordinates Finnhub and Alpha Vantage connectors, preserves provenance,
   and formats factual market context for simulation agents.
   Never fabricates prices, ratios, currencies, or timestamps.
   ═══════════════════════════════════════════════════════════════════════════ */

import { config } from '../../config.js';
import {
    fetchAlphaVantageSnapshot,
    type AlphaVantageFetchOptions,
} from './alphaVantageClient.js';
import { fetchFinnhubSnapshot, type FinnhubFetchOptions } from './finnhubClient.js';
import type {
    FetchLike,
    FinancialCompanySnapshot,
    FinancialProviderName,
} from './types.js';

export * from './types.js';
export { fetchFinnhubSnapshot, type FinnhubFetchOptions } from './finnhubClient.js';
export { fetchAlphaVantageSnapshot, type AlphaVantageFetchOptions } from './alphaVantageClient.js';

export interface FinancialSnapshotRequest {
    symbol: unknown;
    provider?: FinancialProviderName | 'auto';
    includeTimeSeries?: boolean;
    finnhubOptions?: FinnhubFetchOptions;
    alphaVantageOptions?: AlphaVantageFetchOptions;
    fetchImpl?: FetchLike;
    nowIso?: string;
}

/**
 * Fetches genuine financial data from Finnhub and/or Alpha Vantage.
 * In `'auto'` mode, prefers Finnhub when FINNHUB_API_KEY is configured,
 * falling back to Alpha Vantage only if Finnhub is unconfigured/unavailable.
 */
export async function fetchFinancialSnapshot(
    req: FinancialSnapshotRequest
): Promise<FinancialCompanySnapshot> {
    const provider = req.provider ?? 'auto';
    const finnhubOpts: FinnhubFetchOptions = {
        ...req.finnhubOptions,
        fetchImpl: req.finnhubOptions?.fetchImpl ?? req.fetchImpl,
        nowIso: req.finnhubOptions?.nowIso ?? req.nowIso,
    };
    const avOpts: AlphaVantageFetchOptions = {
        ...req.alphaVantageOptions,
        includeTimeSeries: req.includeTimeSeries ?? req.alphaVantageOptions?.includeTimeSeries,
        fetchImpl: req.alphaVantageOptions?.fetchImpl ?? req.fetchImpl,
        nowIso: req.alphaVantageOptions?.nowIso ?? req.nowIso,
    };

    if (provider === 'finnhub') {
        return fetchFinnhubSnapshot(req.symbol, finnhubOpts);
    }
    if (provider === 'alpha_vantage') {
        return fetchAlphaVantageSnapshot(req.symbol, avOpts);
    }

    const hasFinnhub = Boolean(
        (finnhubOpts.apiKey ?? process.env.FINNHUB_API_KEY ?? config.finnhubApiKey).trim()
    );
    const hasAlphaVantage = Boolean(
        (avOpts.apiKey ?? process.env.ALPHA_VANTAGE_API_KEY ?? config.alphaVantageApiKey).trim()
    );

    if (hasFinnhub) {
        const primary = await fetchFinnhubSnapshot(req.symbol, finnhubOpts);
        if (primary.status === 'retrieved' || !hasAlphaVantage) {
            return primary;
        }
        const fallback = await fetchAlphaVantageSnapshot(req.symbol, avOpts);
        return {
            ...fallback,
            limitations: [...primary.limitations, ...fallback.limitations],
        };
    }

    if (hasAlphaVantage) {
        return fetchAlphaVantageSnapshot(req.symbol, avOpts);
    }

    return fetchFinnhubSnapshot(req.symbol, finnhubOpts);
}

/**
 * Formats a FinancialCompanySnapshot into a grounded prompt context string
 * for simulation agents, transparently reporting missing/unavailable data.
 */
export function formatFinancialContext(snapshot: FinancialCompanySnapshot): string {
    if (snapshot.status !== 'retrieved' || snapshot.metrics.length === 0) {
        const reason = snapshot.limitations.join(' ') || `Status: ${snapshot.status}`;
        return `[Financial Market Data: UNAVAILABLE for '${snapshot.symbol || 'unknown'}' via ${snapshot.provider}] ${reason}`;
    }

    const lines = snapshot.metrics.map(
        (m) =>
            `- ${m.metricKey}: ${m.value} ${m.unit}` +
            (m.currency ? ` (${m.currency})` : '') +
            (m.marketTimestamp ? ` [as of ${m.marketTimestamp}]` : '')
    );

    return [
        `[Financial Market Data — Provider: ${snapshot.provider}, Symbol: ${snapshot.symbol}${snapshot.companyName ? ` (${snapshot.companyName})` : ''}]`,
        `Retrieved at: ${snapshot.retrievalTimestamp}${snapshot.marketTimestamp ? ` | Market timestamp: ${snapshot.marketTimestamp}` : ''}${snapshot.currency ? ` | Currency: ${snapshot.currency}` : ''}`,
        ...lines,
        ...(snapshot.limitations.length > 0 ? [`Limitations: ${snapshot.limitations.join('; ')}`] : []),
    ].join('\n');
}
