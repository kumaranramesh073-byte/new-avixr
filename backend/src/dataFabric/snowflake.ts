/* ═══════════════════════════════════════════════════════════════════════════
   Q-Simutron — Genuine Snowflake Data Warehouse Connector
   Uses official `snowflake-sdk` Node.js driver (Password, Key-Pair JWT, or OAuth).
   Zero AI simulation, zero fake fallback rows.
   ═══════════════════════════════════════════════════════════════════════════ */

import snowflake from 'snowflake-sdk';
import { sanitizeErrorMessage } from '../services/credentialVault.js';
import {
    assertReadOnlySql,
    type ConnectorQueryResult,
    type ConnectorTestResult,
    type ResolvedConnectorConfig,
} from './types.js';

const PROTOCOL = 'Snowflake SQL (snowflake-sdk)';
const CONNECT_TIMEOUT_MS = 12_000;

function extractAccountIdentifier(rawHost: string): string {
    return rawHost
        .trim()
        .replace(/^https?:\/\//i, '')
        .replace(/\.snowflakecomputing\.com.*$/i, '')
        .replace(/\/.*$/, '');
}

function validateSnowflakeConfig(cfg: ResolvedConnectorConfig): string[] {
    const missing: string[] = [];
    if (!cfg.host?.trim()) missing.push('host (Snowflake account identifier, e.g. xy12345.us-east-1)');
    const hasToken = Boolean(cfg.credentials.token || cfg.credentials.oauthToken);
    const hasKey = Boolean(cfg.credentials.privateKey);
    const hasPass = Boolean(cfg.credentials.password);
    if (!hasToken && !cfg.username?.trim()) missing.push('username');
    if (!hasToken && !hasKey && !hasPass) {
        missing.push('password, privateKey (Key-Pair JWT), or token (OAuth)');
    }
    return missing;
}

function createSnowflakeConnection(cfg: ResolvedConnectorConfig) {
    const account = extractAccountIdentifier(cfg.host!);
    const options: snowflake.ConnectionOptions = {
        account,
        username: cfg.username || undefined,
        database: cfg.databaseName || undefined,
        schema: cfg.schemaName || undefined,
        warehouse: cfg.warehouse || undefined,
        timeout: CONNECT_TIMEOUT_MS,
    };

    if (cfg.credentials.oauthToken || cfg.credentials.token) {
        options.authenticator = 'OAUTH';
        options.token = cfg.credentials.oauthToken || cfg.credentials.token;
    } else if (cfg.credentials.privateKey) {
        options.authenticator = 'SNOWFLAKE_JWT';
        options.privateKey = cfg.credentials.privateKey;
        if (cfg.credentials.privateKeyPass) {
            options.privateKeyPass = cfg.credentials.privateKeyPass;
        }
    } else {
        options.password = cfg.credentials.password;
    }

    return snowflake.createConnection(options);
}

function classifySnowflakeError(err: unknown): 'Authentication Failed' | 'Connection Failed' {
    const msg = sanitizeErrorMessage(err).toLowerCase();
    if (
        msg.includes('incorrect username or password') ||
        msg.includes('authentication') ||
        msg.includes('jwt') ||
        msg.includes('token') ||
        msg.includes('390100') ||
        msg.includes('390144') ||
        msg.includes('401') ||
        msg.includes('403')
    ) {
        return 'Authentication Failed';
    }
    return 'Connection Failed';
}

async function runStatement(
    conn: snowflake.Connection,
    sqlText: string
): Promise<Record<string, unknown>[]> {
    await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => {
            reject(new Error(`Snowflake connection timed out after ${CONNECT_TIMEOUT_MS}ms`));
        }, CONNECT_TIMEOUT_MS);

        conn.connect((err) => {
            clearTimeout(timer);
            if (err) reject(err);
            else resolve();
        });
    });

    return await new Promise<Record<string, unknown>[]>((resolve, reject) => {
        conn.execute({
            sqlText,
            complete: (err, _stmt, rows) => {
                if (err) reject(err);
                else resolve((rows as Record<string, unknown>[]) || []);
            },
        });
    });
}

async function destroyQuietly(conn: snowflake.Connection): Promise<void> {
    await new Promise<void>((resolve) => {
        conn.destroy(() => resolve());
    });
}

export async function testSnowflakeConnection(cfg: ResolvedConnectorConfig): Promise<ConnectorTestResult> {
    const start = Date.now();
    const missing = validateSnowflakeConfig(cfg);
    if (missing.length > 0) {
        return {
            connected: false,
            status: 'Not Configured',
            source: cfg.name,
            protocol: PROTOCOL,
            latencyMs: Date.now() - start,
            missingRequirements: missing,
            error: `Missing Snowflake configuration: ${missing.join(', ')}`,
        };
    }

    let conn: snowflake.Connection | null = null;
    try {
        conn = createSnowflakeConnection(cfg);
        const rows = await runStatement(
            conn,
            'SELECT CURRENT_VERSION() AS VERSION, CURRENT_WAREHOUSE() AS WAREHOUSE, CURRENT_DATABASE() AS DATABASE_NAME, CURRENT_SCHEMA() AS SCHEMA_NAME'
        );
        return {
            connected: true,
            status: 'Connected',
            source: cfg.name,
            protocol: PROTOCOL,
            latencyMs: Date.now() - start,
            serverInfo: rows[0] ?? {},
        };
    } catch (err) {
        return {
            connected: false,
            status: classifySnowflakeError(err),
            source: cfg.name,
            protocol: PROTOCOL,
            latencyMs: Date.now() - start,
            error: sanitizeErrorMessage(err),
        };
    } finally {
        if (conn) await destroyQuietly(conn).catch(() => {});
    }
}

export async function querySnowflake(
    cfg: ResolvedConnectorConfig,
    rawQuery: string
): Promise<ConnectorQueryResult> {
    const start = Date.now();
    const missing = validateSnowflakeConfig(cfg);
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
            summary: `Snowflake is Not Configured. Missing: ${missing.join(', ')}.`,
            error: `Missing Snowflake configuration: ${missing.join(', ')}`,
        };
    }

    let sql: string;
    try {
        const candidate = rawQuery.trim()
            || 'SELECT TABLE_SCHEMA, TABLE_NAME, TABLE_TYPE, ROW_COUNT FROM INFORMATION_SCHEMA.TABLES LIMIT 25';
        sql = assertReadOnlySql(candidate);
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

    let conn: snowflake.Connection | null = null;
    try {
        conn = createSnowflakeConnection(cfg);
        const rows = (await runStatement(conn, sql)).slice(0, 100);
        const columns = rows.length > 0 ? Object.keys(rows[0]) : [];
        return {
            connected: true,
            retrieved: true,
            status: 'Connected',
            source: cfg.name,
            protocol: PROTOCOL,
            latencyMs: Date.now() - start,
            columns,
            rows,
            rowCount: rows.length,
            summary: `Retrieved ${rows.length} row(s) from Snowflake.`,
        };
    } catch (err) {
        const msg = sanitizeErrorMessage(err);
        const authOrConn = classifySnowflakeError(err);
        const status = msg.toLowerCase().includes('sql compilation') ? 'Query Failed' : authOrConn;
        return {
            connected: status === 'Query Failed',
            retrieved: false,
            status,
            source: cfg.name,
            protocol: PROTOCOL,
            latencyMs: Date.now() - start,
            rows: [],
            rowCount: 0,
            summary: `Snowflake query failed (${status}): ${msg}`,
            error: msg,
        };
    } finally {
        if (conn) await destroyQuietly(conn).catch(() => {});
    }
}
