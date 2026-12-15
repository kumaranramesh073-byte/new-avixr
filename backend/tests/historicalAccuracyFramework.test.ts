import test from 'node:test';
import assert from 'node:assert/strict';
import {
    validatePointInTimeRecords,
    evaluatePointInTimeAccuracy,
    compareHistoricalAccuracy,
    type PointInTimeRecord,
} from '../src/utils/historicalAccuracyFramework.js';

const validProvenance = {
    sourceUrl: 'https://data.sec.gov/api/xbrl/companyfacts/CIK0000320193.json',
    providerName: 'SEC EDGAR',
    retrievalStatus: 'retrieved' as const,
    verificationOrigin: 'primary_source' as const,
    freshnessStatus: 'fresh' as const,
};

function makeRealRecord(overrides: Partial<PointInTimeRecord> = {}): PointInTimeRecord {
    return {
        observationId: 'obs-1',
        forecastId: 'fcst-1',
        metricKey: 'quarterly_revenue_usd_b',
        forecastValue: 94.0,
        actualValue: 94.9,
        previousActualValue: 85.8,
        lowerBound: 90.0,
        upperBound: 98.0,
        unit: 'USD_B',
        scope: 'Apple Inc.',
        timePeriod: '2024-Q4',
        featureTimestamp: '2024-08-01T00:00:00Z',
        forecastTimestamp: '2024-08-02T00:00:00Z',
        observationTimestamp: '2024-11-01T00:00:00Z',
        entityType: 'real_public',
        dataQuality: 'official_reported',
        provenance: validProvenance,
        ...overrides,
    };
}

test('Rejects look-ahead bias when featureTimestamp > forecastTimestamp or forecastTimestamp >= observationTimestamp', () => {
    const futureFeature = makeRealRecord({
        observationId: 'leak-1',
        featureTimestamp: '2024-09-01T00:00:00Z',
        forecastTimestamp: '2024-08-02T00:00:00Z',
    });
    const postOutcomeForecast = makeRealRecord({
        observationId: 'leak-2',
        forecastTimestamp: '2024-11-02T00:00:00Z',
        observationTimestamp: '2024-11-01T00:00:00Z',
    });
    const res = validatePointInTimeRecords([futureFeature, postOutcomeForecast]);
    assert.equal(res.validRecords.length, 0);
    assert.equal(res.rejectedRecords.length, 2);
    assert.equal(res.rejectedRecords[0].reason, 'LOOKAHEAD_BIAS_DETECTED');
    assert.equal(res.rejectedRecords[1].reason, 'LOOKAHEAD_BIAS_DETECTED');
});

test('Rejects synthetic entities without ground truth', () => {
    const synthetic = makeRealRecord({
        observationId: 'syn-1',
        entityType: 'synthetic',
        scope: 'Benchmark E-Commerce India',
    });
    const res = validatePointInTimeRecords([synthetic]);
    assert.equal(res.validRecords.length, 0);
    assert.equal(res.rejectedRecords[0].reason, 'SYNTHETIC_NO_GROUND_TRUTH');
});

test('Computes MAE, RMSE, directional accuracy, and interval coverage on valid point-in-time records', () => {
    const records: PointInTimeRecord[] = [
        makeRealRecord({ observationId: 'q1', forecastValue: 90, actualValue: 92, previousActualValue: 85, lowerBound: 88, upperBound: 95 }),
        makeRealRecord({ observationId: 'q2', forecastValue: 95, actualValue: 94, previousActualValue: 92, lowerBound: 91, upperBound: 97 }),
        makeRealRecord({ observationId: 'q3', forecastValue: 98, actualValue: 100, previousActualValue: 94, lowerBound: 96, upperBound: 102 }),
    ];
    const report = evaluatePointInTimeAccuracy(records, 3);
    assert.equal(report.status, 'VERIFIED');
    assert.equal(report.sampleSize, 3);
    assert.equal(report.directionalAccuracyPct, 100);
    assert.equal(report.intervalCoveragePct, 100);
    assert.ok(report.errorMetrics.mae !== null && report.errorMetrics.mae > 0);
    assert.ok(report.errorMetrics.rmse !== null && report.errorMetrics.rmse > 0);
});

test('Old vs New comparison returns NOT_VERIFIED when historical predictions are unavailable', () => {
    const newOnly = [
        makeRealRecord({ observationId: 'q1' }),
        makeRealRecord({ observationId: 'q2' }),
        makeRealRecord({ observationId: 'q3' }),
    ];
    const cmp = compareHistoricalAccuracy([], newOnly, 3);
    assert.equal(cmp.status, 'NOT_VERIFIED');
    assert.equal(cmp.maeImprovement, null);
    assert.match(cmp.reason, /Original AVIXR/);
});
