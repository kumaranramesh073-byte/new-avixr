import test from 'node:test';
import assert from 'node:assert/strict';
import { PredictionCaptureService, type CapturePredictionInput } from '../src/services/predictionCaptureService.js';
import type { HistoricalSnapshotRecord } from '../src/services/historicalBenchmarkPipeline.js';

function makePred(overrides: Partial<CapturePredictionInput> = {}): CapturePredictionInput {
    return {
        predictionId: 'pred-1',
        organizationId: 'org-A',
        userId: 'user-1',
        entityId: '0000320193',
        entityName: 'Apple Inc.',
        entityType: 'real_public',
        metricKey: 'revenue_usd',
        unit: 'USD',
        predictedValue: 94_000_000_000,
        previousActualValue: 85_777_000_000,
        lowerBound: 90_000_000_000,
        upperBound: 98_000_000_000,
        confidenceScore: 82,
        modelName: 'Q-Simutron-OCT',
        modelVersion: '2.0.0',
        featureTimestamp: '2024-08-02T00:00:00Z',
        forecastTimestamp: '2024-08-05T00:00:00Z',
        expectedObservationDate: '2024-09-28',
        inputSnapshotRef: 'snap-aapl-2024q3',
        sourceRefs: ['https://data.sec.gov/api/xbrl/companyfacts/CIK0000320193.json'],
        ...overrides,
    };
}

function makeSecSnapshot(overrides: Partial<HistoricalSnapshotRecord> = {}): HistoricalSnapshotRecord {
    return {
        snapshotId: '0000320193:revenue_usd:2024-09-28:0000320193-24-000123',
        cik: '0000320193',
        entityName: 'Apple Inc.',
        ticker: 'AAPL',
        metricKey: 'revenue_usd',
        value: 94_930_000_000,
        unit: 'USD',
        periodEnd: '2024-09-28',
        filedDate: '2024-11-01',
        form: '10-K',
        accessionNumber: '0000320193-24-000123',
        retrievedAt: '2026-12-15T00:00:00Z',
        sourceUrl: 'https://data.sec.gov/api/xbrl/companyfacts/CIK0000320193.json',
        dataQuality: 'official_reported',
        ...overrides,
    };
}

test('Enforces prediction snapshot immutability and rejects look-ahead bias', () => {
    const svc = new PredictionCaptureService();
    svc.capturePrediction(makePred({ predictionId: 'pred-imm' }));
    assert.throws(() => svc.capturePrediction(makePred({ predictionId: 'pred-imm' })), /IMMUTABLE_PREDICTION_RECORD/);

    assert.throws(
        () => svc.capturePrediction(makePred({ predictionId: 'pred-leak', forecastTimestamp: '2024-10-01T00:00:00Z' })),
        /LOOKAHEAD_BIAS_DETECTED/,
    );
});

test('Matches SEC EDGAR outcomes, preserves initial filing, and records revisions separately', () => {
    const svc = new PredictionCaptureService();
    svc.capturePrediction(makePred({ predictionId: 'p1' }));

    const r1 = svc.matchOutcomesFromSnapshots('org-A', [makeSecSnapshot()]);
    assert.equal(r1.matched, 1);
    assert.equal(r1.revised, 0);

    // Revised 10-K/A filing
    const r2 = svc.matchOutcomesFromSnapshots('org-A', [
        makeSecSnapshot({ accessionNumber: '0000320193-24-000999', value: 95_100_000_000, form: '10-K/A' }),
    ]);
    assert.equal(r2.matched, 0);
    assert.equal(r2.revised, 1);

    const stored = svc.getPredictionForOrg('p1', 'org-A')!;
    assert.equal(stored.initialOutcome?.value, 94_930_000_000);
    assert.equal(stored.revisions.length, 1);
    assert.equal(stored.revisions[0].value, 95_100_000_000);
});

test('Enforces multi-tenant isolation and handles insufficient sample size honestly', () => {
    const svc = new PredictionCaptureService();
    svc.capturePrediction(makePred({ predictionId: 'orgA-1', organizationId: 'org-A' }));
    assert.equal(svc.getPredictionForOrg('orgA-1', 'org-B'), null);
    assert.equal(svc.listPredictionsForOrg('org-B').length, 0);

    svc.matchOutcomesFromSnapshots('org-A', [makeSecSnapshot()]);
    const evalRes = svc.evaluateOrganizationAccuracy('org-A', 3);
    assert.equal(evalRes.capturedCount, 1);
    assert.equal(evalRes.evaluatedCount, 1);
    assert.equal(evalRes.overall.status, 'INSUFFICIENT_GROUND_TRUTH');
});

test('Evaluates forward accuracy across 3 matched predictions by model version', () => {
    const svc = new PredictionCaptureService();
    svc.capturePrediction(makePred({ predictionId: 'q1', expectedObservationDate: '2024-06-29', featureTimestamp: '2024-05-03T00:00:00Z', forecastTimestamp: '2024-05-10T00:00:00Z', predictedValue: 85_000_000_000, lowerBound: 82_000_000_000, upperBound: 88_000_000_000 }));
    svc.capturePrediction(makePred({ predictionId: 'q2', expectedObservationDate: '2024-09-28', featureTimestamp: '2024-08-02T00:00:00Z', forecastTimestamp: '2024-08-10T00:00:00Z', predictedValue: 94_000_000_000, lowerBound: 91_000_000_000, upperBound: 97_000_000_000 }));
    svc.capturePrediction(makePred({ predictionId: 'q3', expectedObservationDate: '2024-12-28', featureTimestamp: '2024-11-01T00:00:00Z', forecastTimestamp: '2024-11-10T00:00:00Z', predictedValue: 120_000_000_000, lowerBound: 118_000_000_000, upperBound: 126_000_000_000 }));

    svc.matchOutcomesFromSnapshots('org-A', [
        makeSecSnapshot({ periodEnd: '2024-06-29', filedDate: '2024-08-02', value: 85_777_000_000, accessionNumber: 'a1' }),
        makeSecSnapshot({ periodEnd: '2024-09-28', filedDate: '2024-11-01', value: 94_930_000_000, accessionNumber: 'a2' }),
        makeSecSnapshot({ periodEnd: '2024-12-28', filedDate: '2025-01-31', value: 124_300_000_000, accessionNumber: 'a3' }),
    ]);

    const evalRes = svc.evaluateOrganizationAccuracy('org-A', 3);
    assert.equal(evalRes.overall.status, 'VERIFIED');
    assert.equal(evalRes.overall.sampleSize, 3);
    assert.equal(evalRes.overall.intervalCoveragePct, 100);
    assert.equal(evalRes.byModelVersion['Q-Simutron-OCT@2.0.0'].status, 'VERIFIED');
});
