/* ═══════════════════════════════════════════════════════════════════════════
   Q-SIMUTRON — Market Intelligence & Brain Offline Tests
   100% offline: mocks external HTTP APIs and LLM engines; uses in-memory store.
   Never calls live external providers or touches live Supabase.
   ═══════════════════════════════════════════════════════════════════════════ */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import test from 'node:test';
import express from 'express';
import { createMarketIntelligenceRouter } from '../src/routes/marketIntelligence.js';
import {
    CompetitorForecastingService,
    GdeltNewsAdapter,
    HiringWeakSignalAdapter,
    InMemoryMarketIntelligenceStore,
    MarketIngestionWorker,
    MarketNewsIngestionService,
    NewsApiAdapter,
    PatentWeakSignalAdapter,
    ResearchWeakSignalAdapter,
    SupabaseMarketIntelligenceStore,
    collectAllWeakSignals,
    deduplicateAndClusterArticles,
    scoreEventAgainstBusinessDna,
    simulateMarketEvent,
    type MarketTenantContext,
} from '../src/services/marketIntelligence/index.js';

const TENANT_A: MarketTenantContext = {
    organizationId: '11111111-1111-4111-8111-111111111111',
    userId: 'user-a-1',
    role: 'user',
};

const TENANT_B: MarketTenantContext = {
    organizationId: '22222222-2222-4222-8222-222222222222',
    userId: 'user-b-1',
    role: 'user',
};

test('News ingestion: GDELT retry on 429, NewsAPI unconfigured rejection, recovery, and retention pruning', async () => {
    const store = new InMemoryMarketIntelligenceStore();
    let gdeltCalls = 0;

    const gdelt = new GdeltNewsAdapter({
        maxRetries: 2,
        sleepFn: async () => {},
        fetchFn: async () => {
            gdeltCalls += 1;
            if (gdeltCalls === 1) {
                return new Response('rate limit', { status: 429 });
            }
            return new Response(
                JSON.stringify({
                    articles: [
                        {
                            url: 'https://reuters.com/tech/acme-cloud-launch-2026',
                            title: 'Acme Cloud Launches Enterprise AI Pricing Tier',
                            seendate: '20261201T120000Z',
                            domain: 'reuters.com',
                            language: 'English',
                        },
                    ],
                }),
                { status: 200, headers: { 'Content-Type': 'application/json' } }
            );
        },
    });

    const newsApiUnconfigured = new NewsApiAdapter({ apiKey: '' });
    assert.equal(newsApiUnconfigured.isConfigured(), false);
    await assert.rejects(() => newsApiUnconfigured.fetchArticles({ query: 'cloud' }), /NEWSAPI_KEY/i);

    const service = new MarketNewsIngestionService({
        store,
        adapters: [gdelt, newsApiUnconfigured],
        retentionDays: 30,
    });

    // Simulate interrupted run recovery on startup
    await store.saveJobState({
        sourceName: 'gdelt',
        enabled: true,
        intervalMinutes: 60,
        retentionDays: 30,
        status: 'running',
        lastRunAt: '2026-12-01T10:00:00.000Z',
        lastSuccessAt: null,
        lastError: null,
        cursorState: {},
    });
    await service.recoverOnStartup();
    assert.equal((await store.getJobState('gdelt'))?.status, 'degraded');

    const res = await service.ingestFromSource(gdelt, 'Acme Cloud', {
        nowIso: '2026-12-02T12:00:00.000Z',
    });
    assert.equal(gdeltCalls, 2);
    assert.equal(res.run.status, 'completed');
    assert.equal(res.run.articlesFetched, 1);
    assert.equal((await store.getJobState('gdelt'))?.status, 'healthy');

    // Retention pruning removes expired items
    const pruned = await store.pruneExpiredNews('2027-02-01T00:00:00.000Z');
    assert.equal(pruned, 1);
});

