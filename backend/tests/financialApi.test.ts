import test from 'node:test';
import assert from 'node:assert/strict';

import {
    fetchAlphaVantageSnapshot,
    fetchFinancialSnapshot,
    fetchFinnhubSnapshot,
    formatFinancialContext,
    normalizeTickerSymbol,
    parseFiniteMetricNumber,
    redactSensitiveUrl,
    type FetchLike,
} from '../src/services/financialData/index.js';
import { verifyMorningSimulation } from '../src/services/criticVerifier.js';

const NOW_ISO = '2026-12-02T12:00:00.000Z';

function jsonResponse(body: unknown, status = 200): Response {
    return new Response(JSON.stringify(body), {
        status,
        headers: { 'Content-Type': 'application/json' },
    });
}

test('Finnhub: fetches valid profile, quote, and basic metrics with preserved currency, timestamp, and header-only token', async () => {
    const seenHeaders: Array<Record<string, string>> = [];
    const seenUrls: string[] = [];

    const mockFetch: FetchLike = async (input, init) => {
        const url = String(input);
        seenUrls.push(url);
        seenHeaders.push((init?.headers as Record<string, string>) ?? {});

        if (url.includes('/quote')) {
            return jsonResponse({ c: 225.5, pc: 220.0, dp: 2.5, t: 1733140800 });
        }
        if (url.includes('/stock/profile2')) {
            return jsonResponse({
                name: 'Apple Inc',
                currency: 'USD',
                exchange: 'NASDAQ',
                finnhubIndustry: 'Technology',
            });
        }
        if (url.includes('/stock/metric')) {
            return jsonResponse({
                metric: {
                    peBasicExclExtraTTM: 32.4,
                    '52WeekHigh': 237.23,
                    '52WeekLow': 164.08,
                    beta: 1.24,
                },
            });
        }
        return jsonResponse({}, 404);
    };

    const snap = await fetchFinnhubSnapshot(' aapl ', {
        apiKey: 'fh_secret_key_123',
        fetchImpl: mockFetch,
        nowIso: NOW_ISO,
    });

    assert.equal(snap.status, 'retrieved');
    assert.equal(snap.provider, 'finnhub');
    assert.equal(snap.symbol, 'AAPL');
    assert.equal(snap.companyName, 'Apple Inc');
    assert.equal(snap.currency, 'USD');
    assert.equal(snap.marketTimestamp, new Date(1733140800 * 1000).toISOString());
    assert.ok(snap.metrics.some((m) => m.metricKey === 'current_price' && m.value === 225.5 && m.currency === 'USD'));
    assert.ok(snap.metrics.some((m) => m.metricKey === 'pe_ttm' && m.value === 32.4));

    // Token sent via X-Finnhub-Token header, never in URL or provenance
    assert.ok(seenHeaders.every((h) => h['X-Finnhub-Token'] === 'fh_secret_key_123'));
    assert.ok(seenUrls.every((u) => !u.includes('fh_secret_key_123')));
    assert.ok(snap.provenanceRecords.every((p) => !JSON.stringify(p).includes('fh_secret_key_123')));
});

