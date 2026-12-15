import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';

process.env.SUPABASE_URL ||= 'https://unit-test-placeholder.supabase.co';
process.env.SUPABASE_SERVICE_ROLE_KEY ||= 'unit-test-service-key-placeholder-000000000000';

const { encryptCredentials, decryptCredentials, sanitizeErrorMessage } = await import(
    '../src/services/credentialVault.js'
);
const { assertReadOnlySql } = await import('../src/dataFabric/types.js');
const {
    CONNECTOR_CATALOG,
    fetchFromDataFabric,
    testConnectorConnection,
    executeConnectorQuery,
} = await import('../src/dataFabric/index.js');
const { generateChart } = await import('../src/tools/chartingTool.js');
const { generateTable } = await import('../src/tools/tableRetriever.js');
const { generateTextAnalysis } = await import('../src/tools/textRetriever.js');
const { generateMap } = await import('../src/tools/geospatialTool.js');
const { runOptimization } = await import('../src/tools/optimizerTool.js');

async function getClosedPort(): Promise<number> {
    const srv = net.createServer();
    await new Promise<void>(r => srv.listen(0, '127.0.0.1', r));
    const port = (srv.address() as net.AddressInfo).port;
    await new Promise<void>(r => srv.close(() => r()));
    return port;
}

test('Credential Vault encrypts/decrypts via AES-256-GCM and sanitizes secrets', () => {
    const env = encryptCredentials({ password: 'SuperSecretValue!123', apiKey: 'key_abc_999' });
    assert.equal(env.v, 2);
    assert.equal(env.alg, 'aes-256-gcm');
    assert.equal(JSON.stringify(env).includes('SuperSecretValue!123'), false);

    const decrypted = decryptCredentials(env);
    assert.equal(decrypted.password, 'SuperSecretValue!123');
    assert.equal(decrypted.apiKey, 'key_abc_999');

    const cleaned = sanitizeErrorMessage(
        new Error('Connection failed to mongodb://admin:TopSecret99@db.local:27017 Bearer eyJabc.def.ghi')
    );
    assert.equal(cleaned.includes('TopSecret99'), false);
    assert.equal(cleaned.includes('eyJabc.def.ghi'), false);
    assert.match(cleaned, /\*\*\*/);
});

test('Read-only SQL guard rejects write/DDL and multi-statement queries', () => {
    assert.equal(assertReadOnlySql('SELECT id, name FROM sales LIMIT 10;'), 'SELECT id, name FROM sales LIMIT 10');
    assert.match(assertReadOnlySql('WITH cte AS (SELECT 1) SELECT * FROM cte'), /^WITH cte/);
    assert.throws(() => assertReadOnlySql('DROP TABLE users'), /Only read-only SQL/);
    assert.throws(() => assertReadOnlySql('SELECT 1; DELETE FROM users'), /Multi-statement/);
    assert.throws(() => assertReadOnlySql('SELECT * FROM t WHERE x = 1 UNION INSERT INTO u VALUES (1)'), /prohibited/);
});

test('All unconfigured connectors and removed c3ai alias return Not Configured with 0 fake rows', async () => {
    for (const entry of CONNECTOR_CATALOG) {
        const res = await fetchFromDataFabric(entry.type, 'SELECT 1');
        assert.equal(res.connected, false, `${entry.type} must not report connected`);
        assert.equal(res.retrieved, false, `${entry.type} must not report retrieved`);
        assert.equal(res.status, 'Not Configured', `${entry.type} expected Not Configured`);
        assert.equal(res.rows.length, 0, `${entry.type} must return 0 fake rows`);
    }

    const legacy = await fetchFromDataFabric('c3ai', 'Turbine telemetry');
    assert.equal(legacy.connected, false);
    assert.equal(legacy.retrieved, false);
    assert.equal(legacy.status, 'Not Configured');
    assert.equal(legacy.rows.length, 0);
});