test('Deduplication & Clustering: preserves independent sources, merges related events, separates unrelated events', async () => {
    const store = new InMemoryMarketIntelligenceStore();
    const res = await deduplicateAndClusterArticles(
        [
            {
                providerName: 'gdelt',
                providerItemId: 'g-1',
                title: 'RivalCorp Acquires CloudScale for Enterprise Expansion',
                summary: 'RivalCorp announced acquisition of CloudScale in North America.',
                url: 'https://reuters.com/business/rivalcorp-cloudscale-1',
                publishedAt: '2026-12-01T10:00:00.000Z',
            },
            {
                providerName: 'newsapi',
                providerItemId: 'n-1',
                title: 'RivalCorp Acquires CloudScale for Enterprise Expansion',
                summary: 'RivalCorp announced acquisition of CloudScale in North America.',
                url: 'https://bloomberg.com/news/rivalcorp-cloudscale-2',
                publishedAt: '2026-12-01T12:00:00.000Z',
            },
            {
                providerName: 'gdelt',
                providerItemId: 'g-2',
                title: 'Port Congestion Delays Semiconductor Shipments in East Asia',
                summary: 'Maritime freight bottlenecks impact chip supply chains.',
                url: 'https://ft.com/shipping/port-congestion-2026',
                publishedAt: '2026-12-01T14:00:00.000Z',
            },
        ],
        store,
        { nowIso: '2026-12-02T10:00:00.000Z' }
    );

    assert.equal(res.eventsCreatedCount, 2, 'Unrelated events must stay separate');
    assert.equal(res.deduplicatedCount, 1);

    const events = await store.listEvents(null, 10);
    const acqEvent = events.find((e) => e.canonicalTitle.includes('RivalCorp'));
    assert.ok(acqEvent);
    assert.equal(acqEvent.sourceCount, 2, 'Independent corroborating source must be preserved');
});

test('Business DNA Relevance & Event Simulation: scores relevance, runs simulation + Critic/Verifier, and enforces tenant isolation', async () => {
    const store = new InMemoryMarketIntelligenceStore();
    const clustered = await deduplicateAndClusterArticles(
        [
            {
                providerName: 'gdelt',
                title: 'RivalCorp Launches Discount Pricing in Cloud SaaS Market',
                summary: 'RivalCorp cut enterprise SaaS pricing in North America, creating competitive threat.',
                url: 'https://cnbc.com/rivalcorp-saas-pricing',
                publishedAt: '2026-12-01T15:00:00.000Z',
            },
        ],
        store,
        { organizationId: TENANT_A.organizationId, nowIso: '2026-12-02T10:00:00.000Z' }
    );

    const event = clustered.events[0];
    const dna = {
        companyName: 'AcmeCloud',
        industry: 'Cloud SaaS',
        productsServices: ['Enterprise SaaS Platform'],
        goals: ['Expand Enterprise Retention'],
        competitors: ['RivalCorp'],
        geographicMarkets: ['North America'],
    };

    const relevance = scoreEventAgainstBusinessDna(event, dna);
    assert.ok(relevance.relevanceScore >= 50);
    assert.ok(relevance.matchedAttributes.length >= 3);
    assert.ok(relevance.threats.length >= 1);

    const sim = await simulateMarketEvent(event.id, TENANT_A, dna, {
        store,
        runSimulationFn: async (_q, _ctx) => ({
            causalChain: [
                { from: 'RivalCorp Discount', to: 'Churn Risk', strength: 0.7, direction: 'positive', lag: '2 weeks' },
            ],
            rippleEffects: [
                { trigger: 'RivalCorp Discount', primaryImpact: 'Margin compression', secondaryEffects: ['Renewal pressure'], magnitude: 0.65 },
            ],
            systemStability: 0.68,
            criticalPaths: ['RivalCorp Discount -> Margin compression'],
            summary: 'Simulated scenario narrative',
        }),
        scoreDecisionFn: async () => ({
            confidence: { score: 72, label: 'Confidence', rationale: 'Multi-source event' },
            impact: { score: 70, label: 'Impact', rationale: 'Moderate revenue exposure' },
            urgency: { score: 68, label: 'Urgency', rationale: 'Near-term renewal cycle' },
            feasibility: { score: 74, label: 'Feasibility', rationale: 'Retention counter-offers viable' },
            compositeScore: 71,
            recommendation: 'Targeted enterprise renewal defense',
            executiveSummary: 'Balanced response required',
            rank: 'PLAN_AND_EXECUTE',
            strategies: [],
        }),
    });

    assert.equal(sim.eventId, event.id);
    assert.equal(sim.verificationReport.available, true);
    assert.ok(sim.verificationReport.summary.verifiedCount >= 2);
    assert.equal((await store.listEventSimulations(TENANT_A.organizationId, event.id)).length, 1);

    // Cross-tenant simulation denied
    await assert.rejects(
        () => simulateMarketEvent(event.id, TENANT_B, dna, { store }),
        /cross-tenant/i
    );
});

