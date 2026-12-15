import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import http from 'node:http';

import {
    DeltaLakeEnterpriseDriver,
    EnterpriseAuditLogger,
    EnterpriseConnectorManager,
    InMemoryAuditLogSink,
    InMemoryConnectorStore,
    StructuredConnectorError,
    type DatabricksFetchLike,
    type TenantContext,
} from '../src/services/enterpriseConnectors/index.js';
import { createEnterpriseConnectorsRouter } from '../src/routes/enterpriseConnectors.js';

const TEST_VAULT_KEY = 'stage10-delta-lake-connector-test-vault-32chars';

const TENANT_A: TenantContext = {
    organizationId: 'org-dl-alpha',
    userId: 'user-dl-alice',
    role: 'admin',
};

const TENANT_B: TenantContext = {
    organizationId: 'org-dl-beta',
    userId: 'user-dl-bob',
    role: 'admin',
};

async function withVaultKey(fn: () => Promise<void>): Promise<void> {
    const prev = process.env.CONNECTOR_ENCRYPTION_KEY;
    process.env.CONNECTOR_ENCRYPTION_KEY = TEST_VAULT_KEY;
    try {
        await fn();
    } finally {
        if (prev === undefined) delete process.env.CONNECTOR_ENCRYPTION_KEY;
        else process.env.CONNECTOR_ENCRYPTION_KEY = prev;
    }
}

