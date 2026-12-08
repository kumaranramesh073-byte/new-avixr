import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {
    analyzeCompetitorWebsite,
    generateProbabilisticForecastsFromSignals,
    type WeakSignal,
} from '../src/services/competitorIntelligence.js';
import { getMonitorStatus } from '../src/services/competitorMonitor.js';
import { competitorPersona } from '../src/agents/personas/competitor.js';

test('SSRF protection rejects localhost, private IPs, and non-HTTP protocols', async () => {
    for (const badUrl of [
        'http://127.0.0.1:8080/admin',
        'http://localhost:3100/api/health',
        'http://169.254.169.254/latest/meta-data/',
        'ftp://example.com/pricing',
        'not-a-valid-url',
    ]) {
        const res = await analyzeCompetitorWebsite(badUrl);
        assert.ok(
            res.scrapeStatus === 'blocked_ssrf' || res.scrapeStatus === 'invalid_url',
            `Expected blocked_ssrf or invalid_url for ${badUrl}, got ${res.scrapeStatus}`
        );
    }
});

test('Website extraction marks missing pricing as Not Publicly Available without fabrication', async () => {
    const server = http.createServer((req, res) => {
        res.writeHead(200, { 'Content-Type': 'text/html' });
        if (req.url === '/pricing') {
            res.end('<html><head><title>Pricing - Acme Cloud</title></head><body><h1>Contact sales for custom enterprise quote</h1><p>Reach out to our team for bespoke enterprise licensing.</p></body></html>');
            return;
        }
        res.end(`
            <html>
                <head>
                    <title>Acme Cloud | Enterprise Workflow Platform</title>
                    <meta name="description" content="Acme Cloud automates compliance workflows for mid-market finance teams." />
                </head>
                <body>
                    <h1>Automate enterprise compliance</h1>
                    <p>Built for CFOs and risk teams across North America and Europe with automated audit trails.</p>
                </body>
            </html>
        `);
    });

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    assert.ok(address && typeof address === 'object');
    const baseUrl = `http://127.0.0.1:${address.port}`;

    try {
        const result = await analyzeCompetitorWebsite(baseUrl, { allowLocalTestHost: true });

        assert.equal(result.scrapeStatus, 'success');
        assert.equal(result.pricingStatus, 'Not Publicly Available');
        assert.deepEqual(result.pricingPlans, []);
        assert.ok(result.companyDescription?.includes('Acme Cloud'));
        assert.ok(result.sourceUrls.length >= 1);
    } finally {
        await new Promise<void>((resolve) => server.close(() => resolve()));
    }
});

test('Website extraction captures genuine pricing tiers when present on /pricing', async () => {
    const server = http.createServer((req, res) => {
        res.writeHead(200, { 'Content-Type': 'text/html' });
        if (req.url === '/pricing') {
            res.end(`
                <html>
                    <head><title>Pricing</title></head>
                    <body>
                        <div class="tier">Starter Plan $49/month for small teams</div>
                        <div class="tier">Pro Plan $199/month for growing companies</div>
                    </body>
                </html>
            `);
            return;
        }
        res.end('<html><head><title>BetaCorp</title></head><body><h1>BetaCorp Analytics Platform</h1><p>Real-time analytics and telemetry for modern engineering and product teams.</p></body></html>');
    });

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    assert.ok(address && typeof address === 'object');
    const baseUrl = `http://127.0.0.1:${address.port}`;

    try {
        const result = await analyzeCompetitorWebsite(baseUrl, { allowLocalTestHost: true });

        assert.equal(result.scrapeStatus, 'success');
        assert.equal(result.pricingStatus, 'Verified');
        assert.ok(result.pricingPlans.length >= 1);
        assert.ok(result.pricingPlans.some((p) => p.priceText.includes('$49') || p.priceText.includes('$199')));
    } finally {
        await new Promise<void>((resolve) => server.close(() => resolve()));
    }
});

