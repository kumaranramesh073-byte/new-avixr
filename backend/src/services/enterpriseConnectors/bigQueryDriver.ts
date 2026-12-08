/* ═══════════════════════════════════════════════════════════════════════════
   Q-SIMUTRON — Stage 4: BigQuery Enterprise Driver (`@google-cloud/bigquery`)
   Implements `EnterpriseConnectorDriver` for Google BigQuery:
   - Service Account JSON (`credentials` / `serviceAccountJson`) or ADC auth
   - Health check (`SELECT 1 AS ok`)
   - Read-only schema discovery (`INFORMATION_SCHEMA.COLUMNS`)
   - Bounded read-only SQL execution with `maxResults` & parameterized `params`
   - Graceful `disconnect()` & sanitized error reporting
   ═══════════════════════════════════════════════════════════════════════════ */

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

export interface BigQueryClientLike {
    query(options: {
        query: string;
        params?: unknown[] | Record<string, unknown>;
        maximumBytesBilled?: string;
        maxResults?: number;
        jobTimeoutMs?: number;
        location?: string;
        useLegacySql?: boolean;
    }): Promise<[Record<string, unknown>[], ...unknown[]]>;
}

export type BigQueryClientFactory = (options: {
    projectId: string;
    credentials?: Record<string, unknown>;
    keyFilename?: string;
    location?: string;
}) => Promise<BigQueryClientLike> | BigQueryClientLike;

async function defaultBigQueryFactory(options: {
    projectId: string;
    credentials?: Record<string, unknown>;
    keyFilename?: string;
    location?: string;
}): Promise<BigQueryClientLike> {
    // @ts-expect-error optional runtime peer dependency
    const { BigQuery } = await import('@google-cloud/bigquery');
    return new BigQuery({
        projectId: options.projectId,
        credentials: options.credentials,
        keyFilename: options.keyFilename,
        location: options.location,
    }) as unknown as BigQueryClientLike;
}

function isAuthErrorMessage(msg: string): boolean {
    const lower = msg.toLowerCase();
    return (
        lower.includes('unauthenticated') ||
        lower.includes('permission denied') ||
        lower.includes('invalid_grant') ||
        lower.includes('invalid_jwt') ||
        lower.includes('could not load the default credentials') ||
        lower.includes('401') ||
        lower.includes('403')
    );
}

function parseServiceAccountCredentials(
    raw: unknown,
    connectorId: string
): Record<string, unknown> | undefined {
    if (!raw) return undefined;
    if (typeof raw === 'object' && !Array.isArray(raw)) {
        return raw as Record<string, unknown>;
    }
    if (typeof raw === 'string' && raw.trim().length > 0) {
        try {
            const parsed = JSON.parse(raw);
            if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
                return parsed as Record<string, unknown>;
            }
        } catch {
            throw new StructuredConnectorError(
                'INVALID_CONFIG',
                'BigQuery serviceAccountJson must be valid JSON.',
                { connectorId }
            );
        }
    }
    return undefined;
}

async function withTimeout<T>(
    promise: Promise<T>,
    timeoutMs: number,
    connectorId: string
): Promise<T> {
    let timer: NodeJS.Timeout | undefined;
    try {
        return await Promise.race([
            promise,
            new Promise<never>((_, reject) => {
                timer = setTimeout(() => {
                    reject(
                        new StructuredConnectorError(
                            'TIMEOUT',
                            `BigQuery operation timed out after ${timeoutMs}ms`,
                            { connectorId, retryable: true }
                        )
                    );
                }, timeoutMs);
            }),
        ]);
    } finally {
        if (timer) clearTimeout(timer);
    }
}

export class BigQueryEnterpriseDriver implements EnterpriseConnectorDriver {
    public readonly type = 'bigquery' as const;
    private active: {
        client: BigQueryClientLike;
        config: EnterpriseConnectionConfig;
        projectId: string;
        location?: string;
    } | null = null;
    private readonly clientFactory: BigQueryClientFactory;

    constructor(clientFactory: BigQueryClientFactory = defaultBigQueryFactory) {
        this.clientFactory = clientFactory;
    }

    async initialize(_config: EnterpriseConnectionConfig, _tenant: TenantContext): Promise<void> {
        // Initialization is performed during connect() with decrypted credentials.
    }