test('Unavailable local endpoint produces genuine Connection Failed across TCP/HTTP connectors', async () => {
    const closedPort = await getClosedPort();
    const unreachableUrl = `http://127.0.0.1:${closedPort}`;

    const checks = [
        {
            name: 'Postgres Unreachable',
            type: 'postgres' as const,
            host: '127.0.0.1',
            port: closedPort,
            databaseName: 'db',
            username: 'u',
            credentials: { password: 'p' },
            metadata: {},
        },
        {
            name: 'Redshift Unreachable',
            type: 'redshift' as const,
            host: '127.0.0.1',
            port: closedPort,
            databaseName: 'dev',
            username: 'u',
            credentials: { password: 'p' },
            metadata: {},
        },
        {
            name: 'SAP Unreachable',
            type: 'sap' as const,
            host: unreachableUrl,
            username: 'sapuser',
            credentials: { password: 'pw' },
            metadata: {},
        },
        {
            name: 'Weaviate Unreachable',
            type: 'weaviate' as const,
            host: unreachableUrl,
            credentials: { apiKey: 'test-key' },
            metadata: {},
        },
        {
            name: 'Databricks Unreachable',
            type: 'deltalake' as const,
            host: unreachableUrl,
            warehouse: 'wh-1',
            credentials: { token: 'dapi123' },
            metadata: {},
        },
    ];

    for (const cfg of checks) {
        const testRes = await testConnectorConnection(cfg);
        assert.equal(testRes.connected, false, `${cfg.name} must not connect`);
        assert.equal(testRes.status, 'Connection Failed', `${cfg.name} status=${testRes.status}`);

        const qRes = await executeConnectorQuery(cfg, 'SELECT 1');
        assert.equal(qRes.retrieved, false);
        assert.equal(qRes.rows.length, 0);
    }
});

