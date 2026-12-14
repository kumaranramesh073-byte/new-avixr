/* ═══════════════════════════════════════════════════════════════════════════
   Q-SIMUTRON — Stage 8: Actual Snowflake SQL Driver (`snowflake-sdk`)
   Implements Stage 7 `EnterpriseConnectorDriver` for Snowflake SQL:
   - Password, Key-Pair JWT (`SNOWFLAKE_JWT`), and OAuth (`OAUTH`) auth
   - Health check (`SELECT CURRENT_ACCOUNT(), ...`)
   - Read-only schema discovery (`INFORMATION_SCHEMA.COLUMNS`)
   - Bounded read-only SQL execution with `maxRows` & `binds`
   - Graceful `destroy()` disconnect & sanitized error reporting
   ═══════════════════════════════════════════════════════════════════════════ */

import snowflake from 'snowflake-sdk';
import { sanitizeErrorMessage } from '../credentialVault.js';
import { createProvenanceRecord } from '../../utils/provenance.js';
import { validateReadOnlyQuery } from './sqlGuard.js';
import {
    StructuredConnectorError,
    type ConnectorHealthResult,
    type EnterpriseColumnMetadata,
    type EnterpriseConnectionConfig,
    type EnterpriseConnectorDriver,
    type EnterpriseSchemaMetadata,
    type EnterpriseTableMetadata,
    type ReadOnlyQueryRequest,
    type ReadOnlyQueryResult,
    type TenantContext,
} from './types.js';

export interface SnowflakeConnectionLike {
    connect(callback: (err: unknown, conn: unknown) => void): void;
    execute(options: {
        sqlText: string;
        binds?: unknown[];
        complete: (err: unknown, stmt: unknown, rows?: Record<string, unknown>[]) => void;
    }): void;
    destroy(callback: (err: unknown) => void): void;
}

export type SnowflakeConnectionFactory = (
    options: snowflake.ConnectionOptions
) => SnowflakeConnectionLike;

