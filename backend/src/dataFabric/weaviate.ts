/* ═══════════════════════════════════════════════════════════════════════════
   Q-Simutron — Genuine Weaviate Vector Database Connector
   Uses official Weaviate v1 REST & GraphQL API. Zero mock vectors.
   ═══════════════════════════════════════════════════════════════════════════ */

import { sanitizeErrorMessage } from '../services/credentialVault.js';
import {
    validateHttpEndpointUrl,
    type ConnectorQueryResult,
    type ConnectorTestResult,
    type ResolvedConnectorConfig,
} from './types.js';

const PROTOCOL = 'Weaviate REST & GraphQL v1';
const TIMEOUT_MS = 10_000;

function weaviateHeaders(cfg: ResolvedConnectorConfig): Record<string, string> {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    const apiKey = cfg.credentials.apiKey || cfg.credentials.token || cfg.credentials.password;
    if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
    return headers;
}

export async function testWeaviateConnection(cfg: ResolvedConnectorConfig): Promise<ConnectorTestResult> {
    const start = Date.now();
    if (!cfg.host?.trim()) {
        return {
            connected: false,
            status: 'Not Configured',
            source: cfg.name,
            protocol: PROTOCOL,
            latencyMs: Date.now() - start,
            missingRequirements: ['host (Weaviate Cluster URL)'],
            error: 'Missing Weaviate cluster URL',
        };
    }

    try {
        const base = validateHttpEndpointUrl(cfg.host, 'Weaviate Cluster URL').origin;
        const headers = weaviateHeaders(cfg);
        const readyRes = await fetch(`${base}/v1/.well-known/ready`, {
            headers,
            signal: AbortSignal.timeout(TIMEOUT_MS),
        });
        if (!readyRes.ok) {
            const err = new Error(`Weaviate readiness HTTP ${readyRes.status}`);
            (err as { httpStatus?: number }).httpStatus = readyRes.status;
            throw err;
        }
        const schemaRes = await fetch(`${base}/v1/schema`, {
            headers,
            signal: AbortSignal.timeout(TIMEOUT_MS),
        });
        const schemaJson = (await schemaRes.json().catch(() => ({}))) as { classes?: Array<{ class: string }> };
        if (!schemaRes.ok) {
            const err = new Error(`Weaviate /v1/schema HTTP ${schemaRes.status}`);
            (err as { httpStatus?: number }).httpStatus = schemaRes.status;
            throw err;
        }

        const classes = (schemaJson.classes ?? []).map(c => c.class);
        return {
            connected: true,
            status: 'Connected',
            source: cfg.name,
            protocol: PROTOCOL,
            latencyMs: Date.now() - start,
            recordCount: classes.length,
            serverInfo: { baseUrl: base, classes },
        };
    } catch (err) {
        const status = ((err as { httpStatus?: number })?.httpStatus === 401 || (err as { httpStatus?: number })?.httpStatus === 403)
            ? 'Authentication Failed'
            : 'Connection Failed';
        return {
            connected: false,
            status,
            source: cfg.name,
            protocol: PROTOCOL,
            latencyMs: Date.now() - start,
            error: sanitizeErrorMessage(err),
        };
    }
}

export async function queryWeaviate(
    cfg: ResolvedConnectorConfig,
    rawQuery: string
): Promise<ConnectorQueryResult> {
    const start = Date.now();
    if (!cfg.host?.trim()) {
        return {
            connected: false,
            retrieved: false,
            status: 'Not Configured',
            source: cfg.name,
            protocol: PROTOCOL,
            latencyMs: Date.now() - start,
            rows: [],
            rowCount: 0,
            missingRequirements: ['host (Weaviate Cluster URL)'],
            summary: 'Weaviate is Not Configured (missing cluster URL).',
            error: 'Missing Weaviate cluster URL',
        };
    }

    try {
        const base = validateHttpEndpointUrl(cfg.host, 'Weaviate Cluster URL').origin;
        const headers = weaviateHeaders(cfg);
        const trimmed = rawQuery.trim();

        if (!trimmed || /^schema$/i.test(trimmed)) {
            const res = await fetch(`${base}/v1/schema`, { headers, signal: AbortSignal.timeout(TIMEOUT_MS) });
            const json = (await res.json().catch(() => ({}))) as { classes?: Array<{ class: string; vectorizer?: string }> };
            if (!res.ok) {
                const err = new Error(`Weaviate /v1/schema HTTP ${res.status}`);
                (err as { httpStatus?: number }).httpStatus = res.status;
                throw err;
            }
            const rows = (json.classes ?? []).map(c => ({ class: c.class, vectorizer: c.vectorizer ?? null }));
            return {
                connected: true,
                retrieved: true,
                status: 'Connected',
                source: cfg.name,
                protocol: PROTOCOL,
                latencyMs: Date.now() - start,
                columns: ['class', 'vectorizer'],
                rows,
                rowCount: rows.length,
                summary: `Retrieved ${rows.length} Weaviate schema class(es).`,
            };
        }

        const res = await fetch(`${base}/v1/graphql`, {
            method: 'POST',
            headers,
            body: JSON.stringify({ query: trimmed }),
            signal: AbortSignal.timeout(TIMEOUT_MS),
        });
        const json = (await res.json().catch(() => ({}))) as { data?: Record<string, any>; errors?: Array<{ message: string }> };
        if (!res.ok || (json.errors && json.errors.length > 0)) {
            const err = new Error(json.errors?.[0]?.message || `Weaviate GraphQL HTTP ${res.status}`);
            (err as { httpStatus?: number }).httpStatus = res.ok ? 400 : res.status;
            throw err;
        }

        const getData = json.data?.Get ?? json.data?.Aggregate ?? json.data ?? {};
        const firstKey = Object.keys(getData)[0];
        const rows = firstKey && Array.isArray(getData[firstKey])
            ? (getData[firstKey] as Record<string, unknown>[]).slice(0, 100)
            : [{ result: getData }];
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
            summary: `Retrieved ${rows.length} record(s) from Weaviate GraphQL.`,
        };
    } catch (err) {
        const msg = sanitizeErrorMessage(err);
        const httpStatus = (err as { httpStatus?: number })?.httpStatus;
        const status = httpStatus === 401 || httpStatus === 403
            ? 'Authentication Failed'
            : httpStatus === 400
                ? 'Query Failed'
                : 'Connection Failed';
        return {
            connected: status === 'Query Failed',
            retrieved: false,
            status,
            source: cfg.name,
            protocol: PROTOCOL,
            latencyMs: Date.now() - start,
            rows: [],
            rowCount: 0,
            summary: `Weaviate query failed (${status}): ${msg}`,
            error: msg,
        };
    }
}