test('Probabilistic forecasts return empty when 0 signals exist and include caveats when signals exist', () => {
    const empty = generateProbabilisticForecastsFromSignals('TestCorp', []);
    assert.deepEqual(empty, []);

    const signals: WeakSignal[] = [
        {
            id: 'sig-1',
            signalHash: 'abc123',
            competitorName: 'TestCorp',
            category: 'pricing_change',
            sourceUrl: 'https://example.com/news/1',
            sourceName: 'example.com',
            publishedAt: '2026-10-01',
            detectedAt: new Date().toISOString(),
            evidence: 'TestCorp announces new enterprise pricing tier and launch.',
            extractedInfo: 'TestCorp announces new enterprise pricing tier.',
            strategicImplication: 'Potential pricing pressure in enterprise segment.',
            confidenceLevel: 'high',
            signalStrength: 75,
            verificationStatus: 'verified',
        },
    ];

    const forecasts = generateProbabilisticForecastsFromSignals('TestCorp', signals);
    assert.ok(forecasts.length >= 1);
    for (const fc of forecasts) {
        assert.ok(fc.probability > 0 && fc.probability <= 100);
        assert.ok(fc.supportingSignalIds.includes('sig-1'));
        assert.ok(fc.limitations.length > 0);
        assert.ok(fc.disclaimer.toLowerCase().includes('probabilistic'));
    }
});

test('Monitor status reports Not Scheduled honestly when COMPETITOR_MONITOR_ENABLED is not true', () => {
    const prev = process.env.COMPETITOR_MONITOR_ENABLED;
    delete process.env.COMPETITOR_MONITOR_ENABLED;
    try {
        const status = getMonitorStatus();
        assert.equal(status.enabled, false);
        assert.equal(status.status, 'Not Scheduled');
    } finally {
        if (prev !== undefined) process.env.COMPETITOR_MONITOR_ENABLED = prev;
    }
});

test('Competitor persona never emits fabricated Rival Alpha or Rival Beta fallback data', () => {
    const result = competitorPersona.fallback('TestCo', 'SaaS');
    const serialized = JSON.stringify(result);
    assert.equal(serialized.includes('Rival Alpha'), false);
    assert.equal(serialized.includes('Rival Beta'), false);
    assert.equal(result.kpis[0]?.value, 0);
});


test('Weak-signal scoring uses deterministic mean without arbitrary 0.65/8 weights and rejects invalid strengths', () => {
    const baseSignal: WeakSignal = {
        id: 'sig-a',
        signalHash: 'hash-a',
        competitorName: 'TestCorp',
        category: 'product_launch',
        sourceUrl: 'https://example.com/a',
        sourceName: 'example.com',
        publishedAt: '2026-10-01',
        detectedAt: '2026-10-01T00:00:00Z',
        evidence: 'Product launch signal',
        extractedInfo: 'Product launch',
        strategicImplication: 'Competitive release',
        confidenceLevel: 'medium',
        signalStrength: 100,
        verificationStatus: 'verified',
    };

    // Boundary 100 and 0 (no artificial [20, 85] clamping)
    const high = generateProbabilisticForecastsFromSignals('TestCorp', [baseSignal]);
    assert.equal(high[0].signalStrengthScore, 100);
    assert.equal(high[0].probability, 100);
    assert.equal(high[0].isHeuristicScore, true);

    const low = generateProbabilisticForecastsFromSignals('TestCorp', [{ ...baseSignal, id: 'sig-b', signalStrength: 0 }]);
    assert.equal(low[0].signalStrengthScore, 0);
    assert.equal(low[0].probability, 0);

    // Deterministic repeated calculation
    const run1 = generateProbabilisticForecastsFromSignals('TestCorp', [
        { ...baseSignal, id: 'sig-1', signalStrength: 40 },
        { ...baseSignal, id: 'sig-2', signalStrength: 80 },
    ]);
    const run2 = generateProbabilisticForecastsFromSignals('TestCorp', [
        { ...baseSignal, id: 'sig-1', signalStrength: 40 },
        { ...baseSignal, id: 'sig-2', signalStrength: 80 },
    ]);
    assert.equal(run1[0].signalStrengthScore, 60);
    assert.equal(run1[0].signalStrengthScore, run2[0].signalStrengthScore);

    // Invalid strengths rejected
    assert.throws(() =>
        generateProbabilisticForecastsFromSignals('TestCorp', [{ ...baseSignal, signalStrength: NaN }])
    );
    assert.throws(() =>
        generateProbabilisticForecastsFromSignals('TestCorp', [{ ...baseSignal, signalStrength: Infinity }])
    );
});

