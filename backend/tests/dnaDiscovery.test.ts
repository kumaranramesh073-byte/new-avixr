import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';

process.env.SUPABASE_URL ||= 'https://unit-test-placeholder.supabase.co';
process.env.SUPABASE_SERVICE_ROLE_KEY ||= 'unit-test-service-key-placeholder-000000000000';

const {
    isPrivateOrRestrictedIp,
    validateAndResolveTargetUrl,
    discoverBusinessDnaFromWebsite,
} = await import('../src/services/websiteDiscovery.js');

test('SSRF guard blocks localhost, RFC1918, metadata, IPv6 loopback, non-HTTP, and credential URLs', async () => {
    for (const ip of ['127.0.0.1', '10.0.0.5', '172.16.1.1', '192.168.1.10', '169.254.169.254', '0.0.0.0', '::1', 'fe80::1', '::ffff:127.0.0.1']) {
        assert.equal(isPrivateOrRestrictedIp(ip), true, `Expected IP ${ip} to be blocked`);
    }
    assert.equal(isPrivateOrRestrictedIp('8.8.8.8'), false);

    for (const badUrl of [
        'http://localhost:3100',
        'http://127.0.0.1:8080/admin',
        'http://169.254.169.254/latest/meta-data/',
        'http://10.0.0.1/internal',
        'http://192.168.1.1/',
        'http://[::1]:3000/',
        'http://intranet.internal/api',
        'http://printer.local',
        'file:///etc/passwd',
        'javascript:alert(1)',
        'https://user:pass@avixr.com',
    ]) {
        await assert.rejects(
            () => validateAndResolveTargetUrl(badUrl),
            /blocked|allowed|credentials|valid public domain|Invalid/,
            `Expected ${badUrl} to be rejected`
        );
    }
});

test('Website discovery extracts structured JSON-LD & metadata without fabricating missing fields', async () => {
    const server = http.createServer((req, res) => {
        if (req.url === '/extensive') {
            res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
            res.end(`<!doctype html>
            <html>
              <head>
                <title>Acme Robotics Inc | Industrial Automation</title>
                <meta property="og:site_name" content="Acme Robotics" />
                <meta name="description" content="Autonomous warehouse robotics and palletizing systems for logistics centers." />
                <script>window.__SECRET__ = "ignore script text";</script>
                <script type="application/ld+json">
                  [
                    {
                      "@type": "Organization",
                      "name": "Acme Robotics",
                      "industry": "Manufacturing",
                      "areaServed": ["North America", "Europe"]
                    },
                    { "@type": "Product", "name": "AcmePalletBot X1" },
                    { "@type": "Service", "name": "24/7 Fleet Telemetry & Maintenance" }
                  ]
                </script>
              </head>
              <body>
                <h1>Autonomous Warehouse Robotics</h1>
                <p>Acme Robotics deploys modular palletizing robots for third-party logistics warehouses across North America and Europe.</p>
              </body>
            </html>`);
            return;
        }

        if (req.url === '/minimal') {
            res.writeHead(200, { 'Content-Type': 'text/html' });
            res.end('<html><head><title>MinimalCo</title></head><body><p>Hello.</p></body></html>');
            return;
        }

        if (req.url === '/blocked') {
            res.writeHead(403, { 'Content-Type': 'text/html' });
            res.end('<html><body>cf-browser-verification</body></html>');
            return;
        }

        if (req.url === '/redirect-ssrf') {
            res.writeHead(302, { Location: 'http://127.0.0.1:80/secret' });
            res.end();
            return;
        }

        res.writeHead(500);
        res.end('Server Error');
    });

    await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
    const port = (server.address() as net.AddressInfo).port;
    const base = `http://127.0.0.1:${port}`;

    try {
        // 1. Extensive site extraction
        const ext = await discoverBusinessDnaFromWebsite(`${base}/extensive`, { allowLocalTestHost: true });
        assert.equal(ext.discovered, true);
        assert.equal(ext.scrapeStatus, 'success');
        assert.equal(ext.businessName, 'Acme Robotics');
        assert.equal(ext.industry, 'Manufacturing');
        assert.match(ext.companyDescription || '', /Autonomous warehouse robotics/);
        assert.deepEqual(ext.products, ['AcmePalletBot X1']);
        assert.deepEqual(ext.services, ['24/7 Fleet Telemetry & Maintenance']);
        assert.deepEqual(ext.geographicMarkets, ['North America', 'Europe']);
        // Never invent unstated competitors or revenueModel
        assert.deepEqual(ext.competitors, []);
        assert.equal(ext.revenueModel, null);
        assert.ok(ext.provenance.unknownFields.includes('competitors'));
        assert.ok((ext.confidenceScore ?? 0) >= 75);
        assert.equal(ext.confidenceLevel, 'high');
        assert.equal(ext.needsUserConfirmation, false);

        // 2. Minimal site -> honest minimal_content status, requires user confirmation
        const min = await discoverBusinessDnaFromWebsite(`${base}/minimal`, { allowLocalTestHost: true });
        assert.equal(min.scrapeStatus, 'minimal_content');
        assert.equal(min.businessName, 'MinimalCo');
        assert.equal(min.companyDescription, null);
        assert.deepEqual(min.products, []);
        assert.equal(min.needsUserConfirmation, true);
        assert.ok(min.confirmationPrompt);

        // 3. Blocked site (403)
        const blk = await discoverBusinessDnaFromWebsite(`${base}/blocked`, { allowLocalTestHost: true });
        assert.equal(blk.discovered, false);
        assert.equal(blk.scrapeStatus, 'blocked');
        assert.equal(blk.businessName, null);

        // 4. Unreachable / 500 error
        const errRes = await discoverBusinessDnaFromWebsite(`${base}/error`, { allowLocalTestHost: true });
        assert.equal(errRes.discovered, false);
        assert.equal(errRes.scrapeStatus, 'unreachable');

        // 5. Closed local port unreachable
        await server.close();
        const closed = await discoverBusinessDnaFromWebsite(`${base}/extensive`, { allowLocalTestHost: true });
        assert.equal(closed.discovered, false);
        assert.equal(closed.scrapeStatus, 'unreachable');
    } finally {
        server.close();
    }
});
