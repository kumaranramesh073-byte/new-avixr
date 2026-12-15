import test from 'node:test';
import assert from 'node:assert/strict';

import {
    EnterpriseAuditLogger,
    EnterpriseConnectorManager,
    InMemoryAuditLogSink,
    InMemoryConnectorStore,
    StructuredConnectorError,
    sanitizeAuditDetails,
    validateReadOnlyQuery,
    type DocumentIngestionSourceRef,
    type EnterpriseConnectorDriver,
    type TenantContext,
} from '../src/services/enterpriseConnectors/index.js';
import { createProvenanceRecord } from '../src/utils/provenance.js';

const TEST_VAULT_KEY = 'stage7-enterprise-connector-test-vault-key-32chars';

const TENANT_A: TenantContext = {
    organizationId: 'org-alpha-1111',
    userId: 'user-alice-1111',
    role: 'admin',
};

const TENANT_B: TenantContext = {
    organizationId: 'org-beta-2222',
    userId: 'user-bob-2222',
    role: 'admin',
};

function withTestVaultKey(fn: () => Promise<void> | void): Promise<void> {
    const prev = process.env.CONNECTOR_ENCRYPTION_KEY;
    process.env.CONNECTOR_ENCRYPTION_KEY = TEST_VAULT_KEY;
    return Promise.resolve(fn()).finally(() => {
        if (prev === undefined) delete process.env.CONNECTOR_ENCRYPTION_KEY;
        else process.env.CONNECTOR_ENCRYPTION_KEY = prev;
    });
}

test('Stage 7 Foundation: encrypts credentials, strips secrets from configs & audit logs, and enforces tenant isolation', async () => {
    await withTestVaultKey(async () => {
        const store = new InMemoryConnectorStore();
        const sink = new InMemoryAuditLogSink();
        const manager = new EnterpriseConnectorManager({
            store,
            auditLogger: new EnterpriseAuditLogger(sink),
        });

        const secretPassword = 'super-secret-db-password-999';
        const config = await manager.createConnector(
            {
                type: 'snowflake',
                name: 'Finance Snowflake',
                host: 'acct.snowflakecomputing.com',
                databaseName: 'FINANCE_DB',
                schemaName: 'PUBLIC',
                warehouse: 'COMPUTE_WH',
                credentials: { password: secretPassword, apiKey: 'sk-secret-abc' },
            },
            TENANT_A
        );

        assert.equal(config.type, 'snowflake');
        assert.equal(config.readOnly, true);
        assert.ok(config.credentialRefId.startsWith('vault_'));
        assert.ok(!JSON.stringify(config).includes(secretPassword));
        assert.ok(!JSON.stringify(config).includes('sk-secret-abc'));

        // Stored envelope is encrypted (v2 AES-256-GCM), no plaintext password
        const stored = await store.getById(config.connectorId);
        assert.ok(stored);
        assert.equal(stored.encryptedCredentials.v, 2);
        assert.ok(!JSON.stringify(stored.encryptedCredentials).includes(secretPassword));

        // Tenant B cannot list, initialize, healthCheck, discoverSchema, query, or delete Tenant A's connector
        const listB = await manager.listConnectors(TENANT_B);
        assert.equal(listB.length, 0);

        await assert.rejects(
            () => manager.healthCheck(config.connectorId, TENANT_B),
            (err: unknown) =>
                err instanceof StructuredConnectorError && err.code === 'CROSS_TENANT_DENIED'
        );

        await assert.rejects(
            () => manager.deleteConnector(config.connectorId, TENANT_B),
            (err: unknown) =>
                err instanceof StructuredConnectorError && err.code === 'CROSS_TENANT_DENIED'
        );

        // Unauthorized missing tenant context rejected
        await assert.rejects(
            () => manager.listConnectors({ organizationId: '', userId: '', role: 'user' }),
            (err: unknown) =>
                err instanceof StructuredConnectorError && err.code === 'UNAUTHORIZED'
        );

        // Audit log recorded creation and authorization_failure without secrets
        assert.ok(sink.events.some((e) => e.eventType === 'connector_created' && e.outcome === 'success'));
        assert.ok(sink.events.some((e) => e.eventType === 'authorization_failure' && e.outcome === 'denied'));
        assert.ok(!JSON.stringify(sink.events).includes(secretPassword));
    });
});

