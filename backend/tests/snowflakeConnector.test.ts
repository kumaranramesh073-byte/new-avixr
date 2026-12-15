import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import http from 'node:http';

import {
    EnterpriseAuditLogger,
    EnterpriseConnectorManager,
    InMemoryAuditLogSink,
    InMemoryConnectorStore,
    SnowflakeEnterpriseDriver,
    StructuredConnectorError,
    SupabaseAuditLogSink,
    SupabaseConnectorStore,
    type SnowflakeConnectionLike,
    type TenantContext,
} from '../src/services/enterpriseConnectors/index.js';
import { createEnterpriseConnectorsRouter } from '../src/routes/enterpriseConnectors.js';

const TEST_VAULT_KEY = 'stage8-snowflake-connector-test-vault-key-32chars';

const TENANT_A: TenantContext = {
    organizationId: 'org-sf-alpha',
    userId: 'user-sf-alice',
    role: 'admin',
};

const TENANT_B: TenantContext = {
    organizationId: 'org-sf-beta',
    userId: 'user-sf-bob',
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

function makeMockSnowflakeFactory(options: {
    connectError?: Error;
    queryRowsByPattern?: Array<{ match: RegExp; rows: Record<string, unknown>[] }>;
    onOptions?: (opts: Record<string, unknown>) => void;
    onDestroy?: () => void;
} = {}) {
    return (opts: Record<string, unknown>) => {
        options.onOptions?.(opts);
        const conn: SnowflakeConnectionLike = {
            connect(cb) {
                cb(options.connectError ?? null, conn);
            },
            execute({ sqlText, complete }) {
                const matched = options.queryRowsByPattern?.find((p) => p.match.test(sqlText));
                complete(null, {}, matched ? matched.rows : []);
            },
            destroy(cb) {
                options.onDestroy?.();
                cb(null);
            },
        };
        return conn;
    };
}

test('Stage 8 SnowflakeDriver: supports password, JWT, and OAuth auth, health check, schema discovery, bounded queries, and disconnect', async () => {
    await withVaultKey(async () => {
        const seenOpts: Array<Record<string, unknown>> = [];
        let destroyed = false;

        const driver = new SnowflakeEnterpriseDriver(
            makeMockSnowflakeFactory({
                onOptions: (o) => seenOpts.push(o),
                onDestroy: () => {
                    destroyed = true;
                },
                queryRowsByPattern: [
                    {
                        match: /CURRENT_ACCOUNT/i,
                        rows: [{ ACCOUNT: 'XY12345', WAREHOUSE: 'COMPUTE_WH', DATABASE_NAME: 'FINANCE' }],
                    },
                    {
                        match: /INFORMATION_SCHEMA\.COLUMNS/i,
                        rows: [
                            {
                                TABLE_CATALOG: 'FINANCE',
                                TABLE_SCHEMA: 'PUBLIC',
                                TABLE_NAME: 'REVENUE',
                                COLUMN_NAME: 'AMOUNT',
                                DATA_TYPE: 'NUMBER',
                                IS_NULLABLE: 'NO',
                            },
                            {
                                TABLE_CATALOG: 'FINANCE',
                                TABLE_SCHEMA: 'PUBLIC',
                                TABLE_NAME: 'REVENUE',
                                COLUMN_NAME: 'REGION',
                                DATA_TYPE: 'TEXT',
                                IS_NULLABLE: 'YES',
                            },
                        ],
                    },
                    {
                        match: /SELECT AMOUNT FROM REVENUE/i,
                        rows: [{ AMOUNT: 100 }, { AMOUNT: 200 }, { AMOUNT: 300 }],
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
                type: 'snowflake',
                name: 'Prod Snowflake',
                host: 'https://xy12345.us-east-1.snowflakecomputing.com',
                databaseName: 'FINANCE',
                schemaName: 'PUBLIC',
                warehouse: 'COMPUTE_WH',
                credentials: { password: 'sf-secret-password-123' },
                metadata: { username: 'SVC_QSIMUTRON' },
                maxRows: 2,
            },
            TENANT_A
        );

        const initCfg = await manager.initializeConnection(cfg.connectorId, TENANT_A);
        assert.equal(initCfg.status, 'connected');
        assert.equal(seenOpts[0].account, 'xy12345.us-east-1');
        assert.equal(seenOpts[0].password, 'sf-secret-password-123');

        const health = await manager.healthCheck(cfg.connectorId, TENANT_A);
        assert.equal(health.healthy, true);
        assert.equal(health.type, 'snowflake');

        const schema = await manager.discoverSchema(cfg.connectorId, TENANT_A);
        assert.equal(schema.tables.length, 1);
        assert.equal(schema.tables[0].tableName, 'REVENUE');
        assert.equal(schema.tables[0].columns.length, 2);
        assert.equal(schema.provenance.providerName, 'snowflake');

        // Bounded maxRows = 2 truncates 3-row result
        const queryRes = await manager.executeReadOnlyQuery(
            cfg.connectorId,
            { sql: 'SELECT AMOUNT FROM REVENUE WHERE REGION = ?', origin: 'parameterized_template', params: ['NA'] },
            TENANT_A
        );
        assert.equal(queryRes.rowCount, 2);
        assert.equal(queryRes.truncated, true);
        assert.equal(queryRes.provenance.providerName, 'snowflake');

        await manager.disconnectConnector(cfg.connectorId, TENANT_A);
        assert.equal(destroyed, true);

        // Verify JWT & OAuth options
        const jwtDriver = new SnowflakeEnterpriseDriver(
            makeMockSnowflakeFactory({ onOptions: (o) => seenOpts.push(o) })
        );
        await jwtDriver.initialize(
            { ...cfg, metadata: { username: 'SVC_JWT' } },
            TENANT_A,
            { privateKey: '-----BEGIN PRIVATE KEY-----abc', privateKeyPass: 'pass' }
        );
        assert.equal(seenOpts[1].authenticator, 'SNOWFLAKE_JWT');

        const oauthDriver = new SnowflakeEnterpriseDriver(
            makeMockSnowflakeFactory({ onOptions: (o) => seenOpts.push(o) })
        );
        await oauthDriver.initialize(cfg, TENANT_A, { oauthToken: 'oauth-tok-123' });
        assert.equal(seenOpts[2].authenticator, 'OAUTH');

        // Audit logs must never contain credentials
        assert.ok(!JSON.stringify(sink.events).includes('sf-secret-password-123'));
    });
});

test('Stage 8 SnowflakeDriver: classifies auth errors and rejects missing config', async () => {
    const driver = new SnowflakeEnterpriseDriver(
        makeMockSnowflakeFactory({
            connectError: new Error('Incorrect username or password was specified (390100)'),
        })
    );

    const baseCfg = {
        connectorId: 'c-auth',
        organizationId: TENANT_A.organizationId,
        ownerUserId: TENANT_A.userId,
        type: 'snowflake' as const,
        name: 'SF Auth Test',
        host: 'acct.snowflakecomputing.com',
        credentialRefId: 'vault_1',
        readOnly: true as const,
        timeoutMs: 5000,
        maxRows: 100,
        status: 'configured' as const,
        metadata: { username: 'USER1' },
        createdAt: '2026-12-02T12:00:00.000Z',
        updatedAt: '2026-12-02T12:00:00.000Z',
    };

    await assert.rejects(
        () => driver.initialize(baseCfg, TENANT_A, { password: 'wrong' }),
        (err: unknown) => err instanceof StructuredConnectorError && err.code === 'UNAUTHORIZED'
    );

    await assert.rejects(
        () => driver.initialize({ ...baseCfg, host: '' }, TENANT_A, { password: 'p' }),
        (err: unknown) => err instanceof StructuredConnectorError && err.code === 'INVALID_CONFIG'
    );
});

test('Stage 8 SupabaseConnectorStore & SupabaseAuditLogSink: persists encrypted records and scopes by organizationId', async () => {
    const savedRows: Record<string, Record<string, unknown>> = {};
    const auditInserts: Record<string, unknown>[] = [];

    const mockDb = {
        from(table: string) {
            if (table === 'enterprise_connector_audit_log') {
                return {
                    async insert(row: Record<string, unknown>) {
                        auditInserts.push(row);
                        return { error: null };
                    },
                };
            }
            return {
                async upsert(row: Record<string, unknown>) {
                    savedRows[String(row.id)] = row;
                    return { error: null };
                },
                select() {
                    const filters: Record<string, unknown> = {};
                    const builder = {
                        eq(col: string, val: unknown) {
                            filters[col] = val;
                            return builder;
                        },
                        async maybeSingle() {
                            const row = savedRows[String(filters.id)] ?? null;
                            return { data: row, error: null };
                        },
                        async order() {
                            const rows = Object.values(savedRows).filter(
                                (r) => r.organization_id === filters.organization_id
                            );
                            return { data: rows, error: null };
                        },
                    };
                    return builder;
                },
                delete() {
                    const filters: Record<string, unknown> = {};
                    const builder = {
                        eq(col: string, val: unknown) {
                            filters[col] = val;
                            return builder;
                        },
                        async select() {
                            const id = String(filters.id);
                            const existing = savedRows[id];
                            if (existing && existing.organization_id === filters.organization_id) {
                                delete savedRows[id];
                                return { data: [{ id }], error: null };
                            }
                            return { data: [], error: null };
                        },
                    };
                    return builder;
                },
            };
        },
    };

    const store = new SupabaseConnectorStore(mockDb as unknown as any);
    const auditSink = new SupabaseAuditLogSink(mockDb as unknown as any);

    await withVaultKey(async () => {
        const manager = new EnterpriseConnectorManager({
            store,
            auditLogger: new EnterpriseAuditLogger(auditSink),
        });
        const created = await manager.createConnector(
            {
                type: 'snowflake',
                name: 'DB Persisted SF',
                host: 'xy12345.us-east-1',
                credentials: { password: 'db-secret-password' },
                metadata: { username: 'SVC' },
            },
            TENANT_A
        );

        const loaded = await store.getById(created.connectorId);
        assert.ok(loaded);
        assert.equal(loaded.config.name, 'DB Persisted SF');
        assert.equal(loaded.encryptedCredentials.v, 2);

        const listA = await manager.listConnectors(TENANT_A);
        assert.equal(listA.length, 1);

        const listB = await manager.listConnectors(TENANT_B);
        assert.equal(listB.length, 0);

        const deleted = await manager.deleteConnector(created.connectorId, TENANT_A);
        assert.equal(deleted, true);
        assert.ok(auditInserts.length >= 2);
    });
});

test('Stage 8 Authenticated Routes: enforces auth, tenant isolation, Snowflake lifecycle, and LLM SQL rejection', async () => {
    await withVaultKey(async () => {
        const manager = new EnterpriseConnectorManager({
            store: new InMemoryConnectorStore(),
            auditLogger: new EnterpriseAuditLogger(new InMemoryAuditLogSink()),
        });
        manager.registerDriver(
            new SnowflakeEnterpriseDriver(
                makeMockSnowflakeFactory({
                    queryRowsByPattern: [
                        { match: /CURRENT_ACCOUNT/i, rows: [{ ACCOUNT: 'A1' }] },
                        {
                            match: /INFORMATION_SCHEMA/i,
                            rows: [
                                {
                                    TABLE_CATALOG: 'DB',
                                    TABLE_SCHEMA: 'PUBLIC',
                                    TABLE_NAME: 'METRICS',
                                    COLUMN_NAME: 'VAL',
                                    DATA_TYPE: 'NUMBER',
                                    IS_NULLABLE: 'NO',
                                },
                            ],
                        },
                        { match: /SELECT VAL FROM METRICS/i, rows: [{ VAL: 42 }] },
                    ],
                })
            )
        );

        const app = express();
        app.use(express.json());
        // Simulate authenticated middleware injecting req.userId / req.organizationId from headers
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
            // 1. Missing auth -> 401
            const unauth = await fetch(base);
            assert.equal(unauth.status, 401);

            // 2. Unsupported connector types -> 400 INVALID_CONFIG
            const badRes = await fetch(base, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'x-test-user': TENANT_A.userId,
                    'x-test-org': TENANT_A.organizationId,
                },
                body: JSON.stringify({ type: 'unknown_db', name: 'Unknown' }),
            });
            assert.equal(badRes.status, 400);

            // 3. Create Snowflake connector
            const createRes = await fetch(base, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'x-test-user': TENANT_A.userId,
                    'x-test-org': TENANT_A.organizationId,
                },
                body: JSON.stringify({
                    type: 'snowflake',
                    name: 'Route SF',
                    host: 'xy12345.us-east-1',
                    username: 'SVC_ROUTE',
                    credentials: { password: 'route-secret-password' },
                }),
            });
            assert.equal(createRes.status, 201);
            const createJson = (await createRes.json()) as { connector: { connectorId: string } };
            const connId = createJson.connector.connectorId;
            assert.ok(!JSON.stringify(createJson).includes('route-secret-password'));

            // 4. Initialize, Health, Schema, Query
            const initRes = await fetch(`${base}/${connId}/initialize`, {
                method: 'POST',
                headers: { 'x-test-user': TENANT_A.userId, 'x-test-org': TENANT_A.organizationId },
            });
            assert.equal(initRes.status, 200);

            const healthRes = await fetch(`${base}/${connId}/health`, {
                headers: { 'x-test-user': TENANT_A.userId, 'x-test-org': TENANT_A.organizationId },
            });
            assert.equal(healthRes.status, 200);

            const schemaRes = await fetch(`${base}/${connId}/schema`, {
                headers: { 'x-test-user': TENANT_A.userId, 'x-test-org': TENANT_A.organizationId },
            });
            assert.equal(schemaRes.status, 200);

            const queryRes = await fetch(`${base}/${connId}/query`, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'x-test-user': TENANT_A.userId,
                    'x-test-org': TENANT_A.organizationId,
                },
                body: JSON.stringify({
                    sql: 'SELECT VAL FROM METRICS',
                    origin: 'analyst_verified',
                }),
            });
            assert.equal(queryRes.status, 200);
            const queryJson = (await queryRes.json()) as { result: { rowCount: number } };
            assert.equal(queryJson.result.rowCount, 1);

            // 5. LLM-generated SQL rejected -> 400
            const llmSqlRes = await fetch(`${base}/${connId}/query`, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'x-test-user': TENANT_A.userId,
                    'x-test-org': TENANT_A.organizationId,
                },
                body: JSON.stringify({
                    sql: 'SELECT VAL FROM METRICS',
                    origin: 'llm_generated',
                }),
            });
            assert.equal(llmSqlRes.status, 400);

            // 6. Cross-tenant access denied -> 403
            const crossRes = await fetch(`${base}/${connId}/health`, {
                headers: { 'x-test-user': TENANT_B.userId, 'x-test-org': TENANT_B.organizationId },
            });
            assert.equal(crossRes.status, 403);

            // 7. Disconnect & Delete
            const discRes = await fetch(`${base}/${connId}/disconnect`, {
                method: 'POST',
                headers: { 'x-test-user': TENANT_A.userId, 'x-test-org': TENANT_A.organizationId },
            });
            assert.equal(discRes.status, 200);

            const delRes = await fetch(`${base}/${connId}`, {
                method: 'DELETE',
                headers: { 'x-test-user': TENANT_A.userId, 'x-test-org': TENANT_A.organizationId },
            });
            assert.equal(delRes.status, 200);
        } finally {
            await new Promise<void>((resolve) => server.close(() => resolve()));
        }
    });
});
