import test from 'node:test';
import assert from 'node:assert/strict';
import {
    DeltaLakeEnterpriseDriver,
    StructuredConnectorError,
    validateDeltaLakeEndpoint,
    type EnterpriseConnectionConfig,
    type TenantContext,
} from '../src/services/enterpriseConnectors/index.js';

const TENANT: TenantContext = {
    organizationId: 'org-stage4-dl',
    userId: 'user-stage4-dl',
    role: 'admin',
};

function makeConfig(overrides: Partial<EnterpriseConnectionConfig> = {}): EnterpriseConnectionConfig {
    const now = new Date().toISOString();
    return {
        connectorId: 'conn-dl-1',
        organizationId: TENANT.organizationId,
        ownerUserId: TENANT.userId,
        type: 'delta_lake',
        name: 'Delta Lakehouse',
        host: 'https://myaccount.dfs.core.windows.net',
        databaseName: 'lakehouse',
        schemaName: 'gold',
        credentialRefId: 'cred-dl-1',
        readOnly: true,
        timeoutMs: 5000,
        maxRows: 100,
        status: 'configured',
        metadata: {},
        createdAt: now,
        updatedAt: now,
        ...overrides,
    };
}

test('Stage 4 DeltaLakeDriver: enforces HTTPS and blocks SSRF private/metadata endpoints', () => {
    assert.equal(
        validateDeltaLakeEndpoint('https://myaccount.dfs.core.windows.net/lakehouse'),
        'https://myaccount.dfs.core.windows.net'
    );

    const blocked = [
        'http://myaccount.dfs.core.windows.net',
        'https://localhost:8080',
        'https://127.0.0.1',
        'https://169.254.169.254/latest/meta-data',
        'https://10.0.0.5',
        'https://192.168.1.10',
    ];

    for (const url of blocked) {
        assert.throws(
            () => validateDeltaLakeEndpoint(url),
            (err: unknown) => err instanceof StructuredConnectorError && err.code === 'INVALID_CONFIG',
            `Expected SSRF/HTTPS rejection for ${url}`
        );
    }
});

test('Stage 4 DeltaLakeDriver: connects, checks health, discovers _delta_log tables, executes bounded query, and disconnects', async () => {
    const driver = new DeltaLakeEnterpriseDriver(() => ({
        async checkHealth() {
            return true;
        },
        async listPaths() {
            return [
                { name: 'gold/orders/_delta_log/00000000000000000000.json', isDirectory: false, contentLength: 512 },
                { name: 'gold/orders/part-0000.parquet', isDirectory: false, contentLength: 2048 },
            ];
        },
    }));

    const config = makeConfig();
    await driver.connect(config, { sasToken: 'sv=2022-11-02&ss=bfqt' });

    const health = await driver.healthCheck(TENANT);
    assert.equal(health.healthy, true);
    assert.equal(health.type, 'delta_lake');

    const schema = await driver.discoverSchema(TENANT);
    assert.equal(schema.tables.length, 1);
    assert.equal(schema.tables[0].tableName, 'gold/orders');

    const result = await driver.executeReadOnlyQuery(
        { sql: 'SELECT * FROM gold.orders', origin: 'user' },
        TENANT
    );
    assert.equal(result.rowCount, 2);
    assert.ok(result.provenance);

    await assert.rejects(
        () =>
            driver.executeReadOnlyQuery(
                { sql: 'DROP TABLE gold.orders', origin: 'user' },
                TENANT
            ),
        (err: unknown) => err instanceof StructuredConnectorError && err.code === 'INVALID_SQL'
    );

    await driver.disconnect(TENANT);
    const postDisconnect = await driver.healthCheck(TENANT);
    assert.equal(postDisconnect.healthy, false);
    assert.equal(postDisconnect.errorCode, 'NOT_CONFIGURED');
});
