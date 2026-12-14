/* ═══════════════════════════════════════════════════════════════════════════
   Q-Simutron — Genuine Salesforce CRM Connector
   Uses official Salesforce OAuth2 token endpoint + REST SOQL API v61.0.
   Zero simulated CRM pipeline or fake churn counts.
   ═══════════════════════════════════════════════════════════════════════════ */

import { sanitizeErrorMessage } from '../services/credentialVault.js';
import {
    validateHttpEndpointUrl,
    type ConnectorQueryResult,
    type ConnectorTestResult,
    type ResolvedConnectorConfig,
} from './types.js';

const PROTOCOL = 'Salesforce OAuth2 + REST API v61.0';
const TIMEOUT_MS = 12_000;

function validateSalesforceConfig(cfg: ResolvedConnectorConfig): string[] {
    const missing: string[] = [];
    const hasToken = Boolean(cfg.credentials.accessToken || cfg.credentials.token);
    const hasOAuthClient = Boolean(cfg.credentials.clientId && cfg.credentials.clientSecret);
    if (!cfg.host?.trim() && !hasOAuthClient) {
        missing.push('host (Salesforce Login/Instance URL, e.g. https://login.salesforce.com)');
    }
    if (!hasToken && !hasOAuthClient) {
        missing.push('accessToken OR Connected App (clientId + clientSecret)');
    }
    return missing;
}

async function resolveSalesforceSession(cfg: ResolvedConnectorConfig): Promise<{
    instanceUrl: string;
    accessToken: string;
}> {
    const directToken = cfg.credentials.accessToken || cfg.credentials.token;
    if (directToken) {
        const instanceUrl = validateHttpEndpointUrl(cfg.host!, 'Salesforce Instance URL').origin;
        return { instanceUrl, accessToken: directToken };
    }

    const loginBase = validateHttpEndpointUrl(
        cfg.host || 'https://login.salesforce.com',
        'Salesforce Login URL'
    ).origin;

    const params = new URLSearchParams({
        client_id: cfg.credentials.clientId,
        client_secret: cfg.credentials.clientSecret,
    });
    if (cfg.username && cfg.credentials.password) {
        params.set('grant_type', 'password');
        params.set('username', cfg.username);
        params.set('password', cfg.credentials.password);
    } else {
        params.set('grant_type', 'client_credentials');
    }

    const res = await fetch(`${loginBase}/services/oauth2/token`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: params.toString(),
        signal: AbortSignal.timeout(TIMEOUT_MS),
    });

    const json = (await res.json().catch(() => ({}))) as {
        access_token?: string;
        instance_url?: string;
        error_description?: string;
        error?: string;
    };

    if (!res.ok || !json.access_token || !json.instance_url) {
        const err = new Error(json.error_description || json.error || `Salesforce OAuth HTTP ${res.status}`);
        (err as { httpStatus?: number }).httpStatus = 401;
        throw err;
    }

    return { instanceUrl: json.instance_url, accessToken: json.access_token };
}

function classifySfError(err: unknown): 'Authentication Failed' | 'Connection Failed' | 'Query Failed' {
    const status = (err as { httpStatus?: number })?.httpStatus;
    if (status === 401 || status === 403) return 'Authentication Failed';
    if (status === 400) return 'Query Failed';
    return 'Connection Failed';
}

export async function testSalesforceConnection(cfg: ResolvedConnectorConfig): Promise<ConnectorTestResult> {
    const start = Date.now();
    const missing = validateSalesforceConfig(cfg);
    if (missing.length > 0) {
        return {
            connected: false,
            status: 'Not Configured',
            source: cfg.name,
            protocol: PROTOCOL,
            latencyMs: Date.now() - start,
            missingRequirements: missing,
            error: `Missing Salesforce configuration: ${missing.join(', ')}`,
        };
    }

    try {
        const { instanceUrl, accessToken } = await resolveSalesforceSession(cfg);
        const res = await fetch(`${instanceUrl}/services/data/v61.0/sobjects/`, {
            headers: { Authorization: `Bearer ${accessToken}` },
            signal: AbortSignal.timeout(TIMEOUT_MS),
        });
        const json = (await res.json().catch(() => ({}))) as { sobjects?: Array<{ name: string }>; message?: string };
        if (!res.ok) {
            const err = new Error(json.message || `Salesforce REST HTTP ${res.status}`);
            (err as { httpStatus?: number }).httpStatus = res.status;
            throw err;
        }

        const count = json.sobjects?.length ?? 0;
        return {
            connected: true,
            status: 'Connected',
            source: cfg.name,
            protocol: PROTOCOL,
            latencyMs: Date.now() - start,
            recordCount: count,
            serverInfo: { instanceUrl, sobjectCount: count },
        };
    } catch (err) {
        const status = classifySfError(err);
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

export async function querySalesforce(
    cfg: ResolvedConnectorConfig,
    rawQuery: string
): Promise<ConnectorQueryResult> {
    const start = Date.now();
    const missing = validateSalesforceConfig(cfg);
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
            summary: `Salesforce CRM is Not Configured. Missing: ${missing.join(', ')}.`,
            error: `Missing Salesforce configuration: ${missing.join(', ')}`,
        };
    }

    try {
        const soql = rawQuery.trim() || 'SELECT Id, Name, CreatedDate FROM Account LIMIT 25';
        if (!/^SELECT\s+/i.test(soql)) {
            throw new Error('Only SOQL SELECT queries are allowed on Salesforce');
        }
        const { instanceUrl, accessToken } = await resolveSalesforceSession(cfg);
        const res = await fetch(
            `${instanceUrl}/services/data/v61.0/query?q=${encodeURIComponent(soql)}`,
            {
                headers: { Authorization: `Bearer ${accessToken}` },
                signal: AbortSignal.timeout(TIMEOUT_MS),
            }
        );

        const json = (await res.json().catch(() => [])) as Record<string, any> | Array<{ message?: string }>;
        if (!res.ok) {
            const msg = Array.isArray(json) ? json[0]?.message : (json as any)?.message;
            const err = new Error(msg || `Salesforce query HTTP ${res.status}`);
            (err as { httpStatus?: number }).httpStatus = res.status;
            throw err;
        }

        const recs = (((json as Record<string, any>).records ?? []) as Record<string, unknown>[]).slice(0, 100);
        const columns = recs.length > 0 ? Object.keys(recs[0]).filter(k => k !== 'attributes') : [];
        const rows = recs.map((r) => {
            const clean: Record<string, unknown> = {};
            for (const c of columns) clean[c] = r[c];
            return clean;
        });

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
            summary: `Retrieved ${rows.length} SOQL record(s) from Salesforce.`,
        };
    } catch (err) {
        const msg = sanitizeErrorMessage(err);
        const status = msg.includes('Only SOQL SELECT') ? 'Query Failed' : classifySfError(err);
        return {
            connected: status === 'Query Failed',
            retrieved: false,
            status,
            source: cfg.name,
            protocol: PROTOCOL,
            latencyMs: Date.now() - start,
            rows: [],
            rowCount: 0,
            summary: `Salesforce query failed (${status}): ${msg}`,
            error: msg,
        };
    }
}