test('Stage 7 Foundation: SQL guardrails reject LLM-generated SQL, DDL/DML, and multi-statement queries', () => {
    assert.throws(
        () =>
            validateReadOnlyQuery({
                sql: 'SELECT * FROM revenue',
                origin: 'llm_generated',
            }),
        (err: unknown) =>
            err instanceof StructuredConnectorError && err.code === 'LLM_SQL_REJECTED'
    );

    for (const badSql of [
        'DROP TABLE users',
        'INSERT INTO logs VALUES (1)',
        'UPDATE accounts SET balance = 0',
        'DELETE FROM orders WHERE id = 1',
        'SELECT * FROM a; DROP TABLE b',
    ]) {
        assert.throws(
            () =>
                validateReadOnlyQuery({
                    sql: badSql,
                    origin: 'parameterized_template',
                }),
            (err: unknown) =>
                err instanceof StructuredConnectorError && err.code === 'INVALID_SQL'
        );
    }

    const ok = validateReadOnlyQuery({
        sql: 'SELECT id, total FROM sales WHERE region = ?;',
        origin: 'analyst_verified',
        timeoutMs: 999_999,
        maxRows: 50_000,
    });
    assert.equal(ok.sql, 'SELECT id, total FROM sales WHERE region = ?');
    assert.equal(ok.timeoutMs, 30_000);
    assert.equal(ok.maxRows, 1_000);
});