test('Weak-Signal Monitoring: Patent, Research, and Hiring adapters with failure/unconfigured honesty', async () => {
    const store = new InMemoryMarketIntelligenceStore();

    const patent = new PatentWeakSignalAdapter({
        apiKey: 'mock-patentsview-key',
        fetchFn: async () =>
            new Response(
                JSON.stringify({
                    patents: [
                        {
                            patent_id: '12345678',
                            patent_title: 'Autonomous Supply Chain Routing Neural Engine',
                            patent_date: '2026-11-15',
                            assignees: [{ assignee_organization: 'RivalCorp Inc.' }],
                            cpc_current: [{ cpc_group_title: 'G06Q Logistics' }],
                        },
                    ],
                }),
                { status: 200 }
            ),
    });

    const research = new ResearchWeakSignalAdapter({
        fetchFn: async () =>
            new Response(
                JSON.stringify({
                    results: [
                        {
                            id: 'https://openalex.org/W123',
                            title: 'Probabilistic Demand Forecasting at RivalCorp Lab',
                            publication_date: '2026-11-20',
                            doi: 'https://doi.org/10.1000/test',
                            authorships: [
                                {
                                    author: { display_name: 'A. Researcher' },
                                    institutions: [{ display_name: 'RivalCorp AI Lab' }],
                                },
                            ],
                            concepts: [{ display_name: 'Forecasting' }],
                        },
                    ],
                }),
                { status: 200 }
            ),
    });

    const hiring = new HiringWeakSignalAdapter({
        fetchFn: async () =>
            new Response(
                JSON.stringify({
                    jobs: [
                        {
                            id: 1,
                            title: 'Principal AI Platform Engineer',
                            updated_at: '2026-11-28T00:00:00Z',
                            location: { name: 'London, UK' },
                            departments: [{ name: 'Engineering' }],
                        },
                    ],
                }),
                { status: 200 }
            ),
    });

    const collected = await collectAllWeakSignals({
        store,
        organizationId: TENANT_A.organizationId,
        entity: 'RivalCorp',
        greenhouseBoardToken: 'rivalcorp',
        patentAdapter: patent,
        researchAdapter: research,
        hiringAdapter: hiring,
    });

    assert.equal(collected.savedCount, 3);
    assert.equal(collected.signals.length, 3);
    assert.ok(collected.signals.every((s) => s.disclaimer.includes('not a confirmed strategic decision')));

    // Unconfigured patent & hiring never fabricate
    const unconfPatent = await new PatentWeakSignalAdapter({ apiKey: '' }).collect(TENANT_A.organizationId, 'RivalCorp');
    assert.equal(unconfPatent.sourceStatus, 'unconfigured');
    assert.equal(unconfPatent.signals.length, 0);

    const unconfHiring = await new HiringWeakSignalAdapter().collect(TENANT_A.organizationId, 'RivalCorp');
    assert.equal(unconfHiring.sourceStatus, 'unconfigured');
    assert.equal(unconfHiring.signals.length, 0);
});

test('Competitor Forecasting: insufficient evidence withholding, base-rate update, versioning, and Brier calibration', async () => {
    const store = new InMemoryMarketIntelligenceStore();
    const svc = new CompetitorForecastingService(store);

    // Weak evidence (<2 items) -> insufficientEvidence=true, probabilityEstimate=null
    const weakForecast = await svc.createForecast(
        {
            competitorEntity: 'RivalCorp',
            predictedAction: 'Launch APAC Data Center',
            forecastHorizon: '6 months',
            observedFacts: ['1 job posting in Singapore'],
            supportingEvidence: [
                {
                    evidenceId: 'sig-1',
                    reference: 'Greenhouse SG role',
                    timestamp: '2026-12-01T00:00:00.000Z',
                    sourceType: 'hiring',
                },
            ],
        },
        TENANT_A
    );
    assert.equal(weakForecast.insufficientEvidence, true);
    assert.equal(weakForecast.probabilityEstimate, null);
    assert.equal(weakForecast.version, 1);

    // Strong evidence -> calibrated probability + version increment + Brier score
    const v2 = await svc.createForecast(
        {
            competitorEntity: 'RivalCorp',
            predictedAction: 'Launch APAC Data Center',
            forecastHorizon: '6 months',
            historicalBaseRate: 0.4,
            observedFacts: ['2 patent filings', 'APAC engineering hiring'],
            supportingEvidence: [
                {
                    evidenceId: 'sig-1',
                    reference: 'Greenhouse SG role',
                    timestamp: '2026-12-01T00:00:00.000Z',
                    sourceType: 'hiring',
                    signalStrength: 75,
                },
                {
                    evidenceId: 'sig-2',
                    reference: 'USPTO Patent US12345678',
                    timestamp: '2026-11-15T00:00:00.000Z',
                    sourceType: 'patent',
                    signalStrength: 80,
                },
            ],
        },
        TENANT_A
    );
    assert.equal(v2.insufficientEvidence, false);
    assert.equal(v2.version, 2);
    assert.ok(v2.probabilityEstimate !== null && v2.probabilityEstimate > 0.4);

    const resolved = await svc.recordOutcome(v2.id, TENANT_A, {
        actualOutcome: true,
        outcomeNotes: 'Confirmed launch',
    });
    assert.equal(resolved.actualOutcome, true);
    assert.ok(typeof resolved.brierScore === 'number' && resolved.brierScore >= 0);

    const cal = await svc.getCalibrationSummary(TENANT_A.organizationId);
    assert.equal(cal.resolvedCount, 1);

    // Cross-tenant forecast isolation
    assert.equal((await store.listForecasts(TENANT_B.organizationId)).length, 0);
});

