import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import http from 'node:http';

process.env.SUPABASE_URL ||= 'https://unit-test-placeholder.supabase.co';
process.env.SUPABASE_SERVICE_ROLE_KEY ||= 'unit-test-service-key-placeholder-000000000000';

const { supabaseAdmin } = await import('../src/middleware/auth.js');
const { createBillingRouter } = await import('../src/routes/billing.js');
const { BillingService, InMemoryBillingStore } = await import('../src/services/billingService.js');
const { getServerPricingPlan } = await import('../src/services/paymentCatalog.js');
const { getOrganizationPlan, dnaToUserParams, formatDnaSummary } = await import('../src/services/userContext.js');
const { PlanUsageService, PlanLimitError } = await import('../src/services/planUsageService.js');
const { PLAN_LIMITS } = await import('../src/config/planLimits.js');
const { extractDocumentText } = await import('../src/services/documentIngestion/extractor.js');

async function withServer(app: express.Express, fn: (baseUrl: string) => Promise<void>) {
    const server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const addr = server.address() as { port: number };
    try {
        await fn(`http://127.0.0.1:${addr.port}`);
    } finally {
        await new Promise<void>((resolve) => server.close(() => resolve()));
    }
}

test('POST /api/billing/invoices blocks injection, non-captured, and cross-org tx and ignores client amount', async () => {
    const store = new InMemoryBillingStore();
    const billingService = new BillingService(store);
    await billingService.saveBillingAddress('org-a', 'user-a', {
        billingName: 'Acme Pvt Ltd',
        addressLine1: '1 MG Road',
        city: 'Bengaluru',
        state: 'Karnataka',
        postalCode: '560001',
    });

    const origFrom = supabaseAdmin.from;
    const mockTxRows = [
        {
            id: '11111111-1111-1111-1111-111111111111',
            order_id: 'order_captured_1',
            payment_id: 'pay_captured_1',
            organization_id: 'org-a',
            status: 'captured',
            amount: 3999,
            currency: 'INR',
            plan_code: 'pro_monthly',
            tier: 'pro',
            metadata: { amountPaise: 399900, planCode: 'pro_monthly' },
        },
        {
            id: '22222222-2222-2222-2222-222222222222',
            order_id: 'order_pending_1',
            payment_id: 'pay_pending_1',
            organization_id: 'org-a',
            status: 'pending',
            amount: 1499,
            currency: 'INR',
            plan_code: 'basic_monthly',
            tier: 'basic',
            metadata: { amountPaise: 149900, planCode: 'basic_monthly' },
        },
        {
            id: '33333333-3333-3333-3333-333333333333',
            order_id: 'order_other_org',
            payment_id: 'pay_other_org',
            organization_id: 'org-b',
            status: 'captured',
            amount: 1999,
            currency: 'INR',
            plan_code: 'plus_monthly',
            tier: 'plus',
            metadata: { amountPaise: 199900, planCode: 'plus_monthly' },
        },
    ];

    (supabaseAdmin as any).from = (table: string) => {
        if (table !== 'payment_transactions') throw new Error(`Unexpected table ${table}`);
        const filters: Record<string, string> = {};
        const builder: any = {
            select: () => builder,
            eq: (col: string, val: string) => {
                filters[col] = val;
                return builder;
            },
            maybeSingle: async () => {
                const hit = mockTxRows.find((r) =>
                    Object.entries(filters).every(([k, v]) => (r as any)[k] === v),
                );
                return { data: hit ?? null, error: null };
            },
        };
        return builder;
    };

    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => {
        req.organizationId = 'org-a';
        req.userId = 'user-a';
        next();
    });
    app.use('/api/billing', createBillingRouter(billingService));

    try {
        await withServer(app, async (base) => {
            // 1. Rejects PostgREST filter injection syntax
            const injRes = await fetch(`${base}/api/billing/invoices`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ transactionId: 'x,status.eq.captured', totalPaise: 1 }),
            });
            assert.equal(injRes.status, 400);

            // 2. Rejects cross-org transaction
            const crossRes = await fetch(`${base}/api/billing/invoices`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ transactionId: 'pay_other_org', totalPaise: 1 }),
            });
            assert.equal(crossRes.status, 404);

            // 3. Rejects non-captured transaction
            const pendRes = await fetch(`${base}/api/billing/invoices`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ transactionId: 'pay_pending_1', totalPaise: 1 }),
            });
            assert.equal(pendRes.status, 409);

            // 4. Ignores forged client amount/planCode and uses authoritative DB values
            const okRes = await fetch(`${base}/api/billing/invoices`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    transactionId: 'pay_captured_1',
                    planCode: 'free',
                    totalPaise: 100,
                    currency: 'USD',
                }),
            });
            assert.equal(okRes.status, 201);
            const body = (await okRes.json()) as any;
            assert.equal(body.invoice.planCode, 'pro_monthly');
            assert.equal(body.invoice.totalPaise, 399900);
            assert.equal(body.invoice.currency, 'INR');

            // 5. GET /api/billing/transactions maps real fields (not 0/null)
            const txListRes = await fetch(`${base}/api/billing/transactions`);
            assert.equal(txListRes.status, 200);
            const txList = (await txListRes.json()) as any;
            assert.equal(txList.total, 1);
            assert.equal(txList.items[0].plan, 'pro_monthly');
            assert.equal(txList.items[0].amountPaise, 399900);
            assert.equal(txList.items[0].paymentId, 'pay_captured_1');

            // 6. GET /api/billing/plans matches PLAN_LIMITS
            const plansRes = await fetch(`${base}/api/billing/plans`);
            const plans = (await plansRes.json()) as any[];
            assert.equal(plans[0].monthlyPriceInr, PLAN_LIMITS.Basic.monthlyPriceInr);
            assert.ok(plans[0].features.some((f: string) => f.includes(`${PLAN_LIMITS.Basic.octSimulationsPerDay}`)));
        });
    } finally {
        (supabaseAdmin as any).from = origFrom;
    }
});

