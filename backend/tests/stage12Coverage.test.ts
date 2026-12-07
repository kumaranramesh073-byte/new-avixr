import test from 'node:test';
import assert from 'node:assert/strict';

import { scoreDecision } from '../src/engines/decisionScoring.js';
import { runSimulation } from '../src/engines/simulationEngine.js';
import { callGroq } from '../src/groq.js';
import { config } from '../src/config.js';
import { runBloombergAgent } from '../src/agents/bloombergAgent.js';
import { runBlackRockAgent } from '../src/agents/blackrockAgent.js';
import { runVanguardAgent } from '../src/agents/vanguardAgent.js';
import { runEcosystemAgent } from '../src/agents/ecosystemAgent.js';
import { runModuleAgent } from '../src/agents/moduleAgent.js';
import { forecastingPersona } from '../src/agents/personas/forecasting.js';
import {
    weightedAverage,
    roundTo,
    computeDecisionComposite,
} from '../src/utils/math.js';

function withMockedFetch(
    handler: (url: string, init?: RequestInit) => Promise<Response> | Response,
    fn: () => Promise<void>
): Promise<void> {
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = typeof input === 'string' ? input : input.toString();
        return handler(url, init);
    }) as typeof fetch;
    return fn().finally(() => {
        globalThis.fetch = originalFetch;
    });
}

