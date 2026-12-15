import test from 'node:test';
import assert from 'node:assert/strict';

import {
    DEFAULT_MIN_CALIBRATION_SAMPLES,
    MAX_BACKTEST_FIELD_LENGTH,
    MAX_BACKTEST_OBSERVATIONS,
    evaluateBacktestSuite,
    evaluateForecastObservationPair,
    type BacktestObservationInput,
} from '../src/utils/backtesting.js';
import { buildProvenanceFromCitations, createProvenanceRecord } from '../src/utils/provenance.js';
import { verifyMorningSimulation } from '../src/services/criticVerifier.js';

const NOW_MS = Date.parse('2026-12-02T12:00:00.000Z');

function makeValidProvenance(overrides: Record<string, unknown> = {}) {
    return createProvenanceRecord(
        {
            evidenceId: 'ev_obs_1',
            sourceUrl: 'https://sec.gov/filing/q1?token=secret123',
            providerName: 'sec_edgar',
            retrievalTimestamp: '2026-12-02T10:00:00.000Z',
            dataTimestamp: '2026-12-01T10:00:00.000Z',
            evidenceType: 'financial_filing',
            unit: 'USD_M',
            scope: 'global',
            timePeriod: '2026-Q1',
            retrievalStatus: 'retrieved',
            verificationOrigin: 'provider_metadata',
            ...overrides,
        },
        NOW_MS
    );
}

test('Stage 7: evaluates valid forecast vs actual observations with exact deterministic metrics', () => {
    const observations: BacktestObservationInput[] = [
        {
            observationId: 'obs-1',
            forecastId: 'sim-1',
            metricKey: 'revenue',
            forecastValue: 110,
            actualValue: 100,
            unit: 'USD_M',
            scope: 'global',
            timePeriod: '2026-Q1',
            forecastTimestamp: '2026-01-01T00:00:00.000Z',
            observationTimestamp: '2026-04-01T00:00:00.000Z',
            provenance: makeValidProvenance({ evidenceId: 'ev-1', timePeriod: '2026-Q1' }),
        },
        {
            observationId: 'obs-2',
            forecastId: 'sim-2',
            metricKey: 'revenue',
            forecastValue: 190,
            actualValue: 200,
            unit: 'USD_M',
            scope: 'global',
            timePeriod: '2026-Q2',
            forecastTimestamp: '2026-04-01T00:00:00.000Z',
            observationTimestamp: '2026-07-01T00:00:00.000Z',
            provenance: makeValidProvenance({ evidenceId: 'ev-2', timePeriod: '2026-Q2' }),
        },
        {
            observationId: 'obs-3',
            forecastId: 'sim-3',
            metricKey: 'revenue',
            forecastValue: 260,
            actualValue: 250,
            unit: 'USD_M',
            scope: 'global',
            timePeriod: '2026-Q3',
            forecastTimestamp: '2026-07-01T00:00:00.000Z',
            observationTimestamp: '2026-10-01T00:00:00.000Z',
            provenance: makeValidProvenance({ evidenceId: 'ev-3', timePeriod: '2026-Q3' }),
        },
    ];

    const report = evaluateBacktestSuite(observations, {
        evaluatedAt: '2026-12-02T12:00:00.000Z',
        referenceNowMs: NOW_MS,
    });

    assert.equal(report.available, true);
    assert.equal(report.calibrationStatus, 'CALIBRATED');
    assert.equal(report.evaluatedCount, 3);
    assert.equal(report.excludedCount, 0);
    assert.equal(report.metrics.sampleSize, 3);
    assert.equal(report.metrics.isConfidenceScore, false);
    assert.equal(report.metrics.unit, 'USD_M');
    // Absolute errors: 10, 10, 10 -> MAE = 10
    assert.equal(report.metrics.mae, 10);
    // Signed errors: +10, -10, +10 -> meanSignedError = 3.333333
    assert.equal(report.metrics.meanSignedError, 3.333333);
    // Squared errors: 100, 100, 100 -> MSE = 100, RMSE = 10
    assert.equal(report.metrics.mse, 100);
    assert.equal(report.metrics.rmse, 10);
    // Percentage errors: 10%, 5%, 4% -> MAPE = 6.3333%
    assert.equal(report.metrics.mape, 6.3333);
    assert.equal(report.metrics.zeroDenominatorCount, 0);
    // Provenance URL sanitized & outcomeVerified never auto-promoted
    assert.equal(report.evaluations[0].provenanceRef?.sourceUrl, 'https://sec.gov/filing/q1');
    assert.equal(report.evaluations[0].outcomeVerified, false);
});

