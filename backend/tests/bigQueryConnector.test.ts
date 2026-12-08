import test from 'node:test';
import assert from 'node:assert/strict';
import {
    BigQueryEnterpriseDriver,
    StructuredConnectorError,
    type EnterpriseConnectionConfig,
    type TenantContext,
} from '../src/services/enterpriseConnectors/index.js';

const TENANT: TenantContext = {
    organizationId: 'org-stage4-bq',
    userId: 'user-stage4-bq',
    role: 'admin',
};

function makeConfig(overrides: Partial<EnterpriseConnectionConfig> = {}): EnterpriseConnectionConfig {
    const now = new Date().toISOString();
    return {
        connectorId: 'conn-bq-1',
        organizationId: TENANT.organizationId,
        ownerUserId: TENANT.userId,
        type: 'bigquery',
        name: 'BigQuery Analytics',
        databaseName: 'my-gcp-project',
        schemaName: 'analytics',
        credentialRefId: 'cred-bq-1',
        readOnly: true,
        timeoutMs: 5000,
        maxRows: 100,
        status: 'configured',
        metadata: { location: 'US' },
        createdAt: now,
        updatedAt: now,
        ...overrides,
    };
}

test('Stage 4 BigQueryDriver: connects, checks health, discovers schema, executes bounded query, and disconnects', async () => {
    const executedQueries: string[] = [];
    const driver = new BigQueryEnterpriseDriver(() => ({
        async query(options) {
            executedQueries.push(options.query);
            if (options.query.includes('INFORMATION_SCHEMA.COLUMNS')) {
                return [[
                    {
                        table_schema: 'analytics',
                        table_name: 'events',
                        column_name: 'event_id',
                        data_type: 'STRING',
                        is_nullable: 'NO',
                    },
                    {
                        table_schema: 'analytics',
                        table_name: 'events',
                        column_name: 'created_at',
                        data_type: 'TIMESTAMP',
                        is_nullable: 'YES',
                    },
                ]];
            }
            if (options.query.includes('SELECT 1 AS ok')) {
                return [[{ ok: 1 }]];
            }
            return [[
                { event_id: 'e1', total: 10 },
                { event_id: 'e2', total: 20 },
            ]];
        },
    }));

    const config = makeConfig();
    await driver.connect(config, {
        serviceAccountJson: JSON.stringify({
            client_email: 'bq@my-gcp-project.iam.gserviceaccount.com',
            private_key: '-----BEGIN PRIVATE KEY-----\nMOCK\n-----END PRIVATE KEY-----',
        }),
    });

    const health = await driver.healthCheck(TENANT);
    assert.equal(health.healthy, true);
    assert.equal(health.type, 'bigquery');

    const schema = await driver.discoverSchema(TENANT);
    assert.equal(schema.tables.length, 1);
    assert.equal(schema.tables[0].tableName, 'events');
    assert.equal(schema.tables[0].columns.length, 2);

    const result = await driver.executeReadOnlyQuery(
        { sql: 'SELECT event_id, total FROM analytics.events', origin: 'user' },
        TENANT
    );
    assert.equal(result.rowCount, 2);
    assert.ok(result.provenance);

    await assert.rejects(
        () =>
            driver.executeReadOnlyQuery(
                { sql: 'DROP TABLE analytics.events', origin: 'user' },
                TENANT
            ),
        (err: unknown) => err instanceof StructuredConnectorError && err.code === 'INVALID_SQL'
    );

    await driver.disconnect(TENANT);
    const postDisconnect = await driver.healthCheck(TENANT);
    assert.equal(postDisconnect.healthy, false);
    assert.equal(postDisconnect.errorCode, 'NOT_CONFIGURED');
    assert.ok(executedQueries.length >= 3);
});

test('Stage 4 BigQueryDriver: classifies auth errors and rejects invalid serviceAccountJson', async () => {
    const driver = new BigQueryEnterpriseDriver(() => ({
        async query() {
            throw new Error('401 Unauthenticated: invalid_grant');
        },
    }));

    const config = makeConfig({ connectorId: 'conn-bq-auth-err' });
    await assert.rejects(
        () => driver.connect(config, { serviceAccountJson: '{bad-json' }),
        (err: unknown) => err instanceof StructuredConnectorError && err.code === 'INVALID_CONFIG'
    );

    await assert.rejects(
        () => driver.connect(config, { serviceAccountJson: '{}' }),
        (err: unknown) => err instanceof StructuredConnectorError && err.code === 'UNAUTHORIZED'
    );
});