    private resolveProjectId(
        config: EnterpriseConnectionConfig,
        credentials: Record<string, unknown>
    ): string {
        const projectId =
            (typeof credentials.projectId === 'string' && credentials.projectId.trim()) ||
            (typeof config.databaseName === 'string' && config.databaseName.trim()) ||
            (typeof config.metadata?.projectId === 'string' && config.metadata.projectId.trim()) ||
            '';
        if (!projectId) {
            throw new StructuredConnectorError(
                'INVALID_CONFIG',
                'BigQuery projectId (or databaseName) is required.',
                { connectorId: config.connectorId }
            );
        }
        return projectId;
    }

    async connect(
        config: EnterpriseConnectionConfig,
        credentials: Record<string, unknown>
    ): Promise<void> {
        const projectId = this.resolveProjectId(config, credentials);
        const saCreds =
            parseServiceAccountCredentials(credentials.serviceAccountJson, config.connectorId) ??
            parseServiceAccountCredentials(credentials.credentials, config.connectorId);
        const keyFilename =
            typeof credentials.keyFilename === 'string' && credentials.keyFilename.trim()
                ? credentials.keyFilename.trim()
                : undefined;
        const location =
            (typeof config.metadata?.location === 'string' && config.metadata.location.trim()) ||
            undefined;

        const client = await this.clientFactory({
            projectId,
            credentials: saCreds,
            keyFilename,
            location,
        });

        try {
            await withTimeout(
                client.query({
                    query: 'SELECT 1 AS ok',
                    useLegacySql: false,
                    maxResults: 1,
                    jobTimeoutMs: config.timeoutMs,
                    location,
                }),
                config.timeoutMs,
                config.connectorId
            );
            this.active = { client, config, projectId, location };
        } catch (err) {
            if (err instanceof StructuredConnectorError) throw err;
            const safeMsg = sanitizeErrorMessage(err);
            throw new StructuredConnectorError(
                isAuthErrorMessage(safeMsg) ? 'UNAUTHORIZED' : 'CONNECTION_FAILED',
                `BigQuery connection failed: ${safeMsg}`,
                { connectorId: config.connectorId, retryable: !isAuthErrorMessage(safeMsg) }
            );
        }
    }

    async healthCheck(_tenant: TenantContext): Promise<ConnectorHealthResult> {
        const started = Date.now();
        if (!this.active) {
            return {
                healthy: false,
                connectorId: 'unconnected',
                type: 'bigquery',
                status: 'disconnected',
                checkedAt: new Date().toISOString(),
                latencyMs: Date.now() - started,
                limitations: ['BigQuery client is not connected.'],
                errorCode: 'NOT_CONFIGURED',
                errorMessage: 'BigQuery client is not connected.',
            };
        }

        const { client, config, location } = this.active;
        try {
            await withTimeout(
                client.query({
                    query: 'SELECT 1 AS ok',
                    useLegacySql: false,
                    maxResults: 1,
                    jobTimeoutMs: config.timeoutMs,
                    location,
                }),
                config.timeoutMs,
                config.connectorId
            );
            return {
                healthy: true,
                connectorId: config.connectorId,
                type: 'bigquery',
                status: 'connected',
                checkedAt: new Date().toISOString(),
                latencyMs: Date.now() - started,
                limitations: [],
            };
        } catch (err) {
            const safeMsg = sanitizeErrorMessage(err);
            return {
                healthy: false,
                connectorId: config.connectorId,
                type: 'bigquery',
                status: 'error',
                checkedAt: new Date().toISOString(),
                latencyMs: Date.now() - started,
                limitations: ['BigQuery health check failed.'],
                errorCode: err instanceof StructuredConnectorError ? err.code : 'CONNECTION_FAILED',
                errorMessage: safeMsg,
            };
        }
    }

