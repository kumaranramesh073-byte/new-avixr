/* ═══════════════════════════════════════════════════════════════════════════
   Q-Simutron — Genuine PostgreSQL & AWS Redshift Wire Connector
   Uses official `pg` PostgreSQL wire protocol driver. Redshift speaks native
   PostgreSQL wire protocol over port 5439 with TLS. Zero mock fallbacks.
   ═══════════════════════════════════════════════════════════════════════════ */

import { Client } from 'pg';
import { sanitizeErrorMessage } from '../services/credentialVault.js';
import {
    assertReadOnlySql,
    type ConnectorQueryResult,
    type ConnectorTestResult,
    type ResolvedConnectorConfig,
} from './types.js';

const TIMEOUT_MS = 10_000;

function protocolFor(cfg: ResolvedConnectorConfig): string {
    return cfg.type === 'redshift'
        ? 'AWS Redshift / PostgreSQL Wire (pg)'
        : 'PostgreSQL Wire (pg)';
}

function validatePgConfig(cfg: ResolvedConnectorConfig): string[] {
    if (cfg.credentials.connectionString) return [];
    const missing: string[] = [];
    if (!cfg.host?.trim()) missing.push('host (or connectionString)');
    if (!cfg.databaseName?.trim()) missing.push('databaseName');
    if (!cfg.username?.trim()) missing.push('username');
    if (!cfg.credentials.password) missing.push('password');
    return missing;
}

function buildPgClient(cfg: ResolvedConnectorConfig): Client {
    const defaultPort = cfg.type === 'redshift' ? 5439 : 5432;
    const sslMode = cfg.credentials.sslMode || (cfg.type === 'redshift' ? 'require' : 'prefer');
    const sslOption =
        sslMode === 'disable' || cfg.host === '127.0.0.1' || cfg.host === 'localhost'
            ? false
            : { rejectUnauthorized: sslMode === 'verify-full' };

    if (cfg.credentials.connectionString) {
        return new Client({
            connectionString: cfg.credentials.connectionString,
            connectionTimeoutMillis: TIMEOUT_MS,
            statement_timeout: TIMEOUT_MS,
            ssl: sslOption,
        });
    }

    return new Client({
        host: cfg.host!.trim(),
        port: cfg.port || defaultPort,
        database: cfg.databaseName!.trim(),
        user: cfg.username!.trim(),
        password: cfg.credentials.password,
        connectionTimeoutMillis: TIMEOUT_MS,
        statement_timeout: TIMEOUT_MS,
        ssl: sslOption,
    });
}

function classifyPgError(err: unknown): 'Authentication Failed' | 'Connection Failed' | 'Query Failed' {
    const code = (err as { code?: string })?.code;
    const msg = sanitizeErrorMessage(err).toLowerCase();
    if (code === '28P01' || code === '28000' || msg.includes('password authentication failed')) {
        return 'Authentication Failed';
    }
    if (code?.startsWith('42') || code?.startsWith('22')) {
        return 'Query Failed';
    }
    return 'Connection Failed';
}

export async function testPostgresOrRedshiftConnection(cfg: ResolvedConnectorConfig): Promise<ConnectorTestResult> {
    const start = Date.now();
    const protocol = protocolFor(cfg);
    const missing = validatePgConfig(cfg);
    if (missing.length > 0) {
        return {
            connected: false,
            status: 'Not Configured',
            source: cfg.name,
            protocol,
            latencyMs: Date.now() - start,
            missingRequirements: missing,
            error: `Missing ${cfg.type} configuration: ${missing.join(', ')}`,
        };
    }

    const client = buildPgClient(cfg);
    try {
        await client.connect();
        const verRes = await client.query('SELECT version() AS version, current_database() AS database_name');
        const tblRes = await client.query(
            "SELECT count(*)::int AS table_count FROM information_schema.tables WHERE table_schema NOT IN ('pg_catalog','information_schema')"
        );
        return {
            connected: true,
            status: 'Connected',
            source: cfg.name,
            protocol,
            latencyMs: Date.now() - start,
            recordCount: tblRes.rows[0]?.table_count ?? 0,
            serverInfo: verRes.rows[0] ?? {},
        };
    } catch (err) {
        const status = classifyPgError(err);
        return {
            connected: false,
            status: status === 'Query Failed' ? 'Connection Failed' : status,
            source: cfg.name,
            protocol,
            latencyMs: Date.now() - start,
            error: sanitizeErrorMessage(err),
        };
    } finally {
        await client.end().catch(() => {});
    }
}

export async function queryPostgresOrRedshift(
    cfg: ResolvedConnectorConfig,
    rawQuery: string
): Promise<ConnectorQueryResult> {
    const start = Date.now();
    const protocol = protocolFor(cfg);
    const missing = validatePgConfig(cfg);
    if (missing.length > 0) {
        return {
            connected: false,
            retrieved: false,
            status: 'Not Configured',
            source: cfg.name,
            protocol,
            latencyMs: Date.now() - start,
            rows: [],
            rowCount: 0,
            missingRequirements: missing,
            summary: `${cfg.name} is Not Configured. Missing: ${missing.join(', ')}.`,
            error: `Missing ${cfg.type} configuration: ${missing.join(', ')}`,
        };
    }

    let sql: string;
    try {
        const candidate = rawQuery.trim()
            || "SELECT table_schema, table_name, table_type FROM information_schema.tables WHERE table_schema NOT IN ('pg_catalog','information_schema') ORDER BY table_schema, table_name LIMIT 25";
        sql = assertReadOnlySql(candidate);
    } catch (err) {
        return {
            connected: false,
            retrieved: false,
            status: 'Query Failed',
            source: cfg.name,
            protocol,
            latencyMs: Date.now() - start,
            rows: [],
            rowCount: 0,
            summary: sanitizeErrorMessage(err),
            error: sanitizeErrorMessage(err),
        };
    }

    const client = buildPgClient(cfg);
    try {
        await client.connect();
        const result = await client.query(sql);
        const rows = (result.rows as Record<string, unknown>[]).slice(0, 100);
        const columns = result.fields?.map(f => f.name) ?? (rows[0] ? Object.keys(rows[0]) : []);
        return {
            connected: true,
            retrieved: true,
            status: 'Connected',
            source: cfg.name,
            protocol,
            latencyMs: Date.now() - start,
            columns,
            rows,
            rowCount: rows.length,
            summary: `Retrieved ${rows.length} row(s) from ${cfg.name}.`,
        };
    } catch (err) {
        const msg = sanitizeErrorMessage(err);
        const status = classifyPgError(err);
        return {
            connected: status === 'Query Failed',
            retrieved: false,
            status,
            source: cfg.name,
            protocol,
            latencyMs: Date.now() - start,
            rows: [],
            rowCount: 0,
            summary: `${cfg.name} query failed (${status}): ${msg}`,
            error: msg,
        };
    } finally {
        await client.end().catch(() => {});
    }
}