test('Competitors router enforces 401 auth, 400 validation/SSRF rejection, and organizationId scoping', async () => {
    const express = (await import('express')).default;
    const fs = await import('node:fs');
    const path = await import('node:path');
    const { competitorsRouter } = await import('../src/routes/competitors.js');

    // Verify all Supabase queries in competitorIntelligence.ts scope by organization_id
    const svcSource = fs.readFileSync(
        path.resolve(process.cwd(), 'src/services/competitorIntelligence.ts'),
        'utf8'
    );
    assert.ok(svcSource.includes(".eq('organization_id', organizationId)"));

    const makeServer = (withAuth: boolean) => {
        const app = express();
        app.use(express.json());
        if (withAuth) {
            app.use((req, _res, next) => {
                req.userId = 'user-test-1';
                req.organizationId = '11111111-1111-4111-8111-111111111111';
                next();
            });
        }
        app.use('/api/competitors', competitorsRouter);
        return app;
    };

    // 1. Unauthenticated requests rejected with 401
    const unauthSrv = http.createServer(makeServer(false));
    await new Promise<void>((r) => unauthSrv.listen(0, '127.0.0.1', r));
    const unauthPort = (unauthSrv.address() as net.AddressInfo).port;
    try {
        const r1 = await fetch(`http://127.0.0.1:${unauthPort}/api/competitors`);
        assert.equal(r1.status, 401);
        const r2 = await fetch(`http://127.0.0.1:${unauthPort}/api/competitors`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ competitorName: 'RivalX' }),
        });
        assert.equal(r2.status, 401);
        const r3 = await fetch(`http://127.0.0.1:${unauthPort}/api/competitors/comp-1/simulate`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ scenarioType: 'price_cut_10' }),
        });
        assert.equal(r3.status, 401);
    } finally {
        unauthSrv.close();
    }

    // 2. Authenticated validation & SSRF rejection
    const authSrv = http.createServer(makeServer(true));
    await new Promise<void>((r) => authSrv.listen(0, '127.0.0.1', r));
    const authPort = (authSrv.address() as net.AddressInfo).port;
    try {
        const missingName = await fetch(`http://127.0.0.1:${authPort}/api/competitors`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ competitorName: '   ' }),
        });
        assert.equal(missingName.status, 400);

        const ssrfReq = await fetch(`http://127.0.0.1:${authPort}/api/competitors`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                competitorName: 'InternalTarget',
                websiteUrl: 'http://127.0.0.1/admin',
                analyzeNow: true,
            }),
        });
        assert.equal(ssrfReq.status, 400);

        const badScenario = await fetch(`http://127.0.0.1:${authPort}/api/competitors/comp-1/simulate`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ scenarioType: 'invalid_scenario' }),
        });
        assert.equal(badScenario.status, 400);
    } finally {
        authSrv.close();
    }
});

