import test from 'node:test';
import assert from 'node:assert/strict';

import {
    arithmeticMean,
    assertFinite,
    clampRange,
    computeDecisionComposite,
    computeGoalAdjustedWeights,
    computeMorningSimulationMetrics,
    minMaxRange,
    percentageChange,
    roundTo,
    safePercentage,
    safeSum,
    standardDeviation,
    variance,
    weightedAverage,
} from '../src/utils/math.js';

test('Normal valid inputs produce exact deterministic results', () => {
    assert.equal(safePercentage(25, 200), 12.5);
    assert.equal(percentageChange(100, 125), 25);
    assert.equal(arithmeticMean([10, 20, 30, 40]), 25);
    assert.equal(
        weightedAverage([
            { value: 80, weight: 0.25 },
            { value: 60, weight: 0.35 },
            { value: 90, weight: 0.2 },
            { value: 70, weight: 0.2 },
        ]),
        73
    );
    assert.equal(
        weightedAverage(
            [
                { value: 100, weight: 2 },
                { value: 50, weight: 2 },
            ],
            { normalize: true }
        ),
        75
    );
    assert.equal(variance([2, 4, 4, 4, 5, 5, 7, 9]), 4);
    assert.equal(standardDeviation([2, 4, 4, 4, 5, 5, 7, 9]), 2);
    assert.equal(roundTo(variance([2, 4, 4, 4, 5, 5, 7, 9], true), 6), 4.571429);
    assert.deepEqual(minMaxRange([12, 4, 19, 7]), { min: 4, max: 19, range: 15 });
    assert.equal(safeSum([1, 2, 3, 4]), 10);
});

test('Zero values and negative values are handled accurately where valid', () => {
    assert.equal(safePercentage(0, 50), 0);
    assert.equal(percentageChange(100, 0), -100);
    assert.equal(percentageChange(-50, -25), -50);
    assert.equal(arithmeticMean([0, 0, 0]), 0);
    assert.equal(arithmeticMean([-10, 0, 10]), 0);
    assert.deepEqual(minMaxRange([-20, -5, 3]), { min: -20, max: 3, range: 23 });
    assert.equal(safeSum([]), 0);
    assert.equal(
        weightedAverage([
            { value: 100, weight: 0 },
            { value: 50, weight: 1 },
        ]),
        50
    );
    assert.equal(Object.is(roundTo(-0.001, 2), -0), false);
    assert.equal(roundTo(-0.001, 2), 0);
});

test('Division by zero and empty arrays throw explicit errors', () => {
    assert.throws(() => safePercentage(10, 0), /Division by zero/);
    assert.throws(() => percentageChange(0, 10), /Division by zero/);
    assert.throws(() => arithmeticMean([]), /at least 1/);
    assert.throws(() => weightedAverage([]), /non-empty/);
    assert.throws(() => variance([]), /at least 1/);
    assert.throws(() => variance([42], true), /at least 2/);
    assert.throws(() => standardDeviation([]), /at least 1/);
    assert.throws(() => minMaxRange([]), /at least 1/);
});

test('Invalid weights are rejected explicitly', () => {
    assert.throws(
        () =>
            weightedAverage([
                { value: 50, weight: -0.2 },
                { value: 60, weight: 1.2 },
            ]),
        /weight must be >= 0/
    );
    assert.throws(
        () =>
            weightedAverage([
                { value: 50, weight: 0.4 },
                { value: 60, weight: 0.4 },
            ]),
        /Weights must sum to 1/
    );
    assert.throws(
        () =>
            weightedAverage(
                [
                    { value: 50, weight: 0 },
                    { value: 60, weight: 0 },
                ],
                { normalize: true }
            ),
        /Total weight must be greater than 0/
    );
});

test('NaN, +Infinity, -Infinity, and missing/invalid values are rejected', () => {
    for (const bad of [NaN, Infinity, -Infinity, undefined as any, null as any, '10' as any]) {
        assert.throws(() => assertFinite(bad, 'x'));
        assert.throws(() => clampRange(bad, 0, 100, 'x'));
        assert.throws(() => safePercentage(bad, 10));
        assert.throws(() => arithmeticMean([1, bad]));
        assert.throws(() => variance([1, bad]));
    }
    assert.throws(() => clampRange(50, 100, 0), /cannot exceed max/);
});