test('getOrganizationPlan downgrades expired paid subscriptions to Free', async () => {
    const origFrom = supabaseAdmin.from;
    let mockRow: { plan: string; status: string; current_period_end: string } | null = null;
    (supabaseAdmin as any).from = () => ({
        select: () => ({
            eq: () => ({
                eq: () => ({
                    order: () => ({
                        limit: () => ({
                            maybeSingle: async () => ({ data: mockRow, error: null }),
                        }),
                    }),
                }),
            }),
        }),
    });

    try {
        mockRow = { plan: 'Pro', status: 'active', current_period_end: '2020-01-01T00:00:00.000Z' };
        assert.equal(await getOrganizationPlan('org-1'), 'Free');

        const futureIso = new Date(Date.now() + 86_400_000 * 10).toISOString();
        mockRow = { plan: 'Pro', status: 'active', current_period_end: futureIso };
        assert.equal(await getOrganizationPlan('org-1'), 'Pro');
    } finally {
        (supabaseAdmin as any).from = origFrom;
    }
});

test('dnaToUserParams and formatDnaSummary preserve all 14 Business DNA fields', () => {
    const dna = {
        companyName: 'Q-Sim Labs',
        companyWebsite: 'https://qsim.example',
        companyDescription: 'Decision AI',
        industry: 'SaaS',
        teamSize: '50-200',
        goals: ['Revenue Growth', 'Risk Reduction'],
        annualRevenue: '$10M',
        riskTolerance: 'Moderate',
        targetRegion: 'India',
        customerType: 'B2B Enterprise',
        monthlyRevenue: '$850K',
        monthlyBurn: '$200K',
        growthRate: '45% YoY',
        aiFocus: 'Forecasting',
    };
    const params = dnaToUserParams(dna);
    assert.equal(params.annualRevenue, '$10M');
    assert.equal(params.growthRate, '45% YoY');
    assert.equal(params.customerType, 'B2B Enterprise');
    assert.equal(params.targetRegion, 'India');
    assert.equal(params.monthlyRevenue, '$850K');
    assert.equal(params.monthlyBurn, '$200K');
    assert.equal(params.riskTolerance, 'Moderate');
    assert.equal(params.aiFocus, 'Forecasting');
    assert.equal(params.geography, 'India');
    const summary = formatDnaSummary(dna);
    assert.ok(summary.includes('Annual Revenue: $10M'));
    assert.ok(summary.includes('Growth Rate: 45% YoY'));
    assert.ok(summary.includes('AI Focus: Forecasting'));
});

