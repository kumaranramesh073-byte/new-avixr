import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { securityHeadersMiddleware, createApiRateLimiter } from '../src/middleware/security.js';
import { InMemoryNotificationStore, WebPushService } from '../src/services/webPushService.js';

test('SecurityHeadersMiddleware sets hardening headers and removes X-Powered-By', () => {
    const headers = new Map<string, string>();
    let removed = '';
    let nextCalled = false;
    const res: any = {
        removeHeader: (name: string) => { removed = name; },
        setHeader: (name: string, val: string) => { headers.set(name, val); },
    };
    securityHeadersMiddleware({} as any, res, () => { nextCalled = true; });
    assert.equal(nextCalled, true);
    assert.equal(removed, 'X-Powered-By');
    assert.equal(headers.get('X-Content-Type-Options'), 'nosniff');
    assert.equal(headers.get('X-Frame-Options'), 'DENY');
    assert.equal(headers.get('Referrer-Policy'), 'strict-origin-when-cross-origin');
});

test('ApiRateLimiter enforces limit, returns 429 with Retry-After, and skips health/webhook', () => {
    const limiter = createApiRateLimiter({ windowMs: 60_000, maxRequests: 2 });
    const makeRes = () => {
        const state: { statusCode: number; body: any; headers: Record<string, string> } = { statusCode: 200, body: null, headers: {} };
        return {
            state,
            setHeader: (k: string, v: string) => { state.headers[k] = v; },
            status: (code: number) => {
                state.statusCode = code;
                return { json: (b: any) => { state.body = b; } };
            },
        };
    };

    let passes = 0;
    const req: any = { path: '/api/sessions', ip: '10.0.0.1' };
    limiter(req, makeRes() as any, () => { passes++; });
    limiter(req, makeRes() as any, () => { passes++; });
    assert.equal(passes, 2);

    const blockedRes = makeRes();
    let blockedNext = false;
    limiter(req, blockedRes as any, () => { blockedNext = true; });
    assert.equal(blockedNext, false);
    assert.equal(blockedRes.state.statusCode, 429);
    assert.equal(blockedRes.state.body?.code, 'RATE_LIMIT_EXCEEDED');
    assert.ok(Number(blockedRes.state.headers['Retry-After']) >= 1);

    let skippedNext = false;
    limiter({ path: '/api/payments/webhook', ip: '10.0.0.1' } as any, makeRes() as any, () => { skippedNext = true; });
    assert.equal(skippedNext, true);
});

test('WebPushService lists org-isolated alerts and reports unconfigured channels honestly', async () => {
    const svc = new WebPushService(new InMemoryNotificationStore());
    await svc.dispatchAlert('org-1', {
        dedupKey: 'k1',
        severity: 'high',
        targetRole: 'admin',
        title: 'Margin Alert',
        message: 'Margin dropped',
    });
    const list1 = await svc.listAlerts('org-1');
    const list2 = await svc.listAlerts('org-2');
    assert.equal(list1.length, 1);
    assert.equal(list2.length, 0);

    const adapters = svc.getChannelAdapters();
    assert.equal(adapters.length, 4);
    for (const a of adapters) {
        assert.equal(a.isConfigured(), false);
        const res = await a.send(list1[0], 'target');
        assert.equal(res.status, 'not_configured');
        assert.equal(res.delivered, false);
    }

    const sql = fs.readFileSync('migrations/021_alerts_notifications_and_channels.sql', 'utf8');
    assert.match(sql, /CREATE TABLE IF NOT EXISTS public\.alerts_notifications/);
    assert.match(sql, /ENABLE ROW LEVEL SECURITY/);
});


test('Migration 020 and 021 SQL schemas enforce CHECK constraints, indexes, and RLS policies', () => {
    const sql020 = fs.readFileSync('migrations/020_historical_backtesting_and_provenance.sql', 'utf8');
    assert.match(sql020, /CREATE TABLE IF NOT EXISTS public\.historical_financial_records/);
    assert.match(sql020, /CREATE TABLE IF NOT EXISTS public\.backtest_benchmark_runs/);
    assert.match(sql020, /official_reported.*normalized_reported.*derived_calculated.*estimated.*unavailable/s);
    assert.match(sql020, /ENABLE ROW LEVEL SECURITY/);

    const sql021 = fs.readFileSync('migrations/021_alerts_notifications_and_channels.sql', 'utf8');
    assert.match(sql021, /CREATE UNIQUE INDEX IF NOT EXISTS idx_alerts_notifications_org_dedup/);
    assert.match(sql021, /severity IN \('critical_sos', 'high', 'medium', 'low'\)/);
});