test('Migration 011 & Authenticated API Routes: verifies RLS, auth enforcement, and endpoints', async () => {
    const sqlPath = path.resolve(
        process.cwd(),
        'migrations',
        '011_market_intelligence_brain.sql'
    );
    const sql = fs.readFileSync(sqlPath, 'utf8');
    assert.match(sql, /CREATE TABLE IF NOT EXISTS public\.market_ingestion_jobs/i);
    assert.match(sql, /CREATE TABLE IF NOT EXISTS public\.market_events/i);
    assert.match(sql, /CREATE TABLE IF NOT EXISTS public\.competitor_forecasts/i);
    assert.match(sql, /ENABLE ROW LEVEL SECURITY/i);

    const store = new InMemoryMarketIntelligenceStore();
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => {
        const org = req.header('x-test-org');
        const user = req.header('x-test-user');
        if (org && user) {
            req.organizationId = org;
            req.userId = user;
        }
        next();
    });
    app.use(
        '/api/market-intelligence',
        createMarketIntelligenceRouter({
            store,
            loadDnaFn: async () => ({
                companyName: 'Acme',
                industry: 'SaaS',
                goals: ['Growth'],
            }),
        })
    );

    const server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = (server.address() as { port: number }).port;
    const base = `http://127.0.0.1:${port}/api/market-intelligence`;

    try {
        const unauth = await fetch(`${base}/status`);
        assert.equal(unauth.status, 401);

        const statusRes = await fetch(`${base}/status`, {
            headers: { 'x-test-org': TENANT_A.organizationId, 'x-test-user': TENANT_A.userId },
        });
        assert.equal(statusRes.status, 200);

        const forecastRes = await fetch(`${base}/forecasts`, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'x-test-org': TENANT_A.organizationId,
                'x-test-user': TENANT_A.userId,
            },
            body: JSON.stringify({
                competitorEntity: 'RivalCorp',
                predictedAction: 'Price Cut',
                forecastHorizon: '90 days',
                observedFacts: ['Observed discounting'],
                supportingEvidence: [],
            }),
        });
        assert.equal(forecastRes.status, 201);
        const fJson = (await forecastRes.json()) as any;
        assert.equal(fJson.forecast.insufficientEvidence, true);
    } finally {
        await new Promise<void>((resolve) => server.close(() => resolve()));
    }
});

test('MarketIngestionWorker: prevents duplicate concurrent ticks, respects DB leases, and shuts down gracefully', async () => {
    const store = new InMemoryMarketIntelligenceStore();
    let fetchCalls = 0;

    const slowGdelt = new GdeltNewsAdapter({
        fetchFn: async () => {
            fetchCalls += 1;
            await new Promise((r) => setTimeout(r, 30));
            return new Response(JSON.stringify({ articles: [] }), { status: 200 });
        },
    });

    const ingestionService = new MarketNewsIngestionService({
        store,
        adapters: [slowGdelt],
    });

    const worker = new MarketIngestionWorker({
        store,
        ingestionService,
        config: { enabled: false, topics: ['cloud'], intervalMinutes: 60 },
        instanceId: 'worker-test-1',
    });
    await worker.initialize();

    // Disabled worker skips non-forced ticks
    const skipped = await worker.runTick();
    assert.equal(skipped.executed, false);
    assert.equal(skipped.skippedReason, 'disabled');

    // Concurrent forced ticks coalesce / block duplicate execution
    const [t1, t2] = await Promise.all([
        worker.runTick({ force: true }),
        worker.runTick({ force: true }),
    ]);
    assert.equal(t1.executed || t2.executed, true);
    assert.equal(t1.skippedReason === 'already_running' || t2.skippedReason === 'already_running', true);
    assert.equal(fetchCalls, 1);

    // Active DB lease from another worker prevents execution
    await store.saveJobState({
        sourceName: 'gdelt',
        enabled: true,
        intervalMinutes: 60,
        retentionDays: 90,
        status: 'running',
        lastRunAt: new Date().toISOString(),
        lastSuccessAt: null,
        lastError: null,
        cursorState: {
            leaseOwner: 'other-worker-99',
            leaseExpiresAt: new Date(Date.now() + 60_000).toISOString(),
        },
    });
    const leaseBlocked = await worker.runTick({ force: true });
    assert.equal(leaseBlocked.executed, false);
    assert.equal(leaseBlocked.skippedReason, 'lease_held');

    // Graceful shutdown blocks subsequent ticks
    await worker.shutdown();
    const afterShutdown = await worker.runTick({ force: true });
    assert.equal(afterShutdown.executed, false);
    assert.equal(afterShutdown.skippedReason, 'shutting_down');
});