test('Stage 7: missing actual outcomes are never fabricated and report MISSING_ACTUAL', () => {
    const pair = evaluateForecastObservationPair(
        {
            forecastId: 'sim-missing',
            metricKey: 'market_score',
            forecastValue: 72,
            actualValue: null,
            unit: 'score_0_100',
            scope: 'global',
            timePeriod: '2026-Q4',
            forecastTimestamp: '2026-10-01T00:00:00.000Z',
            provenance: makeValidProvenance({ unit: 'score_0_100', timePeriod: '2026-Q4' }),
        },
        0,
        { referenceNowMs: NOW_MS }
    );

    assert.equal(pair.status, 'MISSING_ACTUAL');
    assert.equal(pair.actualValue, null);
    assert.equal(pair.absoluteError, null);
    assert.equal(pair.percentageError, null);

    const suite = evaluateBacktestSuite([], { evaluatedAt: '2026-12-02T12:00:00.000Z' });
    assert.equal(suite.available, false);
    assert.equal(suite.calibrationStatus, 'UNAVAILABLE');
    assert.equal(suite.metrics.mae, null);
});

test('Stage 7: rejects NaN, Infinity, and missing required fields without coercing to zero', () => {
    const nanPair = evaluateForecastObservationPair({
        forecastId: 'sim-nan',
        metricKey: 'revenue',
        forecastValue: Number.NaN,
        actualValue: 100,
        unit: 'USD_M',
        scope: 'global',
        timePeriod: '2026-Q1',
        forecastTimestamp: '2026-01-01T00:00:00.000Z',
    });
    assert.equal(nanPair.status, 'INVALID_INPUT');
    assert.equal(nanPair.absoluteError, null);

    const infPair = evaluateForecastObservationPair({
        forecastId: 'sim-inf',
        metricKey: 'revenue',
        forecastValue: 100,
        actualValue: Number.POSITIVE_INFINITY,
        unit: 'USD_M',
        scope: 'global',
        timePeriod: '2026-Q1',
        forecastTimestamp: '2026-01-01T00:00:00.000Z',
    });
    assert.equal(infPair.status, 'INVALID_INPUT');

    const missingMeta = evaluateForecastObservationPair({
        forecastId: '',
        metricKey: 'revenue',
        forecastValue: 100,
        actualValue: 95,
        unit: 'USD_M',
        scope: 'global',
        timePeriod: '2026-Q1',
        forecastTimestamp: '2026-01-01T00:00:00.000Z',
    });
    assert.equal(missingMeta.status, 'INVALID_INPUT');
});