function extractAccountIdentifier(rawHost: string): string {
    return rawHost
        .trim()
        .replace(/^https?:\/\//i, '')
        .replace(/\.snowflakecomputing\.com.*$/i, '')
        .replace(/\/.*$/, '');
}

function isAuthErrorMessage(msg: string): boolean {
    const lower = msg.toLowerCase();
    return (
        lower.includes('incorrect username or password') ||
        lower.includes('authentication') ||
        lower.includes('jwt') ||
        lower.includes('token') ||
        lower.includes('390100') ||
        lower.includes('390144') ||
        lower.includes('401') ||
        lower.includes('403')
    );
}

export class SnowflakeEnterpriseDriver implements EnterpriseConnectorDriver {
    readonly type = 'snowflake' as const;
    private readonly createConn: SnowflakeConnectionFactory;
    private activeConn: SnowflakeConnectionLike | null = null;
    private activeConfig: EnterpriseConnectionConfig | null = null;

    constructor(createConn?: SnowflakeConnectionFactory) {
        this.createConn =
            createConn ??
            ((opts) => snowflake.createConnection(opts) as unknown as SnowflakeConnectionLike);
    }

    async initialize(
        config: EnterpriseConnectionConfig,
        _tenant: TenantContext,
        creds: Record<string, string>
    ): Promise<void> {
        const rawHost = config.host?.trim() ?? '';
        if (!rawHost) {
            throw new StructuredConnectorError(
                'INVALID_CONFIG',
                'Snowflake account host is required (e.g., xy12345.us-east-1).',
                { connectorId: config.connectorId }
            );
        }

        const oauthToken = creds.oauthToken || creds.token;
        const privateKey = creds.privateKey;
        const password = creds.password;
        const username = config.metadata?.username
            ? String(config.metadata.username).trim()
            : creds.username?.trim() || '';

        if (!oauthToken && !username) {
            throw new StructuredConnectorError(
                'INVALID_CONFIG',
                'Snowflake username is required for password or key-pair authentication.',
                { connectorId: config.connectorId }
            );
        }
        if (!oauthToken && !privateKey && !password) {
            throw new StructuredConnectorError(
                'INVALID_CONFIG',
                'Snowflake credentials require password, privateKey, or OAuth token.',
                { connectorId: config.connectorId }
            );
        }

        const connOptions: snowflake.ConnectionOptions = {
            account: extractAccountIdentifier(rawHost),
            username: username || undefined,
            database: config.databaseName || undefined,
            schema: config.schemaName || undefined,
            warehouse: config.warehouse || undefined,
            timeout: config.timeoutMs,
        };

        if (oauthToken) {
            connOptions.authenticator = 'OAUTH';
            connOptions.token = oauthToken;
        } else if (privateKey) {
            connOptions.authenticator = 'SNOWFLAKE_JWT';
            connOptions.privateKey = privateKey;
            if (creds.privateKeyPass) {
                connOptions.privateKeyPass = creds.privateKeyPass;
            }
        } else {
            connOptions.password = password;
        }

        const conn = this.createConn(connOptions);
        await new Promise<void>((resolve, reject) => {
            conn.connect((err) => {
                if (err) {
                    const safeMsg = sanitizeErrorMessage(err);
                    const code = isAuthErrorMessage(safeMsg) ? 'UNAUTHORIZED' : 'CONNECTION_FAILED';
                    reject(
                        new StructuredConnectorError(code, safeMsg, {
                            connectorId: config.connectorId,
                        })
                    );
                    return;
                }
                resolve();
            });
        });

        this.activeConn = conn;
        this.activeConfig = config;
    }

    private requireConnected(): {
        conn: SnowflakeConnectionLike;
        config: EnterpriseConnectionConfig;
    } {
        if (!this.activeConn || !this.activeConfig) {
            throw new StructuredConnectorError(
                'CONNECTION_FAILED',
                'Snowflake connection is not initialized.'
            );
        }
        return { conn: this.activeConn, config: this.activeConfig };
    }

    private async runSql(
        conn: SnowflakeConnectionLike,
        sqlText: string,
        binds: unknown[] | undefined,
        connectorId: string
    ): Promise<Record<string, unknown>[]> {
        return new Promise<Record<string, unknown>[]>((resolve, reject) => {
            conn.execute({
                sqlText,
                ...(binds && binds.length > 0 ? { binds } : {}),
                complete: (err, _stmt, rows) => {
                    if (err) {
                        const safeMsg = sanitizeErrorMessage(err);
                        reject(
                            new StructuredConnectorError('QUERY_FAILED', safeMsg, {
                                connectorId,
                            })
                        );
                        return;
                    }
                    resolve(Array.isArray(rows) ? rows : []);
                },
            });
        });
    }

    async healthCheck(_tenant: TenantContext): Promise<ConnectorHealthResult> {
        const start = Date.now();
        const checkedAt = new Date().toISOString();
        const { conn, config } = this.requireConnected();

        try {
            await this.runSql(
                conn,
                'SELECT CURRENT_ACCOUNT() AS account, CURRENT_WAREHOUSE() AS warehouse, CURRENT_DATABASE() AS database_name',
                undefined,
                config.connectorId
            );
            return {
                healthy: true,
                connectorId: config.connectorId,
                type: 'snowflake',
                status: 'connected',
                checkedAt,
                latencyMs: Date.now() - start,
                limitations: [],
            };
        } catch (err: any) {
            const code =
                err instanceof StructuredConnectorError ? err.code : 'CONNECTION_FAILED';
            return {
                healthy: false,
                connectorId: config.connectorId,
                type: 'snowflake',
                status: 'error',
                checkedAt,
                latencyMs: Date.now() - start,
                limitations: [err?.message || 'Snowflake health check failed.'],
                errorCode: code,
                errorMessage: err?.message || 'Snowflake health check failed.',
            };
        }
    }

    async discoverSchema(_tenant: TenantContext): Promise<EnterpriseSchemaMetadata> {
        const { conn, config } = this.requireConnected();
        const discoveredAt = new Date().toISOString();

        const sql =
            'SELECT TABLE_CATALOG, TABLE_SCHEMA, TABLE_NAME, COLUMN_NAME, DATA_TYPE, IS_NULLABLE ' +
            'FROM INFORMATION_SCHEMA.COLUMNS ' +
            "WHERE TABLE_SCHEMA != 'INFORMATION_SCHEMA' " +
            'ORDER BY TABLE_SCHEMA, TABLE_NAME, ORDINAL_POSITION ' +
            'LIMIT 200';

        const rows = await this.runSql(conn, sql, undefined, config.connectorId);

        const tableMap = new Map<string, EnterpriseTableMetadata>();
        for (const r of rows) {
            const db = typeof r.TABLE_CATALOG === 'string' ? r.TABLE_CATALOG : config.databaseName;
            const schema = typeof r.TABLE_SCHEMA === 'string' ? r.TABLE_SCHEMA : config.schemaName;
            const tableName = String(r.TABLE_NAME ?? '');
            if (!tableName) continue;
            const key = `${db ?? ''}.${schema ?? ''}.${tableName}`;
            let entry = tableMap.get(key);
            if (!entry) {
                entry = {
                    databaseName: db,
                    schemaName: schema,
                    tableName,
                    columns: [],
                };
                tableMap.set(key, entry);
            }
            const col: EnterpriseColumnMetadata = {
                name: String(r.COLUMN_NAME ?? ''),
                dataType: String(r.DATA_TYPE ?? 'UNKNOWN'),
                nullable: String(r.IS_NULLABLE ?? 'YES').toUpperCase() !== 'NO',
            };
            entry.columns.push(col);
        }

        const safeHost = config.host
            ? `https://${extractAccountIdentifier(config.host)}.snowflakecomputing.com`
            : undefined;

        return {
            connectorId: config.connectorId,
            type: 'snowflake',
            discoveredAt,
            tables: Array.from(tableMap.values()),
            provenance: createProvenanceRecord({
                sourceUrl: safeHost,
                providerName: 'snowflake',
                title: `Snowflake Schema (${config.name})`,
                retrievalTimestamp: discoveredAt,
                evidenceType: 'connector_record',
                retrievalStatus: 'retrieved',
                verificationOrigin: 'provider_metadata',
            }),
            limitations:
                rows.length >= 200
                    ? ['Schema discovery capped at 200 column metadata rows.']
                    : [],
        };
    }

    async executeReadOnlyQuery(
        request: ReadOnlyQueryRequest,
        _tenant: TenantContext
    ): Promise<ReadOnlyQueryResult> {
        const { conn, config } = this.requireConnected();
        const validated = validateReadOnlyQuery(request, config.connectorId);
        const start = Date.now();
        const executedAt = new Date().toISOString();

        const rawRows = await this.runSql(
            conn,
            validated.sql,
            request.params ? [...request.params] : undefined,
            config.connectorId
        );

        const truncated = rawRows.length > validated.maxRows;
        const rows = truncated ? rawRows.slice(0, validated.maxRows) : rawRows;
        const columns = rows.length > 0 ? Object.keys(rows[0]) : [];

        const safeHost = config.host
            ? `https://${extractAccountIdentifier(config.host)}.snowflakecomputing.com`
            : undefined;

        return {
            connectorId: config.connectorId,
            type: 'snowflake',
            executedAt,
            latencyMs: Date.now() - start,
            columns,
            rows,
            rowCount: rows.length,
            truncated,
            provenance: createProvenanceRecord({
                sourceUrl: safeHost,
                providerName: 'snowflake',
                title: `Snowflake Read-Only Query (${config.name})`,
                retrievalTimestamp: executedAt,
                evidenceType: 'connector_record',
                retrievalStatus: 'retrieved',
                verificationOrigin: 'provider_metadata',
            }),
            limitations: truncated
                ? [`Result set truncated to maxRows (${validated.maxRows}).`]
                : [],
        };
    }

    async disconnect(_tenant: TenantContext): Promise<void> {
        if (!this.activeConn) return;
        const conn = this.activeConn;
        this.activeConn = null;
        this.activeConfig = null;
        await new Promise<void>((resolve) => {
            conn.destroy(() => resolve());
        });
    }
}
