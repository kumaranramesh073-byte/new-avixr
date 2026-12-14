/* ═══════════════════════════════════════════════════════════════════════════
   Q-SIMUTRON — Stage 9: Real Google BigQuery Enterprise Driver
   Uses official `@google-cloud/bigquery` Node.js SDK:
   - Service Account JSON (`serviceAccountJson` or `clientEmail` + `privateKey`)
     or OAuth access token (`oauthToken` / `accessToken`)
   - Project, dataset, and table allowlist enforcement
   - Dataset, table, and column schema discovery
   - Parameterized, read-only SQL execution with `maximumBytesBilled`,
     timeout enforcement, `maxRows` truncation, and Stage 6 provenance
   ═══════════════════════════════════════════════════════════════════════════ */

import { BigQuery } from '@google-cloud/bigquery';
import { sanitizeErrorMessage } from '../credentialVault.js';
import { createProvenanceRecord } from '../../utils/provenance.js';
import { validateReadOnlyQuery, validateSqlAllowlist, type SqlAllowlistConfig } from './sqlGuard.js';
import {
    StructuredConnectorError,
    type ConnectorErrorCode,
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

export interface BigQueryTableLike {
    id?: string;
    getMetadata(): Promise<[Record<string, any>]>;
}

export interface BigQueryDatasetLike {
    id?: string;
    getTables(options?: { maxResults?: number }): Promise<[BigQueryTableLike[]]>;
}

export interface BigQueryClientLike {
    getDatasets(options?: { maxResults?: number }): Promise<[BigQueryDatasetLike[]]>;
    query(options: Record<string, unknown>): Promise<[Record<string, unknown>[]]>;
}

export type BigQueryClientFactory = (options: Record<string, unknown>) => BigQueryClientLike;

interface ServiceAccountCreds {
    client_email?: string;
    private_key?: string;
    project_id?: string;
}

const DEFAULT_MAX_BYTES_BILLED = '1000000000'; // 1 GB safety cap

function classifyBigQueryError(err: unknown): {
    code: ConnectorErrorCode;
    message: string;
    retryable: boolean;
} {
    const safeMsg = sanitizeErrorMessage(err);
    const lower = safeMsg.toLowerCase();
    const status = (err as { code?: number })?.code;

    if (
        status === 401 ||
        lower.includes('invalid_grant') ||
        lower.includes('unauthenticated') ||
        lower.includes('invalid credentials') ||
        lower.includes('could not refresh access token')
    ) {
        return { code: 'UNAUTHORIZED', message: safeMsg, retryable: false };
    }
    if (
        status === 403 ||
        lower.includes('permission denied') ||
        lower.includes('access denied') ||
        lower.includes('iam')
    ) {
        return { code: 'UNAUTHORIZED', message: safeMsg, retryable: false };
    }
    if (status === 404 || lower.includes('not found')) {
        return { code: 'NOT_CONFIGURED', message: safeMsg, retryable: false };
    }
    if (
        status === 429 ||
        lower.includes('quota') ||
        lower.includes('rate limit') ||
        lower.includes('exceeded')
    ) {
        return { code: 'QUERY_FAILED', message: safeMsg, retryable: true };
    }
    if (lower.includes('syntax error') || lower.includes('unrecognized name')) {
        return { code: 'INVALID_SQL', message: safeMsg, retryable: false };
    }
    if (lower.includes('timeout') || lower.includes('timed out')) {
        return { code: 'TIMEOUT', message: safeMsg, retryable: true };
    }
    return { code: 'QUERY_FAILED', message: safeMsg, retryable: false };
}

function toStringArray(raw: unknown): string[] {
    if (!Array.isArray(raw)) return [];
    return raw.filter((v): v is string => typeof v === 'string' && v.trim().length > 0).map((v) => v.trim());
}

function extractAllowlist(config: EnterpriseConnectionConfig): SqlAllowlistConfig | undefined {
    const meta = config.metadata ?? {};
    const allowedProjects = toStringArray(meta.allowedProjects);
    const allowedDatasets = toStringArray(meta.allowedDatasets);
    const allowedTables = toStringArray(meta.allowedTables);
    if (config.schemaName && !allowedDatasets.includes(config.schemaName)) {
        allowedDatasets.push(config.schemaName);
    }
    if (!allowedProjects.length && !allowedDatasets.length && !allowedTables.length) {
        return undefined;
    }
    return { allowedProjects, allowedDatasets, allowedTables };
}

export class BigQueryEnterpriseDriver implements EnterpriseConnectorDriver {
    readonly type = 'bigquery' as const;
    private readonly createClient: BigQueryClientFactory;
    private activeClient: BigQueryClientLike | null = null;
    private activeConfig: EnterpriseConnectionConfig | null = null;
    private activeProjectId: string | null = null;

    constructor(createClient?: BigQueryClientFactory) {
        this.createClient =
            createClient ??
            ((opts) => new BigQuery(opts) as unknown as BigQueryClientLike);
    }

    async initialize(
        config: EnterpriseConnectionConfig,
        _tenant: TenantContext,
        creds: Record<string, string>
    ): Promise<void> {
        const oauthToken = (creds.oauthToken || creds.accessToken || '').trim();
        let sa: ServiceAccountCreds | null = null;

        if (creds.serviceAccountJson?.trim()) {
            try {
                sa = JSON.parse(creds.serviceAccountJson) as ServiceAccountCreds;
            } catch {
                throw new StructuredConnectorError(
                    'INVALID_CONFIG',
                    'BigQuery serviceAccountJson is malformed JSON.',
                    { connectorId: config.connectorId }
                );
            }
        } else if (creds.clientEmail?.trim() && creds.privateKey?.trim()) {
            sa = {
                client_email: creds.clientEmail.trim(),
                private_key: creds.privateKey.trim(),
                project_id: config.databaseName || config.host,
            };
        }

        const projectId = (
            config.databaseName ||
            config.host ||
            sa?.project_id ||
            ''
        ).trim();

        if (!projectId) {
            throw new StructuredConnectorError(
                'INVALID_CONFIG',
                'BigQuery projectId (databaseName or host) is required.',
                { connectorId: config.connectorId }
            );
        }

        if (!oauthToken && (!sa?.client_email || !sa?.private_key)) {
            throw new StructuredConnectorError(
                'INVALID_CONFIG',
                'BigQuery credentials require serviceAccountJson (client_email & private_key) or an OAuth access token.',
                { connectorId: config.connectorId }
            );
        }

        const clientOptions: Record<string, unknown> = {
            projectId,
            ...(typeof config.metadata?.location === 'string' && config.metadata.location.trim()
                ? { location: config.metadata.location.trim() }
                : {}),
        };

        if (sa) {
            clientOptions.credentials = {
                client_email: sa.client_email,
                private_key: sa.private_key,
            };
        } else if (oauthToken) {
            clientOptions.authClient = {
                async getRequestHeaders() {
                    return { Authorization: `Bearer ${oauthToken}` };
                },
            };
        }

        const client = this.createClient(clientOptions);
        try {
            await client.getDatasets({ maxResults: 1 });
        } catch (err) {
            const classified = classifyBigQueryError(err);
            const code =
                classified.code === 'QUERY_FAILED' ? 'CONNECTION_FAILED' : classified.code;
            throw new StructuredConnectorError(code, classified.message, {
                connectorId: config.connectorId,
                retryable: classified.retryable,
            });
        }

        this.activeClient = client;
        this.activeConfig = config;
        this.activeProjectId = projectId;
    }

    private requireConnected(): {
        client: BigQueryClientLike;
        config: EnterpriseConnectionConfig;
        projectId: string;
    } {
        if (!this.activeClient || !this.activeConfig || !this.activeProjectId) {
            throw new StructuredConnectorError(
                'CONNECTION_FAILED',
                'BigQuery connection is not initialized.'
            );
        }
        return {
            client: this.activeClient,
            config: this.activeConfig,
            projectId: this.activeProjectId,
        };
    }

    async healthCheck(_tenant: TenantContext): Promise<ConnectorHealthResult> {
        const start = Date.now();
        const checkedAt = new Date().toISOString();
        const { client, config } = this.requireConnected();

        try {
            await client.query({
                query: 'SELECT 1 AS ok',
                useLegacySql: false,
                jobTimeoutMs: config.timeoutMs,
            });
            return {
                healthy: true,
                connectorId: config.connectorId,
                type: 'bigquery',
                status: 'connected',
                checkedAt,
                latencyMs: Date.now() - start,
                limitations: [],
            };
        } catch (err) {
            const classified = classifyBigQueryError(err);
            return {
                healthy: false,
                connectorId: config.connectorId,
                type: 'bigquery',
                status: 'error',
                checkedAt,
                latencyMs: Date.now() - start,
                limitations: [classified.message],
                errorCode: classified.code,
                errorMessage: classified.message,
            };
        }
    }

    async discoverSchema(_tenant: TenantContext): Promise<EnterpriseSchemaMetadata> {
        const { client, config, projectId } = this.requireConnected();
        const discoveredAt = new Date().toISOString();
        const allowlist = extractAllowlist(config);
        const allowedDatasetSet = allowlist?.allowedDatasets?.length
            ? new Set(allowlist.allowedDatasets.map((d) => d.toLowerCase()))
            : null;

        let datasets: BigQueryDatasetLike[];
        try {
            const [dsList] = await client.getDatasets({ maxResults: 25 });
            datasets = Array.isArray(dsList) ? dsList : [];
        } catch (err) {
            const classified = classifyBigQueryError(err);
            throw new StructuredConnectorError(classified.code, classified.message, {
                connectorId: config.connectorId,
                retryable: classified.retryable,
            });
        }

        const filteredDatasets = allowedDatasetSet
            ? datasets.filter((d) => d.id && allowedDatasetSet.has(d.id.toLowerCase()))
            : datasets;

        const tables: EnterpriseTableMetadata[] = [];
        for (const ds of filteredDatasets.slice(0, 10)) {
            const datasetId = ds.id || config.schemaName || 'default';
            const [tableList] = await ds.getTables({ maxResults: 25 });
            for (const tbl of (Array.isArray(tableList) ? tableList : []).slice(0, 20)) {
                const tableId = tbl.id || '';
                if (!tableId) continue;
                let columns: EnterpriseColumnMetadata[] = [];
                try {
                    const [meta] = await tbl.getMetadata();
                    const fields = meta?.schema?.fields;
                    if (Array.isArray(fields)) {
                        columns = fields.map((f: any) => ({
                            name: String(f.name ?? ''),
                            dataType: String(f.type ?? 'UNKNOWN'),
                            nullable: String(f.mode ?? 'NULLABLE').toUpperCase() !== 'REQUIRED',
                        }));
                    }
                } catch {
                    columns = [];
                }
                tables.push({
                    databaseName: projectId,
                    schemaName: datasetId,
                    tableName: tableId,
                    columns,
                });
            }
        }

        const safeUrl = `https://bigquery.googleapis.com/bigquery/v2/projects/${encodeURIComponent(projectId)}`;
        return {
            connectorId: config.connectorId,
            type: 'bigquery',
            discoveredAt,
            tables,
            provenance: createProvenanceRecord({
                sourceUrl: safeUrl,
                providerName: 'bigquery',
                title: `BigQuery Schema (${projectId})`,
                retrievalTimestamp: discoveredAt,
                evidenceType: 'connector_record',
                retrievalStatus: 'retrieved',
                verificationOrigin: 'provider_metadata',
            }),
            limitations:
                datasets.length >= 25
                    ? ['Dataset discovery capped at 25 datasets.']
                    : [],
        };
    }

    async executeReadOnlyQuery(
        request: ReadOnlyQueryRequest,
        _tenant: TenantContext
    ): Promise<ReadOnlyQueryResult> {
        const { client, config, projectId } = this.requireConnected();
        const validated = validateReadOnlyQuery(request, config.connectorId);
        validateSqlAllowlist(validated.sql, extractAllowlist(config), config.connectorId);

        const start = Date.now();
        const executedAt = new Date().toISOString();

        let rawRows: Record<string, unknown>[];
        try {
            const [rows] = await client.query({
                query: validated.sql,
                ...(request.params && request.params.length > 0 ? { params: [...request.params] } : {}),
                useLegacySql: false,
                maximumBytesBilled: DEFAULT_MAX_BYTES_BILLED,
                jobTimeoutMs: validated.timeoutMs,
                maxResults: validated.maxRows + 1,
            });
            rawRows = Array.isArray(rows) ? rows : [];
        } catch (err) {
            const classified = classifyBigQueryError(err);
            throw new StructuredConnectorError(classified.code, classified.message, {
                connectorId: config.connectorId,
                retryable: classified.retryable,
            });
        }

        const truncated = rawRows.length > validated.maxRows;
        const rows = truncated ? rawRows.slice(0, validated.maxRows) : rawRows;
        const columns = rows.length > 0 ? Object.keys(rows[0]) : [];
        const safeUrl = `https://bigquery.googleapis.com/bigquery/v2/projects/${encodeURIComponent(projectId)}`;

        return {
            connectorId: config.connectorId,
            type: 'bigquery',
            executedAt,
            latencyMs: Date.now() - start,
            columns,
            rows,
            rowCount: rows.length,
            truncated,
            provenance: createProvenanceRecord({
                sourceUrl: safeUrl,
                providerName: 'bigquery',
                title: `BigQuery Read-Only Query (${projectId})`,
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
        this.activeClient = null;
        this.activeConfig = null;
        this.activeProjectId = null;
    }
}