test('Persistent PlanUsageService enforces concurrency limit and rolls back failed slots', async () => {
    const counts = new Map<string, number>();
    const store = {
        async getCount(orgId: string, type: string, key: string) {
            return counts.get(`${orgId}:${type}:${key}`) ?? 0;
        },
        async reserveSlot(orgId: string, type: string, key: string, limit: number) {
            const k = `${orgId}:${type}:${key}`;
            const cur = counts.get(k) ?? 0;
            if (cur >= limit) return { allowed: false, usedCount: cur };
            counts.set(k, cur + 1);
            return { allowed: true, usedCount: cur + 1 };
        },
        async releaseSlot(orgId: string, type: string, key: string) {
            const k = `${orgId}:${type}:${key}`;
            counts.set(k, Math.max(0, (counts.get(k) ?? 0) - 1));
        },
    };

    const svc = new PlanUsageService();
    const results = await Promise.allSettled(
        Array.from({ length: 10 }, () => svc.assertAndReserveOctSlotPersistent('org-basic', 'Basic', store)),
    );
    const fulfilled = results.filter((r) => r.status === 'fulfilled') as PromiseFulfilledResult<() => Promise<void>>[];
    const rejected = results.filter((r) => r.status === 'rejected') as PromiseRejectedResult[];
    assert.equal(fulfilled.length, 5); // Basic limit = 5/day
    assert.equal(rejected.length, 5);
    assert.ok(rejected[0].reason instanceof PlanLimitError);

    // Roll back one slot and verify 1 new slot opens
    await fulfilled[0].value();
    const releaseAgain = await svc.assertAndReserveOctSlotPersistent('org-basic', 'Basic', store);
    await releaseAgain();
});

test('ZIP extractor blocks path traversal entries (../) in DOCX archives', async () => {
    // Construct minimal local file header (PK\x03\x04) with traversal entry name "../../evil.txt"
    const name = Buffer.from('../../evil.txt', 'utf8');
    const hdr = Buffer.alloc(30);
    hdr.writeUInt32LE(0x04034b50, 0);
    hdr.writeUInt16LE(0, 8); // store method
    hdr.writeUInt32LE(0, 18); // compressed size
    hdr.writeUInt32LE(0, 22); // uncompressed size
    hdr.writeUInt16LE(name.length, 26);
    hdr.writeUInt16LE(0, 28);
    const badZip = Buffer.concat([hdr, name]);

    await assert.rejects(
        () => extractDocumentText(badZip, 'docx'),
        /path traversal blocked/i,
    );
});

test('test_1_inr pricing plan is inactive when NODE_ENV=production', async () => {
    const { execFileSync } = await import('node:child_process');
    const out = execFileSync(
        process.execPath,
        [
            '--import',
            'tsx',
            '-e',
            "import('./src/services/paymentCatalog.ts').then(m => console.log(JSON.stringify({ test: m.getServerPricingPlan('test_1_inr'), basic: m.getServerPricingPlan('basic_monthly')?.totalAmountPaise, plus: m.getServerPricingPlan('plus_monthly')?.totalAmountPaise, pro: m.getServerPricingPlan('pro_monthly')?.totalAmountPaise })))",
        ],
        {
            cwd: process.cwd(),
            env: { ...process.env, NODE_ENV: 'production' },
            encoding: 'utf8',
        },
    ).trim();
    const parsed = JSON.parse(out);
    assert.equal(parsed.test, null);
    assert.equal(parsed.basic, 149900);
    assert.equal(parsed.plus, 199900);
    assert.equal(parsed.pro, 399900);
});