test('Stage 7: rejects unit, scope, and timePeriod mismatches at pair and suite level', () => {
    const unitMismatch = evaluateForecastObservationPair(
        {
            forecastId: 'sim-u',
            metricKey: 'revenue',
            forecastValue: 100,
            actualValue: 95,
            unit: 'USD_M',
            actualUnit: 'EUR_M',
            scope: 'global',
            timePeriod: '2026-Q1',
            forecastTimestamp: '2026-01-01T00:00:00.000Z',
            provenance: makeValidProvenance(),
        },
        0,
        { referenceNowMs: NOW_MS }
    );
    assert.equal(unitMismatch.status, 'METADATA_MISMATCH');
    assert.equal(unitMismatch.absoluteError, null);

    const provScopeMismatch = evaluateForecastObservationPair(
        {
            forecastId: 'sim-s',
            metricKey: 'revenue',
            forecastValue: 100,
            actualValue: 95,
            unit: 'USD_M',
            scope: 'global',
            timePeriod: '2026-Q1',
            forecastTimestamp: '2026-01-01T00:00:00.000Z',
            provenance: makeValidProvenance({ scope: 'north_america' }),
        },
        0,
        { referenceNowMs: NOW_MS }
    );
    assert.equal(provScopeMismatch.status, 'METADATA_MISMATCH');

    // Suite-level mixed scopes withhold aggregate metrics
    const mixedSuite = evaluateBacktestSuite(
        [
            {
                forecastId: 's1',
                metricKey: 'revenue',
                forecastValue: 100,
                actualValue: 90,
                unit: 'USD_M',
                scope: 'global',
                timePeriod: '2026-Q1',
                forecastTimestamp: '2026-01-01T00:00:00.000Z',
                observationTimestamp: '2026-04-01T00:00:00.000Z',
                provenance: makeValidProvenance({ scope: 'global' }),
            },
            {
                forecastId: 's2',
                metricKey: 'revenue',
                forecastValue: 50,
                actualValue: 55,
                unit: 'USD_M',
                scope: 'apac',
                timePeriod: '2026-Q1',
                forecastTimestamp: '2026-01-01T00:00:00.000Z',
                observationTimestamp: '2026-04-01T00:00:00.000Z',
                provenance: makeValidProvenance({ scope: 'apac' }),
            },
        ],
        { referenceNowMs: NOW_MS }
    );
    assert.equal(mixedSuite.available, false);
    assert.equal(mixedSuite.calibrationStatus, 'UNAVAILABLE');
    assert.equal(mixedSuite.metrics.mae, null);
});

test('Stage 7: handles zero-denominator percentage errors safely without Infinity or NaN', () => {
    const report = evaluateBacktestSuite(
        [
            {
                forecastId: 'z1',
                metricKey: 'net_new_arr',
                forecastValue: 10,
                actualValue: 0,
                unit: 'USD_M',
                scope: 'global',
                timePeriod: '2026-Q1',
                forecastTimestamp: '2026-01-01T00:00:00.000Z',
                observationTimestamp: '2026-04-01T00:00:00.000Z',
                provenance: makeValidProvenance(),
            },
            {
                forecastId: 'z2',
                metricKey: 'net_new_arr',
                forecastValue: 20,
                actualValue: 25,
                unit: 'USD_M',
                scope: 'global',
                timePeriod: '2026-Q2',
                forecastTimestamp: '2026-04-01T00:00:00.000Z',
                observationTimestamp: '2026-07-01T00:00:00.000Z',
                provenance: makeValidProvenance({ timePeriod: '2026-Q2' }),
            },
            {
                forecastId: 'z3',
                metricKey: 'net_new_arr',
                forecastValue: 30,
                actualValue: 25,
                unit: 'USD_M',
                scope: 'global',
                timePeriod: '2026-Q3',
                forecastTimestamp: '2026-07-01T00:00:00.000Z',
                observationTimestamp: '2026-10-01T00:00:00.000Z',
                provenance: makeValidProvenance({ timePeriod: '2026-Q3' }),
            },
        ],
        { referenceNowMs: NOW_MS }
    );

    assert.equal(report.evaluations[0].percentageError, null);
    assert.equal(report.metrics.zeroDenominatorCount, 1);
    assert.equal(report.metrics.mape, null);
    assert.equal(report.metrics.mae, 6.666667);
});

test('Stage 7: identifies insufficient sample sizes and never claims calibration from 1 observation', () => {
    const singleObs = evaluateBacktestSuite(
        [
            {
                forecastId: 'one',
                metricKey: 'market_score',
                forecastValue: 75,
                actualValue: 70,
                unit: 'score_0_100',
                scope: 'global',
                timePeriod: '2026-Q1',
                forecastTimestamp: '2026-01-01T00:00:00.000Z',
                observationTimestamp: '2026-04-01T00:00:00.000Z',
                provenance: makeValidProvenance({ unit: 'score_0_100' }),
            },
        ],
        { referenceNowMs: NOW_MS }
    );

    assert.equal(singleObs.available, true);
    assert.equal(singleObs.calibrationStatus, 'INSUFFICIENT_SAMPLE_SIZE');
    assert.equal(singleObs.minRequiredSamples, DEFAULT_MIN_CALIBRATION_SAMPLES);
    assert.throws(() => evaluateBacktestSuite([], { minCalibrationSamples: 1 }), RangeError);
});