test('Finnhub: handles missing API key, invalid symbol, empty zero quote, rate limit, malformed JSON, and timeout', async () => {
    const prevKey = process.env.FINNHUB_API_KEY;
    delete process.env.FINNHUB_API_KEY;
    try {
        const noKey = await fetchFinnhubSnapshot('MSFT', { apiKey: '', nowIso: NOW_ISO });
        assert.equal(noKey.status, 'unavailable');
        assert.equal(noKey.metrics.length, 0);
        assert.ok(noKey.limitations[0].includes('FINNHUB_API_KEY'));
    } finally {
        if (prevKey !== undefined) process.env.FINNHUB_API_KEY = prevKey;
    }

    const badSym = await fetchFinnhubSnapshot('BAD SYMBOL!', { apiKey: 'k', nowIso: NOW_ISO });
    assert.equal(badSym.status, 'invalid_symbol');

    // Empty all-zero quote for unknown symbol is not treated as $0.00
    const zeroQuote = await fetchFinnhubSnapshot('ZZZZ', {
        apiKey: 'k',
        nowIso: NOW_ISO,
        fetchImpl: async (url) => {
            if (String(url).includes('/quote')) return jsonResponse({ c: 0, pc: 0, dp: null, t: 0 });
            return jsonResponse({});
        },
    });
    assert.equal(zeroQuote.status, 'invalid_symbol');
    assert.equal(zeroQuote.metrics.length, 0);

    // HTTP 429 rate limit
    const rateLimited = await fetchFinnhubSnapshot('AAPL', {
        apiKey: 'k',
        nowIso: NOW_ISO,
        fetchImpl: async () => jsonResponse({}, 429),
    });
    assert.equal(rateLimited.status, 'rate_limited');

    // Malformed JSON
    const badJson = await fetchFinnhubSnapshot('AAPL', {
        apiKey: 'k',
        nowIso: NOW_ISO,
        fetchImpl: async () => new Response('not-json{', { status: 200 }),
    });
    assert.equal(badJson.status, 'error');

    // Timeout (AbortError)
    const timedOut = await fetchFinnhubSnapshot('AAPL', {
        apiKey: 'k',
        timeoutMs: 50,
        nowIso: NOW_ISO,
        fetchImpl: async () => {
            const err = new Error('aborted');
            err.name = 'AbortError';
            throw err;
        },
    });
    assert.equal(timedOut.status, 'error');
    assert.ok(timedOut.limitations.some((l) => l.includes('timed out')));
});

test('Alpha Vantage: fetches quote, overview, and time series while stripping apikey from provenance', async () => {
    const mockFetch: FetchLike = async (input) => {
        const url = String(input);
        if (url.includes('function=GLOBAL_QUOTE')) {
            return jsonResponse({
                'Global Quote': {
                    '01. symbol': 'MSFT',
                    '05. price': '420.15',
                    '07. latest trading day': '2026-12-01',
                    '08. previous close': '415.00',
                    '10. change percent': '1.2410%',
                },
            });
        }
        if (url.includes('function=OVERVIEW')) {
            return jsonResponse({
                Name: 'Microsoft Corporation',
                Currency: 'USD',
                Exchange: 'NASDAQ',
                Industry: 'Technology',
                MarketCapitalization: '3100000000000',
                PERatio: '35.2',
                EPS: 'None',
                ProfitMargin: '0.36',
            });
        }
        if (url.includes('function=TIME_SERIES_DAILY')) {
            return jsonResponse({
                'Time Series (Daily)': {
                    '2026-12-01': { '1. open': '416.0', '2. high': '422.0', '3. low': '414.5', '4. close': '420.15', '5. volume': '18000000' },
                    '2026-11-30': { '1. open': '410.0', '2. high': '416.0', '3. low': '409.0', '4. close': '415.00', '5. volume': '15000000' },
                },
            });
        }
        return jsonResponse({}, 404);
    };

    const snap = await fetchAlphaVantageSnapshot('MSFT', {
        apiKey: 'av_secret_999',
        includeTimeSeries: true,
        fetchImpl: mockFetch,
        nowIso: NOW_ISO,
    });

    assert.equal(snap.status, 'retrieved');
    assert.equal(snap.provider, 'alpha_vantage');
    assert.equal(snap.companyName, 'Microsoft Corporation');
    assert.equal(snap.currency, 'USD');
    assert.equal(snap.marketTimestamp, '2026-12-01T00:00:00.000Z');
    assert.equal(snap.timeSeries?.length, 2);
    assert.equal(snap.timeSeries?.[0].date, '2026-12-01');
    // 'None' EPS must not become 0
    assert.ok(!snap.metrics.some((m) => m.metricKey === 'eps'));
    assert.ok(snap.metrics.every((m) => m.delayed === true));
    // API key stripped from provenance
    assert.ok(snap.provenanceRecords.every((p) => !JSON.stringify(p).includes('av_secret_999')));
    assert.ok(snap.provenanceRecords.every((p) => p.sourceUrl && !p.sourceUrl.includes('apikey=')));
});

