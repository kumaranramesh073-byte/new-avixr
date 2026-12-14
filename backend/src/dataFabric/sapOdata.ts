/* ═══════════════════════════════════════════════════════════════════════════
   Q-Simutron — Genuine SAP S/4HANA OData Connector
   Uses official SAP Gateway OData v2/v4 REST protocol with Basic Auth or
   OAuth2 Client Credentials + sap-client routing. Zero simulated ERP data.
   ═══════════════════════════════════════════════════════════════════════════ */

import { sanitizeErrorMessage } from '../services/credentialVault.js';
import {
    validateHttpEndpointUrl,
    type ConnectorQueryResult,
    type ConnectorTestResult,
    type ResolvedConnectorConfig,
} from './types.js';

const PROTOCOL = 'SAP Gateway OData v2/v4 REST';
const TIMEOUT_MS = 12_000;

function validateSapConfig(cfg: ResolvedConnectorConfig): string[] {
    const missing: string[] = [];
    if (!cfg.host?.trim()) missing.push('host (SAP S/4HANA Base URL)');
    const hasOAuth = Boolean(cfg.credentials.tokenUrl && cfg.credentials.clientId && cfg.credentials.clientSecret);
    const hasBasic = Boolean(cfg.username?.trim() && cfg.credentials.password);
    const hasBearer = Boolean(cfg.credentials.token);
    if (!hasOAuth && !hasBasic && !hasBearer) {
        missing.push('Basic credentials (username + password), Bearer token, or OAuth2 client credentials');
    }
    return missing;
}

async function resolveSapAuthHeader(cfg: ResolvedConnectorConfig): Promise<string> {
    if (cfg.credentials.token) {
        return `Bearer ${cfg.credentials.token}`;
    }
    if (cfg.credentials.tokenUrl && cfg.credentials.clientId && cfg.credentials.clientSecret) {
        const tokenUrl = validateHttpEndpointUrl(cfg.credentials.tokenUrl, 'SAP OAuth Token URL').toString();
        const body = new URLSearchParams({
            grant_type: 'client_credentials',
            client_id: cfg.credentials.clientId,
            client_secret: cfg.credentials.clientSecret,
        });
        const res = await fetch(tokenUrl, {
            method: 'POST',
            headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
            body: body.toString(),
            signal: AbortSignal.timeout(TIMEOUT_MS),
        });
        const json = (await res.json().catch(() => ({}))) as { access_token?: string; error_description?: string };
        if (!res.ok || !json.access_token) {
            const err = new Error(json.error_description || `SAP OAuth HTTP ${res.status}`);
            (err as { httpStatus?: number }).httpStatus = 401;
            throw err;
        }
        return `Bearer ${json.access_token}`;
    }
    const basic = Buffer.from(`${cfg.username}:${cfg.credentials.password}`).toString('base64');
    return `Basic ${basic}`;
}

function classifySapError(err: unknown): 'Authentication Failed' | 'Connection Failed' | 'Query Failed' {
    const httpStatus = (err as { httpStatus?: number })?.httpStatus;
    if (httpStatus === 401 || httpStatus === 403) return 'Authentication Failed';
    if (httpStatus === 400 || httpStatus === 404) return 'Query Failed';
    return 'Connection Failed';
}

