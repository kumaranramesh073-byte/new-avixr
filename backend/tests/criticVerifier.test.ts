import test from 'node:test';
import assert from 'node:assert/strict';

import {
    VERIFICATION_STATUS_DEFINITIONS,
    verifyClaims,
    verifyMorningSimulation,
} from '../src/services/criticVerifier.js';
import { assessFmeaRegister } from '../src/utils/fmea.js';
import { computeMorningSimulationMetrics } from '../src/utils/math.js';

test('Verification status definitions are explicitly documented', () => {
    for (const status of [
        'VERIFIED',
        'PARTIALLY_VERIFIED',
        'UNSUPPORTED',
        'CONTRADICTORY',
        'UNVERIFIABLE',
    ] as const) {
        assert.ok(VERIFICATION_STATUS_DEFINITIONS[status].length > 10);
    }
});

test('Empty claims return available=false without fabricating a VERIFIED report', () => {
    const empty = verifyClaims({ claims: [], sources: [] });
    assert.equal(empty.available, false);
    assert.equal(empty.summary.totalClaims, 0);
    assert.ok(empty.limitations.length > 0);
});

test('Source verification handles supported, unsupported, inaccessible, and contradictory sources', () => {
    const report = verifyClaims({
        sources: [
            {
                url: 'https://example.com/q3-report',
                title: 'Q3 Report',
                content: 'Revenue increased 12% year-over-year.',
                accessible: true,
            },
            {
                url: 'https://example.com/q4-report',
                title: 'Q4 Report',
                content: 'Margins declined sharply due to freight costs.',
                accessible: true,
            },
            {
                url: 'https://example.com/paywalled',
                title: 'Paywalled',
                accessible: false,
            },
        ],
        claims: [
            {
                id: 'c-supported',
                agent: 'MarketAgent',
                claim: 'Revenue increased in Q3.',
                claimType: 'factual',
                sourceUrls: ['https://example.com/q3-report/'],
            },
            {
                id: 'c-no-source',
                agent: 'MarketAgent',
                claim: 'Competitor lost 20% share.',
                claimType: 'factual',
            },
            {
                id: 'c-missing-url',
                agent: 'MarketAgent',
                claim: 'New factory opened.',
                claimType: 'factual',
                sourceUrls: ['https://example.com/not-retrieved'],
            },
            {
                id: 'c-partial',
                agent: 'MarketAgent',
                claim: 'Revenue increased in Q3 and Q4.',
                claimType: 'factual',
                sourceUrls: ['https://example.com/q3-report', 'https://example.com/paywalled'],
            },
            {
                id: 'c-contradict',
                agent: 'MarketAgent',
                claim: 'Margins increased in Q4.',
                claimType: 'factual',
                sourceUrls: ['https://example.com/q4-report'],
            },
        ],
    });

    assert.equal(report.available, true);
    const byId = new Map(report.results.map(r => [r.claimId, r]));
    assert.equal(byId.get('c-supported')?.status, 'VERIFIED');
    assert.equal(byId.get('c-no-source')?.status, 'UNSUPPORTED');
    assert.equal(byId.get('c-missing-url')?.status, 'UNSUPPORTED');
    assert.equal(byId.get('c-partial')?.status, 'PARTIALLY_VERIFIED');
    assert.equal(byId.get('c-contradict')?.status, 'CONTRADICTORY');
});