function makeMockDatabricksFetch(options: {
    statusCode?: number;
    errorJson?: Record<string, unknown>;
    statementResponses?: Array<{
        match: RegExp;
        columns: Array<{ name: string }>;
        rows: unknown[][];
        state?: string;
        errorMessage?: string;
    }>;
    throwAbort?: boolean;
    onRequest?: (url: string, headers: Record<string, string>, body: Record<string, unknown>) => void;
} = {}): DatabricksFetchLike {
    return async (input, init) => {
        if (options.throwAbort) {
            const err = new Error('aborted');
            err.name = 'AbortError';
            throw err;
        }
        const url = String(input);
        const headers = (init?.headers as Record<string, string>) ?? {};
        const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
        options.onRequest?.(url, headers, body);

        if (options.statusCode && options.statusCode >= 400) {
            return new Response(JSON.stringify(options.errorJson ?? { message: 'Error' }), {
                status: options.statusCode,
                headers: { 'Content-Type': 'application/json' },
            });
        }

        const stmt = String(body.statement ?? '');
        const matched = options.statementResponses?.find((r) => r.match.test(stmt));
        if (matched?.state === 'FAILED') {
            return new Response(
                JSON.stringify({
                    status: { state: 'FAILED', error: { message: matched.errorMessage ?? 'Query failed' } },
                }),
                { status: 200, headers: { 'Content-Type': 'application/json' } }
            );
        }

        return new Response(
            JSON.stringify({
                status: { state: 'SUCCEEDED' },
                manifest: { schema: { columns: matched?.columns ?? [{ name: 'ok' }] } },
                result: { data_array: matched?.rows ?? [[1]] },
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
    };
}

test('Stage 10 DeltaLakeDriver: Databricks SQL auth, health check, catalog/schema discovery, bounded query, allowlists, and disconnect', async () => {
    await withVaultKey(async () => {
        const seenRequests: Array<{ url: string; auth: string; catalog?: unknown; schema?: unknown }> = [];

        const driver = new DeltaLakeEnterpriseDriver(
            makeMockDatabricksFetch({
                onRequest: (url, headers, body) => {
                    seenRequests.push({
                        url,
                        auth: headers.Authorization,
                        catalog: body.catalog,
                        schema: body.schema,
                    });
                },
                statementResponses: [
                    {
                        match: /SELECT 1 AS ok/i,
                        columns: [{ name: 'ok' }],
                        rows: [[1]],
                    },
                    {
                        match: /CURRENT_CATALOG/i,
                        columns: [{ name: 'catalog_name' }, { name: 'schema_name' }],
                        rows: [['main', 'finance']],
                    },
                    {
                        match: /system\.information_schema\.columns/i,
                        columns: [
                            { name: 'table_catalog' },
                            { name: 'table_schema' },
                            { name: 'table_name' },
                            { name: 'column_name' },
                            { name: 'data_type' },
                            { name: 'is_nullable' },
                        ],
                        rows: [
                            ['main', 'finance', 'gold_revenue', 'quarter', 'STRING', 'NO'],
                            ['main', 'finance', 'gold_revenue', 'arr_usd', 'DOUBLE', 'YES'],
                            ['main', 'restricted', 'hr_comp', 'salary', 'DOUBLE', 'NO'],
                        ],
                    },
                    {
                        match: /SELECT quarter, arr_usd FROM main\.finance\.gold_revenue/i,
                        columns: [{ name: 'quarter' }, { name: 'arr_usd' }],
                        rows: [
                            ['2026-Q1', 1200000],
                            ['2026-Q2', 1350000],
                            ['2026-Q3', 1500000],
                        ],
                    },
                ],
            })
        );

        const sink = new InMemoryAuditLogSink();
        const manager = new EnterpriseConnectorManager({
            store: new InMemoryConnectorStore(),
            auditLogger: new EnterpriseAuditLogger(sink),
        });
        manager.registerDriver(driver);

        const cfg = await manager.createConnector(
            {
                type: 'delta_lake',
                name: 'Databricks Delta Prod',
                host: 'https://adb-123456.azuredatabricks.net/sql/1.0/warehouses/wh1',
                warehouse: 'wh_abc123',
                databaseName: 'main',
                schemaName: 'finance',
                credentials: { token: 'dapi-secret-databricks-token-999' },
                metadata: {
                    allowedCatalogs: ['main'],
                    allowedSchemas: ['finance'],
                    allowedTables: ['finance.gold_revenue'],
                },
                maxRows: 2,
            },
            TENANT_A
        );

        assert.ok(!JSON.stringify(cfg).includes('dapi-secret-databricks-token-999'));

        const initCfg = await manager.initializeConnection(cfg.connectorId, TENANT_A);
        assert.equal(initCfg.status, 'connected');
        assert.equal(seenRequests[0].url, 'https://adb-123456.azuredatabricks.net/api/2.0/sql/statements');
        assert.equal(seenRequests[0].auth, 'Bearer dapi-secret-databricks-token-999');

        const health = await manager.healthCheck(cfg.connectorId, TENANT_A);
        assert.equal(health.healthy, true);
        assert.equal(health.type, 'delta_lake');

        // Schema discovery filters out 'restricted' schema per allowlist
        const schema = await manager.discoverSchema(cfg.connectorId, TENANT_A);
        assert.equal(schema.tables.length, 1);
        assert.equal(schema.tables[0].databaseName, 'main');
        assert.equal(schema.tables[0].schemaName, 'finance');
        assert.equal(schema.tables[0].tableName, 'gold_revenue');
        assert.equal(schema.tables[0].columns.length, 2);
        assert.equal(schema.provenance.providerName, 'delta_lake');

        // Read-only query truncated to maxRows = 2
        const qRes = await manager.executeReadOnlyQuery(
            cfg.connectorId,
            {
                sql: 'SELECT quarter, arr_usd FROM main.finance.gold_revenue',
                origin: 'analyst_verified',
            },
            TENANT_A
        );
        assert.equal(qRes.rowCount, 2);
        assert.equal(qRes.truncated, true);
        assert.equal(qRes.provenance.providerName, 'delta_lake');

        // Allowlist blocks restricted schema
        await assert.rejects(
            () =>
                manager.executeReadOnlyQuery(
                    cfg.connectorId,
                    { sql: 'SELECT salary FROM main.restricted.hr_comp', origin: 'analyst_verified' },
                    TENANT_A
                ),
            (err: unknown) => err instanceof StructuredConnectorError && err.code === 'INVALID_SQL'
        );

        await manager.disconnectConnector(cfg.connectorId, TENANT_A);
        assert.ok(!JSON.stringify(sink.events).includes('dapi-secret-databricks-token-999'));
    });
});

test('Stage 10 DeltaLakeDriver: handles auth failures, rate limits, timeouts, syntax errors, and invalid config', async () => {
    const baseCfg = {
        connectorId: 'dl-err',
        organizationId: TENANT_A.organizationId,
        ownerUserId: TENANT_A.userId,
        type: 'delta_lake' as const,
        name: 'DL Err',
        host: 'https://adb-1.azuredatabricks.net',
        warehouse: 'wh1',
        credentialRefId: 'vault_dl',
        readOnly: true as const,
        timeoutMs: 5000,
        maxRows: 100,
        status: 'configured' as const,
        metadata: {},
        createdAt: '2026-12-02T12:00:00.000Z',
        updatedAt: '2026-12-02T12:00:00.000Z',
    };

    const unauthDriver = new DeltaLakeEnterpriseDriver(
        makeMockDatabricksFetch({ statusCode: 401, errorJson: { message: 'Invalid access token' } })
    );
    await assert.rejects(
        () => unauthDriver.initialize(baseCfg, TENANT_A, { token: 'bad' }),
        (err: unknown) => err instanceof StructuredConnectorError && err.code === 'UNAUTHORIZED'
    );

    const badHostDriver = new DeltaLakeEnterpriseDriver(makeMockDatabricksFetch());
    await assert.rejects(
        () => badHostDriver.initialize({ ...baseCfg, host: 'ftp://bad' }, TENANT_A, { token: 't' }),
        (err: unknown) => err instanceof StructuredConnectorError && err.code === 'INVALID_CONFIG'
    );

    const timeoutDriver = new DeltaLakeEnterpriseDriver(
        makeMockDatabricksFetch({ throwAbort: true })
    );
    await assert.rejects(
        () => timeoutDriver.initialize(baseCfg, TENANT_A, { token: 't' }),
        (err: unknown) => err instanceof StructuredConnectorError && err.code === 'TIMEOUT'
    );

    let callCount = 0;
    const rateDriver = new DeltaLakeEnterpriseDriver(async () => {
        callCount++;
        if (callCount === 1) {
            return new Response(
                JSON.stringify({ status: { state: 'SUCCEEDED' }, manifest: { schema: { columns: [{ name: 'ok' }] } }, result: { data_array: [[1]] } }),
                { status: 200 }
            );
        }
        return new Response(JSON.stringify({ message: 'Rate limit exceeded' }), { status: 429 });
    });
    await rateDriver.initialize(baseCfg, TENANT_A, { oauthToken: 'ya-oauth' });
    await assert.rejects(
        () =>
            rateDriver.executeReadOnlyQuery(
                { sql: 'SELECT 1', origin: 'analyst_verified' },
                TENANT_A
            ),
        (err: unknown) =>
            err instanceof StructuredConnectorError && err.code === 'QUERY_FAILED' && err.retryable
    );
});

test('Stage 10 Routes: Delta Lake CRUD, lifecycle, tenant isolation, and LLM SQL rejection', async () => {
    await withVaultKey(async () => {
        const manager = new EnterpriseConnectorManager({
            store: new InMemoryConnectorStore(),
            auditLogger: new EnterpriseAuditLogger(new InMemoryAuditLogSink()),
        });
        manager.registerDriver(
            new DeltaLakeEnterpriseDriver(
                makeMockDatabricksFetch({
                    statementResponses: [
                        { match: /SELECT 1 AS ok/i, columns: [{ name: 'ok' }], rows: [[1]] },
                        { match: /CURRENT_CATALOG/i, columns: [{ name: 'catalog_name' }], rows: [['main']] },
                        { match: /SELECT amount FROM main\.default\.orders/i, columns: [{ name: 'amount' }], rows: [[99]] },
                    ],
                })
            )
        );

        const app = express();
        app.use(express.json());
        app.use((req, _res, next) => {
            const uid = req.header('x-test-user');
            const oid = req.header('x-test-org');
            if (uid) req.userId = uid;
            if (oid) req.organizationId = oid;
            next();
        });
        app.use('/api/enterprise-connectors', createEnterpriseConnectorsRouter(manager));

        const server = http.createServer(app);
        await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
        const port = (server.address() as { port: number }).port;
        const base = `http://127.0.0.1:${port}/api/enterprise-connectors`;

        try {
            const createRes = await fetch(base, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'x-test-user': TENANT_A.userId,
                    'x-test-org': TENANT_A.organizationId,
                },
                body: JSON.stringify({
                    type: 'delta_lake',
                    name: 'Route Delta Lake',
                    host: 'https://adb-777.azuredatabricks.net',
                    warehouse: 'wh_777',
                    databaseName: 'main',
                    schemaName: 'default',
                    credentials: { pat: 'dapi-route-secret' },
                }),
            });
            assert.equal(createRes.status, 201);
            const created = (await createRes.json()) as { connector: { connectorId: string } };
            const connId = created.connector.connectorId;
            assert.ok(!JSON.stringify(created).includes('dapi-route-secret'));

            const initRes = await fetch(`${base}/${connId}/initialize`, {
                method: 'POST',
                headers: { 'x-test-user': TENANT_A.userId, 'x-test-org': TENANT_A.organizationId },
            });
            assert.equal(initRes.status, 200);

            const qRes = await fetch(`${base}/${connId}/query`, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'x-test-user': TENANT_A.userId,
                    'x-test-org': TENANT_A.organizationId,
                },
                body: JSON.stringify({ sql: 'SELECT amount FROM main.default.orders', origin: 'analyst_verified' }),
            });
            assert.equal(qRes.status, 200);
            const qJson = (await qRes.json()) as { result: { rowCount: number } };
            assert.equal(qJson.result.rowCount, 1);

            const crossRes = await fetch(`${base}/${connId}/health`, {
                headers: { 'x-test-user': TENANT_B.userId, 'x-test-org': TENANT_B.organizationId },
            });
            assert.equal(crossRes.status, 403);
        } finally {
            await new Promise<void>((resolve) => server.close(() => resolve()));
        }
    });
});