test('Migrations 010 & 011 readiness and /news + /worker/tick route checks', async () => {
    const m10 = fs.readFileSync(
        path.resolve(process.cwd(), 'migrations', '010_pgvector_document_embeddings.sql'),
        'utf8'
    );
    const m11 = fs.readFileSync(
        path.resolve(process.cwd(), 'migrations', '011_market_intelligence_brain.sql'),
        'utf8'
    );
    assert.match(m10, /REFERENCES public\.ingested_documents\(id\) ON DELETE CASCADE/i);
    assert.match(m10, /REFERENCES public\.organizations\(id\) ON DELETE CASCADE/i);
    assert.match(m11, /REFERENCES public\.market_ingestion_jobs\(source_name\) ON DELETE CASCADE/i);
    assert.match(m11, /REVOKE ALL ON public\.market_ingestion_jobs.*FROM anon, public/i);

    const store = new InMemoryMarketIntelligenceStore();
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => {
        req.organizationId = req.header('x-test-org') || TENANT_A.organizationId;
        req.userId = req.header('x-test-user') || TENANT_A.userId;
        req.userRole = (req.header('x-test-role') as any) || 'user';
        next();
    });
    app.use(
        '/api/market-intelligence',
        createMarketIntelligenceRouter({
            store,
            loadDnaFn: async () => ({
                companyName: 'Acme',
                industry: 'SaaS',
                goals: ['Growth'],
            }),
            runSimulationFn: async () => ({
                causalChain: [],
                rippleEffects: [],
                systemStability: 0.75,
                criticalPaths: [],
                summary: 'Offline simulated summary',
            }),
            scoreDecisionFn: async () => ({
                confidence: { score: 75, label: 'Confidence', rationale: 'Grounded' },
                impact: { score: 70, label: 'Impact', rationale: 'Moderate' },
                urgency: { score: 65, label: 'Urgency', rationale: 'Monitor' },
                feasibility: { score: 80, label: 'Feasibility', rationale: 'Feasible' },
                compositeScore: 73,
                recommendation: 'Monitor',
                executiveSummary: 'Summary',
                rank: 'PLAN_AND_EXECUTE',
                strategies: [],
            }),
        })
    );

    const server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = (server.address() as { port: number }).port;
    const base = `http://127.0.0.1:${port}/api/market-intelligence`;

    try {
        const newsRes = await fetch(`${base}/news`);
        assert.equal(newsRes.status, 200);
        const newsJson = (await newsRes.json()) as any;
        assert.equal(newsJson.count, 0);

        // Non-admin user must be denied (403) from triggering global worker tick
        const deniedTick = await fetch(`${base}/worker/tick`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'x-test-role': 'user' },
            body: JSON.stringify({ force: false }),
        });
        assert.equal(deniedTick.status, 403);

        // Admin user can invoke /worker/tick
        const tickRes = await fetch(`${base}/worker/tick`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'x-test-role': 'admin' },
            body: JSON.stringify({ force: false }),
        });
        assert.equal(tickRes.status, 200);
        const tickJson = (await tickRes.json()) as any;
        assert.equal(tickJson.tick.executed, false);

        // Seed Tenant A private event, weak signal, and forecast
        const evRes = await deduplicateAndClusterArticles(
            [
                {
                    providerName: 'gdelt',
                    title: 'AcmeCloud Secures Enterprise Contract',
                    summary: 'Growth event for AcmeCloud.',
                    url: 'https://reuters.com/acme-contract-2026',
                },
            ],
            store,
            { organizationId: TENANT_A.organizationId }
        );
        const eventId = evRes.events[0].id;

        const simA = await fetch(`${base}/events/${eventId}/simulate`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({}),
        });
        assert.equal(simA.status, 201);

        // Tenant B denied (403) simulating Tenant A's private event
        const simBCross = await fetch(`${base}/events/${eventId}/simulate`, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'x-test-org': TENANT_B.organizationId,
                'x-test-user': TENANT_B.userId,
            },
            body: JSON.stringify({}),
        });
        assert.equal(simBCross.status, 403);

        // Tenant A sees simulation history; Tenant B sees 0
        const histA = (await (await fetch(`${base}/simulations?eventId=${eventId}`)).json()) as any;
        assert.equal(histA.count, 1);
        const histB = (await (
            await fetch(`${base}/simulations`, {
                headers: { 'x-test-org': TENANT_B.organizationId, 'x-test-user': TENANT_B.userId },
            })
        ).json()) as any;
        assert.equal(histB.count, 0);

        // Invalid UUID returns 400 cleanly (never raw Postgres 22P02 500)
        const badUuid = await fetch(`${base}/events/not-a-uuid/simulate`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({}),
        });
        assert.equal(badUuid.status, 400);

        // Tenant A creates forecast; Tenant B cannot read or record outcome
        const fCreate = (await (
            await fetch(`${base}/forecasts`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    competitorEntity: 'RivalCorp',
                    predictedAction: 'Expand EU',
                    forecastHorizon: '90d',
                    observedFacts: ['Hiring in Berlin'],
                    supportingEvidence: [],
                }),
            })
        ).json()) as any;
        const forecastId = fCreate.forecast.id;

        const outcomeBCross = await fetch(`${base}/forecasts/${forecastId}/outcome`, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'x-test-org': TENANT_B.organizationId,
                'x-test-user': TENANT_B.userId,
            },
            body: JSON.stringify({ actualOutcome: true }),
        });
        assert.equal(outcomeBCross.status, 404);
    } finally {
        await new Promise<void>((resolve) => server.close(() => resolve()));
    }
});

