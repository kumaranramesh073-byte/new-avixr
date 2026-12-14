/* ═══════════════════════════════════════════════════════════════════════════
   Q-Simutron — Genuine Industrial & EAM REST Connectors
   - AVEVA OSI PI Historian (PI Web API REST)
   - IBM Maximo (Maximo OSLC / REST API)
   Zero fabricated plant telemetry or simulated work orders.
   ═══════════════════════════════════════════════════════════════════════════ */

import { sanitizeErrorMessage } from '../services/credentialVault.js';
import {
    validateHttpEndpointUrl,
    type ConnectorQueryResult,
    type ConnectorTestResult,
    type ResolvedConnectorConfig,
} from './types.js';

const TIMEOUT_MS = 12_000;

function classifyHttpError(httpStatus?: number): 'Authentication Failed' | 'Connection Failed' | 'Query Failed' {
    if (httpStatus === 401 || httpStatus === 403) return 'Authentication Failed';
    if (httpStatus === 400 || httpStatus === 404) return 'Query Failed';
    return 'Connection Failed';
}

// ─── OSI PI Historian (PI Web API) ────────────────────────────────────────────

function validateOsiPiConfig(cfg: ResolvedConnectorConfig): string[] {
    const missing: string[] = [];
    if (!cfg.host?.trim()) missing.push('host (PI Web API URL, e.g. https://host/piwebapi)');
    const hasAuth = Boolean(cfg.credentials.token || (cfg.username && cfg.credentials.password));
    if (!hasAuth) missing.push('Basic credentials (username + password) or Bearer token');
    return missing;
}

function osiPiHeaders(cfg: ResolvedConnectorConfig): Record<string, string> {
    const headers: Record<string, string> = { Accept: 'application/json' };
    if (cfg.credentials.token) {
        headers.Authorization = `Bearer ${cfg.credentials.token}`;
    } else if (cfg.username && cfg.credentials.password) {
        headers.Authorization = `Basic ${Buffer.from(`${cfg.username}:${cfg.credentials.password}`).toString('base64')}`;
    }
    return headers;
}

export async function testOsiPiConnection(cfg: ResolvedConnectorConfig): Promise<ConnectorTestResult> {
    const start = Date.now();
    const protocol = 'AVEVA PI Web API REST';
    const missing = validateOsiPiConfig(cfg);
    if (missing.length > 0) {
        return {
            connected: false,
            status: 'Not Configured',
            source: cfg.name,
            protocol,
            latencyMs: Date.now() - start,
            missingRequirements: missing,
            error: `Missing OSI PI configuration: ${missing.join(', ')}`,
        };
    }

    try {
        const baseUrl = validateHttpEndpointUrl(cfg.host!, 'PI Web API URL').toString().replace(/\/+$/, '');
        const endpoint = baseUrl.endsWith('/piwebapi') ? `${baseUrl}/dataservers` : `${baseUrl}/piwebapi/dataservers`;
        const res = await fetch(endpoint, { headers: osiPiHeaders(cfg), signal: AbortSignal.timeout(TIMEOUT_MS) });
        const json = (await res.json().catch(() => ({}))) as { Items?: Array<{ Name: string }> };
        if (!res.ok) {
            const err = new Error(`PI Web API HTTP ${res.status}`);
            (err as { httpStatus?: number }).httpStatus = res.status;
            throw err;
        }
        return {
            connected: true,
            status: 'Connected',
            source: cfg.name,
            protocol,
            latencyMs: Date.now() - start,
            recordCount: json.Items?.length ?? 0,
            serverInfo: { dataServers: (json.Items ?? []).map(i => i.Name) },
        };
    } catch (err) {
        const status = classifyHttpError((err as { httpStatus?: number })?.httpStatus);
        return {
            connected: false,
            status: status === 'Query Failed' ? 'Connection Failed' : status,
            source: cfg.name,
            protocol,
            latencyMs: Date.now() - start,
            error: sanitizeErrorMessage(err),
        };
    }
}

export async function queryOsiPi(cfg: ResolvedConnectorConfig, rawQuery: string): Promise<ConnectorQueryResult> {
    const start = Date.now();
    const protocol = 'AVEVA PI Web API REST';
    const missing = validateOsiPiConfig(cfg);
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
            summary: `OSI PI Historian is Not Configured. Missing: ${missing.join(', ')}.`,
            error: `Missing OSI PI configuration: ${missing.join(', ')}`,
        };
    }

    try {
        const baseUrl = validateHttpEndpointUrl(cfg.host!, 'PI Web API URL').toString().replace(/\/+$/, '');
        const piRoot = baseUrl.endsWith('/piwebapi') ? baseUrl : `${baseUrl}/piwebapi`;
        const searchTerm = rawQuery.trim();
        const url = searchTerm
            ? `${piRoot}/search/query?q=${encodeURIComponent(searchTerm)}&count=25`
            : `${piRoot}/dataservers`;
        const res = await fetch(url, { headers: osiPiHeaders(cfg), signal: AbortSignal.timeout(TIMEOUT_MS) });
        const json = (await res.json().catch(() => ({}))) as { Items?: Record<string, unknown>[] };
        if (!res.ok) {
            const err = new Error(`PI Web API HTTP ${res.status}`);
            (err as { httpStatus?: number }).httpStatus = res.status;
            throw err;
        }
        const rows = (json.Items ?? []).slice(0, 50);
        const columns = rows.length > 0 ? Object.keys(rows[0]) : [];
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
            summary: `Retrieved ${rows.length} item(s) from OSI PI Historian.`,
        };
    } catch (err) {
        const msg = sanitizeErrorMessage(err);
        const status = classifyHttpError((err as { httpStatus?: number })?.httpStatus);
        return {
            connected: status === 'Query Failed',
            retrieved: false,
            status,
            source: cfg.name,
            protocol,
            latencyMs: Date.now() - start,
            rows: [],
            rowCount: 0,
            summary: `OSI PI query failed (${status}): ${msg}`,
            error: msg,
        };
    }
}

