/* ═══════════════════════════════════════════════════════════════════════════
   Q-Simutron — Genuine Google BigQuery Connector
   Uses official `@google-cloud/bigquery` SDK with Service Account JSON credentials.
   Zero AI simulation, zero fake fallback rows.
   ═══════════════════════════════════════════════════════════════════════════ */

import { BigQuery } from '@google-cloud/bigquery';
import { sanitizeErrorMessage } from '../services/credentialVault.js';
import {
    assertReadOnlySql,
    type ConnectorQueryResult,
    type ConnectorTestResult,
    type ResolvedConnectorConfig,
} from './types.js';

const PROTOCOL = 'Google BigQuery API v2 (@google-cloud/bigquery)';

interface ServiceAccountCreds {
    client_email?: string;
    private_key?: string;
    project_id?: string;
}

function parseServiceAccount(cfg: ResolvedConnectorConfig): {
    projectId: string | null;
    credentials: ServiceAccountCreds | null;
    missing: string[];
} {
    const missing: string[] = [];
    const rawJson = cfg.credentials.serviceAccountJson;
    let parsed: ServiceAccountCreds | null = null;

    if (rawJson) {
        try {
            parsed = JSON.parse(rawJson) as ServiceAccountCreds;
        } catch {
            missing.push('valid serviceAccountJson (malformed JSON)');
        }
    } else if (cfg.credentials.clientEmail && cfg.credentials.privateKey) {
        parsed = {
            client_email: cfg.credentials.clientEmail,
            private_key: cfg.credentials.privateKey,
            project_id: cfg.databaseName || cfg.host,
        };
    } else {
        missing.push('serviceAccountJson (GCP Service Account JSON key)');
    }

    const projectId = (cfg.databaseName || cfg.host || parsed?.project_id || '').trim() || null;
    if (!projectId) missing.push('databaseName (GCP Project ID)');
    if (parsed && (!parsed.client_email || !parsed.private_key)) {
        missing.push('serviceAccountJson.client_email and private_key');
    }

    return { projectId, credentials: parsed, missing };
}

function createBigQueryClient(projectId: string, credentials: ServiceAccountCreds): BigQuery {
    return new BigQuery({
        projectId,
        credentials: {
            client_email: credentials.client_email!,
            private_key: credentials.private_key!.replace(/\\n/g, '\n'),
        },
    });
}

function classifyBigQueryError(err: unknown): 'Authentication Failed' | 'Connection Failed' | 'Query Failed' {
    const msg = sanitizeErrorMessage(err).toLowerCase();
    const code = (err as { code?: number })?.code;
    if (
        code === 401 ||
        code === 403 ||
        msg.includes('invalid_grant') ||
        msg.includes('unauthorized') ||
        msg.includes('permission denied') ||
        msg.includes('invalid jwt') ||
        msg.includes('could not load the default credentials')
    ) {
        return 'Authentication Failed';
    }
    if (code === 400 || msg.includes('syntax error') || msg.includes('not found: table')) {
        return 'Query Failed';
    }
    return 'Connection Failed';
}

export async function testBigQueryConnection(cfg: ResolvedConnectorConfig): Promise<ConnectorTestResult> {
    const start = Date.now();
    const { projectId, credentials, missing } = parseServiceAccount(cfg);
    if (missing.length > 0 || !projectId || !credentials) {
        return {
            connected: false,
            status: 'Not Configured',
            source: cfg.name,
            protocol: PROTOCOL,
            latencyMs: Date.now() - start,
            missingRequirements: missing,
            error: `Missing BigQuery configuration: ${missing.join(', ')}`,
        };
    }

    try {
        const bq = createBigQueryClient(projectId, credentials);
        const [datasets] = await bq.getDatasets({ maxResults: 20 });
        return {
            connected: true,
            status: 'Connected',
            source: cfg.name,
            protocol: PROTOCOL,
            latencyMs: Date.now() - start,
            recordCount: datasets.length,
            serverInfo: {
                projectId,
                datasetCount: datasets.length,
                datasets: datasets.slice(0, 10).map(d => d.id),
            },
        };
    } catch (err) {
        const status = classifyBigQueryError(err);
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

export async function queryBigQuery(
    cfg: ResolvedConnectorConfig,
    rawQuery: string
): Promise<ConnectorQueryResult> {
    const start = Date.now();
    const { projectId, credentials, missing } = parseServiceAccount(cfg);
    if (missing.length > 0 || !projectId || !credentials) {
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
            summary: `Google BigQuery is Not Configured. Missing: ${missing.join(', ')}.`,
            error: `Missing BigQuery configuration: ${missing.join(', ')}`,
        };
    }

    try {
        const bq = createBigQueryClient(projectId, credentials);
        const trimmed = rawQuery.trim();
        if (!trimmed || /^datasets$/i.test(trimmed)) {
            const [datasets] = await bq.getDatasets({ maxResults: 50 });
            const rows = datasets.map(d => ({
                datasetId: d.id,
                projectId,
                location: d.metadata?.location ?? null,
            }));
            return {
                connected: true,
                retrieved: true,
                status: 'Connected',
                source: cfg.name,
                protocol: PROTOCOL,
                latencyMs: Date.now() - start,
                columns: ['datasetId', 'projectId', 'location'],
                rows,
                rowCount: rows.length,
                summary: `Listed ${rows.length} BigQuery dataset(s) in project ${projectId}.`,
            };
        }

        const sql = assertReadOnlySql(trimmed);
        const [rows] = await bq.query({
            query: sql,
            useLegacySql: false,
            maxResults: 100,
        });
        const cleanRows = (rows as Record<string, unknown>[]).slice(0, 100);
        const columns = cleanRows.length > 0 ? Object.keys(cleanRows[0]) : [];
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
            summary: `Retrieved ${cleanRows.length} row(s) from BigQuery project ${projectId}.`,
        };
    } catch (err) {
        const msg = sanitizeErrorMessage(err);
        const status = msg.includes('Only read-only SQL') || msg.includes('prohibited')
            ? 'Query Failed'
            : classifyBigQueryError(err);
        return {
            connected: status === 'Query Failed',
            retrieved: false,
            status,
            source: cfg.name,
            protocol: PROTOCOL,
            latencyMs: Date.now() - start,
            rows: [],
            rowCount: 0,
            summary: `BigQuery query failed (${status}): ${msg}`,
            error: msg,
        };
    }
}