test('REST connectors (SAP, Salesforce, Databricks, Weaviate, OSI PI, Maximo) execute live HTTP flows & reject 401/400 honestly', async () => {
    const VALID_TOKEN = 'valid-secret-token';
    const server = http.createServer(async (req, res) => {
        const chunks: Buffer[] = [];
        for await (const c of req) chunks.push(c as Buffer);
        const body = Buffer.concat(chunks).toString('utf8');
        const url = req.url || '/';

        // OAuth2 token endpoint (Salesforce)
        if (url === '/services/oauth2/token') {
            const params = new URLSearchParams(body);
            if (params.get('client_secret') !== 'good-secret') {
                res.writeHead(401, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ error: 'invalid_client', error_description: 'Bad secret' }));
                return;
            }
            const hostHeader = req.headers.host;
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ access_token: VALID_TOKEN, instance_url: `http://${hostHeader}` }));
            return;
        }

        // Auth check for other routes
        const auth = req.headers.authorization || '';
        const apiKeyHeader = req.headers.apikey;
        const okAuth =
            auth === `Bearer ${VALID_TOKEN}` ||
            auth === `Basic ${Buffer.from('gooduser:goodpass').toString('base64')}` ||
            apiKeyHeader === 'good-maximo-key';

        if (!okAuth) {
            res.writeHead(401, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ error: 'Unauthorized', message: 'Invalid credentials' }));
            return;
        }

        // Databricks SQL Statement Execution API
        if (url === '/api/2.0/sql/statements') {
            const parsed = JSON.parse(body || '{}');
            if (String(parsed.statement || '').includes('BAD_TABLE')) {
                res.writeHead(400, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ error_code: 'BAD_REQUEST', message: 'TABLE_OR_VIEW_NOT_FOUND' }));
                return;
            }
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({
                status: { state: 'SUCCEEDED' },
                manifest: { schema: { columns: [{ name: 'catalog' }, { name: 'rows' }] } },
                result: { data_array: [['prod_catalog', 42]] },
            }));
            return;
        }

        // SAP OData
        if (url.startsWith('/sap/opu/odata/')) {
            if (url.includes('$metadata')) {
                res.writeHead(200, { 'Content-Type': 'application/xml' });
                res.end('<edmx:Edmx Version="1.0"/>');
                return;
            }
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ d: { results: [{ BusinessPartner: 'BP-1001', Country: 'IN' }] } }));
            return;
        }

        // Salesforce SOQL & sobjects
        if (url === '/services/data/v61.0/sobjects/') {
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ sobjects: [{ name: 'Account' }, { name: 'Opportunity' }] }));
            return;
        }
        if (url.startsWith('/services/data/v61.0/query')) {
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ records: [{ Id: '001XX000003DGbY', Name: 'Acme Enterprise' }] }));
            return;
        }

        // Weaviate
        if (url === '/v1/.well-known/ready') {
            res.writeHead(200);
            res.end();
            return;
        }
        if (url === '/v1/schema') {
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ classes: [{ class: 'DocumentChunk', vectorizer: 'text2vec-openai' }] }));
            return;
        }

        // OSI PI Web API
        if (url === '/piwebapi/dataservers') {
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ Items: [{ Name: 'PLANT-PI-01' }] }));
            return;
        }

        // IBM Maximo
        if (url.startsWith('/maximo/api/whoami')) {
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ userName: 'maxadmin' }));
            return;
        }
        if (url.startsWith('/maximo/api/os/')) {
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ member: [{ wonum: 'WO-8801', status: 'APPR' }] }));
            return;
        }

        res.writeHead(404);
        res.end();
    });

    await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
    const port = (server.address() as net.AddressInfo).port;
    const baseUrl = `http://127.0.0.1:${port}`;

    try {
        // 1. Valid Databricks + Query Failure check
        const dbxCfg = { name: 'Delta Lake', type: 'deltalake' as const, host: baseUrl, warehouse: 'wh1', credentials: { token: VALID_TOKEN }, metadata: {} };
        const dbxTest = await testConnectorConnection(dbxCfg);
        assert.equal(dbxTest.connected, true);
        const dbxQuery = await executeConnectorQuery(dbxCfg, 'SELECT * FROM sales');
        assert.equal(dbxQuery.retrieved, true);
        assert.deepEqual(dbxQuery.rows, [{ catalog: 'prod_catalog', rows: 42 }]);
        const dbxBadQuery = await executeConnectorQuery(dbxCfg, 'SELECT * FROM BAD_TABLE');
        assert.equal(dbxBadQuery.retrieved, false);
        assert.equal(dbxBadQuery.status, 'Query Failed');

        // 2. SAP valid & invalid auth
        const sapGood = await executeConnectorQuery(
            { name: 'SAP', type: 'sap', host: baseUrl, username: 'gooduser', credentials: { password: 'goodpass' }, metadata: {} },
            'A_BusinessPartner'
        );
        assert.equal(sapGood.retrieved, true);
        assert.equal(sapGood.rows[0].BusinessPartner, 'BP-1001');

        const sapBad = await testConnectorConnection(
            { name: 'SAP', type: 'sap', host: baseUrl, username: 'bad', credentials: { password: 'wrong' }, metadata: {} }
        );
        assert.equal(sapBad.connected, false);
        assert.equal(sapBad.status, 'Authentication Failed');

        // 3. Salesforce OAuth2 valid & invalid secret
        const sfGood = await executeConnectorQuery(
            { name: 'SF', type: 'salesforce', host: baseUrl, credentials: { clientId: 'cid', clientSecret: 'good-secret' }, metadata: {} },
            'SELECT Id, Name FROM Account'
        );
        assert.equal(sfGood.retrieved, true);
        assert.equal(sfGood.rows[0].Name, 'Acme Enterprise');

        const sfBad = await testConnectorConnection(
            { name: 'SF', type: 'salesforce', host: baseUrl, credentials: { clientId: 'cid', clientSecret: 'wrong-secret' }, metadata: {} }
        );
        assert.equal(sfBad.connected, false);
        assert.equal(sfBad.status, 'Authentication Failed');

        // 4. Weaviate, OSI PI, Maximo
        const wvTest = await testConnectorConnection({ name: 'Weaviate', type: 'weaviate', host: baseUrl, credentials: { apiKey: VALID_TOKEN }, metadata: {} });
        assert.equal(wvTest.connected, true);
        assert.equal(wvTest.recordCount, 1);

        const piTest = await testConnectorConnection({ name: 'PI', type: 'osi_pi', host: baseUrl, username: 'gooduser', credentials: { password: 'goodpass' }, metadata: {} });
        assert.equal(piTest.connected, true);

        const maxQuery = await executeConnectorQuery({ name: 'Maximo', type: 'maximo', host: baseUrl, credentials: { apiKey: 'good-maximo-key' }, metadata: {} }, 'mxwo');
        assert.equal(maxQuery.retrieved, true);
        assert.equal(maxQuery.rows[0].wonum, 'WO-8801');
    } finally {
        await new Promise<void>(r => server.close(() => r()));
    }
});

test('Agent tools return zero fake data points when connectors are unconfigured', async () => {
    const chart = await generateChart('Revenue by quarter', 'snowflake');
    assert.deepEqual(chart.data, []);
    assert.match(chart.summary, /Not Configured/);

    const table = await generateTable('List open purchase orders', 'sap');
    assert.equal(table.columns[0], 'Connector');
    assert.equal(table.rows[0][1], 'Not Configured');

    const map = await generateMap('Facility risk map', 'azure');
    assert.deepEqual(map.locations, []);

    const text = await generateTextAnalysis('Query inventory docs', 'bigquery');
    assert.match(text.summary, /Not Configured/);

    const opt = await runOptimization('Optimize supply chain routes');
    assert.match(opt.summary, /No live enterprise operational data sources are connected/);
});