test('Alpha Vantage: detects Note/Information throttling, Error Message invalid symbol, and missing key', async () => {
    const prevKey = process.env.ALPHA_VANTAGE_API_KEY;
    delete process.env.ALPHA_VANTAGE_API_KEY;
    try {
        const noKey = await fetchAlphaVantageSnapshot('MSFT', { apiKey: '', nowIso: NOW_ISO });
        assert.equal(noKey.status, 'unavailable');
    } finally {
        if (prevKey !== undefined) process.env.ALPHA_VANTAGE_API_KEY = prevKey;
    }

    const throttled = await fetchAlphaVantageSnapshot('MSFT', {
        apiKey: 'k',
        nowIso: NOW_ISO,
        fetchImpl: async () =>
            jsonResponse({
                Note: 'Thank you for using Alpha Vantage! Our standard API rate limit is 25 requests per day.',
            }),
    });
    assert.equal(throttled.status, 'rate_limited');
    assert.equal(throttled.metrics.length, 0);

    const errMsg = await fetchAlphaVantageSnapshot('BAD1', {
        apiKey: 'k',
        nowIso: NOW_ISO,
        fetchImpl: async () => jsonResponse({ 'Error Message': 'Invalid API call.' }),
    });
    assert.equal(errMsg.status, 'invalid_symbol');
});

test('Unified facade, helpers, context formatting, and Stage 5 verifier compatibility', async () => {
    assert.equal(normalizeTickerSymbol(' brk.b '), 'BRK.B');
    assert.equal(normalizeTickerSymbol('invalid sym!'), null);
    assert.equal(parseFiniteMetricNumber('N/A'), null);
    assert.equal(parseFiniteMetricNumber('42.5'), 42.5);
    assert.equal(
        redactSensitiveUrl('https://www.alphavantage.co/query?function=GLOBAL_QUOTE&symbol=IBM&apikey=MYSECRET'),
        'https://www.alphavantage.co/query?function=GLOBAL_QUOTE&symbol=IBM&apikey=[REDACTED]'
    );

    const snap = await fetchFinancialSnapshot({
        symbol: 'IBM',
        provider: 'finnhub',
        finnhubOptions: {
            apiKey: 'k',
            nowIso: NOW_ISO,
            fetchImpl: async (url) => {
                if (String(url).includes('/quote')) return jsonResponse({ c: 210, pc: 208, dp: 0.96, t: 1733140800 });
                if (String(url).includes('/stock/profile2')) return jsonResponse({ name: 'IBM', currency: 'USD' });
                return jsonResponse({});
            },
        },
    });

    const ctx = formatFinancialContext(snap);
    assert.ok(ctx.includes('Provider: finnhub'));
    assert.ok(ctx.includes('current_price: 210'));

    const unavailCtx = formatFinancialContext({
        ...snap,
        status: 'unavailable',
        metrics: [],
        limitations: ['Missing key'],
    });
    assert.ok(unavailCtx.includes('UNAVAILABLE'));

    // Compatible with Stage 5 Critic / Verifier
    const report = verifyMorningSimulation({
        bloomberg: { headline: 'IBM stable', threats: [], market_velocity: 40 },
        blackrock: { rpn: 100, risk_category: 'Low', ripple_effects: [], capital_recommendation: 'Hold' },
        vanguard: { stability_score: 80, actions: [], long_term_outlook: 'Stable' },
        composites: { competitor_threat: 22, volatility_index: 19, market_score: 79 },
        sources: snap.provenanceRecords
            .filter((p) => p.sourceUrl)
            .map((p) => ({
                url: p.sourceUrl!,
                title: p.title ?? undefined,
                accessible: p.retrievalStatus === 'retrieved',
                provenance: p,
            })),
    });
    assert.equal(report.available, true);
    assert.ok((report.provenanceSummary?.totalRecords ?? 0) >= 2);
});
