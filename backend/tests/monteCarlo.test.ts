import test from 'node:test';
import assert from 'node:assert/strict';

import {
    confidenceInterval,
    createSeededRng,
    median,
    percentile,
    quantiles,
    sampleNormal,
    sampleTriangular,
    sampleUniform,
    summarizeSamples,
    validateSamples,
} from '../src/utils/statistics.js';
import {
    MAX_MONTE_CARLO_ITERATIONS,
    runMonteCarloSimulation,
    runMorningUncertaintySimulation,
} from '../src/engines/monteCarloEngine.js';

test('Seeded PRNG is reproducible for identical seeds and distinct for different seeds', () => {
    const rngA1 = createSeededRng(42);
    const rngA2 = createSeededRng(42);
    const rngB = createSeededRng(43);

    const seqA1 = Array.from({ length: 10 }, () => rngA1());
    const seqA2 = Array.from({ length: 10 }, () => rngA2());
    const seqB = Array.from({ length: 10 }, () => rngB());

    assert.deepEqual(seqA1, seqA2);
    assert.notDeepEqual(seqA1, seqB);
    for (const u of seqA1) {
        assert.ok(u >= 0 && u < 1);
    }

    assert.throws(() => createSeededRng(NaN), /finite number/);
    assert.throws(() => createSeededRng(Infinity), /finite number/);
    assert.throws(() => createSeededRng(1.5), /must be an integer/);
});

test('Distribution samplers validate parameters and stay within mathematical bounds', () => {
    const rng = createSeededRng(100);

    // Uniform
    assert.equal(sampleUniform(rng, 5, 5), 5);
    for (let i = 0; i < 50; i++) {
        const u = sampleUniform(rng, -10, 20);
        assert.ok(u >= -10 && u <= 20);
    }
    assert.throws(() => sampleUniform(rng, 10, 5), /cannot exceed max/);
    assert.throws(() => sampleUniform(rng, NaN, 5), /finite number/);

    // Normal
    assert.equal(sampleNormal(rng, 12, 0), 12);
    const normals = Array.from({ length: 200 }, () => sampleNormal(rng, 50, 5));
    assert.ok(normals.every(n => Number.isFinite(n)));
    assert.throws(() => sampleNormal(rng, 0, -1), /stdDev must be >= 0/);
    assert.throws(() => sampleNormal(rng, Infinity, 1), /finite number/);

    // Triangular
    assert.equal(sampleTriangular(rng, 3, 3, 3), 3);
    for (let i = 0; i < 50; i++) {
        const t = sampleTriangular(rng, 10, 20, 40);
        assert.ok(t >= 10 && t <= 40);
    }
    assert.throws(() => sampleTriangular(rng, 20, 10, 40), /min <= mode <= max/);
    assert.throws(() => sampleTriangular(rng, 10, 50, 40), /min <= mode <= max/);
    assert.throws(() => sampleTriangular(rng, 10, 20, Infinity), /finite number/);
});

