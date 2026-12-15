import test from 'node:test';
import assert from 'node:assert/strict';

import {
    assessFmeaItem,
    assessFmeaRegister,
    calculateFmeaRpn,
    classifyFmeaPriority,
    FMEA_SCALE_DEFINITIONS,
    validateFmeaRating,
} from '../src/utils/fmea.js';
import { runBlackRockAgent } from '../src/agents/blackrockAgent.js';

function withMockedFetch(
    handler: () => Promise<Response> | Response,
    fn: () => Promise<void>
): Promise<void> {
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async () => handler()) as typeof fetch;
    return fn().finally(() => {
        globalThis.fetch = originalFetch;
    });
}

test('FMEA scale definitions explicitly document 1-10 ratings and Detection direction', () => {
    assert.ok(FMEA_SCALE_DEFINITIONS.detection.direction.includes('HARDER to detect'));
    assert.equal(FMEA_SCALE_DEFINITIONS.severity.bands.length, 3);
    assert.equal(FMEA_SCALE_DEFINITIONS.occurrence.bands.length, 3);
    assert.equal(FMEA_SCALE_DEFINITIONS.detection.bands.length, 3);
});

test('calculateFmeaRpn computes deterministic S x O x D across min, max, and priority boundaries', () => {
    const min = calculateFmeaRpn({ severity: 1, occurrence: 1, detection: 1 });
    assert.deepEqual(min, {
        severity: 1,
        occurrence: 1,
        detection: 1,
        rpn: 1,
        priority: 'LOW',
        normalizedRpn100: 0,
    });

    const max = calculateFmeaRpn({ severity: 10, occurrence: 10, detection: 10 });
    assert.deepEqual(max, {
        severity: 10,
        occurrence: 10,
        detection: 10,
        rpn: 1000,
        priority: 'CRITICAL',
        normalizedRpn100: 100,
    });

    // Deterministic repeated execution
    const r1 = calculateFmeaRpn({ severity: 8, occurrence: 5, detection: 7 });
    const r2 = calculateFmeaRpn({ severity: 8, occurrence: 5, detection: 7 });
    assert.deepEqual(r1, r2);
    assert.equal(r1.rpn, 280);
    assert.equal(r1.priority, 'HIGH');
    assert.equal(r1.normalizedRpn100, 28);

    // Threshold boundaries
    assert.equal(classifyFmeaPriority(99), 'LOW');
    assert.equal(classifyFmeaPriority(100), 'MODERATE');
    assert.equal(classifyFmeaPriority(249), 'MODERATE');
    assert.equal(classifyFmeaPriority(250), 'HIGH');
    assert.equal(classifyFmeaPriority(499), 'HIGH');
    assert.equal(classifyFmeaPriority(500), 'CRITICAL');
});

test('FMEA validation rejects missing, null, non-integer, out-of-range, NaN, and Infinity values', () => {
    assert.throws(() => calculateFmeaRpn(null as any), /must be an object/);
    assert.throws(() => classifyFmeaPriority(0), /between 1 and 1000/);
    assert.throws(() => classifyFmeaPriority(1001), /between 1 and 1000/);

    for (const bad of [0, -1, 11, 5.5, NaN, Infinity, -Infinity, null as any, undefined as any, '5' as any]) {
        assert.throws(() => validateFmeaRating(bad, 'severity'));
    }
});

test('assessFmeaItem and assessFmeaRegister handle missing evidence/ratings honestly without fabrication', () => {
    const valid = assessFmeaItem({
        failureMode: 'Single-cloud region outage',
        failureEffect: 'API downtime across customer workspaces',
        potentialCause: 'Lack of active-active failover',
        severity: 9,
        severityRationale: 'Stops core product availability',
        occurrence: 3,
        occurrenceRationale: 'Rare cloud region failure',
        detection: 4,
        detectionRationale: 'Health probes alert within 5 minutes',
        sourceReferences: ['https://status.aws.amazon.com/'],
    });
    assert.equal(valid.available, true);
    if (valid.available) {
        assert.equal(valid.rpn, 108);
        assert.equal(valid.priority, 'MODERATE');
        assert.deepEqual(valid.sourceReferences, ['https://status.aws.amazon.com/']);
    }

    // Missing rationales and invalid detection -> unavailable (never defaults to 0)
    const missing = assessFmeaItem({
        failureMode: 'Supplier delay',
        failureEffect: 'Stockout',
        potentialCause: 'Single vendor',
        severity: 7,
        severityRationale: 'Revenue loss',
        occurrence: 5,
        occurrenceRationale: '',
        detection: 12,
        detectionRationale: 'Manual check',
    });
    assert.equal(missing.available, false);
    if (!missing.available) {
        assert.ok(missing.missingOrInvalidFields.includes('occurrenceRationale'));
        assert.ok(missing.missingOrInvalidFields.includes('detection'));
    }

    assert.equal(assessFmeaItem(null).available, false);
    assert.equal(assessFmeaRegister([]).available, false);
    assert.equal(assessFmeaRegister([missing]).available, false);

    const register = assessFmeaRegister([valid, missing]);
    assert.equal(register.available, true);
    assert.equal(register.availableCount, 1);
    assert.equal(register.unavailableCount, 1);
    assert.equal(register.maxRpn, 108);
    assert.equal(register.meanRpn, 108);
    assert.equal(register.highestPriority, 'MODERATE');
});