    async discoverSchema(_tenant: TenantContext): Promise<EnterpriseSchemaMetadata> {
        if (!this.active) {
            throw new StructuredConnectorError(
                'CONNECTION_FAILED',
                'BigQuery client is not connected.'
            );
        }
        const { client, config, projectId, location } = this.active;
        const dataset = config.schemaName?.trim();
        if (!dataset) {
            throw new StructuredConnectorError(
                'INVALID_CONFIG',
                'BigQuery dataset (schemaName) is required for schema discovery.',
                { connectorId: config.connectorId }
            );
        }
        if (!/^[A-Za-z0-9_]+$/.test(dataset)) {
            throw new StructuredConnectorError(
                'INVALID_CONFIG',
                'BigQuery dataset name contains invalid characters.',
                { connectorId: config.connectorId }
            );
        }

        const sql = `SELECT table_schema, table_name, column_name, data_type, is_nullable
            FROM \`${projectId}.${dataset}.INFORMATION_SCHEMA.COLUMNS\`
            ORDER BY table_name, ordinal_position
            LIMIT 500`;

        try {
            const [rows] = await withTimeout(
                client.query({
                    query: sql,
                    useLegacySql: false,
                    maxResults: 500,
                    jobTimeoutMs: config.timeoutMs,
                    location,
                }),
                config.timeoutMs,
                config.connectorId
            );

            const tableMap = new Map<string, EnterpriseTableMetadata>();
            for (const row of rows ?? []) {
                const tableName = String(row.table_name ?? '');
                if (!tableName) continue;
                const schemaName = String(row.table_schema ?? dataset);
                const key = `${schemaName}.${tableName}`;
                if (!tableMap.has(key)) {
                    tableMap.set(key, {
                        databaseName: projectId,
                        schemaName,
                        tableName,
                        columns: [],
                    });
                }
                const col: EnterpriseColumnMetadata = {
                    name: String(row.column_name ?? ''),
                    dataType: String(row.data_type ?? 'STRING'),
                    nullable: String(row.is_nullable ?? 'YES').toUpperCase() === 'YES',
                };
                tableMap.get(key)!.columns.push(col);
            }

            return {
                connectorId: config.connectorId,
                type: 'bigquery',
                discoveredAt: new Date().toISOString(),
                tables: Array.from(tableMap.values()),
                limitations: [],
                provenance: createProvenanceRecord({
                    sourceType: 'database',
                    sourceId: config.connectorId,
                    sourceLabel: `BigQuery:${projectId}`,
                } as Parameters<typeof createProvenanceRecord>[0]),
            };
        } catch (err) {
            if (err instanceof StructuredConnectorError) throw err;
            throw new StructuredConnectorError(
                'QUERY_FAILED',
                `BigQuery schema discovery failed: ${sanitizeErrorMessage(err)}`,
                { connectorId: config.connectorId }
            );
        }
    }

    async executeReadOnlyQuery(
        request: ReadOnlyQueryRequest,
        _tenant: TenantContext
    ): Promise<ReadOnlyQueryResult> {
        if (!this.active) {
            throw new StructuredConnectorError(
                'CONNECTION_FAILED',
                'BigQuery client is not connected.'
            );
        }
        const { client, config, projectId, location } = this.active;
        const validated = validateReadOnlyQuery(request, config.connectorId);
        const effectiveLimit = Math.min(
            request.maxRows ?? config.maxRows ?? 500,
            config.maxRows ?? 500,
            1000
        );
        const started = Date.now();

        try {
            const [rows] = await withTimeout(
                client.query({
                    query: validated.sql,
                    params: request.params ? [...request.params] : undefined,
                    useLegacySql: false,
                    maxResults: effectiveLimit,
                    jobTimeoutMs: config.timeoutMs,
                    location,
                }),
                config.timeoutMs,
                config.connectorId
            );

            const boundedRows = (rows ?? []).slice(0, effectiveLimit);
            const columns = boundedRows.length > 0 ? Object.keys(boundedRows[0]) : [];

            return {
                connectorId: config.connectorId,
                type: 'bigquery',
                columns,
                rows: boundedRows,
                rowCount: boundedRows.length,
                truncated: (rows?.length ?? 0) > effectiveLimit,
                latencyMs: Date.now() - started,
                limitations: [],
                executedAt: new Date().toISOString(),
                provenance: createProvenanceRecord({
                    sourceType: 'database',
                    sourceId: config.connectorId,
                    sourceLabel: `BigQuery:${projectId}`,
                } as Parameters<typeof createProvenanceRecord>[0]),
            };
        } catch (err) {
            if (err instanceof StructuredConnectorError) throw err;
            throw new StructuredConnectorError(
                'QUERY_FAILED',
                `BigQuery query failed: ${sanitizeErrorMessage(err)}`,
                { connectorId: config.connectorId }
            );
        }
    }

    async disconnect(_tenant: TenantContext): Promise<void> {
        this.active = null;
    }
}