test('SupabaseMarketIntelligenceStore: validates UUID in listEvents and honors ignoreDuplicates in saveWeakSignal', async () => {
    const mockDb: any = {
        from: (tbl: string) => {
            if (tbl === 'market_events') {
                return {
                    select: () => ({
                        order: () => ({
                            limit: () => ({
                                or: () => Promise.resolve({ data: [], error: null }),
                                is: () => Promise.resolve({ data: [], error: null }),
                            }),
                        }),
                    }),
                };
            }
            if (tbl === 'market_weak_signals') {
                return {
                    upsert: (_row: any, opts: any) => {
                        assert.equal(opts.ignoreDuplicates, true);
                        return {
                            select: () => Promise.resolve({ data: [], error: null }),
                        };
                    },
                };
            }
            return {};
        },
    };
    const sbStore = new SupabaseMarketIntelligenceStore(mockDb);

    await assert.rejects(() => sbStore.listEvents('bad-org-id'), /Invalid organizationId/i);
    assert.deepEqual(await sbStore.listEvents(TENANT_A.organizationId), []);

    const inserted = await sbStore.saveWeakSignal({
        id: '11111111-1111-4111-8111-111111111112',
        organizationId: TENANT_A.organizationId,
        signalType: 'research',
        source: 'openalex',
        timestamp: null,
        detectedAt: new Date().toISOString(),
        entity: 'Acme',
        title: 'Duplicate paper',
        evidence: 'evidence',
        sourceUrl: null,
        relevance: 50,
        signalStrength: 50,
        explanation: 'explanation',
        limitations: [],
        signalHash: 'abc123',
        provenance: {} as any,
        disclaimer: 'Weak signal only',
    });
    assert.equal(inserted, false);
});