test('Stage 7: enforces provenance presence/retrieval, timestamp ordering, and deterministic repeatability', () => {
    const missingProv = evaluateForecastObservationPair({
        forecastId: 'p1',
        metricKey: 'revenue',
        forecastValue: 100,
        actualValue: 95,
        unit: 'USD_M',
        scope: 'global',
        timePeriod: '2026-Q1',
        forecastTimestamp: '2026-01-01T00:00:00.000Z',
        observationTimestamp: '2026-04-01T00:00:00.000Z',
    });
    assert.equal(missingProv.status, 'MISSING_EVIDENCE');

    const failedProv = evaluateForecastObservationPair(
        {
            forecastId: 'p2',
            metricKey: 'revenue',
            forecastValue: 100,
            actualValue: 95,
            unit: 'USD_M',
            scope: 'global',
            timePeriod: '2026-Q1',
            forecastTimestamp: '2026-01-01T00:00:00.000Z',
            observationTimestamp: '2026-04-01T00:00:00.000Z',
            provenance: makeValidProvenance({ retrievalStatus: 'failed' }),
        },
        0,
        { referenceNowMs: NOW_MS }
    );
    assert.equal(failedProv.status, 'UNVERIFIABLE_EVIDENCE');

    // Out-of-sample timestamp warning
    const earlyObs = evaluateForecastObservationPair(
        {
            forecastId: 'p3',
            metricKey: 'revenue',
            forecastValue: 100,
            actualValue: 95,
            unit: 'USD_M',
            scope: 'global',
            timePeriod: '2026-Q1',
            forecastTimestamp: '2026-04-01T00:00:00.000Z',
            observationTimestamp: '2026-01-01T00:00:00.000Z',
            provenance: makeValidProvenance(),
        },
        0,
        { referenceNowMs: NOW_MS }
    );
    assert.equal(earlyObs.status, 'EVALUATED');
    assert.ok(earlyObs.limitations.some((l) => l.includes('precedes forecastTimestamp')));

    // Deterministic repeatability
    const obsList: BacktestObservationInput[] = [
        {
            forecastId: 'rep-1',
            metricKey: 'revenue',
            forecastValue: 120,
            actualValue: 100,
            unit: 'USD_M',
            scope: 'global',
            timePeriod: '2026-Q1',
            forecastTimestamp: '2026-01-01T00:00:00.000Z',
            observationTimestamp: '2026-04-01T00:00:00.000Z',
            provenance: makeValidProvenance(),
        },
    ];
    const runA = evaluateBacktestSuite(obsList, {
        evaluatedAt: '2026-12-02T12:00:00.000Z',
        referenceNowMs: NOW_MS,
    });
    const runB = evaluateBacktestSuite(obsList, {
        evaluatedAt: '2026-12-02T12:00:00.000Z',
        referenceNowMs: NOW_MS,
    });
    assert.deepEqual(runA, runB);
});