test('Numerical verification checks Stage 2 composites, Stage 4 FMEA, exact values, NaN, and missing inputs', () => {
    const report = verifyClaims({
        claims: [
            {
                id: 'num-ok',
                agent: 'FinanceAgent',
                claim: 'Net revenue 100',
                claimType: 'numerical',
                numericValue: 100,
                unit: 'USD',
                numericalCheck: { kind: 'exact_value', expected: 100, actual: 100 },
            },
            {
                id: 'num-bad',
                agent: 'FinanceAgent',
                claim: 'Net revenue 150',
                claimType: 'numerical',
                numericValue: 150,
                unit: 'USD',
                numericalCheck: { kind: 'exact_value', expected: 100, actual: 150 },
            },
            {
                id: 'num-nan',
                agent: 'FinanceAgent',
                claim: 'Bad metric',
                claimType: 'numerical',
                numericValue: NaN,
            },
            {
                id: 'num-unverified',
                agent: 'FinanceAgent',
                claim: 'Finite but ungrounded 42',
                claimType: 'numerical',
                numericValue: 42,
            },
            {
                id: 'fmea-bad',
                agent: 'BlackRockAgent',
                claim: 'Bogus RPN 999',
                claimType: 'fmea',
                numericValue: 999,
                unit: 'RPN',
                numericalCheck: {
                    kind: 'fmea_rpn',
                    inputs: { severity: 8, occurrence: 5, detection: 5 },
                    actual: 999,
                },
            },
            {
                id: 'comp-missing',
                agent: 'SimulationComposites',
                claim: 'Missing inputs',
                claimType: 'composite',
                numericalCheck: { kind: 'morning_composites', inputs: { marketVelocity: 50 }, actual: 50 },
            },
        ],
    });

    const byId = new Map(report.results.map(r => [r.claimId, r]));
    assert.equal(byId.get('num-ok')?.status, 'VERIFIED');
    assert.equal(byId.get('num-bad')?.status, 'CONTRADICTORY');
    assert.equal(byId.get('num-nan')?.status, 'CONTRADICTORY');
    assert.equal(byId.get('num-unverified')?.status, 'UNVERIFIABLE');
    assert.ok(byId.get('num-unverified')?.missingInformation.includes('unit'));
    assert.equal(byId.get('fmea-bad')?.status, 'CONTRADICTORY');
    assert.equal(byId.get('comp-missing')?.status, 'UNVERIFIABLE');
});

test('Cross-agent contradiction detection distinguishes genuine conflicts from scope/period/unit differences', () => {
    const genuine = verifyClaims({
        claims: [
            {
                id: 'a1',
                agent: 'FinanceAgent',
                claim: 'Q1 revenue growth 12%',
                claimType: 'numerical',
                metricKey: 'rev_growth',
                numericValue: 12,
                unit: '%',
                scope: 'Global',
                timePeriod: 'Q1 2026',
                numericalCheck: { kind: 'exact_value', expected: 12, actual: 12 },
            },
            {
                id: 'a2',
                agent: 'MarketAgent',
                claim: 'Q1 revenue growth 4%',
                claimType: 'numerical',
                metricKey: 'rev_growth',
                numericValue: 4,
                unit: '%',
                scope: 'Global',
                timePeriod: 'Q1 2026',
                numericalCheck: { kind: 'exact_value', expected: 4, actual: 4 },
            },
        ],
    });
    assert.equal(genuine.crossAgentContradictions.length, 1);
    assert.equal(genuine.crossAgentContradictions[0].isGenuineContradiction, true);
    assert.equal(genuine.results[0].status, 'CONTRADICTORY');
    assert.equal(genuine.results[1].status, 'CONTRADICTORY');

    const diffPeriod = verifyClaims({
        claims: [
            {
                id: 'b1',
                agent: 'FinanceAgent',
                claim: 'Q1 growth 12%',
                claimType: 'numerical',
                metricKey: 'rev_growth',
                numericValue: 12,
                unit: '%',
                scope: 'Global',
                timePeriod: 'Q1 2026',
                numericalCheck: { kind: 'exact_value', expected: 12, actual: 12 },
            },
            {
                id: 'b2',
                agent: 'MarketAgent',
                claim: 'Q2 growth 4%',
                claimType: 'numerical',
                metricKey: 'rev_growth',
                numericValue: 4,
                unit: '%',
                scope: 'Global',
                timePeriod: 'Q2 2026',
                numericalCheck: { kind: 'exact_value', expected: 4, actual: 4 },
            },
        ],
    });
    assert.equal(diffPeriod.crossAgentContradictions.length, 1);
    assert.equal(diffPeriod.crossAgentContradictions[0].isGenuineContradiction, false);
    assert.equal(diffPeriod.results[0].status, 'VERIFIED');
    assert.equal(diffPeriod.results[1].status, 'VERIFIED');
});