test('BlackRock agent integrates deterministic FMEA scoring backward-compatibly using mocked LLM output', async () => {
    const bloomberg = {
        headline: 'Supply chain bottleneck',
        threats: [{ signal: 'Port congestion', severity: 'high', timestamp: '2026-12-01' }],
        market_velocity: 70,
        raw_summary: 'Port delays reported.',
    };
    const params = {
        companyName: 'Acme Corp',
        industry: 'Manufacturing',
        businessModel: 'B2B',
        revenueRange: '$10M',
        riskTolerance: 'Moderate',
        timeHorizon: '12M',
        growthStage: 'Scale',
        competitor: 'Rival',
    };

    // Mock LLM returning valid fmea_items + backward-compatible 0-100 rpn
    await withMockedFetch(
        () =>
            new Response(
                JSON.stringify({
                    choices: [
                        {
                            message: {
                                content: JSON.stringify({
                                    rpn: 68,
                                    risk_category: 'HIGH EXPOSURE',
                                    ripple_effects: ['Delayed shipments'],
                                    capital_recommendation: 'Add buffer stock',
                                    mermaid_graph_code: 'graph TD\n  A-->B',
                                    raw_analysis: 'Elevated supply chain exposure.',
                                    fmea_items: [
                                        {
                                            failureMode: 'Port delay',
                                            failureEffect: 'Missed SLA',
                                            potentialCause: 'Single shipping lane',
                                            severity: 8,
                                            severityRationale: 'Direct SLA penalties',
                                            occurrence: 6,
                                            occurrenceRationale: 'Frequent seasonal congestion',
                                            detection: 5,
                                            detectionRationale: 'Weekly logistics tracking',
                                        },
                                    ],
                                }),
                            },
                        },
                    ],
                }),
                { status: 200, headers: { 'Content-Type': 'application/json' } }
            ),
        async () => {
            const out = await runBlackRockAgent('Port delays', bloomberg, params);
            assert.equal(out.rpn, 68);
            assert.equal(out.risk_category, 'HIGH EXPOSURE');
            assert.equal(out.fmea?.available, true);
            assert.equal(out.fmea?.maxRpn, 240); // 8 * 6 * 5 = 240
            assert.equal(out.fmea?.highestPriority, 'MODERATE');
        }
    );
});


test('RiskSynthesis extracts fmea_items, ignores LLM-supplied RPN, and handles missing items honestly', async () => {
    const { extractAndAssessRiskFmea, executeRiskSynthesis } = await import('../src/agents/riskSynthesis.js');
    const { FMEA_PRIORITY_THRESHOLDS } = await import('../src/utils/fmea.js');

    assert.equal(FMEA_PRIORITY_THRESHOLDS.length, 4);
    assert.deepEqual(FMEA_PRIORITY_THRESHOLDS.map(b => b.priority), ['LOW', 'MODERATE', 'HIGH', 'CRITICAL']);

    // Empty / prose-only output -> unavailable (never fabricates FMEA scores)
    assert.equal(extractAndAssessRiskFmea('').available, false);
    assert.equal(extractAndAssessRiskFmea('Narrative risk summary without JSON.').available, false);

    // Fenced JSON where LLM tries to inject bogus rpn: 999 -> backend computes 7 * 4 * 6 = 168
    const proseWithFmea = `Risk report.\n\`\`\`json\n${JSON.stringify({
        fmea_items: [
            {
                failureMode: 'Vendor insolvency',
                failureEffect: 'Production halt',
                potentialCause: 'Single-source supplier',
                severity: 7,
                severityRationale: 'Major production disruption',
                occurrence: 4,
                occurrenceRationale: 'Elevated credit stress',
                detection: 6,
                detectionRationale: 'Quarterly financial review only',
                rpn: 999,
            },
        ],
    })}\n\`\`\``;

    const extracted = extractAndAssessRiskFmea(proseWithFmea);
    assert.equal(extracted.available, true);
    assert.equal(extracted.maxRpn, 168);
    assert.equal(extracted.highestPriority, 'MODERATE');

    // Full executeRiskSynthesis with mocked LLM
    await withMockedFetch(
        () =>
            new Response(
                JSON.stringify({ choices: [{ message: { content: proseWithFmea } }] }),
                { status: 200, headers: { 'Content-Type': 'application/json' } }
            ),
        async () => {
            const res = await executeRiskSynthesis('Supply risk', {
                id: 'step-1',
                agent: 'RiskSynthesis',
                title: 'Risk Audit',
                description: 'Evaluate supplier failure modes',
                type: 'research',
                dataSource: 'unconfigured',
            });
            const data = res.data as any;
            assert.equal(typeof data.summary, 'string');
            assert.equal(data.fmea?.available, true);
            assert.equal(data.fmea?.maxRpn, 168);
        }
    );
});