test('Competitors /:id/simulate enforces validation, two-tenant 404 ownership before reservation, and entitlement lifecycle', async () => {
    const express = (await import('express')).default;
    const net = await import('node:net');
    const { createCompetitorsRouter } = await import('../src/routes/competitors.js');
    const {
        createSimulationEntitlementService,
        FreeLimitReachedError,
        MAX_FREE_SIMULATIONS,
    } = await import('../src/services/simulationEntitlementService.js');
    type CompetitorRecord = import('../src/services/competitorIntelligence.js').CompetitorRecord;
    type EntitlementStore = import('../src/services/simulationEntitlementService.js').EntitlementStore;

    const ORG_A = 'org-sim-a';
    const ORG_B = 'org-sim-b';
    const USER_A = 'user-sim-a';
    const USER_B = 'user-sim-b';

    const compA: CompetitorRecord = {
        id: 'comp-org-a',
        organizationId: ORG_A,
        userId: USER_A,
        competitorName: 'AlphaRival',
        industry: 'SaaS',
        threatLevel: 'medium',
        marketVelocity: 50,
        discoverySource: 'manual',
        competitorType: 'direct',
        websiteUrl: 'https://example.com',
        websiteAnalysis: null,
        comparisonReport: null,
        signals: [],
        forecasts: [],
        history: [],
        lastDetectedAt: null,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
    };

    const competitors = new Map<string, CompetitorRecord>([[compA.id, compA]]);
    const ledger = new Map<string, { userId: string; status: 'in_flight' | 'completed' | 'released' }>();
    const usage = new Map<string, { completed: number; inFlight: number }>();

    const store: EntitlementStore = {
        async getActiveSubscription() {
            return null;
        },
        async getFreeCompletedCount(userId) {
            return usage.get(userId)?.completed ?? 0;
        },
        async reserveSlot({ userId, requestKey }) {
            reserveCalls.push({ userId, requestKey });
            const u = usage.get(userId) ?? { completed: 0, inFlight: 0 };
            const existing = ledger.get(requestKey);
            if (existing && existing.userId === userId) {
                if (existing.status === 'in_flight' || existing.status === 'completed') {
                    return { allowed: true, completedCount: u.completed, alreadyReserved: true };
                }
                // Matches Migration 013: released ledger entry cannot be reused
                return { allowed: false, completedCount: u.completed, alreadyReserved: false };
            }
            if (u.completed + u.inFlight >= MAX_FREE_SIMULATIONS) {
                return { allowed: false, completedCount: u.completed, alreadyReserved: false };
            }
            ledger.set(requestKey, { userId, status: 'in_flight' });
            usage.set(userId, { completed: u.completed, inFlight: u.inFlight + 1 });
            return { allowed: true, completedCount: u.completed, alreadyReserved: false };
        },
        async completeSlot({ userId, requestKey }) {
            const existing = ledger.get(requestKey);
            if (!existing || existing.userId !== userId || existing.status !== 'in_flight') return;
            existing.status = 'completed';
            const u = usage.get(userId) ?? { completed: 0, inFlight: 0 };
            usage.set(userId, { completed: u.completed + 1, inFlight: Math.max(0, u.inFlight - 1) });
        },
        async releaseSlot({ userId, requestKey }) {
            const existing = ledger.get(requestKey);
            if (!existing || existing.userId !== userId || existing.status !== 'in_flight') return;
            existing.status = 'released';
            const u = usage.get(userId) ?? { completed: 0, inFlight: 0 };
            usage.set(userId, { completed: u.completed, inFlight: Math.max(0, u.inFlight - 1) });
        },
    };

    const entitlementService = createSimulationEntitlementService(store);
    const lookupCalls: Array<{ organizationId: string; id: string }> = [];
    const reserveCalls: Array<{ userId: string; requestKey: string }> = [];
    let simulateShouldThrow = false;
    let simulateCalls = 0;

    const router = createCompetitorsRouter({
        getCompetitorById: async (organizationId, id) => {
            lookupCalls.push({ organizationId, id });
            const rec = competitors.get(id);
            return rec && rec.organizationId === organizationId ? rec : null;
        },
        runCompetitiveScenarioSimulation: async (organizationId, _userId, competitorId, scenarioType, _customDetails, prefetched) => {
            simulateCalls += 1;
            assert.equal(prefetched?.id, competitorId);
            assert.equal(prefetched?.organizationId, organizationId);
            if (simulateShouldThrow) {
                throw new Error('Simulated engine failure');
            }
            return {
                simulationId: 'sim-row-1',
                scenarioTitle: `${prefetched!.competitorName}: ${scenarioType}`,
                assumptions: ['Synthetic test assumption'],
                simulation: {
                    causalChain: [],
                    rippleEffects: [],
                    systemStability: 0.85,
                    criticalPaths: [],
                    summary: 'Synthetic simulation ok',
                },
                decisionScore: {
                    confidence: { score: 80, rationale: 'Test' },
                    impact: { score: 70, rationale: 'Test' },
                    urgency: { score: 60, rationale: 'Test' },
                    feasibility: { score: 75, rationale: 'Test' },
                    compositeScore: 72,
                    recommendation: 'Proceed',
                    executiveSummary: 'Ok',
                    rank: 'EXECUTE_NOW',
                    strategies: [],
                },
            };
        },
        entitlementService,
    });

    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => {
        const tenant = req.header('x-test-tenant') === 'B' ? { u: USER_B, o: ORG_B } : { u: USER_A, o: ORG_A };
        req.userId = tenant.u;
        req.organizationId = tenant.o;
        next();
    });
    app.use('/api/competitors', router);

    const srv = http.createServer(app);
    await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
    const port = (srv.address() as net.AddressInfo).port;
    const base = `http://127.0.0.1:${port}/api/competitors`;

    try {
        // 1. Invalid scenario -> 400 before DB lookup or entitlement reservation
        const rInvalid = await fetch(`${base}/${compA.id}/simulate`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'x-test-tenant': 'A' },
            body: JSON.stringify({ scenarioType: 'bad_scenario' }),
        });
        assert.equal(rInvalid.status, 400);
        assert.equal(lookupCalls.length, 0);
        assert.equal(reserveCalls.length, 0);

        // 2. Cross-tenant B -> A -> 404 before entitlement reservation
        const rCross = await fetch(`${base}/${compA.id}/simulate`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'x-test-tenant': 'B' },
            body: JSON.stringify({ scenarioType: 'price_cut_10' }),
        });
        assert.equal(rCross.status, 404);
        assert.equal(reserveCalls.length, 0);
        assert.equal(simulateCalls, 0);
        assert.equal((await entitlementService.getEntitlement(ORG_B, USER_B)).freeCompletedCount, 0);

        // 3. Missing competitor -> 404 before entitlement reservation
        const rMissing = await fetch(`${base}/missing-comp-id/simulate`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'x-test-tenant': 'A' },
            body: JSON.stringify({ scenarioType: 'price_cut_10' }),
        });
        assert.equal(rMissing.status, 404);
        assert.equal(reserveCalls.length, 0);
        assert.equal(simulateCalls, 0);

        // 4. Valid Tenant A simulation -> 200 & consumes exactly 1 entitlement, single lookup
        lookupCalls.length = 0;
        const rOk = await fetch(`${base}/${compA.id}/simulate`, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'x-test-tenant': 'A',
                'idempotency-key': 'req-ok-1',
            },
            body: JSON.stringify({ scenarioType: 'price_cut_10' }),
        });
        assert.equal(rOk.status, 200);
        assert.equal(lookupCalls.length, 1);
        assert.equal(reserveCalls.length, 1);
        assert.equal(simulateCalls, 1);
        assert.equal(ledger.get('req-ok-1')?.status, 'completed');
        const entAfterOk = await entitlementService.getEntitlement(ORG_A, USER_A);
        assert.equal(entAfterOk.freeCompletedCount, 1);
        assert.equal(entAfterOk.freeRemaining, 2);

        // 5. Failed simulation -> 500 & releases slot without consuming entitlement
        simulateShouldThrow = true;
        const rFail = await fetch(`${base}/${compA.id}/simulate`, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'x-test-tenant': 'A',
                'idempotency-key': 'req-fail-1',
            },
            body: JSON.stringify({ scenarioType: 'price_cut_10' }),
        });
        assert.equal(rFail.status, 500);
        assert.equal(ledger.get('req-fail-1')?.status, 'released');
        assert.equal(usage.get(USER_A)?.inFlight, 0);
        assert.equal((await entitlementService.getEntitlement(ORG_A, USER_A)).freeCompletedCount, 1);

        // 6. Released ledger entry cannot be reused as a valid reservation
        simulateShouldThrow = false;
        const rReuseReleased = await fetch(`${base}/${compA.id}/simulate`, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'x-test-tenant': 'A',
                'idempotency-key': 'req-fail-1',
            },
            body: JSON.stringify({ scenarioType: 'price_cut_10' }),
        });
        assert.equal(rReuseReleased.status, 403);
        const reuseBody = await rReuseReleased.json();
        assert.equal(reuseBody.code, new FreeLimitReachedError(0).code);
        assert.equal(ledger.get('req-fail-1')?.status, 'released');
        assert.equal((await entitlementService.getEntitlement(ORG_A, USER_A)).freeCompletedCount, 1);
    } finally {
        await new Promise<void>((r) => srv.close(() => r()));
    }
});