test('verifyMorningSimulation verifies Stage 2 composites & Stage 4 FMEA without rewriting outputs', () => {
    const metrics = computeMorningSimulationMetrics({
        marketVelocity: 72,
        rpn: 68,
        stabilityScore: 67,
    });
    const fmea = assessFmeaRegister([
        {
            failureMode: 'Port delay',
            failureEffect: 'Missed SLA',
            potentialCause: 'Single lane',
            severity: 8,
            severityRationale: 'SLA penalty',
            occurrence: 6,
            occurrenceRationale: 'Seasonal',
            detection: 5,
            detectionRationale: 'Weekly check',
        },
    ]);

    const report = verifyMorningSimulation({
        bloomberg: {
            headline: 'Port congestion',
            threats: [{ signal: 'Port congestion rising', severity: 'high', timestamp: 'now' }],
            market_velocity: 72,
            raw_summary: 'Summary',
        },
        blackrock: {
            rpn: 68,
            risk_category: 'HIGH EXPOSURE',
            ripple_effects: ['Delayed shipments'],
            capital_recommendation: 'Buffer',
            mermaid_graph_code: 'graph TD\n A-->B',
            raw_analysis: 'Elevated risk',
            fmea,
        },
        vanguard: {
            stability_score: 67,
            long_term_outlook: 'Stable',
            actions: [],
            grounding_statement: 'Hold steady',
        },
        composites: {
            competitor_threat: metrics.competitorThreat,
            volatility_index: metrics.volatilityIndex,
            market_score: metrics.marketScore,
        },
    });

    assert.equal(report.available, true);
    assert.equal(report.summary.verifiedCount, 4); // 3 composites + 1 FMEA item
    assert.equal(report.summary.unsupportedCount, 1); // 1 ungrounded threat
    assert.equal(report.summary.contradictoryCount, 0);
});


test('Additional edge cases: out-of-range composite/FMEA inputs, missing exact_value, strategic claims, and partial numeric+source', () => {
    const report = verifyClaims({
        sources: [
            { url: 'https://example.com/ok', title: 'OK', content: 'Supply diversification reduces disruption.', accessible: true },
            { url: 'https://example.com/locked', title: 'Locked', accessible: false },
        ],
        claims: [
            {
                id: 'comp-bad-range',
                agent: 'SimulationComposites',
                claim: 'Out-of-range velocity',
                claimType: 'composite',
                metricKey: 'market_score',
                numericalCheck: {
                    kind: 'morning_composites',
                    inputs: { marketVelocity: 150, rpn: 50, stabilityScore: 50 },
                    actual: 50,
                },
            },
            {
                id: 'fmea-missing-d',
                agent: 'BlackRockAgent',
                claim: 'Missing detection',
                claimType: 'fmea',
                numericalCheck: { kind: 'fmea_rpn', inputs: { severity: 5, occurrence: 5 }, actual: 50 },
            },
            {
                id: 'fmea-bad-s',
                agent: 'BlackRockAgent',
                claim: 'Invalid severity 11',
                claimType: 'fmea',
                numericalCheck: { kind: 'fmea_rpn', inputs: { severity: 11, occurrence: 5, detection: 5 }, actual: 275 },
            },
            {
                id: 'exact-missing',
                agent: 'FinanceAgent',
                claim: 'Missing expected',
                claimType: 'numerical',
                numericalCheck: { kind: 'exact_value', actual: 10 },
            },
            {
                id: 'exact-nan',
                agent: 'FinanceAgent',
                claim: 'NaN expected',
                claimType: 'numerical',
                numericalCheck: { kind: 'exact_value', expected: NaN, actual: 10 },
            },
            {
                id: 'num-partial-src',
                agent: 'FinanceAgent',
                claim: 'Valid math with inaccessible source',
                claimType: 'numerical',
                numericValue: 100,
                unit: 'USD',
                sourceUrls: ['https://example.com/locked'],
                numericalCheck: { kind: 'exact_value', expected: 100, actual: 100 },
            },
            {
                id: 'strat-unverifiable',
                agent: 'VanguardAgent',
                claim: 'Diversify suppliers',
                claimType: 'strategic',
            },
            {
                id: 'strat-verified',
                agent: 'VanguardAgent',
                claim: 'Supply diversification reduces disruption',
                claimType: 'strategic',
                sourceUrls: ['https://example.com/ok'],
            },
        ],
    });

    const byId = new Map(report.results.map(r => [r.claimId, r]));
    assert.equal(byId.get('comp-bad-range')?.status, 'CONTRADICTORY');
    assert.equal(byId.get('fmea-missing-d')?.status, 'UNVERIFIABLE');
    assert.equal(byId.get('fmea-bad-s')?.status, 'CONTRADICTORY');
    assert.equal(byId.get('exact-missing')?.status, 'UNVERIFIABLE');
    assert.equal(byId.get('exact-nan')?.status, 'CONTRADICTORY');
    assert.equal(byId.get('num-partial-src')?.status, 'PARTIALLY_VERIFIED');
    assert.equal(byId.get('strat-unverifiable')?.status, 'UNVERIFIABLE');
    assert.equal(byId.get('strat-verified')?.status, 'VERIFIED');
});

