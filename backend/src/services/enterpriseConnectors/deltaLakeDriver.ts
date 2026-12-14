/* ═══════════════════════════════════════════════════════════════════════════
   Q-SIMUTRON — Stage 10: Real Delta Lake Connectivity (Databricks SQL)
   Connects to customer-authorized Delta Lake tables through a Databricks
   SQL Warehouse using the Databricks SQL Statement Execution REST API v2.0
   (`/api/2.0/sql/statements`).
   - Supports Databricks PAT (`token`/`pat`) and OAuth (`oauthToken`/`accessToken`)
   - Enforces read-only SQL, catalog/schema/table allowlists, timeouts, maxRows
   - Attaches Stage 6 provenance and sanitized structured errors
   ═══════════════════════════════════════════════════════════════════════════ */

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

export type DatabricksFetchLike = (
    input: string | URL,
    init?: RequestInit
) => Promise<Response>;

function validateWorkspaceOrigin(rawHost: string | undefined, connectorId: string): string {
    const trimmed = rawHost?.trim() ?? '';
    if (!trimmed) {
        throw new StructuredConnectorError(
            'INVALID_CONFIG',
            'Databricks Workspace URL (host) is required for Delta Lake connectivity.',
            { connectorId }
        );
    }
    try {
        const parsed = new URL(trimmed);
        if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
            throw new Error(`Unsupported protocol: ${parsed.protocol}`);
        }
        return parsed.origin;
    } catch {
        throw new StructuredConnectorError(
            'INVALID_CONFIG',
            'Invalid Databricks Workspace URL (expected https://<workspace-host>).',
            { connectorId }
        );
    }
}

function toStringArray(raw: unknown): string[] {
    if (!Array.isArray(raw)) return [];
    return raw.filter((v): v is string => typeof v === 'string' && v.trim().length > 0).map((v) => v.trim());
}

function extractDeltaAllowlist(config: EnterpriseConnectionConfig): SqlAllowlistConfig | undefined {
    const meta = config.metadata ?? {};
    const allowedProjects = [
        ...toStringArray(meta.allowedCatalogs),
        ...toStringArray(meta.allowedProjects),
    ];
    if (config.databaseName && !allowedProjects.includes(config.databaseName)) {
        allowedProjects.push(config.databaseName);
    }
    const allowedDatasets = [
        ...toStringArray(meta.allowedSchemas),
        ...toStringArray(meta.allowedDatasets),
    ];
    if (config.schemaName && !allowedDatasets.includes(config.schemaName)) {
        allowedDatasets.push(config.schemaName);
    }
    const allowedTables = toStringArray(meta.allowedTables);

    if (!allowedProjects.length && !allowedDatasets.length && !allowedTables.length) {
        return undefined;
    }
    return { allowedProjects, allowedDatasets, allowedTables };
}

function classifyDatabricksError(
    statusCode: number,
    rawMessage: string
): { code: ConnectorErrorCode; message: string; retryable: boolean } {
    const safeMsg = sanitizeErrorMessage(rawMessage);
    const lower = safeMsg.toLowerCase();

    if (statusCode === 401 || lower.includes('invalid access token') || lower.includes('unauthenticated')) {
        return { code: 'UNAUTHORIZED', message: safeMsg, retryable: false };
    }
    if (statusCode === 403 || lower.includes('permission denied') || lower.includes('unauthorized')) {
        return { code: 'UNAUTHORIZED', message: safeMsg, retryable: false };
    }
    if (
        statusCode === 404 ||
        lower.includes('warehouse') && lower.includes('not found') ||
        lower.includes('table_or_view_not_found') ||
        lower.includes('schema_not_found') ||
        lower.includes('catalog_not_found')
    ) {
        return { code: 'NOT_CONFIGURED', message: safeMsg, retryable: false };
    }
    if (statusCode === 429 || lower.includes('rate limit') || lower.includes('too many requests')) {
        return { code: 'QUERY_FAILED', message: safeMsg, retryable: true };
    }
    if (lower.includes('parse_syntax_error') || lower.includes('syntax error') || lower.includes('unresolved_column')) {
        return { code: 'INVALID_SQL', message: safeMsg, retryable: false };
    }
    if (lower.includes('timeout') || lower.includes('timed out') || lower.includes('canceled')) {
        return { code: 'TIMEOUT', message: safeMsg, retryable: true };
    }
    return { code: 'QUERY_FAILED', message: safeMsg, retryable: false };
}

export class DeltaLakeEnterpriseDriver implements EnterpriseConnectorDriver {
    readonly type = 'delta_lake' as const;
    private readonly fetchImpl: DatabricksFetchLike;
    private activeConfig: EnterpriseConnectionConfig | null = null;
    private workspaceOrigin: string | null = null;
    private warehouseId: string | null = null;
    private bearerToken: string | null = null;

    constructor(fetchImpl?: DatabricksFetchLike) {
        this.fetchImpl = fetchImpl ?? (fetch as unknown as DatabricksFetchLike);
    }