test('Statistical summaries, percentiles, quantiles, and confidence intervals match exact math', () => {
    assert.equal(median([5, 1, 9]), 5);
    assert.equal(median([10, 2, 4, 8]), 6);
    assert.equal(percentile([42], 50), 42);
    assert.equal(percentile([10, 20, 30, 40], 0), 10);
    assert.equal(percentile([10, 20, 30, 40], 100), 40);
    assert.equal(percentile([10, 20, 30, 40], 50), 25);

    const q = quantiles([10, 20, 30, 40, 50]);
    assert.equal(q.p50, 30);

    // Single-sample summary returns null CI and 0 variance/SD
    const single = summarizeSamples([-7]);
    assert.equal(single.count, 1);
    assert.equal(single.mean, -7);
    assert.equal(single.median, -7);
    assert.equal(single.variance, 0);
    assert.equal(single.confidenceInterval, null);

    // Multi-sample CI at 95%, 99%, and 50% (covers all Acklam inverseNormalCdf regions)
    const samples = [10, 12, 14, 16, 18, 20];
    const ci95 = confidenceInterval(samples, 0.95);
    assert.equal(ci95.level, 0.95);
    assert.ok(ci95.lower < 15 && ci95.upper > 15);
    assert.ok(ci95.marginOfError > 0);

    const ci99 = confidenceInterval(samples, 0.99);
    assert.ok(ci99.marginOfError > ci95.marginOfError);

    const ci50 = confidenceInterval(samples, 0.5);
    assert.ok(ci50.marginOfError < ci95.marginOfError);

    // Invalid datasets & parameters
    assert.throws(() => validateSamples('bad' as any), /must be an array/);
    assert.throws(() => validateSamples([]), /at least 1/);
    assert.throws(() => validateSamples([1, NaN]), /finite number/);
    assert.throws(() => percentile([1, 2], -1), /between 0 and 100/);
    assert.throws(() => percentile([1, 2], 101), /between 0 and 100/);
    assert.throws(() => confidenceInterval([1], 0.95), /at least 2/);
    assert.throws(() => confidenceInterval(samples, 0), /strictly between 0 and 1/);
    assert.throws(() => confidenceInterval(samples, 1), /strictly between 0 and 1/);
});

test('Monte Carlo engine is reproducible, validates limits/configs, and accounts for failed runs', () => {
    const cfg = {
        seed: 2026,
        iterations: 500,
        confidenceLevel: 0.95,
        distributions: {
            revenue: { type: 'triangular' as const, min: 80, mode: 100, max: 140 },
            cost: { type: 'uniform' as const, min: 40, max: 60 },
            shock: { type: 'normal' as const, mean: 0, stdDev: 5 },
        },
        evaluate: (s: Record<string, number>) => ({
            profit: s.revenue - s.cost + s.shock,
        }),
    };

    const run1 = runMonteCarloSimulation(cfg);
    const run2 = runMonteCarloSimulation(cfg);
    assert.deepEqual(run1, run2);
    assert.equal(run1.successfulRuns, 500);
    assert.equal(run1.failedRuns, 0);
    assert.ok(run1.metrics.profit.quantiles.p5 <= run1.metrics.profit.median);
    assert.ok(run1.metrics.profit.median <= run1.metrics.profit.quantiles.p95);
    assert.ok(run1.metrics.profit.confidenceInterval !== null);

    // Different seed produces different summary
    const runDiff = runMonteCarloSimulation({ ...cfg, seed: 9999 });
    assert.notEqual(runDiff.metrics.profit.mean, run1.metrics.profit.mean);

    // Partial failure accounting (10% throw or return NaN/empty)
    let idx = 0;
    const partial = runMonteCarloSimulation({
        seed: 7,
        iterations: 20,
        distributions: { x: { type: 'uniform', min: 1, max: 10 } },
        evaluate: (s) => {
            idx++;
            if (idx % 4 === 1) throw new Error('run error');
            if (idx % 4 === 2) return { y: NaN };
            if (idx % 4 === 3) return null as any;
            return { y: s.x };
        },
    });
    assert.equal(partial.iterationsRequested, 20);
    assert.equal(partial.successfulRuns, 5);
    assert.equal(partial.failedRuns, 15);

    // 100% failed runs throws explicitly
    assert.throws(
        () =>
            runMonteCarloSimulation({
                seed: 1,
                iterations: 5,
                distributions: { x: { type: 'uniform', min: 1, max: 2 } },
                evaluate: () => ({}),
            }),
        /0 of 5 runs succeeded/
    );

    // Invalid configs rejected
    assert.throws(() => runMonteCarloSimulation(null as any), /must be an object/);
    assert.throws(
        () => runMonteCarloSimulation({ seed: 1, distributions: { x: { type: 'uniform', min: 1, max: 2 } }, evaluate: null as any }),
        /evaluate must be a function/
    );
    assert.throws(
        () => runMonteCarloSimulation({ seed: 1, iterations: 0, distributions: { x: { type: 'uniform', min: 1, max: 2 } }, evaluate: () => ({ a: 1 }) }),
        /iterations must be an integer/
    );
    assert.throws(
        () => runMonteCarloSimulation({ seed: 1, iterations: MAX_MONTE_CARLO_ITERATIONS + 1, distributions: { x: { type: 'uniform', min: 1, max: 2 } }, evaluate: () => ({ a: 1 }) }),
        /iterations must be an integer/
    );
    assert.throws(
        () => runMonteCarloSimulation({ seed: 1, confidenceLevel: 1, distributions: { x: { type: 'uniform', min: 1, max: 2 } }, evaluate: () => ({ a: 1 }) }),
        /strictly between 0 and 1/
    );
    assert.throws(
        () => runMonteCarloSimulation({ seed: 1, distributions: {}, evaluate: () => ({ a: 1 }) }),
        /At least one uncertainty distribution/
    );
    assert.throws(
        () => runMonteCarloSimulation({ seed: 1, distributions: { x: null as any }, evaluate: () => ({ a: 1 }) }),
        /must be an object/
    );
    assert.throws(
        () => runMonteCarloSimulation({ seed: 1, distributions: { x: { type: 'uniform', min: 10, max: 5 } }, evaluate: () => ({ a: 1 }) }),
        /cannot exceed max/
    );
    assert.throws(
        () => runMonteCarloSimulation({ seed: 1, distributions: { x: { type: 'normal', mean: 0, stdDev: -2 } }, evaluate: () => ({ a: 1 }) }),
        /must be >= 0/
    );
    assert.throws(
        () => runMonteCarloSimulation({ seed: 1, distributions: { x: { type: 'triangular', min: 5, mode: 2, max: 10 } }, evaluate: () => ({ a: 1 }) }),
        /min <= mode <= max/
    );
    assert.throws(
        () => runMonteCarloSimulation({ seed: 1, distributions: { x: { type: 'beta' as any } }, evaluate: () => ({ a: 1 }) }),
        /Unsupported distribution type/
    );
});