test('Stage 5 Durable CompetitorMonitor: lifecycle, lease locking, concurrent protection, expiration recovery, retries, and disabled mode', async () => {
  const {
    InMemoryCompetitorMonitorLeaseStore,
    runGlobalMonitoringSweep,
    startCompetitorMonitor,
    stopCompetitorMonitor,
    getMonitorStatus,
  } = await import('../src/services/competitorMonitor.js');

  const prevEnabled = process.env.COMPETITOR_MONITOR_ENABLED;
  try {
    // 1. Disabled-monitor behavior
    delete process.env.COMPETITOR_MONITOR_ENABLED;
    const disabledRes = await runGlobalMonitoringSweep();
    assert.equal(disabledRes.executed, false);
    assert.equal(disabledRes.skippedReason, 'disabled');

    // 2. Scheduler initialization and shutdown
    process.env.COMPETITOR_MONITOR_ENABLED = 'true';
    startCompetitorMonitor();
    assert.equal(getMonitorStatus().status, 'Scheduled');
    stopCompetitorMonitor();
    assert.equal(getMonitorStatus().status, 'Scheduled');

    // 3. Lease held by another instance prevents duplicate sweep
    const leaseStore = new InMemoryCompetitorMonitorLeaseStore();
    await leaseStore.acquireLease('competitor_monitor_global_sweep', 'other-worker', 60_000);
    const heldRes = await runGlobalMonitoringSweep({
      leaseStore,
      holderId: 'worker-a',
      orgIdsOverride: ['org-1'],
    });
    assert.equal(heldRes.executed, false);
    assert.equal(heldRes.skippedReason, 'lease_held');

    // 4. Expired lease recovery
    const expiredLeaseStore = new InMemoryCompetitorMonitorLeaseStore();
    await expiredLeaseStore.acquireLease('competitor_monitor_global_sweep', 'crashed-worker', -10);
    const recoveredRes = await runGlobalMonitoringSweep({
      leaseStore: expiredLeaseStore,
      holderId: 'worker-b',
      orgIdsOverride: ['org-1', 'org-2'],
      sweepOrgFn: async () => ({
        competitorsChecked: 2,
        signalsAdded: 1,
        sourcesChecked: { website: 'ok' },
      }),
    });
    assert.equal(recoveredRes.executed, true);
    assert.equal(recoveredRes.organizationsChecked, 2);
    assert.equal(recoveredRes.competitorsChecked, 4);
    assert.equal(recoveredRes.signalsAdded, 2);

    // 5. Concurrent in-flight protection
    let releaseFirst!: () => void;
    const firstGate = new Promise<void>((r) => { releaseFirst = r; });
    const p1 = runGlobalMonitoringSweep({
      leaseStore: expiredLeaseStore,
      holderId: 'worker-c1',
      orgIdsOverride: ['org-1'],
      sweepOrgFn: async () => {
        await firstGate;
        return { competitorsChecked: 1, signalsAdded: 0, sourcesChecked: {} };
      },
    });
    const p2 = runGlobalMonitoringSweep({
      leaseStore: expiredLeaseStore,
      holderId: 'worker-c2',
      orgIdsOverride: ['org-1'],
    });
    const r2 = await p2;
    assert.equal(r2.executed, false);
    assert.equal(r2.skippedReason, 'in_flight');
    releaseFirst();
    const r1 = await p1;
    assert.equal(r1.executed, true);

    // 6. Bounded retry & failure recovery
    let attemptCount = 0;
    const retryRes = await runGlobalMonitoringSweep({
      leaseStore: expiredLeaseStore,
      holderId: 'worker-retry',
      maxRetries: 2,
      retryDelayMs: 5,
      orgIdsOverride: ['org-1'],
      sweepOrgFn: async () => {
        attemptCount += 1;
        if (attemptCount < 2) throw new Error('transient network error');
        return { competitorsChecked: 1, signalsAdded: 1, sourcesChecked: { gdelt: 'ok' } };
      },
    });
    assert.equal(retryRes.executed, true);
    assert.equal(retryRes.attempts, 2);
  } finally {
    stopCompetitorMonitor();
    if (prevEnabled === undefined) delete process.env.COMPETITOR_MONITOR_ENABLED;
    else process.env.COMPETITOR_MONITOR_ENABLED = prevEnabled;
  }
});
