import test from 'node:test';
import assert from 'node:assert/strict';

import { fetchFromDataFabric } from '../src/dataFabric/index.js';
import { runBloombergAgent } from '../src/agents/bloombergAgent.js';
import { runBlackRockAgent } from '../src/agents/blackrockAgent.js';
import { runVanguardAgent } from '../src/agents/vanguardAgent.js';
import { runEcosystemAgent } from '../src/agents/ecosystemAgent.js';
import { baseFallback, runModuleAgent } from '../src/agents/moduleAgent.js';
import { forecastingPersona } from '../src/agents/personas/forecasting.js';
import { riskPersona } from '../src/agents/personas/risk.js';
import { financePersona } from '../src/agents/personas/finance.js';
import { marketPersona } from '../src/agents/personas/market.js';
import { advisorPersona } from '../src/agents/personas/advisor.js';
import { sentimentPersona } from '../src/agents/personas/sentiment.js';
import { twinPersona } from '../src/agents/personas/twin.js';

test('Connector failure / unconfigured connector never returns fake rows', async () => {
    const res = await fetchFromDataFabric('snowflake', 'SELECT 1', '00000000-0000-0000-0000-000000000001');
    assert.equal(res.connected, false);
    assert.equal(res.retrieved, false);
    assert.deepEqual(res.rows, []);
    assert.equal(res.rowCount, 0);
});

test('Core simulation agents reject with explicit error when LLM is unavailable instead of returning fake scores', async () => {
    const params = {
        companyName: 'Acme Test',
        industry: 'SaaS',
        competitor: 'Direct Rival',
        priority: 'Retention',
        geography: 'Global',
        primaryThreat: 'Pricing',
        businessModel: 'B2B',
        revenueRange: '$1M-$5M',
        riskTolerance: 'Moderate',
        timeHorizon: '12 months',
        growthStage: 'Growth',
        companySize: '50',
    };

    await assert.rejects(() => runBloombergAgent('', params));
    await assert.rejects(() =>
        runBlackRockAgent(
            '',
            { headline: 'h', threats: [], market_velocity: 0, raw_summary: 's' },
            params
        )
    );
    await assert.rejects(() =>
        runVanguardAgent(
            { headline: 'h', threats: [], market_velocity: 0, raw_summary: 's' },
            { rpn: 0, risk_category: 'NONE', ripple_effects: [], capital_recommendation: '', mermaid_graph_code: '', raw_analysis: '' },
            params
        )
    );

    const eco = await runEcosystemAgent('', params);
    assert.deepEqual(eco.suppliers, []);
    assert.deepEqual(eco.competitors, []);
    assert.deepEqual(eco.financial_projection, []);
    assert.deepEqual(eco.market_share, []);
});

test('All module personas return insufficient-data state with zero confidence and no fake forecasts when LLM is unavailable', async () => {
    const personas = [
        forecastingPersona,
        riskPersona,
        financePersona,
        marketPersona,
        advisorPersona,
        sentimentPersona,
        twinPersona,
    ];

    for (const p of personas) {
        const fb = p.fallback('Acme Test', 'SaaS');
        assert.deepEqual(fb.kpis, [], `${p.module} fallback should have empty kpis`);
        assert.deepEqual(fb.scenarios, [], `${p.module} fallback should have empty scenarios`);
        assert.equal(fb.confidence.overall, 0, `${p.module} fallback should have 0 overall confidence`);
        assert.equal(
            JSON.stringify(fb).includes('Rival Alpha'),
            false,
            `${p.module} fallback must not contain Rival Alpha`
        );
    }

    const base = baseFallback('test', 'Test Module', 'Acme Test', {});
    assert.equal(base.confidence.overall, 0);
    assert.deepEqual(base.kpis, []);

    const out = await runModuleAgent(forecastingPersona, {
        companyName: 'Acme Test',
        industry: 'SaaS',
    });
    assert.equal(out.confidence.overall, 0);
    assert.deepEqual(out.kpis, []);
    assert.deepEqual((out.charts as any)?.projection, []);
});


test('decisionScoring rejects when LLM is unavailable instead of returning hardcoded 65/70/50/75 scores', async () => {
    const { scoreDecision } = await import('../src/engines/decisionScoring.js');
    await assert.rejects(() =>
        scoreDecision('Test query', [{ agent: 'test' }], 'summary')
    );
});

test('simulationEngine rejects when LLM is unavailable instead of returning fake systemStability 0.7', async () => {
    const { runSimulation } = await import('../src/engines/simulationEngine.js');
    await assert.rejects(() =>
        runSimulation('Test query', [{ agent: 'test' }])
    );
});
