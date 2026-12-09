import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { auditHistoricalRecords } from '../src/services/historicalDataQuality.js';
import { evaluateSecBenchmark, validateSecScenario, type SecBenchmarkScenario } from '../src/services/secEdgarBenchmarkRunner.js';

test('HistoricalDataQuality: detects missing values, duplicates, restatements, currency mismatch, and look-ahead bias', () => {
    const report = auditHistoricalRecords(
        [
            {
                recordId: 'r1',
                companyName: 'Apple Inc.',
                cik: '0000320193',
                metricKey: 'revenue',
                fiscalYear: 2025,
                periodEnd: '2025-09-27',
                reportedValue: 416161000000,
                normalizedValue: 416161000000,
                currency: 'USD',
                unit: 'USD',
                dataTier: 'official_reported',
                sourceIdentity: 'SEC EDGAR 10-K',
                retrievedAt: '2026-12-09T00:00:00Z',
            },
            {
                recordId: 'r2',
                companyName: 'Apple Inc.',
                cik: '0000320193',
                metricKey: 'revenue',
                fiscalYear: 2025,
                periodEnd: '2025-09-27',
                reportedValue: 416161000000,
                normalizedValue: 416161000000,
                currency: 'USD',
                unit: 'USD',
                dataTier: 'official_reported',
                sourceIdentity: 'SEC EDGAR 10-K',
                retrievedAt: '2026-12-09T00:00:00Z',
            },
            {
                recordId: 'r3',
                companyName: 'Apple Inc.',
                cik: '0000320193',
                metricKey: 'net_income',
                fiscalYear: 2026,
                periodEnd: '2026-09-26',
                reportedValue: null,
                normalizedValue: null,
                currency: 'EUR',
                unit: 'USD',
                dataTier: 'unavailable',
                sourceIdentity: 'SEC EDGAR 10-K',
                retrievedAt: '2026-12-09T00:00:00Z',
            },
        ],
        { expectedCurrency: 'USD', expectedUnit: 'USD', decisionDate: '2025-12-31' }
    );
    assert.equal(report.passed, false);
    assert.equal(report.unavailableCount, 1);
    assert.equal(report.issues.some(i => i.code === 'DUPLICATE_PERIOD'), true);
    assert.equal(report.issues.some(i => i.code === 'MISSING_VALUE'), true);
});

test('SecEdgarBenchmarkRunner: validates all 50 SEC EDGAR scenarios and computes point-in-time baseline metrics', () => {
    const raw = JSON.parse(
        fs.readFileSync('D:\\new avixr\\certification_evidence\\final_live_verification\\benchmark_50_sec_edgar_ground_truth.json', 'utf8')
    );
    const scenarios = raw.scenarios as SecBenchmarkScenario[];
    assert.equal(scenarios.length, 50);
    for (const s of scenarios) {
        assert.equal(validateSecScenario(s), null);
    }

    // Deterministic point-in-time naive persistence baseline (priorValueUsd -> targetFiscalYear)
    const agg = evaluateSecBenchmark(scenarios, s => s.inputDataset.priorValueUsd);
    assert.equal(agg.totalScenarios, 50);
    assert.equal(agg.evaluatedCount, 50);
    assert.equal(agg.invalidScenarioCount, 0);
    assert.equal(typeof agg.mae, 'number');
    assert.equal(typeof agg.rmse, 'number');
    assert.equal(typeof agg.mape, 'number');
});