test('Very large, very small, and floating-point precision cases remain accurate', () => {
    assert.equal(safeSum([1e12, 2e12, 3e12]), 6e12);
    assert.equal(arithmeticMean([1e-9, 3e-9]), 2e-9);
    assert.equal(roundTo(0.1 + 0.2, 2), 0.3);
    assert.equal(roundTo(1.005, 2), 1.01);
});

test('Domain composite formulas are deterministic and match independent calculations', () => {
    const simA = computeMorningSimulationMetrics({
        marketVelocity: 72,
        rpn: 68,
        stabilityScore: 67,
    });
    const simB = computeMorningSimulationMetrics({
        marketVelocity: 72,
        rpn: 68,
        stabilityScore: 67,
    });
    assert.deepEqual(simA, simB);
    assert.deepEqual(simA, {
        competitorThreat: 70,
        volatilityIndex: 60,
        marketScore: 45,
    });

    const dec = computeDecisionComposite({
        confidence: 80,
        impact: 90,
        urgency: 70,
        feasibility: 85,
    });
    assert.deepEqual(dec, {
        compositeScore: 83,
        rank: 'EXECUTE_NOW',
    });

    assert.equal(
        computeDecisionComposite({ confidence: 60, impact: 60, urgency: 60, feasibility: 60 }).rank,
        'PLAN_AND_EXECUTE'
    );
    assert.equal(
        computeDecisionComposite({ confidence: 40, impact: 40, urgency: 40, feasibility: 40 }).rank,
        'MONITOR_AND_WAIT'
    );
    assert.equal(
        computeDecisionComposite({ confidence: 20, impact: 20, urgency: 20, feasibility: 20 }).rank,
        'DEPRIORITIZE'
    );
});


test('percentageChange handles zero baseline, negative baselines, non-finite inputs, and deterministic rounding', () => {
    assert.throws(
        () => percentageChange(0, 50),
        /cannot be calculated from a zero baseline/
    );
    assert.equal(percentageChange(100, 0), -100);
    assert.equal(percentageChange(-100, -50), -50);
    assert.equal(percentageChange(-50, -100), 100);
    assert.equal(percentageChange(100, 145, 2), 45);
    assert.equal(percentageChange(3, 4, 2), 33.33);
    assert.throws(() => percentageChange(NaN, 10));
    assert.throws(() => percentageChange(10, Infinity));
    assert.throws(() => percentageChange(-Infinity, 10));
});


test('roundTo and array helpers reject invalid decimals and non-array inputs', () => {
    assert.throws(() => roundTo(1.23, -1), /decimals must be an integer/);
    assert.throws(() => roundTo(1.23, 13), /decimals must be an integer/);
    assert.throws(() => roundTo(1.23, 1.5), /decimals must be an integer/);
    assert.throws(() => arithmeticMean('not-an-array' as any), /must be an array/);
    assert.throws(() => safeSum(null as any), /must be an array/);
});

test('computeDecisionComposite shifts weights and composite score deterministically across all 8 Business Goals', () => {
    const dims = { confidence: 50, impact: 90, urgency: 85, feasibility: 45 };
    const growthW = computeGoalAdjustedWeights(['Revenue Growth', 'Expansion Strategy', 'Market Prediction']);
    const efficiencyW = computeGoalAdjustedWeights(['Cost Reduction', 'Risk Reduction', 'Customer Retention', 'Hiring Optimization', 'Supply Chain']);
    const growth = computeDecisionComposite(dims, ['Revenue Growth', 'Expansion Strategy', 'Market Prediction']);
    const efficiency = computeDecisionComposite(dims, ['Cost Reduction', 'Risk Reduction', 'Customer Retention', 'Hiring Optimization', 'Supply Chain']);
    assert.ok(growthW.impact > efficiencyW.impact);
    assert.ok(efficiencyW.feasibility > growthW.feasibility);
    assert.ok(growth.compositeScore > efficiency.compositeScore);
});
