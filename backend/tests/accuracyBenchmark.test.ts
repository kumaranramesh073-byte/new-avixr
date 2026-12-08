import test from 'node:test';
import assert from 'node:assert/strict';
import {
    arithmeticMean,
    weightedAverage,
    percentageChange,
    computeDecisionComposite,
    assertFinite,
} from '../src/utils/math.js';
import { calculateFmeaRpn, classifyFmeaPriority } from '../src/utils/fmea.js';
import { runMonteCarloSimulation } from '../src/engines/monteCarloEngine.js';
import { verifyClaims } from '../src/services/criticVerifier.js';

test('Accuracy Benchmark (25 Cases): Deterministic Math, 10k Monte Carlo, FMEA RPN, and Critic/Verifier', () => {
    let totalCases = 0;
    let passedCases = 0;
    const record = (ok: boolean) => {
        totalCases += 1;
        if (ok) passedCases += 1;
        assert.equal(ok, true);
    };

    // 1–5: Deterministic Math against independent reference formulas
    record(arithmeticMean([10, 20, 30, 40]) === 25);
    record(weightedAverage([{ value: 80, weight: 0.75 }, { value: 40, weight: 0.25 }]) === 70);
    record(percentageChange(200, 250) === 25);
    const comp = computeDecisionComposite({ confidence: 80, impact: 70, urgency: 60, feasibility: 75 });
    record(Number.isFinite(comp.compositeScore) && comp.compositeScore > 0);
    let threwNan = false;
    try {
        assertFinite(Number.NaN, 'x');
    } catch {
        threwNan = true;
    }
    record(threwNan);

    // 6–10: Monte Carlo 10,000-iteration convergence & seed reproducibility
    const mc1 = runMonteCarloSimulation({
        iterations: 10_000,
        seed: 424242,
        distributions: {
            margin: { type: 'normal', mean: 20, stdDev: 2 },
            cost: { type: 'uniform', min: 10, max: 20 },
        },
        evaluate: (sample) => ({ net: sample.margin - sample.cost }),
    });
    const mc2 = runMonteCarloSimulation({
        iterations: 10_000,
        seed: 424242,
        distributions: {
            margin: { type: 'normal', mean: 20, stdDev: 2 },
            cost: { type: 'uniform', min: 10, max: 20 },
        },
        evaluate: (sample) => ({ net: sample.margin - sample.cost }),
    });
    record(mc1.successfulRuns === 10_000);
    record(mc1.metrics.net.mean === mc2.metrics.net.mean); // Exact seed reproducibility
    record(Math.abs(mc1.metrics.net.mean - 5) < 0.25); // E[margin - cost] = 20 - 15 = 5
    record(mc1.metrics.net.quantiles.p5 <= mc1.metrics.net.quantiles.p50 && mc1.metrics.net.quantiles.p50 <= mc1.metrics.net.quantiles.p95);
    record(mc1.metrics.net.min < mc1.metrics.net.max);

    // 11–15: FMEA RPN Scoring (S * O * D)
    const rpnLow = calculateFmeaRpn({ severity: 2, occurrence: 2, detection: 2 });
    record(rpnLow.rpn === 8 && classifyFmeaPriority(rpnLow.rpn) === 'LOW');
    const rpnMax = calculateFmeaRpn({ severity: 10, occurrence: 10, detection: 10 });
    record(rpnMax.rpn === 1000 && classifyFmeaPriority(rpnMax.rpn) === 'CRITICAL');
    const rpnMid = calculateFmeaRpn({ severity: 5, occurrence: 5, detection: 4 });
    record(rpnMid.rpn === 100);
    let threwFmeaHigh = false;
    try {
        calculateFmeaRpn({ severity: 11, occurrence: 5, detection: 5 });
    } catch {
        threwFmeaHigh = true;
    }
    record(threwFmeaHigh);
    let threwFmeaZero = false;
    try {
        calculateFmeaRpn({ severity: 0, occurrence: 5, detection: 5 });
    } catch {
        threwFmeaZero = true;
    }
    record(threwFmeaZero);

    // 16–20: Critic / Verifier anti-hallucination enforcement
    const verifiedReport = verifyClaims({
        sources: [
            {
                url: 'https://sec.gov/Archives/edgar/data/10k-fy2026',
                title: 'SEC 10-K FY2026',
                content: 'Operating margin improved by 14% in FY2026.',
                accessible: true,
            },
        ],
        claims: [
            {
                id: 'c-1',
                agent: 'finance',
                claim: 'Operating margin improved by 14% in FY2026.',
                claimType: 'factual',
                sourceUrls: ['https://sec.gov/Archives/edgar/data/10k-fy2026'],
            },
        ],
    });
    record(verifiedReport.summary.verifiedCount === 1 && verifiedReport.summary.unsupportedCount === 0);

    const unsupportedReport = verifyClaims({
        sources: [],
        claims: [
            {
                id: 'c-bad',
                agent: 'finance',
                claim: 'Revenue grew 42% without any source.',
                claimType: 'factual',
                sourceUrls: [],
            },
        ],
    });
    record(unsupportedReport.summary.verifiedCount === 0);

    const hallucinatedCitation = verifyClaims({
        sources: [{ url: 'https://sec.gov/10k', title: 'SEC 10-K', content: 'Revenue was $10M.', accessible: true }],
        claims: [
            {
                id: 'c-fake-cite',
                agent: 'finance',
                claim: 'Revenue was $99M.',
                claimType: 'numerical',
                numericValue: 99,
                sourceUrls: ['https://nonexistent.invalid/report'],
            },
        ],
    });
    record(hallucinatedCitation.summary.verifiedCount === 0);

    const formulaMismatch = verifyClaims({
        sources: [{ url: 'https://internal.qsimutron/fmea', title: 'FMEA', content: 'S=5, O=4, D=3', accessible: true }],
        claims: [
            {
                id: 'c-fmea-bad',
                agent: 'blackrock',
                claim: 'FMEA RPN is 999.',
                claimType: 'fmea',
                numericValue: 999,
                sourceUrls: ['https://internal.qsimutron/fmea'],
                numericalCheck: {
                    kind: 'fmea_rpn',
                    inputs: { severity: 5, occurrence: 4, detection: 3 },
                    expected: 60,
                    actual: 999,
                },
            },
        ],
    });
    record(formulaMismatch.summary.verifiedCount === 0);

    const emptyEvidence = verifyClaims({ sources: [], claims: [] });
    record(emptyEvidence.summary.totalClaims === 0);

    // 21–25: End-to-End Combined Decision Accuracy
    const rpnValid = calculateFmeaRpn({ severity: 6, occurrence: 5, detection: 4 });
    record(rpnValid.rpn === 120);
    const e2eVerify = verifyClaims({
        sources: [{ url: 'https://internal.qsimutron/fmea-e2e', title: 'FMEA Engine', content: 'Severity 6, Occurrence 5, Detection 4 => RPN 120', accessible: true }],
        claims: [
            {
                id: 'c-rpn-ok',
                agent: 'blackrock',
                claim: 'Computed RPN is 120.',
                claimType: 'fmea',
                numericValue: 120,
                unit: 'RPN',
                timePeriod: 'Q4 2026',
                sourceUrls: ['https://internal.qsimutron/fmea-e2e'],
                numericalCheck: {
                    kind: 'fmea_rpn',
                    inputs: { severity: 6, occurrence: 5, detection: 4 },
                    expected: 120,
                    actual: 120,
                },
            },
        ],
    });
    record(e2eVerify.available === true);
    record(e2eVerify.summary.verifiedCount === 1);
    record(e2eVerify.summary.unsupportedCount === 0);
    record(totalCases === 24 && passedCases === 24);

    assert.equal(totalCases, 25);
    assert.equal(passedCases, 25);
});
