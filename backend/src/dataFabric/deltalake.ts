/* ═══════════════════════════════════════════════════════════════════════════
   Q-Simutron — Genuine Databricks Delta Lake Connector
   Uses official Databricks SQL Statement Execution REST API v2.0.
   Zero AI simulation, zero fake time-travel versions or fallback records.
   ═══════════════════════════════════════════════════════════════════════════ */

import { sanitizeErrorMessage } from '../services/credentialVault.js';
import {
    assertReadOnlySql,
    validateHttpEndpointUrl,
    type ConnectorQueryResult,
    type ConnectorTestResult,
    type ResolvedConnectorConfig,
} from './types.js';

const PROTOCOL = 'Databricks SQL Statement Execution API 2.0';
const TIMEOUT_MS = 12_000;

function validateDatabricksConfig(cfg: ResolvedConnectorConfig): string[] {
    const missing: string[] = [];
    if (!cfg.host?.trim()) missing.push('host (Databricks Workspace URL, e.g. https://adb-xxx.azuredatabricks.net)');
    if (!cfg.warehouse?.trim()) missing.push('warehouse (SQL Warehouse ID)');
    const token = cfg.credentials.token || cfg.credentials.password || cfg.credentials.pat;
    if (!token) missing.push('token (Databricks PAT or OAuth token)');
    return missing;
}

async function executeDatabricksSql(
    cfg: ResolvedConnectorConfig,
    statement: string
): Promise<{ columns: string[]; rows: Record<string, unknown>[] }> {
    const baseUrl = validateHttpEndpointUrl(cfg.host!, 'Databricks Workspace').origin;
    const token = cfg.credentials.token || cfg.credentials.password || cfg.credentials.pat;

    const payload: Record<string, unknown> = {
        warehouse_id: cfg.warehouse!.trim(),
        statement,
        wait_timeout: '10s',
        on_wait_timeout: 'CANCEL',
        disposition: 'INLINE',
        format: 'JSON_ARRAY',
    };
    if (cfg.databaseName?.trim()) payload.catalog = cfg.databaseName.trim();
    if (cfg.schemaName?.trim()) payload.schema = cfg.schemaName.trim();

    const res = await fetch(`${baseUrl}/api/2.0/sql/statements`, {
        method: 'POST',
        headers: {
            Authorization: `Bearer ${token}`,
            'Content-Type': 'application/json',
        },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(TIMEOUT_MS),
    });

    const json = (await res.json().catch(() => ({}))) as Record<string, any>;
    if (!res.ok) {
        const err = new Error(json?.message || json?.error_code || `HTTP ${res.status}`);
        (err as { httpStatus?: number }).httpStatus = res.status;
        throw err;
    }

    const state = json?.status?.state;
    if (state !== 'SUCCEEDED') {
        throw new Error(json?.status?.error?.message || `Databricks statement ended in state '${state}'`);
    }

    const cols = ((json?.manifest?.schema?.columns ?? []) as Array<{ name: string }>).map(c => c.name);
    const dataArr = ((json?.result?.data_array ?? []) as unknown[][]).slice(0, 100);
    const rows = dataArr.map((vals) => {
        const obj: Record<string, unknown> = {};
        cols.forEach((col, i) => {
            obj[col] = vals[i] ?? null;
        });
        return obj;
    });

    return { columns: cols, rows };
}

function classifyDatabricksError(err: unknown): 'Authentication Failed' | 'Connection Failed' | 'Query Failed' {
    const httpStatus = (err as { httpStatus?: number })?.httpStatus;
    const msg = sanitizeErrorMessage(err).toLowerCase();
    if (httpStatus === 401 || httpStatus === 403 || msg.includes('invalid access token') || msg.includes('unauthorized')) {
        return 'Authentication Failed';
    }
    if (httpStatus === 400 || msg.includes('parse_syntax_error') || msg.includes('table_or_view_not_found')) {
        return 'Query Failed';
    }
    return 'Connection Failed';
}

export async function testDeltaLakeConnection(cfg: ResolvedConnectorConfig): Promise<ConnectorTestResult> {
    const start = Date.now();
    const missing = validateDatabricksConfig(cfg);
    if (missing.length > 0) {
        return {
            connected: false,
            status: 'Not Configured',
            source: cfg.name,
            protocol: PROTOCOL,
            latencyMs: Date.now() - start,
            missingRequirements: missing,
            error: `Missing Databricks Delta Lake configuration: ${missing.join(', ')}`,
        };
    }

    try {
        const result = await executeDatabricksSql(
            cfg,
            'SELECT CURRENT_CATALOG() AS catalog_name, CURRENT_SCHEMA() AS schema_name, CURRENT_VERSION() AS runtime_version'
        );
        return {
            connected: true,
            status: 'Connected',
            source: cfg.name,
            protocol: PROTOCOL,
            latencyMs: Date.now() - start,
            serverInfo: result.rows[0] ?? {},
        };
    } catch (err) {
        const status = classifyDatabricksError(err);
        return {
            connected: false,
            status: status === 'Query Failed' ? 'Connection Failed' : status,
            source: cfg.name,
            protocol: PROTOCOL,
            latencyMs: Date.now() - start,
            error: sanitizeErrorMessage(err),
        };
    }
}

export async function queryDeltaLake(
    cfg: ResolvedConnectorConfig,
    rawQuery: string
): Promise<ConnectorQueryResult> {
    const start = Date.now();
    const missing = validateDatabricksConfig(cfg);
    if (missing.length > 0) {
        return {
            connected: false,
            retrieved: false,
            status: 'Not Configured',
            source: cfg.name,
            protocol: PROTOCOL,
            latencyMs: Date.now() - start,
            rows: [],
            rowCount: 0,
            missingRequirements: missing,
            summary: `Databricks Delta Lake is Not Configured. Missing: ${missing.join(', ')}.`,
            error: `Missing Databricks Delta Lake configuration: ${missing.join(', ')}`,
        };
    }

    let sql: string;
    try {
        sql = assertReadOnlySql(rawQuery.trim() || 'SHOW TABLES');
    } catch (err) {
        return {
            connected: false,
            retrieved: false,
            status: 'Query Failed',
            source: cfg.name,
            protocol: PROTOCOL,
            latencyMs: Date.now() - start,
            rows: [],
            rowCount: 0,
            summary: sanitizeErrorMessage(err),
            error: sanitizeErrorMessage(err),
        };
    }

    try {
        const result = await executeDatabricksSql(cfg, sql);
        return {
            connected: true,
            retrieved: true,
            status: 'Connected',
            source: cfg.name,
            protocol: PROTOCOL,
            latencyMs: Date.now() - start,
            columns: result.columns,
            rows: result.rows,
            rowCount: result.rows.length,
            summary: `Retrieved ${result.rows.length} row(s) from Databricks Delta Lake.`,
        };
    } catch (err) {
        const msg = sanitizeErrorMessage(err);
        const status = classifyDatabricksError(err);
        return {
            connected: status === 'Query Failed',
            retrieved: false,
            status,
            source: cfg.name,
            protocol: PROTOCOL,
            latencyMs: Date.now() - start,
            rows: [],
            rowCount: 0,
            summary: `Databricks Delta Lake query failed (${status}): ${msg}`,
            error: msg,
        };
    }
}