test('WebPushService deduplicates alerts, maps snake_case rows, acknowledges, and escalates stale critical_sos', async () => {
    const { mapAlertRow } = await import('../src/services/webPushService.js');
    const mapped = mapAlertRow({
        id: 'a-1',
        organization_id: 'org-1',
        dedup_key: 'dup-1',
        severity: 'critical_sos',
        target_role: 'admin',
        title: 'Critical',
        message: 'Urgent',
        acknowledged: false,
        escalated: false,
        created_at: '2026-01-01T00:00:00.000Z',
    });
    assert.equal(mapped.organizationId, 'org-1');
    assert.equal(mapped.createdAt, '2026-01-01T00:00:00.000Z');

    const svc = new WebPushService(new InMemoryNotificationStore());
    const oldTs = new Date(Date.now() - 45 * 60 * 1000).toISOString();
    const first = await svc.dispatchAlert('org-1', {
        dedupKey: 'sos-1',
        severity: 'critical_sos',
        targetRole: 'admin',
        title: 'SOS Failure',
        message: 'Supply line down',
        createdAt: oldTs,
    });
    assert.equal(first.deduplicated, false);

    const dup = await svc.dispatchAlert('org-1', {
        dedupKey: 'sos-1',
        severity: 'critical_sos',
        targetRole: 'admin',
        title: 'SOS Failure',
        message: 'Supply line down',
        createdAt: oldTs,
    });
    assert.equal(dup.deduplicated, true);

    const sweep = await svc.runEscalationSweep('org-1');
    assert.equal(sweep.escalatedCount, 1);
    assert.deepEqual(sweep.escalatedIds, [first.alert.id]);

    const acked = await svc.acknowledgeAlert('org-1', 'user-1', first.alert.id);
    assert.equal(acked.acknowledged, true);
});

test('EnterpriseConnectorManager circuit breaker trips on repeated query failures and resets cleanly', async () => {
    const { EnterpriseConnectorManager } = await import('../src/services/enterpriseConnectors/manager.js');
    const manager = new EnterpriseConnectorManager({ circuitFailureThreshold: 2, circuitCooldownMs: 60_000 });
    const tenant = { organizationId: 'org-cb', userId: 'u-1', role: 'admin' as const };
    let driverCalls = 0;
    let shouldFail = true;

    manager.registerDriver({
        type: 'snowflake',
        async initialize() {},
        async healthCheck() {
            return { healthy: true, checkedAt: new Date().toISOString() };
        },
        async discoverSchema() {
            return { tables: [] };
        },
        async executeReadOnlyQuery() {
            driverCalls++;
            if (shouldFail) throw new Error('Simulated upstream failure');
            return {
                columns: ['ok'],
                rows: [{ ok: 1 }],
                rowCount: 1,
                truncated: false,
                executionTimeMs: 1,
                provenance: {
                    sourceType: 'snowflake',
                    sourceLabel: 'Mock',
                    retrievedAt: new Date().toISOString(),
                    verified: true,
                    queryOrEndpoint: 'SELECT 1',
                },
            };
        },
        async disconnect() {},
    });

    const cfg = await manager.createConnector(
        { type: 'snowflake', name: 'CB Test', host: 'acct.snowflakecomputing.com', credentials: { password: 'secret' } },
        tenant
    );

    await assert.rejects(() => manager.executeReadOnlyQuery(cfg.connectorId, { sql: 'SELECT 1' }, tenant));
    await assert.rejects(() => manager.executeReadOnlyQuery(cfg.connectorId, { sql: 'SELECT 1' }, tenant));
    assert.equal(driverCalls, 2);
    assert.equal(manager.getCircuitState(cfg.connectorId).isOpen, true);

    // Next attempt fails fast via CIRCUIT_OPEN without hitting driver
    await assert.rejects(
        () => manager.executeReadOnlyQuery(cfg.connectorId, { sql: 'SELECT 1' }, tenant),
        (err: any) => err?.code === 'CIRCUIT_OPEN'
    );
    assert.equal(driverCalls, 2);

    manager.resetCircuitBreaker(cfg.connectorId);
    shouldFail = false;
    const res = await manager.executeReadOnlyQuery(cfg.connectorId, { sql: 'SELECT 1' }, tenant);
    assert.equal(res.rowCount, 1);
    assert.equal(driverCalls, 3);
});