export async function testSapConnection(cfg: ResolvedConnectorConfig): Promise<ConnectorTestResult> {
    const start = Date.now();
    const missing = validateSapConfig(cfg);
    if (missing.length > 0) {
        return {
            connected: false,
            status: 'Not Configured',
            source: cfg.name,
            protocol: PROTOCOL,
            latencyMs: Date.now() - start,
            missingRequirements: missing,
            error: `Missing SAP configuration: ${missing.join(', ')}`,
        };
    }

    try {
        const base = validateHttpEndpointUrl(cfg.host!, 'SAP Base URL').origin;
        const servicePath = (cfg.schemaName || '/sap/opu/odata/IWFND/CATALOGSERVICE;v=2').replace(/\/+$/, '');
        const sapClient = cfg.databaseName?.trim();
        const qs = sapClient ? `?sap-client=${encodeURIComponent(sapClient)}` : '';
        const authHeader = await resolveSapAuthHeader(cfg);

        const res = await fetch(`${base}${servicePath}/$metadata${qs}`, {
            headers: { Authorization: authHeader, Accept: 'application/xml, application/json' },
            signal: AbortSignal.timeout(TIMEOUT_MS),
        });

        if (!res.ok) {
            const err = new Error(`SAP OData endpoint returned HTTP ${res.status}`);
            (err as { httpStatus?: number }).httpStatus = res.status;
            throw err;
        }

        return {
            connected: true,
            status: 'Connected',
            source: cfg.name,
            protocol: PROTOCOL,
            latencyMs: Date.now() - start,
            serverInfo: { baseUrl: base, servicePath, sapClient: sapClient || null },
        };
    } catch (err) {
        const status = classifySapError(err);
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

export async function querySap(
    cfg: ResolvedConnectorConfig,
    rawQuery: string
): Promise<ConnectorQueryResult> {
    const start = Date.now();
    const missing = validateSapConfig(cfg);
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
            summary: `SAP S/4HANA is Not Configured. Missing: ${missing.join(', ')}.`,
            error: `Missing SAP configuration: ${missing.join(', ')}`,
        };
    }

    try {
        const base = validateHttpEndpointUrl(cfg.host!, 'SAP Base URL').origin;
        const servicePath = (cfg.schemaName || '/sap/opu/odata/IWFND/CATALOGSERVICE;v=2').replace(/\/+$/, '');
        const entityPath = (rawQuery.trim() || 'ServiceCollection').replace(/^\/+/, '');
        const sep = entityPath.includes('?') ? '&' : '?';
        const sapClient = cfg.databaseName?.trim();
        const clientParam = sapClient ? `&sap-client=${encodeURIComponent(sapClient)}` : '';
        const topParam = entityPath.includes('$top=') ? '' : '&$top=25';
        const url = `${base}${servicePath}/${entityPath}${sep}$format=json${topParam}${clientParam}`;

        const authHeader = await resolveSapAuthHeader(cfg);
        const res = await fetch(url, {
            headers: { Authorization: authHeader, Accept: 'application/json' },
            signal: AbortSignal.timeout(TIMEOUT_MS),
        });

        const json = (await res.json().catch(() => ({}))) as Record<string, any>;
        if (!res.ok) {
            const msg = json?.error?.message?.value || json?.error?.message || `SAP OData HTTP ${res.status}`;
            const err = new Error(msg);
            (err as { httpStatus?: number }).httpStatus = res.status;
            throw err;
        }

        const results: Record<string, unknown>[] = Array.isArray(json?.d?.results)
            ? json.d.results
            : Array.isArray(json?.value)
                ? json.value
                : [];
        const rows = results.slice(0, 100);
        const columns = rows.length > 0 ? Object.keys(rows[0]).filter(k => !k.startsWith('__')) : [];
        const cleanRows = rows.map((r) => {
            const out: Record<string, unknown> = {};
            for (const c of columns) out[c] = r[c];
            return out;
        });

        return {
            connected: true,
            retrieved: true,
            status: 'Connected',
            source: cfg.name,
            protocol: PROTOCOL,
            latencyMs: Date.now() - start,
            columns,
            rows: cleanRows,
            rowCount: cleanRows.length,
            summary: `Retrieved ${cleanRows.length} OData entity record(s) from SAP S/4HANA.`,
        };
    } catch (err) {
        const msg = sanitizeErrorMessage(err);
        const status = classifySapError(err);
        return {
            connected: status === 'Query Failed',
            retrieved: false,
            status,
            source: cfg.name,
            protocol: PROTOCOL,
            latencyMs: Date.now() - start,
            rows: [],
            rowCount: 0,
            summary: `SAP query failed (${status}): ${msg}`,
            error: msg,
        };
    }
}