function llmJsonResponse(content: string): Response {
    return new Response(
        JSON.stringify({ choices: [{ message: { content } }] }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
    );
}

const baseParams = {
    companyName: 'Acme Corp',
    industry: 'Manufacturing',
    competitor: 'Direct Rival',
    priority: 'Supply Chain',
    geography: 'Global',
    primaryThreat: 'Input Costs',
    businessModel: 'B2B',
    revenueRange: '$10M-$50M',
    riskTolerance: 'Moderate',
    timeHorizon: '12 Months',
    growthStage: 'Scale',
    companySize: '50-200',
};

test('math.ts remaining edge branches: null weightedEntry, negative roundTo, and decimals=0 -0', () => {
    assert.throws(() => weightedAverage([null as any]), /must be a finite number/);
    assert.equal(Object.is(roundTo(-0.4, 0), -0), false);
    assert.equal(roundTo(-0.4, 0), 0);
    assert.equal(roundTo(-1.236, 2), -1.24);
    assert.equal(
        computeDecisionComposite({ confidence: 0, impact: 0, urgency: 0, feasibility: 0 }).rank,
        'DEPRIORITIZE'
    );
});

test('decisionScoring: valid JSON, deterministic composite/rank, boundary ranks (39,40,59,60,79,80), and error paths', async () => {
    // Valid LLM response where LLM gives wrong compositeScore/rank — backend must override deterministically
    await withMockedFetch(
        () =>
            llmJsonResponse(
                JSON.stringify({
                    confidence: { score: 80, rationale: 'Strong' },
                    impact: { score: 90, rationale: 'High' },
                    urgency: { score: 70, rationale: 'Near-term' },
                    feasibility: { score: 85, rationale: 'Ready' },
                    compositeScore: 12,
                    rank: 'DEPRIORITIZE',
                    recommendation: 'Proceed',
                    executiveSummary: 'Summary',
                    strategies: [],
                })
            ),
        async () => {
            const res = await scoreDecision('Test query', [{ a: 1 }], 'sim summary');
            assert.equal(res.compositeScore, 83);
            assert.equal(res.rank, 'EXECUTE_NOW');
        }
    );

    // Boundary ranks: 39, 40, 59, 60, 79, 80
    const boundaries: Array<[number, string]> = [
        [39, 'DEPRIORITIZE'],
        [40, 'MONITOR_AND_WAIT'],
        [59, 'MONITOR_AND_WAIT'],
        [60, 'PLAN_AND_EXECUTE'],
        [79, 'PLAN_AND_EXECUTE'],
        [80, 'EXECUTE_NOW'],
    ];
    for (const [score, expectedRank] of boundaries) {
        await withMockedFetch(
            () =>
                llmJsonResponse(
                    JSON.stringify({
                        confidence: { score, rationale: 'r' },
                        impact: { score, rationale: 'r' },
                        urgency: { score, rationale: 'r' },
                        feasibility: { score, rationale: 'r' },
                        compositeScore: 0,
                        rank: 'DEPRIORITIZE',
                        recommendation: 'r',
                        executiveSummary: 's',
                        strategies: [],
                    })
                ),
            async () => {
                const res = await scoreDecision('Boundary', [], 's');
                assert.equal(res.compositeScore, score);
                assert.equal(res.rank, expectedRank);
            }
        );
    }

    // Malformed JSON -> throws (no hardcoded 65/70/50/75 fallback)
    await withMockedFetch(
        () => llmJsonResponse('not valid json {{{'),
        async () => {
            await assert.rejects(() => scoreDecision('Bad JSON', [], 's'), /invalid or unparseable JSON/);
        }
    );

    // Empty response -> throws
    await withMockedFetch(
        () => llmJsonResponse(''),
        async () => {
            await assert.rejects(() => scoreDecision('Empty', [], 's'), /invalid or unparseable JSON/);
        }
    );

    // Missing / non-finite dimension values -> throws
    await withMockedFetch(
        () =>
            llmJsonResponse(
                JSON.stringify({
                    confidence: { score: null, rationale: 'r' },
                    impact: { score: 50, rationale: 'r' },
                    urgency: { score: 50, rationale: 'r' },
                    feasibility: { score: 50, rationale: 'r' },
                })
            ),
        async () => {
            await assert.rejects(() => scoreDecision('Missing dim', [], 's'));
        }
    );

    // Provider 500 error -> throws
    await withMockedFetch(
        () => new Response('Internal Server Error', { status: 500 }),
        async () => {
            await assert.rejects(() => scoreDecision('500', [], 's'), /Groq API call failed/);
        }
    );

    // Timeout (AbortError) -> throws
    await withMockedFetch(
        () => {
            const err = new Error('The operation was aborted');
            err.name = 'AbortError';
            throw err;
        },
        async () => {
            await assert.rejects(() => scoreDecision('Timeout', [], 's'), /timed out/);
        }
    );
});

test('simulationEngine: valid causal JSON, malformed JSON returns systemStability 0, and provider failure rejects', async () => {
    await withMockedFetch(
        () =>
            llmJsonResponse(
                JSON.stringify({
                    causalChain: [{ from: 'A', to: 'B', mechanism: 'M', strength: 'strong' }],
                    rippleEffects: [{ trigger: 'T', primaryImpact: 'P', secondaryImpact: 'S', timeHorizon: '30d' }],
                    systemStability: 0.82,
                    criticalPaths: ['A -> B'],
                    summary: 'Valid causal graph',
                })
            ),
        async () => {
            const res = await runSimulation('Supply shock', [{ agent: 'risk' }]);
            assert.equal(res.systemStability, 0.82);
            assert.equal(res.causalChain.length, 1);
            assert.equal(res.criticalPaths[0], 'A -> B');
        }
    );

    await withMockedFetch(
        () => llmJsonResponse('invalid json'),
        async () => {
            const res = await runSimulation('Bad JSON', [{ agent: 'risk' }]);
            assert.equal(res.systemStability, 0);
            assert.deepEqual(res.causalChain, []);
            assert.deepEqual(res.rippleEffects, []);
        }
    );

    await withMockedFetch(
        () => new Response('Unavailable', { status: 503 }),
        async () => {
            await assert.rejects(() => runSimulation('503', [{ agent: 'risk' }]), /Groq API call failed/);
        }
    );
});

test('Core agents (Bloomberg, BlackRock, Vanguard, Ecosystem, Module): valid JSON, malformed JSON, NaN/Infinity, and timeouts', async () => {
    // 1. Valid mocked responses
    await withMockedFetch(
        () =>
            llmJsonResponse(
                JSON.stringify({
                    headline: 'Steel prices up 4%',
                    threats: [{ signal: 'Input cost spike', severity: 'high', timestamp: '2026-12-01' }],
                    market_velocity: 64,
                    raw_summary: 'Observed steel index rise.',
                })
            ),
        async () => {
            const b = await runBloombergAgent('Steel index up 4%', baseParams);
            assert.equal(b.market_velocity, 64);
            assert.equal(b.threats.length, 1);
        }
    );

    await withMockedFetch(
        () =>
            llmJsonResponse(
                JSON.stringify({
                    rpn: 55,
                    risk_category: 'MODERATE',
                    ripple_effects: ['Margin pressure'],
                    capital_recommendation: 'Hold 10% buffer',
                    mermaid_graph_code: '```mermaid\ngraph TD\n  A-->B\n```',
                    raw_analysis: 'Risk analysis',
                })
            ),
        async () => {
            const br = await runBlackRockAgent(
                'data',
                {
                    headline: 'h',
                    threats: [{ signal: 'Input cost spike', severity: 'high', timestamp: '2026-12-01' }],
                    market_velocity: 64,
                    raw_summary: 's',
                },
                baseParams
            );
            assert.equal(br.rpn, 55);
            assert.ok(br.mermaid_graph_code.includes('graph TD'));
        }
    );

    await withMockedFetch(
        () =>
            llmJsonResponse(
                JSON.stringify({
                    stability_score: 73,
                    long_term_outlook: 'Stable',
                    actions: [{ step: 'Hedge', rationale: 'Cost control', timeline: 'Q1' }],
                    grounding_statement: 'Disciplined execution',
                })
            ),
        async () => {
            const vg = await runVanguardAgent(
                { headline: 'h', threats: [], market_velocity: 64, raw_summary: 's' },
                {
                    rpn: 55,
                    risk_category: 'MODERATE',
                    ripple_effects: ['Margin pressure'],
                    capital_recommendation: 'c',
                    mermaid_graph_code: 'g',
                    raw_analysis: 'a',
                },
                baseParams
            );
            assert.equal(vg.stability_score, 73);
            assert.equal(vg.actions.length, 1);
        }
    );

    // 2. Ecosystem valid JSON with array mermaid and missing optional arrays -> empty arrays (never fake AWS/Stripe)
    await withMockedFetch(
        () =>
            llmJsonResponse(
                JSON.stringify({
                    suppliers: [{ name: 'Real Supplier', category: 'Raw', region: 'IN', dependency: 120, risk: 'high', note: 'n' }],
                    competitors: [{ name: 'Real Competitor', positioning: 'p', threat: -5, momentum: 'stable', recent_move: 'm', note: 'n' }],
                    supply_chain_mermaid: ['```mermaid', 'graph LR', '  A-->B', '```'],
                })
            ),
        async () => {
            const eco = await runEcosystemAgent('data', baseParams);
            assert.equal(eco.suppliers[0].dependency, 100);
            assert.equal(eco.competitors[0].threat, 0);
            assert.deepEqual(eco.financial_projection, []);
            assert.equal(eco.market_share.length, 0);
            assert.ok(eco.supply_chain_mermaid.includes('graph LR'));
        }
    );

    // 3. Invalid JSON / NaN in core agents -> reject explicitly
    await withMockedFetch(
        () => llmJsonResponse('bad json'),
        async () => {
            await assert.rejects(() => runBloombergAgent('', baseParams), /invalid or empty JSON/);
            await assert.rejects(
                () => runBlackRockAgent('', { headline: 'h', threats: [], market_velocity: 0, raw_summary: 's' }, baseParams),
                /invalid or empty JSON/
            );
            await assert.rejects(
                () =>
                    runVanguardAgent(
                        { headline: 'h', threats: [], market_velocity: 0, raw_summary: 's' },
                        { rpn: 0, risk_category: 'N', ripple_effects: [], capital_recommendation: 'c', mermaid_graph_code: 'g', raw_analysis: 'a' },
                        baseParams
                    ),
                /invalid or empty JSON/
            );
        }
    );

    await withMockedFetch(
        () => llmJsonResponse(JSON.stringify({ headline: 'H', threats: [], market_velocity: 'Infinity', raw_summary: 'S' })),
        async () => {
            await assert.rejects(() => runBloombergAgent('', baseParams));
        }
    );

    // 4. ModuleAgent with valid JSON + Infinity confidence clamped safely to 0, plus alerts/opportunities/scenarios
    await withMockedFetch(
        () =>
            llmJsonResponse(
                JSON.stringify({
                    executive_summary: 'Grounded summary',
                    kpis: [{ label: 'Revenue', value: 100, unit: 'USD', trend: 'up' }],
                    alerts: [{ severity: 'high', title: 'Cost spike', probability: 150, timeline: '30d', impact: 'Margin' }],
                    opportunities: [{ title: 'Expansion', potential: -10, note: 'n' }],
                    scenarios: [{ name: 'Base', revenue_impact: '+2%', risk_index: 45, note: 'n', recommended: true }],
                    confidence: { overall: Infinity, data_quality: 80, signal_strength: 70, scenario_stability: 60 },
                    ripple_mermaid: ['```mermaid', 'graph LR', '  A-->B', '```'],
                })
            ),
        async () => {
            const out = await runModuleAgent(forecastingPersona, { companyName: 'Acme Corp', industry: 'SaaS' });
            assert.equal(out.executive_summary, 'Grounded summary');
            assert.equal(out.confidence.overall, 0);
            assert.equal(out.confidence.data_quality, 0);
            assert.equal(out.alerts[0].probability, 100);
            assert.equal(out.opportunities[0].potential, 0);
            assert.equal(out.scenarios[0].risk_index, 45);
            assert.ok(out.ripple_mermaid.includes('graph LR'));
        }
    );

    // 5. EcosystemAgent normalizes missing mermaid / non-array fields without injecting fake data
    await withMockedFetch(
        () => llmJsonResponse(JSON.stringify({ suppliers: 'invalid', competitors: null, supply_chain_mermaid: 123 })),
        async () => {
            const eco = await runEcosystemAgent('', baseParams);
            assert.deepEqual(eco.suppliers, []);
            assert.deepEqual(eco.competitors, []);
            assert.equal(eco.supply_chain_mermaid, '');
        }
    );
});

test('Reasoning model support (openai/gpt-oss-120b): sets reasoning_effort=low, boosts max_tokens, and parses think/fenced JSON', async () => {
    const prevModel = config.model;
    const prevProvider = config.llmProvider;
    const capturedBodies: Array<Record<string, unknown>> = [];

    (config as { model: string }).model = 'openai/gpt-oss-120b';
    (config as { llmProvider: string }).llmProvider = 'groq';

    try {
        await withMockedFetch(
            (_url, init) => {
                if (typeof init?.body === 'string') {
                    capturedBodies.push(JSON.parse(init.body));
                }
                return llmJsonResponse(
                    '<think>brief reasoning</think>\nHere is the scoring JSON:\n```json\n' +
                        JSON.stringify({
                            confidence: { score: 80, rationale: 'r' },
                            impact: { score: 75, rationale: 'r' },
                            urgency: { score: 70, rationale: 'r' },
                            feasibility: { score: 85, rationale: 'r' },
                            compositeScore: 0,
                            rank: 'DEPRIORITIZE',
                            recommendation: 'Proceed carefully',
                            executiveSummary: 'Reasoning model test ok',
                            strategies: [],
                        }) +
                        '\n```'
                );
            },
            async () => {
                const res = await scoreDecision('Reasoning test', [{ agent: 'test' }], 'summary');
                assert.equal(res.rank, 'PLAN_AND_EXECUTE');
                assert.equal(res.compositeScore, 77);
            }
        );

        assert.equal(capturedBodies.length, 1);
        assert.equal(capturedBodies[0].model, 'openai/gpt-oss-120b');
        assert.equal(capturedBodies[0].reasoning_effort, 'low');
        assert.ok(Number(capturedBodies[0].max_tokens) >= 1600);

        // Also verify callGroq enforces >=1600 floor even if caller passes smaller maxTokens (e.g. 500)
        capturedBodies.length = 0;
        await withMockedFetch(
            (_url, init) => {
                if (typeof init?.body === 'string') {
                    capturedBodies.push(JSON.parse(init.body));
                }
                return llmJsonResponse(
                    '<think>causal chain check</think>\n```json\n' +
                        JSON.stringify({
                            causalChain: [{ from: 'Price Cut', to: 'Churn', strength: 0.6, direction: 'negative', lag: '30d' }],
                            rippleEffects: [],
                            systemStability: 0.72,
                            criticalPaths: ['Price -> Margin'],
                            summary: 'Causal JSON extracted cleanly',
                        }) +
                        '\n```'
                );
            },
            async () => {
                await callGroq('sys', 'usr', 500);
                const sim = await runSimulation('Price cut', [{ agent: 'comp' }]);
                assert.equal(sim.systemStability, 0.72);
                assert.equal(sim.causalChain.length, 1);
            }
        );

        assert.equal(capturedBodies.length, 2);
        assert.equal(capturedBodies[0].max_tokens, 1600);
        assert.equal(capturedBodies[0].reasoning_effort, 'low');
        assert.equal(capturedBodies[1].max_tokens, 1600);
        assert.equal(capturedBodies[1].reasoning_effort, 'low');
    } finally {
        (config as { model: string }).model = prevModel;
        (config as { llmProvider: string }).llmProvider = prevProvider;
    }
});