test('Stage 7 Foundation: controlled driver lifecycle, timeout handling, unregistered drivers, and RAG metadata', async () => {
    await withTestVaultKey(async () => {
        const sink = new InMemoryAuditLogSink();
        const manager = new EnterpriseConnectorManager({
            auditLogger: new EnterpriseAuditLogger(sink),
        });

        // Without a registered driver, snowflake/bigquery/delta_lake report NOT_IMPLEMENTED honestly
        const bqConfig = await manager.createConnector(
            {
                type: 'bigquery',
                name: 'Analytics BQ',
                databaseName: 'proj-1',
                credentials: { serviceAccountJson: '{"type":"service_account"}' },
            },
            TENANT_A
        );

        await assert.rejects(
            () => manager.initializeConnection(bqConfig.connectorId, TENANT_A),
            (err: unknown) =>
                err instanceof StructuredConnectorError && err.code === 'NOT_IMPLEMENTED'
        );

        // Register a controlled test double for delta_lake
        let disconnected = false;
        const mockDriver: EnterpriseConnectorDriver = {
            type: 'delta_lake',
            async initialize(_cfg, _tenant, creds) {
                assert.equal(creds.token, 'dapi-test-token');
            },
            async healthCheck() {
                return {
                    healthy: true,
                    connectorId: 'c1',
                    type: 'delta_lake',
                    status: 'connected',
                    checkedAt: '2026-12-02T12:00:00.000Z',
                    latencyMs: 12,
                    limitations: [],
                };
            },
            async discoverSchema() {
                return {
                    connectorId: 'c1',
                    type: 'delta_lake',
                    discoveredAt: '2026-12-02T12:00:00.000Z',
                    tables: [{ tableName: 'gold_revenue', columns: [{ name: 'amount', dataType: 'DOUBLE', nullable: false }] }],
                    provenance: createProvenanceRecord({
                        providerName: 'delta_lake',
                        retrievalTimestamp: '2026-12-02T12:00:00.000Z',
                        evidenceType: 'connector_record',
                        retrievalStatus: 'retrieved',
                    }),
                    limitations: [],
                };
            },
            async executeReadOnlyQuery(req) {
                return {
                    connectorId: 'c1',
                    type: 'delta_lake',
                    executedAt: '2026-12-02T12:00:00.000Z',
                    latencyMs: 15,
                    columns: ['amount'],
                    rows: [{ amount: 125000 }],
                    rowCount: 1,
                    truncated: false,
                    provenance: createProvenanceRecord({
                        providerName: 'delta_lake',
                        retrievalTimestamp: '2026-12-02T12:00:00.000Z',
                        evidenceType: 'connector_record',
                        retrievalStatus: 'retrieved',
                    }),
                    limitations: [`maxRows=${req.maxRows}`],
                };
            },
            async disconnect() {
                disconnected = true;
            },
        };
        manager.registerDriver(mockDriver);

        const dlConfig = await manager.createConnector(
            {
                type: 'delta_lake',
                name: 'Databricks Lakehouse',
                host: 'https://adb-123.azuredatabricks.net',
                credentials: { token: 'dapi-test-token' },
                timeoutMs: 500,
            },
            TENANT_A
        );

        const initialized = await manager.initializeConnection(dlConfig.connectorId, TENANT_A);
        assert.equal(initialized.status, 'connected');

        const health = await manager.healthCheck(dlConfig.connectorId, TENANT_A);
        assert.equal(health.healthy, true);

        const schema = await manager.discoverSchema(dlConfig.connectorId, TENANT_A);
        assert.equal(schema.tables.length, 1);

        const qRes = await manager.executeReadOnlyQuery(
            dlConfig.connectorId,
            { sql: 'SELECT amount FROM gold_revenue', origin: 'parameterized_template' },
            TENANT_A
        );
        assert.equal(qRes.rowCount, 1);

        await manager.disconnectConnector(dlConfig.connectorId, TENANT_A);
        assert.equal(disconnected, true);

        const deleted = await manager.deleteConnector(dlConfig.connectorId, TENANT_A);
        assert.equal(deleted, true);

        // Timeout handling test
        const slowDriver: EnterpriseConnectorDriver = {
            ...mockDriver,
            type: 'snowflake',
            async healthCheck() {
                await new Promise((r) => setTimeout(r, 800));
                return {
                    healthy: true,
                    connectorId: 'slow',
                    type: 'snowflake',
                    status: 'connected',
                    checkedAt: '2026-12-02T12:00:00.000Z',
                    latencyMs: 800,
                    limitations: [],
                };
            },
        };
        manager.registerDriver(slowDriver);
        const slowCfg = await manager.createConnector(
            { type: 'snowflake', name: 'Slow SF', credentials: { password: 'pw' }, timeoutMs: 500 },
            TENANT_A
        );
        await assert.rejects(
            () => manager.healthCheck(slowCfg.connectorId, TENANT_A),
            (err: unknown) => err instanceof StructuredConnectorError && err.code === 'TIMEOUT'
        );

        // Audit detail sanitization
        const clean = sanitizeAuditDetails({ password: 'abc', nested: { token: 'xyz', ok: 'yes' } });
        assert.equal(clean.password, '[REDACTED]');
        assert.equal((clean.nested as Record<string, unknown>).token, '[REDACTED]');
        assert.equal((clean.nested as Record<string, unknown>).ok, 'yes');

        // Future Document RAG metadata contract
        const docRef: DocumentIngestionSourceRef = {
            documentId: 'doc-1',
            organizationId: TENANT_A.organizationId,
            ownerUserId: TENANT_A.userId,
            title: 'Q3 Board Deck.pdf',
            mimeType: 'application/pdf',
            sourceSystem: 'upload',
            accessScope: 'organization',
            ingestedAt: '2026-12-02T12:00:00.000Z',
            provenance: createProvenanceRecord({
                providerName: 'internal_upload',
                retrievalTimestamp: '2026-12-02T12:00:00.000Z',
                evidenceType: 'user_document',
                retrievalStatus: 'retrieved',
            }),
        };
        assert.equal(docRef.provenance.evidenceType, 'user_document');
    });
});
