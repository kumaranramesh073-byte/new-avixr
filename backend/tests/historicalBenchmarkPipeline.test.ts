import test from 'node:test';
import assert from 'node:assert/strict';
import { HistoricalBenchmarkPipeline } from '../src/services/historicalBenchmarkPipeline.js';

const MOCK_SEC_FACTS = {
    facts: {
        'us-gaap': {
            RevenueFromContractWithCustomerExcludingAssessedTax: {
                units: {
                    USD: [
                        { end: '2024-03-31', val: 90_753_000_000, accn: '0000320193-24-000069', form: '10-Q', filed: '2024-05-03' },
                        { end: '2024-06-29', val: 85_777_000_000, accn: '0000320193-24-000081', form: '10-Q', filed: '2024-08-02' },
                        { end: '2024-09-28', val: 94_930_000_000, accn: '0000320193-24-000123', form: '10-K', filed: '2024-11-01' },
                        { end: '2024-12-28', val: 124_300_000_000, accn: '0000320193-25-000008', form: '10-Q', filed: '2025-01-31' },
                    ],
                },
            },
        },
    },
};

test('SEC EDGAR ingestion normalizes, deduplicates, and stores immutable snapshots', async () => {
    const pipeline = new HistoricalBenchmarkPipeline({
        fetchFn: async () => new Response(JSON.stringify(MOCK_SEC_FACTS), { status: 200 }),
    });

    const first = await pipeline.ingestSecEdgarCompanyFacts({ cik: '320193', entityName: 'Apple Inc.', ticker: 'AAPL' });
    assert.equal(first.status, 'retrieved');
    assert.equal(first.ingestedCount, 4);
    assert.equal(first.deduplicatedCount, 0);

    // Second ingestion deduplicates all 4
    const second = await pipeline.ingestSecEdgarCompanyFacts({ cik: '0000320193', entityName: 'Apple Inc.', ticker: 'AAPL' });
    assert.equal(second.ingestedCount, 0);
    assert.equal(second.deduplicatedCount, 4);
    assert.equal(pipeline.listSnapshots('320193').length, 4);
});

test('Retries transient 503 and fails cleanly without fake data on persistent error', async () => {
    let calls = 0;
    const pipeline = new HistoricalBenchmarkPipeline({
        maxRetries: 1,
        sleepFn: async () => {},
        fetchFn: async () => {
            calls += 1;
            return new Response('unavailable', { status: 503 });
        },
    });

    const res = await pipeline.ingestSecEdgarCompanyFacts({ cik: '320193', entityName: 'Apple Inc.', ticker: 'AAPL' });
    assert.equal(calls, 2);
    assert.equal(res.status, 'failed');
    assert.equal(res.ingestedCount, 0);
    assert.equal(pipeline.listSnapshots('320193').length, 0);
});

test('Evaluates point-in-time forecasts against ingested SEC EDGAR snapshots and generates coverage report', async () => {
    const pipeline = new HistoricalBenchmarkPipeline({
        fetchFn: async () => new Response(JSON.stringify(MOCK_SEC_FACTS), { status: 200 }),
    });
    await pipeline.ingestSecEdgarCompanyFacts({ cik: '320193', entityName: 'Apple Inc.', ticker: 'AAPL' });

    const evalResult = pipeline.evaluateEntityForecasts('320193', [
        { periodEnd: '2024-06-29', forecastTimestamp: '2024-05-15T00:00:00Z', forecastValue: 85_000_000_000, lowerBound: 82_000_000_000, upperBound: 88_000_000_000 },
        { periodEnd: '2024-09-28', forecastTimestamp: '2024-08-15T00:00:00Z', forecastValue: 94_000_000_000, lowerBound: 91_000_000_000, upperBound: 97_000_000_000 },
        { periodEnd: '2024-12-28', forecastTimestamp: '2024-11-15T00:00:00Z', forecastValue: 120_000_000_000, lowerBound: 118_000_000_000, upperBound: 126_000_000_000 },
    ], 3);

    assert.equal(evalResult.status, 'VERIFIED');
    assert.equal(evalResult.sampleSize, 3);
    assert.equal(evalResult.intervalCoveragePct, 100);
    assert.ok(evalResult.errorMetrics.mae !== null && evalResult.errorMetrics.mae > 0);

    const coverage = pipeline.generateCoverageReport([
        { cik: '320193', entityName: 'Apple Inc.', ticker: 'AAPL', sourceStatus: 'retrieved' },
    ]);
    assert.equal(coverage.totalObservations, 4);
    assert.equal(coverage.oldVsNewComparisonStatus, 'NOT_VERIFIED');
});
