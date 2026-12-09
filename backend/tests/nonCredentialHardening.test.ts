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