test('Stage 7: compatible with Stage 5 verifier and Stage 6 citation provenance', () => {
    const provenanceRecords = buildProvenanceFromCitations(
        [{ url: 'https://example.com/q1-actual?api_key=hidden', title: 'Q1 Report', publishedAt: '2026-04-02T00:00:00.000Z' }],
        'perplexity',
        '2026-12-02T10:00:00.000Z',
        NOW_MS
    );

    const verification = verifyMorningSimulation({
        bloomberg: { headline: 'Q1 Actuals', threats: [], market_velocity: 60 },
        blackrock: { rpn: 120, risk_category: 'Moderate', ripple_effects: [], capital_recommendation: 'Hold' },
        vanguard: { stability_score: 70, actions: [], long_term_outlook: 'Stable' },
        composites: {
            competitor_threat: 36,
            volatility_index: 26,
            market_score: 68,
        },
        sources: provenanceRecords.map((p) => ({
            url: p.sourceUrl!,
            title: p.title ?? undefined,
            accessible: true,
            provenance: p,
        })),
    });

    assert.equal(verification.available, true);
    assert.equal(verification.provenanceSummary?.totalRecords, 1);

    const backtest = evaluateBacktestSuite(
        [
            {
                forecastId: 'sim-compat',
                metricKey: 'market_score',
                forecastValue: 68,
                actualValue: 65,
                unit: 'score_0_100',
                scope: 'global',
                timePeriod: '2026-Q1',
                forecastTimestamp: '2026-01-01T00:00:00.000Z',
                observationTimestamp: '2026-04-02T00:00:00.000Z',
                provenance: provenanceRecords[0],
            },
        ],
        { evaluatedAt: '2026-12-02T12:00:00.000Z', referenceNowMs: NOW_MS }
    );

    assert.equal(backtest.available, true);
    assert.equal(backtest.evaluations[0].provenanceRef?.evidenceId, provenanceRecords[0].evidenceId);
    assert.equal(backtest.evaluations[0].provenanceRef?.sourceUrl, 'https://example.com/q1-actual');
});

test('Stage 7: enforces trust boundaries for caller-supplied observations and oversized inputs', () => {
    // 1. Oversized array rejected safely
    const oversized = new Array(MAX_BACKTEST_OBSERVATIONS + 1).fill(null);
    const oversizedReport = evaluateBacktestSuite(oversized, {
        evaluatedAt: '2026-12-02T12:00:00.000Z',
    });
    assert.equal(oversizedReport.available, false);
    assert.equal(oversizedReport.calibrationStatus, 'UNAVAILABLE');
    assert.ok(oversizedReport.limitations.some((l) => l.includes('exceeds maximum allowed limit')));

    // 2. Non-object / null elements do not crash
    const nullEntry = evaluateForecastObservationPair(null as unknown as BacktestObservationInput);
    assert.equal(nullEntry.status, 'INVALID_INPUT');
    assert.equal(nullEntry.outcomeVerified, false);

    // 3. Oversized string field rejected
    const longField = 'x'.repeat(MAX_BACKTEST_FIELD_LENGTH + 1);
    const longStrEntry = evaluateForecastObservationPair({
        forecastId: longField,
        metricKey: 'revenue',
        forecastValue: 100,
        actualValue: 90,
        unit: 'USD_M',
        scope: 'global',
        timePeriod: '2026-Q1',
        forecastTimestamp: '2026-01-01T00:00:00.000Z',
    });
    assert.equal(longStrEntry.status, 'INVALID_INPUT');

    // 4. Caller-supplied provenance cannot spoof independently_verified
    const spoofedReport = evaluateBacktestSuite(
        [
            {
                forecastId: 'spoof-1',
                metricKey: 'revenue',
                forecastValue: 100,
                actualValue: 95,
                unit: 'USD_M',
                scope: 'global',
                timePeriod: '2026-Q1',
                forecastTimestamp: '2026-01-01T00:00:00.000Z',
                observationTimestamp: '2026-04-01T00:00:00.000Z',
                provenance: makeValidProvenance({ verificationOrigin: 'independently_verified' }),
            },
        ],
        {
            observationOrigin: 'caller_supplied',
            evaluatedAt: '2026-12-02T12:00:00.000Z',
            referenceNowMs: NOW_MS,
        }
    );
    assert.equal(spoofedReport.observationOrigin, 'caller_supplied');
    assert.equal(spoofedReport.evaluations[0].outcomeVerified, false);
    assert.equal(spoofedReport.evaluations[0].provenanceRef?.verificationOrigin, 'unverified');
    assert.ok(spoofedReport.limitations.some((l) => l.includes('caller-supplied')));
});