// ─── IBM Maximo REST / OSLC API ──────────────────────────────────────────────

function validateMaximoConfig(cfg: ResolvedConnectorConfig): string[] {
    const missing: string[] = [];
    if (!cfg.host?.trim()) missing.push('host (Maximo Base URL)');
    const hasAuth = Boolean(cfg.credentials.apiKey || (cfg.username && cfg.credentials.password));
    if (!hasAuth) missing.push('apiKey OR MAXAUTH (username + password)');
    return missing;
}

function maximoHeaders(cfg: ResolvedConnectorConfig): Record<string, string> {
    const headers: Record<string, string> = { Accept: 'application/json' };
    if (cfg.credentials.apiKey) {
        headers.apikey = cfg.credentials.apiKey;
    } else if (cfg.username && cfg.credentials.password) {
        headers.maxauth = Buffer.from(`${cfg.username}:${cfg.credentials.password}`).toString('base64');
    }
    return headers;
}

export async function testMaximoConnection(cfg: ResolvedConnectorConfig): Promise<ConnectorTestResult> {
    const start = Date.now();
    const protocol = 'IBM Maximo OSLC / REST API';
    const missing = validateMaximoConfig(cfg);
    if (missing.length > 0) {
        return {
            connected: false,
            status: 'Not Configured',
            source: cfg.name,
            protocol,
            latencyMs: Date.now() - start,
            missingRequirements: missing,
            error: `Missing IBM Maximo configuration: ${missing.join(', ')}`,
        };
    }

    try {
        const base = validateHttpEndpointUrl(cfg.host!, 'Maximo Base URL').toString().replace(/\/+$/, '');
        const maxRoot = base.endsWith('/maximo') ? base : `${base}/maximo`;
        const res = await fetch(`${maxRoot}/api/whoami?lean=1`, {
            headers: maximoHeaders(cfg),
            signal: AbortSignal.timeout(TIMEOUT_MS),
        });
        const json = (await res.json().catch(() => ({}))) as Record<string, unknown>;
        if (!res.ok) {
            const err = new Error(`Maximo /api/whoami HTTP ${res.status}`);
            (err as { httpStatus?: number }).httpStatus = res.status;
            throw err;
        }
        return {
            connected: true,
            status: 'Connected',
            source: cfg.name,
            protocol,
            latencyMs: Date.now() - start,
            serverInfo: json,
        };
    } catch (err) {
        const status = classifyHttpError((err as { httpStatus?: number })?.httpStatus);
        return {
            connected: false,
            status: status === 'Query Failed' ? 'Connection Failed' : status,
            source: cfg.name,
            protocol,
            latencyMs: Date.now() - start,
            error: sanitizeErrorMessage(err),
        };
    }
}

export async function queryMaximo(cfg: ResolvedConnectorConfig, rawQuery: string): Promise<ConnectorQueryResult> {
    const start = Date.now();
    const protocol = 'IBM Maximo OSLC / REST API';
    const missing = validateMaximoConfig(cfg);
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
            summary: `IBM Maximo is Not Configured. Missing: ${missing.join(', ')}.`,
            error: `Missing IBM Maximo configuration: ${missing.join(', ')}`,
        };
    }

    try {
        const base = validateHttpEndpointUrl(cfg.host!, 'Maximo Base URL').toString().replace(/\/+$/, '');
        const maxRoot = base.endsWith('/maximo') ? base : `${base}/maximo`;
        const objectStructure = (rawQuery.trim() || 'mxwo').replace(/[^a-zA-Z0-9_-]/g, '') || 'mxwo';
        const res = await fetch(
            `${maxRoot}/api/os/${encodeURIComponent(objectStructure)}?lean=1&oslc.pageSize=25`,
            { headers: maximoHeaders(cfg), signal: AbortSignal.timeout(TIMEOUT_MS) }
        );
        const json = (await res.json().catch(() => ({}))) as { member?: Record<string, unknown>[] };
        if (!res.ok) {
            const err = new Error(`Maximo /api/os/${objectStructure} HTTP ${res.status}`);
            (err as { httpStatus?: number }).httpStatus = res.status;
            throw err;
        }
        const rows = (json.member ?? []).slice(0, 50);
        const columns = rows.length > 0 ? Object.keys(rows[0]) : [];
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
            summary: `Retrieved ${rows.length} record(s) from IBM Maximo '${objectStructure}'.`,
        };
    } catch (err) {
        const msg = sanitizeErrorMessage(err);
        const status = classifyHttpError((err as { httpStatus?: number })?.httpStatus);
        return {
            connected: status === 'Query Failed',
            retrieved: false,
            status,
            source: cfg.name,
            protocol,
            latencyMs: Date.now() - start,
            rows: [],
            rowCount: 0,
            summary: `IBM Maximo query failed (${status}): ${msg}`,
            error: msg,
        };
    }
}