    async initialize(
        config: EnterpriseConnectionConfig,
        _tenant: TenantContext,
        creds: Record<string, string>
    ): Promise<void> {
        const origin = validateWorkspaceOrigin(config.host, config.connectorId);
        const warehouseId = config.warehouse?.trim() ?? '';
        if (!warehouseId) {
            throw new StructuredConnectorError(
                'INVALID_CONFIG',
                'Databricks SQL Warehouse ID (warehouse) is required.',
                { connectorId: config.connectorId }
            );
        }

        const token = (
            creds.oauthToken ||
            creds.accessToken ||
            creds.token ||
            creds.pat ||
            creds.password ||
            ''
        ).trim();
        if (!token) {
            throw new StructuredConnectorError(
                'INVALID_CONFIG',
                'Databricks PAT or OAuth access token is required.',
                { connectorId: config.connectorId }
            );
        }

        this.activeConfig = config;
        this.workspaceOrigin = origin;
        this.warehouseId = warehouseId;
        this.bearerToken = token;

        try {
            await this.executeStatement('SELECT 1 AS ok', config.timeoutMs, 1);
        } catch (err) {
            this.activeConfig = null;
            this.workspaceOrigin = null;
            this.warehouseId = null;
            this.bearerToken = null;
            if (err instanceof StructuredConnectorError) {
                const code =
                    err.code === 'QUERY_FAILED' ? 'CONNECTION_FAILED' : err.code;
                throw new StructuredConnectorError(code, err.message, {
                    connectorId: config.connectorId,
                    retryable: err.retryable,
                });
            }
            throw err;
        }
    }

    private requireConnected(): {
        config: EnterpriseConnectionConfig;
        origin: string;
        warehouseId: string;
        token: string;
    } {
        if (!this.activeConfig || !this.workspaceOrigin || !this.warehouseId || !this.bearerToken) {
            throw new StructuredConnectorError(
                'CONNECTION_FAILED',
                'Delta Lake (Databricks SQL) connection is not initialized.'
            );
        }
        return {
            config: this.activeConfig,
            origin: this.workspaceOrigin,
            warehouseId: this.warehouseId,
            token: this.bearerToken,
        };
    }