test('WhatIfModifiers parser clamps inputs and deterministically adjusts simulation scores and financials', async () => {
    const { parseWhatIfModifiers, applyWhatIfModifiersToResponse } = await import('../src/routes/simulate.js');

    assert.equal(parseWhatIfModifiers(null), null);
    assert.equal(parseWhatIfModifiers({ demandShockPct: 0, pricingChangePct: 0, supplyCostPct: 0, mitigationEffortPct: 0 }), null);

    const parsed = parseWhatIfModifiers({
        demandShockPct: 120,
        pricingChangePct: 10,
        supplyCostPct: -10,
        mitigationEffortPct: -5,
    });
    assert.deepEqual(parsed, {
        demandShockPct: 50,
        pricingChangePct: 10,
        supplyCostPct: -10,
        mitigationEffortPct: 0,
    });

    const base = {
        market_score: 60,
        blackrock_output: { rpn: 50, risk_category: 'Medium', ripple_effects: [], capital_recommendation: '' },
        vanguard_output: { stability_score: 70, actions: [], long_term_outlook: '' },
        ecosystem_output: { financial_projection: [{ period: 'Q1', revenue: 1000, cost: 600, profit: 400 }] },
    };
    const adjusted = applyWhatIfModifiersToResponse(base, {
        demandShockPct: 20,
        pricingChangePct: 10,
        supplyCostPct: 0,
        mitigationEffortPct: 10,
    });
    assert.ok(adjusted.market_score > base.market_score);
    assert.ok(adjusted.blackrock_output.rpn < base.blackrock_output.rpn);
    assert.equal(adjusted.ecosystem_output.financial_projection[0].revenue, 1320);
    assert.deepEqual(adjusted.whatIfApplied.demandShockPct, 20);
});

test('buildPlainEnglishExplanation handles insufficient data honestly and explains finite metrics', async () => {
    const { buildPlainEnglishExplanation } = await import('../src/routes/sessions.js');

    const empty = buildPlainEnglishExplanation({});
    assert.equal(empty.insufficientData, true);
    assert.equal(empty.factors.length, 0);

    const valid = buildPlainEnglishExplanation({
        topic: 'risk',
        simulation: {
            market_score: 74,
            blackrock_output: { rpn: 42, risk_category: 'Moderate' },
        },
    });
    assert.equal(valid.insufficientData, false);
    assert.equal(valid.factors.length, 2);
    assert.match(valid.factors[1], /42\/100/);
});

test('WebPushService deliverWithRetry tracks exponential backoff, retries transient failures, and handles unconfigured adapters', async () => {
    const svc = new WebPushService(new InMemoryNotificationStore());
    const [unconfigured] = svc.getChannelAdapters();
    const alert: any = {
        id: 'a-retry',
        organizationId: 'org-1',
        dedupKey: 'k-retry',
        severity: 'high',
        targetRole: 'admin',
        title: 'Test',
        message: 'Retry test',
        acknowledged: false,
        escalated: false,
        createdAt: new Date().toISOString(),
    };

    const unconfRes = await svc.deliverWithRetry(alert, unconfigured, 'target');
    assert.equal(unconfRes.deliveryStatus, 'not_configured');
    assert.equal(unconfRes.attempts, 0);

    let calls = 0;
    const flakyAdapter = {
        channel: 'web_push' as const,
        isConfigured: () => true,
        async send() {
            calls++;
            if (calls < 3) {
                return { channel: 'web_push' as const, status: 'failed' as const, delivered: false, reason: 'Transient 503' };
            }
            return { channel: 'web_push' as const, status: 'dispatched' as const, delivered: true };
        },
    };

    const retryRes = await svc.deliverWithRetry(alert, flakyAdapter, 'target', { maxAttempts: 3, baseDelayMs: 1 });
    assert.equal(retryRes.deliveryStatus, 'delivered');
    assert.equal(retryRes.attempts, 3);
    assert.deepEqual(retryRes.backoffScheduleMs, [1, 2]);

    const sql022 = fs.readFileSync('migrations/022_notification_delivery_status_and_retries.sql', 'utf8');
    assert.match(sql022, /ADD COLUMN IF NOT EXISTS delivery_status/);
    assert.match(sql022, /ADD COLUMN IF NOT EXISTS delivery_attempts/);
});
