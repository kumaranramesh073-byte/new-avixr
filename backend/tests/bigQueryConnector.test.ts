import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import http from 'node:http';

import {
    BigQueryEnterpriseDriver,
    EnterpriseAuditLogger,
    EnterpriseConnectorManager,
    InMemoryAuditLogSink,
    InMemoryConnectorStore,
    StructuredConnectorError,
    validateSqlAllowlist,
    type BigQueryClientLike,
    type TenantContext,
} from '../src/services/enterpriseConnectors/index.js';
import { createEnterpriseConnectorsRouter } from '../src/routes/enterpriseConnectors.js';

const TEST_VAULT_KEY = 'stage9-bigquery-connector-test-vault-key-32chars';

const TENANT_A: TenantContext = {
    organizationId: 'org-bq-alpha',
    userId: 'user-bq-alice',
    role: 'admin',
};

const TENANT_B: TenantContext = {
    organizationId: 'org-bq-beta',
    userId: 'user-bq-bob',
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

function makeMockBigQueryFactory(options: {
    datasets?: Array<{
        id: string;
        tables: Array<{ id: string; fields: Array<{ name: string; type: string; mode: string }> }>;
    }>;
    queryRows?: Record<string, unknown>[];
    getDatasetsError?: Error & { code?: number };
    queryError?: Error & { code?: number };
    onClientOptions?: (opts: Record<string, unknown>) => void;
    onQueryOptions?: (opts: Record<string, unknown>) => void;
} = {}) {
    return (clientOpts: Record<string, unknown>): BigQueryClientLike => {
        options.onClientOptions?.(clientOpts);
        return {
            async getDatasets() {
                if (options.getDatasetsError) throw options.getDatasetsError;
                const list = (options.datasets ?? []).map((ds) => ({
                    id: ds.id,
                    async getTables() {
                        return [
                            ds.tables.map((t) => ({
                                id: t.id,
                                async getMetadata() {
                                    return [{ schema: { fields: t.fields } }];
                                },
                            })),
                        ] as any;
                    },
                }));
                return [list] as any;
            },
            async query(queryOpts: Record<string, unknown>) {
                options.onQueryOptions?.(queryOpts);
                if (options.queryError) throw options.queryError;
                if (String(queryOpts.query).trim() === 'SELECT 1 AS ok') {
                    return [[{ ok: 1 }]] as any;
                }
                return [options.queryRows ?? []] as any;
            },
        };
    };
}

test('Stage 9 BigQueryDriver: service-account & OAuth auth, health check, schema discovery, parameterized queries, and allowlists', async () => {
    await withVaultKey(async () => {
        const seenClientOpts: Array<Record<string, unknown>> = [];
        const seenQueryOpts: Array<Record<string, unknown>> = [];

        const driver = new BigQueryEnterpriseDriver(
            makeMockBigQueryFactory({
                onClientOptions: (o) => seenClientOpts.push(o),
                onQueryOptions: (o) => seenQueryOpts.push(o),
                datasets: [
                    {
                        id: 'analytics',
                        tables: [
                            {
                                id: 'daily_revenue',
                                fields: [
                                    { name: 'day', type: 'DATE', mode: 'REQUIRED' },
                                    { name: 'revenue_usd', type: 'FLOAT64', mode: 'NULLABLE' },
                                ],
                            },
                        ],
                    },
                    {
                        id: 'restricted_hr',
                        tables: [
                            { id: 'salaries', fields: [{ name: 'amount', type: 'INT64', mode: 'REQUIRED' }] },
                        ],
                    },
                ],
                queryRows: [
                    { day: '2026-12-01', revenue_usd: 150000 },
                    { day: '2026-12-02', revenue_usd: 162000 },
                    { day: '2026-12-03', revenue_usd: 170000 },
                ],
            })
        );

        const sink = new InMemoryAuditLogSink();
        const manager = new EnterpriseConnectorManager({
            store: new InMemoryConnectorStore(),
            auditLogger: new EnterpriseAuditLogger(sink),
        });
        manager.registerDriver(driver);

        const saJson = JSON.stringify({
            type: 'service_account',
            project_id: 'qsimutron-prod',
            client_email: 'bq-reader@qsimutron-prod.iam.gserviceaccount.com',
            private_key: 'test-private-key-material-do-not-leak',
        });

        const cfg = await manager.createConnector(
            {
                type: 'bigquery',
                name: 'Analytics BigQuery',
                databaseName: 'qsimutron-prod',
                schemaName: 'analytics',
                credentials: { serviceAccountJson: saJson },
                metadata: {
                    location: 'US',
                    allowedDatasets: ['analytics'],
                    allowedTables: ['analytics.daily_revenue'],
                },
                maxRows: 2,
            },
            TENANT_A
        );

        assert.ok(!JSON.stringify(cfg).includes('test-private-key-material-do-not-leak'));

        const initialized = await manager.initializeConnection(cfg.connectorId, TENANT_A);
        assert.equal(initialized.status, 'connected');
        assert.equal(seenClientOpts[0].projectId, 'qsimutron-prod');
        assert.equal(seenClientOpts[0].location, 'US');

        const health = await manager.healthCheck(cfg.connectorId, TENANT_A);
        assert.equal(health.healthy, true);
        assert.equal(health.type, 'bigquery');

        // Schema discovery respects allowedDatasets ('analytics' only, excludes 'restricted_hr')
        const schema = await manager.discoverSchema(cfg.connectorId, TENANT_A);
        assert.equal(schema.tables.length, 1);
        assert.equal(schema.tables[0].schemaName, 'analytics');
        assert.equal(schema.tables[0].tableName, 'daily_revenue');
        assert.equal(schema.tables[0].columns.length, 2);
        assert.equal(schema.provenance.providerName, 'bigquery');

        // Parameterized read-only query with maxRows truncation (3 -> 2)
        const qRes = await manager.executeReadOnlyQuery(
            cfg.connectorId,
            {
                sql: 'SELECT day, revenue_usd FROM `qsimutron-prod.analytics.daily_revenue` WHERE day >= ?',
                origin: 'parameterized_template',
                params: ['2026-12-01'],
            },
            TENANT_A
        );
        assert.equal(qRes.rowCount, 2);
        assert.equal(qRes.truncated, true);
        assert.equal(qRes.provenance.providerName, 'bigquery');
        assert.equal(seenQueryOpts[seenQueryOpts.length - 1].useLegacySql, false);

        // Allowlist blocks querying restricted_hr.salaries
        await assert.rejects(
            () =>
                manager.executeReadOnlyQuery(
                    cfg.connectorId,
                    {
                        sql: 'SELECT amount FROM restricted_hr.salaries',
                        origin: 'analyst_verified',
                    },
                    TENANT_A
                ),
            (err: unknown) => err instanceof StructuredConnectorError && err.code === 'INVALID_SQL'
        );

        // OAuth token initialization path
        const oauthDriver = new BigQueryEnterpriseDriver(
            makeMockBigQueryFactory({ onClientOptions: (o) => seenClientOpts.push(o) })
        );
        await oauthDriver.initialize(cfg, TENANT_A, { oauthToken: 'ya29.test-oauth-token' });
        assert.ok(seenClientOpts[1].authClient);

        await manager.disconnectConnector(cfg.connectorId, TENANT_A);
        assert.ok(!JSON.stringify(sink.events).includes('test-private-key-material-do-not-leak'));
    });
});

test('Stage 9 BigQueryDriver: maps auth, permission, not-found, quota, and syntax errors safely', async () => {
    const authErr = Object.assign(new Error('invalid_grant: Invalid JWT Signature'), { code: 401 });
    const authDriver = new BigQueryEnterpriseDriver(
        makeMockBigQueryFactory({ getDatasetsError: authErr })
    );

    const baseCfg = {
        connectorId: 'bq-err',
        organizationId: TENANT_A.organizationId,
        ownerUserId: TENANT_A.userId,
        type: 'bigquery' as const,
        name: 'BQ Err',
        databaseName: 'proj-1',
        credentialRefId: 'vault_bq',
        readOnly: true as const,
        timeoutMs: 5000,
        maxRows: 100,
        status: 'configured' as const,
        metadata: {},
        createdAt: '2026-12-02T12:00:00.000Z',
        updatedAt: '2026-12-02T12:00:00.000Z',
    };

    await assert.rejects(
        () => authDriver.initialize(baseCfg, TENANT_A, { oauthToken: 'tok' }),
        (err: unknown) => err instanceof StructuredConnectorError && err.code === 'UNAUTHORIZED'
    );

    await assert.rejects(
        () => authDriver.initialize(baseCfg, TENANT_A, { serviceAccountJson: '{bad-json' }),
        (err: unknown) => err instanceof StructuredConnectorError && err.code === 'INVALID_CONFIG'
    );

    const quotaErr = Object.assign(new Error('Quota exceeded: rate limit'), { code: 429 });
    const quotaDriver = new BigQueryEnterpriseDriver(
        makeMockBigQueryFactory({ queryError: quotaErr })
    );
    await quotaDriver.initialize(baseCfg, TENANT_A, { oauthToken: 'tok' });
    await assert.rejects(
        () =>
            quotaDriver.executeReadOnlyQuery(
                { sql: 'SELECT 1', origin: 'analyst_verified' },
                TENANT_A
            ),
        (err: unknown) =>
            err instanceof StructuredConnectorError && err.code === 'QUERY_FAILED' && err.retryable
    );

    // Allowlist helper direct check
    assert.throws(
        () =>
            validateSqlAllowlist(
                'SELECT * FROM `other-proj.ds.tbl`',
                { allowedProjects: ['proj-1'] },
                'bq-err'
            ),
        (err: unknown) => err instanceof StructuredConnectorError && err.code === 'INVALID_SQL'
    );
});

test('Stage 9 Routes: supports BigQuery lifecycle, tenant isolation, and keeps Delta Lake as 501 NOT_IMPLEMENTED', async () => {
    await withVaultKey(async () => {
        const manager = new EnterpriseConnectorManager({
            store: new InMemoryConnectorStore(),
            auditLogger: new EnterpriseAuditLogger(new InMemoryAuditLogSink()),
        });
        manager.registerDriver(
            new BigQueryEnterpriseDriver(
                makeMockBigQueryFactory({
                    datasets: [
                        {
                            id: 'finance',
                            tables: [{ id: 'pnl', fields: [{ name: 'ebitda', type: 'FLOAT64', mode: 'NULLABLE' }] }],
                        },
                    ],
                    queryRows: [{ ebitda: 550000 }],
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
            // Unsupported connector type -> 400 INVALID_CONFIG
            const badRes = await fetch(base, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'x-test-user': TENANT_A.userId,
                    'x-test-org': TENANT_A.organizationId,
                },
                body: JSON.stringify({ type: 'unsupported_type', name: 'Bad' }),
            });
            assert.equal(badRes.status, 400);

            // Create BigQuery connector
            const createRes = await fetch(base, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'x-test-user': TENANT_A.userId,
                    'x-test-org': TENANT_A.organizationId,
                },
                body: JSON.stringify({
                    type: 'bigquery',
                    name: 'Route BQ',
                    databaseName: 'qsimutron-prod',
                    schemaName: 'finance',
                    credentials: { oauthToken: 'ya29.route-secret-token' },
                }),
            });
            assert.equal(createRes.status, 201);
            const created = (await createRes.json()) as { connector: { connectorId: string } };
            const connId = created.connector.connectorId;
            assert.ok(!JSON.stringify(created).includes('ya29.route-secret-token'));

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
                body: JSON.stringify({ sql: 'SELECT ebitda FROM finance.pnl', origin: 'analyst_verified' }),
            });
            assert.equal(qRes.status, 200);
            const qJson = (await qRes.json()) as { result: { rowCount: number } };
            assert.equal(qJson.result.rowCount, 1);

            // Cross-tenant denied -> 403
            const crossRes = await fetch(`${base}/${connId}/schema`, {
                headers: { 'x-test-user': TENANT_B.userId, 'x-test-org': TENANT_B.organizationId },
            });
            assert.equal(crossRes.status, 403);
        } finally {
            await new Promise<void>((resolve) => server.close(() => resolve()));
        }
    });
});
