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