test('GDELT rate-limit backoff: respects Retry-After, uses >=5s backoff with jitter on 429, and isolates topic failures', async () => {
    const store = new InMemoryMarketIntelligenceStore();
    const retryDelays: number[] = [];
    let topicIndex = 0;
    let callCount = 0;

    const gdelt = new GdeltNewsAdapter({
        maxRetries: 2,
        sleepFn: async (ms) => {
            retryDelays.push(ms);
        },
        fetchFn: async (url) => {
            callCount += 1;
            const urlStr = String(url);
            // Topic 1 fails permanently (429 + Retry-After: 7, then 500s)
            if (urlStr.includes('topic-one') || urlStr.includes('topic+one') || urlStr.includes('topic%20one')) {
                if (callCount === 1) {
                    return new Response('rate limit', {
                        status: 429,
                        headers: { 'Retry-After': '7' },
                    });
                }
                if (callCount === 2) {
                    return new Response('rate limit', { status: 429 });
                }
                return new Response('upstream error', { status: 503 });
            }
            // Topic 2 and Topic 3 succeed on first try with distinct realistic headlines
            topicIndex += 1;
            const titles = [
                'Acme Cloud Launches Enterprise AI Pricing Tier',
                'Global Semiconductor Supply Chain Faces Port Delays',
            ];
            return new Response(
                JSON.stringify({
                    articles: [
                        {
                            url: `https://reuters.com/tech/signal-${topicIndex}`,
                            title: titles[topicIndex - 1] ?? `Enterprise Market Update ${topicIndex}`,
                            seendate: '20261207T120000Z',
                            domain: 'reuters.com',
                            language: 'English',
                        },
                    ],
                }),
                { status: 200, headers: { 'Content-Type': 'application/json' } }
            );
        },
    });

    const topicDelays: number[] = [];
    const ingestionService = new MarketNewsIngestionService({
        store,
        adapters: [gdelt],
        fallbackAdapter: null,
    });
    const worker = new MarketIngestionWorker({
        store,
        ingestionService,
        config: {
            enabled: false,
            topics: ['topic-one', 'topic-two', 'topic-three'],
            intervalMinutes: 60,
            interTopicDelayMs: 5_500,
        },
        sleepFn: async (ms) => {
            topicDelays.push(ms);
        },
        instanceId: 'worker-pacing-test',
    });

    await worker.initialize();
    const tick = await worker.runTick({ force: true, nowIso: '2026-12-07T12:00:00.000Z' });

    // Topic 1 failed, but topics 2 & 3 still ran and persisted articles
    assert.equal(tick.executed, true);
    assert.equal(tick.topicsProcessed, 3);
    assert.equal(tick.totalArticlesFetched, 2);
    assert.equal(tick.totalEventsCreated, 2);
    assert.equal(tick.errors.length, 1);

    // Retry delays: first honored Retry-After: 7 (7000ms), second used 429 exponential backoff (>=10000ms)
    assert.equal(retryDelays.length, 2);
    assert.equal(retryDelays[0], 7000);
    assert.ok(retryDelays[1] >= 10_000 && retryDelays[1] <= 11_000);

    // Inter-topic pacing waited 5500ms before topic 2 and topic 3
    assert.deepEqual(topicDelays, [5_500, 5_500]);
});