test('Adversarial: free-text numericValue contradiction is flagged even without structured numericalCheck', () => {
    const report = verifyClaims({
        sources: [
            {
                url: 'https://sec.gov/Archives/edgar/data/10k',
                title: 'SEC 10-K',
                content: 'Apple FY2025 revenue was 391 billion and gross margin was 46.2 percent.',
                accessible: true,
            },
        ],
        claims: [
            {
                id: 'adv-match',
                agent: 'FinanceAgent',
                claim: 'Revenue reached 391 billion.',
                claimType: 'numerical',
                numericValue: 391,
                unit: 'USD_B',
                sourceUrls: ['https://sec.gov/Archives/edgar/data/10k'],
            },
            {
                id: 'adv-hallucinated',
                agent: 'FinanceAgent',
                claim: 'Revenue reached 999 billion.',
                claimType: 'numerical',
                numericValue: 999,
                unit: 'USD_B',
                sourceUrls: ['https://sec.gov/Archives/edgar/data/10k'],
            },
        ],
    });
    assert.equal(report.summary.verifiedCount, 1);
    assert.equal(report.summary.contradictoryCount, 1);
});

test('Adversarial: free-text numericValue handles decimals, negative numbers, percentages, and inaccessible sources', () => {
    const report = verifyClaims({
        sources: [
            {
                url: 'https://sec.gov/Archives/edgar/data/q4',
                title: 'Q4 2025 Filing',
                content: 'In 2025, net margin was -12.5% and operating cash flow reached 1,250.75 million.',
                accessible: true,
            },
            {
                url: 'https://sec.gov/Archives/edgar/data/locked',
                title: 'Locked Filing',
                content: 'Confidential 999',
                accessible: false,
            },
        ],
        claims: [
            {
                id: 'adv-neg-decimal',
                agent: 'FinanceAgent',
                claim: 'Net margin was -12.5% in 2025.',
                claimType: 'numerical',
                numericValue: -12.5,
                unit: 'percent',
                sourceUrls: ['https://sec.gov/Archives/edgar/data/q4'],
            },
            {
                id: 'adv-comma-decimal',
                agent: 'FinanceAgent',
                claim: 'Operating cash flow was 1250.75 million.',
                claimType: 'numerical',
                numericValue: 1250.75,
                unit: 'USD_M',
                sourceUrls: ['https://sec.gov/Archives/edgar/data/q4'],
            },
            {
                id: 'adv-inaccessible',
                agent: 'FinanceAgent',
                claim: 'Confidential metric was 999.',
                claimType: 'numerical',
                numericValue: 999,
                unit: 'USD',
                sourceUrls: ['https://sec.gov/Archives/edgar/data/locked'],
            },
        ],
    });
    assert.equal(report.summary.verifiedCount, 2);
    assert.equal(report.summary.unverifiableCount, 1);
});