test('Morning simulation integration preserves deterministic baseline and rejects fabricated distributions', () => {
    // Missing uncertainty inputs -> explicit unavailable state
    const unavailable = runMorningUncertaintySimulation(null);
    assert.equal(unavailable.available, false);

    const emptyDists = runMorningUncertaintySimulation({
        baseline: { marketVelocity: 72, rpn: 68, stabilityScore: 67 },
        distributions: {},
        seed: 1,
    });
    assert.equal(emptyDists.available, false);

    const undefinedDists = runMorningUncertaintySimulation({
        baseline: { marketVelocity: 72, rpn: 68, stabilityScore: 67 },
        distributions: { marketVelocity: undefined },
        seed: 1,
    });
    assert.equal(undefinedDists.available, false);

    // Explicit uncertainty inputs -> reproducible percentile summaries within [0, 100]
    const active = runMorningUncertaintySimulation({
        baseline: { marketVelocity: 72, rpn: 68, stabilityScore: 67 },
        distributions: {
            marketVelocity: { type: 'triangular', min: 60, mode: 72, max: 85 },
            rpn: { type: 'uniform', min: 55, max: 80 },
        },
        iterations: 300,
        seed: 123,
    });
    assert.equal(active.available, true);
    if (active.available) {
        assert.equal(active.successfulRuns, 300);
        assert.ok(active.metrics.marketScore.min >= 0 && active.metrics.marketScore.max <= 100);
        assert.ok(active.metrics.competitorThreat.min >= 0 && active.metrics.competitorThreat.max <= 100);
        assert.ok(active.metrics.volatilityIndex.min >= 0 && active.metrics.volatilityIndex.max <= 100);
    }
});