test('RSS/Atom fallback: parses RSS 2.0 & Atom, isolates feed failures, blocks SSRF, deduplicates, and triggers only on GDELT failure', async () => {
    // 1. SSRF URL validation checks
    const { RssFeedAdapter, parseRssOrAtomFeed, validatePublicFeedUrl } = await import(
        '../src/services/marketIntelligence/index.js'
    );
    await assert.rejects(() => validatePublicFeedUrl('http://feeds.example.com/rss'), /protocol/i);
    await assert.rejects(() => validatePublicFeedUrl('https://localhost/feed.xml'), /internal|local/i);
    await assert.rejects(() => validatePublicFeedUrl('https://127.0.0.1/feed.xml'), /private|reserved/i);
    await assert.rejects(() => validatePublicFeedUrl('https://169.254.169.254/latest/meta-data'), /private|reserved/i);
    await assert.rejects(() => validatePublicFeedUrl('https://10.0.0.5/feed.xml'), /private|reserved/i);
    await assert.rejects(() => validatePublicFeedUrl('https://user:pass@example.com/feed.xml'), /credentials/i);

    // 2. RSS 2.0 + Atom parsing + script sanitization
    const rssXml = `<?xml version="1.0" encoding="UTF-8"?>
    <rss version="2.0"><channel><title>Enterprise Tech</title>
      <item>
        <title><![CDATA[Acme Cloud Launches <script>alert(1)</script>Zero-Trust Fabric]]></title>
        <link>https://reuters.com/tech/acme-zero-trust-2026</link>
        <description><![CDATA[<p>Enterprise AI security release.</p><script>evil()</script>]]></description>
        <pubDate>Mon, 07 Dec 2026 09:00:00 GMT</pubDate>
        <guid>rss-item-1</guid>
      </item>
    </channel></rss>`;
    const atomXml = `<?xml version="1.0" encoding="UTF-8"?>
    <feed xmlns="http://www.w3.org/2005/Atom"><title>Supply Chain Atom</title>
      <entry>
        <title>Port Automation Reduces Semiconductor Delays</title>
        <link rel="alternate" href="https://theregister.com/2026/12/07/port-automation"/>
        <summary>Global freight throughput improved in Q4.</summary>
        <updated>2026-12-07T09:15:00Z</updated>
        <id>atom-item-1</id>
      </entry>
    </feed>`;

    const parsedRss = parseRssOrAtomFeed(rssXml, {
        id: 'rss-1',
        name: 'RSS 1',
        url: 'https://reuters.com/rss.xml',
        category: 'enterprise_technology',
        domain: 'reuters.com',
    });
    assert.equal(parsedRss.length, 1);
    assert.equal(parsedRss[0].providerName, 'rss');
    assert.equal(parsedRss[0].title.includes('<script>'), false);
    assert.equal(parsedRss[0].summary?.includes('evil()'), false);

    const parsedAtom = parseRssOrAtomFeed(atomXml, {
        id: 'atom-1',
        name: 'Atom 1',
        url: 'https://theregister.com/headlines.atom',
        category: 'supply_chain',
        domain: 'theregister.com',
    });
    assert.equal(parsedAtom.length, 1);
    assert.equal(parsedAtom[0].url, 'https://theregister.com/2026/12/07/port-automation');

    // 3. Feed failure isolation, 429 retry, timeout/invalid feed, GDELT-to-RSS fallback, and dedup
    const store = new InMemoryMarketIntelligenceStore();
    let gdeltShouldFail = true;
    let rssCalls = 0;

    const gdelt = new GdeltNewsAdapter({
        maxRetries: 1,
        sleepFn: async () => {},
        fetchFn: async () => {
            if (gdeltShouldFail) {
                return new Response('rate limit', { status: 429 });
            }
            return new Response(
                JSON.stringify({
                    articles: [
                        {
                            url: 'https://reuters.com/tech/acme-zero-trust-2026', // Duplicate URL already ingested via RSS!
                            title: 'Acme Cloud Launches Zero-Trust Fabric',
                            seendate: '20261207T093000Z',
                            domain: 'reuters.com',
                            language: 'English',
                        },
                    ],
                }),
                { status: 200, headers: { 'Content-Type': 'application/json' } }
            );
        },
    });

    const rssAdapter = new RssFeedAdapter({
        maxRetries: 1,
        interFeedDelayMs: 0,
        sleepFn: async () => {},
        checkDns: false,
        feeds: [
            {
                id: 'bad-feed',
                name: 'Broken Feed',
                url: 'https://broken.example.org/rss.xml',
                category: 'enterprise_technology',
                domain: 'broken.example.org',
            },
            {
                id: 'good-rss',
                name: 'Good RSS',
                url: 'https://reuters.com/rss.xml',
                category: 'enterprise_technology',
                domain: 'reuters.com',
            },
            {
                id: 'good-atom',
                name: 'Good Atom',
                url: 'https://theregister.com/headlines.atom',
                category: 'supply_chain',
                domain: 'theregister.com',
            },
        ],
        fetchFn: async (url) => {
            rssCalls += 1;
            const u = String(url);
            if (u.includes('broken.example.org')) {
                return new Response('<not-valid-feed/>', { status: 200 });
            }
            if (u.includes('reuters.com')) {
                return new Response(rssXml, { status: 200 });
            }
            return new Response(atomXml, { status: 200 });
        },
    });

    const service = new MarketNewsIngestionService({
        store,
        adapters: [gdelt],
        fallbackAdapter: rssAdapter,
    });
    await service.recoverOnStartup();

    // A) GDELT fails with 429 -> RSS fallback activates, isolates bad-feed, persists 2 articles + 2 events
    const fallbackRes = await service.ingestAllConfigured('enterprise technology', {
        nowIso: '2026-12-07T09:45:00.000Z',
    });
    assert.equal(fallbackRes.length, 2);
    assert.equal(fallbackRes[0].run.sourceName, 'gdelt');
    assert.equal(fallbackRes[0].run.status, 'failed');
    assert.equal(fallbackRes[1].run.sourceName, 'rss');
    assert.equal(fallbackRes[1].run.status, 'completed');
    assert.equal(fallbackRes[1].run.articlesFetched, 2);
    assert.equal(fallbackRes[1].run.eventsCreated, 2);
    assert.equal((await store.listRecentNews(10)).length, 2);
    assert.equal((await store.listEvents(null, 10)).length, 2);

    // B) When GDELT succeeds -> RSS fallback is NOT called, and duplicate URL from GDELT is deduplicated
    const rssCallsBefore = rssCalls;
    gdeltShouldFail = false;
    const primaryRes = await service.ingestAllConfigured('enterprise technology', {
        nowIso: '2026-12-07T10:00:00.000Z',
    });
    assert.equal(primaryRes.length, 1);
    assert.equal(primaryRes[0].run.sourceName, 'gdelt');
    assert.equal(primaryRes[0].run.status, 'completed');
    assert.equal(primaryRes[0].run.articlesDeduplicated, 1);
    assert.equal(rssCalls, rssCallsBefore);
});