    private async executeStatement(
        statement: string,
        timeoutMs: number,
        rowLimit?: number
    ): Promise<{ columns: string[]; rows: Record<string, unknown>[] }> {
        const { config, origin, warehouseId, token } = this.requireConnected();
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), timeoutMs);

        const waitSec = Math.max(5, Math.min(50, Math.ceil(timeoutMs / 1000)));
        const payload: Record<string, unknown> = {
            warehouse_id: warehouseId,
            statement,
            wait_timeout: `${waitSec}s`,
            on_wait_timeout: 'CANCEL',
            disposition: 'INLINE',
            format: 'JSON_ARRAY',
            ...(typeof rowLimit === 'number' ? { row_limit: rowLimit } : {}),
            ...(config.databaseName ? { catalog: config.databaseName } : {}),
            ...(config.schemaName ? { schema: config.schemaName } : {}),
        };

        try {
            const res = await this.fetchImpl(`${origin}/api/2.0/sql/statements`, {
                method: 'POST',
                headers: {
                    Authorization: `Bearer ${token}`,
                    'Content-Type': 'application/json',
                    Accept: 'application/json',
                },
                body: JSON.stringify(payload),
                signal: controller.signal,
            });

            const json = (await res.json().catch(() => ({}))) as Record<string, any>;
            if (!res.ok) {
                const msg = String(json?.message || json?.error_code || `Databricks HTTP ${res.status}`);
                const classified = classifyDatabricksError(res.status, msg);
                throw new StructuredConnectorError(classified.code, classified.message, {
                    connectorId: config.connectorId,
                    retryable: classified.retryable,
                });
            }

            const state = json?.status?.state;
            if (state === 'FAILED' || state === 'CANCELED' || state === 'CLOSED') {
                const errMsg = String(
                    json?.status?.error?.message || `Databricks statement ${String(state)}`
                );
                const classified = classifyDatabricksError(200, errMsg);
                throw new StructuredConnectorError(classified.code, classified.message, {
                    connectorId: config.connectorId,
                    retryable: classified.retryable,
                });
            }

            const schemaCols: Array<{ name?: string }> = json?.manifest?.schema?.columns ?? [];
            const columns = schemaCols.map((c, idx) => String(c?.name ?? `col_${idx}`));
            const dataArray: unknown[][] = json?.result?.data_array ?? [];

            const rows: Record<string, unknown>[] = dataArray.map((arr) => {
                const obj: Record<string, unknown> = {};
                for (let i = 0; i < columns.length; i++) {
                    obj[columns[i]] = Array.isArray(arr) ? arr[i] : undefined;
                }
                return obj;
            });

            return { columns, rows };
        } catch (err: any) {
            if (err instanceof StructuredConnectorError) throw err;
            if (err?.name === 'AbortError') {
                throw new StructuredConnectorError(
                    'TIMEOUT',
                    `Databricks SQL request timed out after ${timeoutMs}ms.`,
                    { connectorId: config.connectorId, retryable: true }
                );
            }
            throw new StructuredConnectorError(
                'CONNECTION_FAILED',
                sanitizeErrorMessage(err),
                { connectorId: config.connectorId }
            );
        } finally {
            clearTimeout(timer);
        }
    }

    async healthCheck(_tenant: TenantContext): Promise<ConnectorHealthResult> {
        const start = Date.now();
        const checkedAt = new Date().toISOString();
        const { config } = this.requireConnected();

        try {
            await this.executeStatement(
                'SELECT CURRENT_CATALOG() AS catalog_name, CURRENT_SCHEMA() AS schema_name',
                config.timeoutMs,
                1
            );
            return {
                healthy: true,
                connectorId: config.connectorId,
                type: 'delta_lake',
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
                type: 'delta_lake',
                status: 'error',
                checkedAt,
                latencyMs: Date.now() - start,
                limitations: [err?.message || 'Databricks SQL health check failed.'],
                errorCode: code,
                errorMessage: err?.message || 'Databricks SQL health check failed.',
            };
        }
    }

    async discoverSchema(_tenant: TenantContext): Promise<EnterpriseSchemaMetadata> {
        const { config, origin } = this.requireConnected();
        const discoveredAt = new Date().toISOString();

        const sql =
            'SELECT table_catalog, table_schema, table_name, column_name, data_type, is_nullable ' +
            'FROM system.information_schema.columns ' +
            "WHERE table_schema != 'information_schema' " +
            'ORDER BY table_schema, table_name, ordinal_position ' +
            'LIMIT 200';

        const { rows } = await this.executeStatement(sql, config.timeoutMs, 200);
        const allowlist = extractDeltaAllowlist(config);
        const allowedCatalogSet = allowlist?.allowedProjects?.length
            ? new Set(allowlist.allowedProjects.map((s) => s.toLowerCase()))
            : null;
        const allowedSchemaSet = allowlist?.allowedDatasets?.length
            ? new Set(allowlist.allowedDatasets.map((s) => s.toLowerCase()))
            : null;

        const tableMap = new Map<string, EnterpriseTableMetadata>();
        for (const r of rows) {
            const catalog = typeof r.table_catalog === 'string' ? r.table_catalog : config.databaseName;
            const schema = typeof r.table_schema === 'string' ? r.table_schema : config.schemaName;
            const tableName = String(r.table_name ?? '');
            if (!tableName) continue;
            if (allowedCatalogSet && catalog && !allowedCatalogSet.has(catalog.toLowerCase())) continue;
            if (allowedSchemaSet && schema && !allowedSchemaSet.has(schema.toLowerCase())) continue;

            const key = `${catalog ?? ''}.${schema ?? ''}.${tableName}`;
            let entry = tableMap.get(key);
            if (!entry) {
                entry = {
                    databaseName: catalog,
                    schemaName: schema,
                    tableName,
                    columns: [],
                };
                tableMap.set(key, entry);
            }
            const col: EnterpriseColumnMetadata = {
                name: String(r.column_name ?? ''),
                dataType: String(r.data_type ?? 'UNKNOWN'),
                nullable: String(r.is_nullable ?? 'YES').toUpperCase() !== 'NO',
            };
            entry.columns.push(col);
        }

        return {
            connectorId: config.connectorId,
            type: 'delta_lake',
            discoveredAt,
            tables: Array.from(tableMap.values()),
            provenance: createProvenanceRecord({
                sourceUrl: origin,
                providerName: 'delta_lake',
                title: `Databricks Delta Lake Schema (${config.name})`,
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
        const { config, origin } = this.requireConnected();
        const validated = validateReadOnlyQuery(request, config.connectorId);
        validateSqlAllowlist(validated.sql, extractDeltaAllowlist(config), config.connectorId);

        const start = Date.now();
        const executedAt = new Date().toISOString();

        const { columns, rows: rawRows } = await this.executeStatement(
            validated.sql,
            validated.timeoutMs,
            validated.maxRows + 1
        );

        const truncated = rawRows.length > validated.maxRows;
        const rows = truncated ? rawRows.slice(0, validated.maxRows) : rawRows;

        return {
            connectorId: config.connectorId,
            type: 'delta_lake',
            executedAt,
            latencyMs: Date.now() - start,
            columns,
            rows,
            rowCount: rows.length,
            truncated,
            provenance: createProvenanceRecord({
                sourceUrl: origin,
                providerName: 'delta_lake',
                title: `Databricks Delta Lake Query (${config.name})`,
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
        this.activeConfig = null;
        this.workspaceOrigin = null;
        this.warehouseId = null;
        this.bearerToken = null;
    }
}
