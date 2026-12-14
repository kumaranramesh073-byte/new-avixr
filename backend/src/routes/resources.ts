/* ═══════════════════════════════════════════════════════════════════════════
   Q-Simutron — Enterprise Data Source & Connector Routes
   Manages encrypted external connector configurations in Supabase
   `data_source_configs` and runs genuine live connection checks & queries.
   Never fabricates "Connected" status or mock enterprise data.
   ═══════════════════════════════════════════════════════════════════════════ */

import { Router, type Request, type Response } from 'express';
import { supabaseAdmin } from '../middleware/auth.js';
import { encryptCredentials, sanitizeErrorMessage } from '../services/credentialVault.js';
import { isConsentGranted } from '../services/consentService.js';
import {
    CONNECTOR_CATALOG,
    executeConnectorQuery,
    getCatalogEntry,
    normalizeConnectorType,
    rowToResolvedConfig,
    testConnectorConnection,
    type ResolvedConnectorConfig,
} from '../dataFabric/index.js';

export const resourcesRouter = Router();

const MODELS = [
    { name: 'Reliability Prediction v3.2', type: 'Classification', accuracy: 'Unverified', lastTrained: 'Catalog', status: 'Staging', framework: 'XGBoost + LSTM', version: 'v3.2.1', predictions: '0' },
    { name: 'Demand Forecasting v2.1', type: 'Time Series', accuracy: 'Unverified', lastTrained: 'Catalog', status: 'Staging', framework: 'TFT + Prophet', version: 'v2.1.0', predictions: '0' },
    { name: 'Anomaly Detection v4.0', type: 'Unsupervised', accuracy: 'Unverified', lastTrained: 'Catalog', status: 'Staging', framework: 'Isolation Forest + AE', version: 'v4.0.3', predictions: '0' },
];

const SUITES = [
    { name: 'Asset Performance Suite', color: '#1E40AF', icon: '⚙️', description: 'Optimize asset reliability and lifecycle management', apps: ['Reliability', 'Process Optimization', 'Energy Management', 'Asset Connect'] },
    { name: 'Supply Chain Suite', color: '#065F46', icon: '🔗', description: 'End-to-end supply chain visibility and resilience', apps: ['Inventory Optimization', 'Supply Network Risk', 'Production Schedule', 'Demand Forecasting'] },
    { name: 'Financial Services Suite', color: '#7C2D12', icon: '💰', description: 'AI-powered financial risk management and compliance', apps: ['Anti-Money Laundering', 'Smart Lending', 'Cash Management'] },
    { name: 'Defense & Intelligence Suite', color: '#374151', icon: '🛡️', description: 'Mission-critical AI for national security', apps: ['Readiness', 'Intelligence Analysis', 'Decision Advantage'] },
    { name: 'AI CRM Suite', color: '#4C1D95', icon: '👥', description: 'Intelligent customer relationship management', apps: ['Qsimutron CRM'] },
    { name: 'Sustainability Suite', color: '#064E3B', icon: '🌱', description: 'ESG monitoring, carbon tracking, and sustainability reporting', apps: ['Energy Management', 'ESG'] },
    { name: 'State & Local Government', color: '#1F2937', icon: '🏛️', description: 'AI applications for government operations', apps: ['Property Appraisal', 'Law Enforcement', 'GenAI for Government Programs'] },
];

const ARCH_SECTIONS = [
    { title: 'Data Integration', items: ['SAP S/4HANA', 'Snowflake', 'Google BigQuery', 'Azure Data Lake', 'Delta Lake', 'Salesforce CRM', 'AWS Redshift', 'Apache Kafka', 'MongoDB Atlas', 'Weaviate', 'OSI PI Historian', 'IBM Maximo'], color: '#1E40AF' },
    { title: 'Extensible Data Models', items: ['Cross-Industry Foundation', 'Reliability', 'Inventory', 'Supply Chain', 'Energy Management', 'CRM', 'Fraud'], color: '#065F46' },
    { title: 'Data Persistence', items: ['PostgreSQL', 'MongoDB', 'Weaviate Vector DB', 'ADLS Gen2', 'Delta Lakehouse', 'Snowflake'], color: '#7C2D12' },
    { title: 'ML Framework', items: ['ML Pipeline', 'Qsimutron Ex Machina', 'AutoML', 'Feature Store', 'Experiment Tracking'], color: '#0369A1' },
    { title: 'Continuous Analytics', items: ['Batch', 'Queue', 'Stream (Kafka)', 'Time Series (OSI PI)', 'Real-time'], color: '#BE185D' },
    { title: 'Platform Management', items: ['Access Control (RLS)', 'Encrypted Vault (AES-256-GCM)', 'Multitenancy', 'Monitoring'], color: '#374151' },
    { title: 'App Dev Tools', items: ['TypeScript', 'Node.js', 'SQL', 'OData', 'GraphQL'], color: '#0F766E' },
    { title: 'UI Frameworks', items: ['React', 'TypeScript', 'Next.js', 'Vite'], color: '#DC2626' },
];

const SAFE_SELECT_COLS =
    'id, name, source_type, status, host, port, database_name, schema_name, warehouse, username, sync_interval_mins, last_sync_at, record_count, error_message, metadata, created_at, updated_at';

function mapStatusLabel(row: Record<string, any>): string {
    if (row.error_message) {
        const lower = String(row.error_message).toLowerCase();
        if (lower.includes('authentication')) return 'Authentication Failed';
        return 'Connection Failed';
    }
    if (row.status === 'connected') return 'Connected';
    if (row.status === 'not_configured') return 'Not Configured';
    return 'Not Connected';
}

function formatConfiguredRow(row: Record<string, any>) {
    const entry = getCatalogEntry(row.source_type || row.name);
    const labelStatus = mapStatusLabel(row);
    const meta = (row.metadata as Record<string, unknown>) || {};
    return {
        id: row.id,
        name: row.name,
        type: entry?.category ?? row.source_type,
        sourceType: entry?.type ?? normalizeConnectorType(row.source_type || row.name) ?? row.source_type,
        protocol: entry?.protocol ?? 'Custom',
        sdkOrApi: entry?.sdkOrApi ?? '',
        records: String(row.record_count ?? 0),
        status: labelStatus,
        health: labelStatus === 'Connected' ? 100 : 0,
        lastSync: row.last_sync_at ? new Date(row.last_sync_at).toISOString() : 'Never',
        region: String(meta.region || 'Custom'),
        host: row.host ?? null,
        port: row.port ?? null,
        databaseName: row.database_name ?? null,
        schemaName: row.schema_name ?? null,
        warehouse: row.warehouse ?? null,
        username: row.username ?? null,
        errorMessage: row.error_message ?? null,
        configured: true,
    };
}

function buildInputCredentials(body: Record<string, unknown>): Record<string, string> {
    const out: Record<string, string> = {};
    const credsObj = (body.credentials && typeof body.credentials === 'object')
        ? (body.credentials as Record<string, unknown>)
        : {};
    for (const [k, v] of Object.entries(credsObj)) {
        if (v !== undefined && v !== null && String(v).trim() !== '') {
            out[k] = String(v).trim();
        }
    }
    // Also accept top-level optional secret fields from UI forms
    for (const key of ['password', 'token', 'oauthToken', 'privateKey', 'privateKeyPass', 'apiKey', 'accessToken', 'clientId', 'clientSecret', 'tenantId', 'sasToken', 'serviceAccountJson', 'connectionString', 'saslMechanism', 'tokenUrl', 'sslMode', 'ssl']) {
        const val = body[key];
        if (typeof val === 'string' && val.trim() !== '') {
            out[key] = val.trim();
        }
    }
    return out;
}

// ─── Connector Catalog ────────────────────────────────────────────────────────

resourcesRouter.get('/data-sources/catalog', (_req: Request, res: Response) => {
    return res.json(CONNECTOR_CATALOG);
});

// ─── List Configured + Unconfigured Catalog Sources ───────────────────────────

resourcesRouter.get('/data-sources', async (req: Request, res: Response) => {
    try {
        const { data, error } = await supabaseAdmin
            .from('data_source_configs')
            .select(SAFE_SELECT_COLS)
            .eq('organization_id', req.organizationId!)
            .order('created_at', { ascending: false });

        if (error) {
            return res.status(500).json({ error: error.message });
        }

        const configuredRows = (data ?? []).map(formatConfiguredRow);
        const configuredTypes = new Set(configuredRows.map(r => r.sourceType));

        const unconfiguredCatalog = CONNECTOR_CATALOG
            .filter(c => c.type !== 'postgres' && !configuredTypes.has(c.type))
            .map(c => ({
                name: c.name,
                type: c.category,
                sourceType: c.type,
                protocol: c.protocol,
                sdkOrApi: c.sdkOrApi,
                records: '0',
                status: 'Not Configured',
                health: 0,
                lastSync: 'Not configured',
                region: 'Unconfigured',
                configured: false,
            }));

        return res.json([...configuredRows, ...unconfiguredCatalog]);
    } catch (err: any) {
        return res.status(500).json({ error: sanitizeErrorMessage(err) });
    }
});

// ─── Save Connector Configuration (Encrypted Credentials + Optional Live Test) ─

resourcesRouter.post('/data-sources', async (req: Request, res: Response) => {
    try {
        const body = (req.body ?? {}) as Record<string, unknown>;
        const rawName = String(body.name || '').trim();
        const rawType = String(body.sourceType || body.type || rawName).trim();
        const region = String(body.region || 'Custom').trim();
        const testOnSave = body.testOnSave !== false;

        if (!rawName || !rawType) {
            return res.status(400).json({ error: 'name and sourceType/type are required' });
        }

        const normalizedType = normalizeConnectorType(rawType) || normalizeConnectorType(rawName);
        if (!normalizedType) {
            return res.status(400).json({
                error: `Unsupported connector type '${rawType}'. Supported: ${CONNECTOR_CATALOG.map(c => c.type).join(', ')}`,
            });
        }

        const host = typeof body.host === 'string' ? body.host.trim() || null : null;
        const port = body.port !== undefined && body.port !== null && String(body.port).trim() !== ''
            ? Number(body.port)
            : null;
        if (port !== null && (!Number.isInteger(port) || port < 1 || port > 65535)) {
            return res.status(400).json({ error: 'port must be an integer between 1 and 65535' });
        }

        const databaseName = typeof body.databaseName === 'string' ? body.databaseName.trim() || null : null;
        const schemaName = typeof body.schemaName === 'string' ? body.schemaName.trim() || null : null;
        const warehouse = typeof body.warehouse === 'string' ? body.warehouse.trim() || null : null;
        const username = typeof body.username === 'string' ? body.username.trim() || null : null;
        const credentials = buildInputCredentials(body);

        const encryptedCredentials = Object.keys(credentials).length > 0
            ? encryptCredentials(credentials)
            : {};

        let initialStatus = 'disconnected';
        let errorMessage: string | null = null;
        let lastSyncAt: string | null = null;
        let recordCount = 0;
        let testResult = null;

        if (testOnSave) {
            const cfg: ResolvedConnectorConfig = {
                organizationId: req.organizationId!,
                name: rawName,
                type: normalizedType,
                host: host ?? undefined,
                port: port ?? undefined,
                databaseName: databaseName ?? undefined,
                schemaName: schemaName ?? undefined,
                warehouse: warehouse ?? undefined,
                username: username ?? undefined,
                credentials,
                metadata: { region },
            };
            testResult = await testConnectorConnection(cfg);
            if (testResult.connected) {
                initialStatus = 'connected';
                lastSyncAt = new Date().toISOString();
                recordCount = testResult.recordCount ?? 0;
            } else if (testResult.status === 'Not Configured') {
                initialStatus = 'not_configured';
                errorMessage = testResult.error ?? 'Missing required connector configuration';
            } else {
                initialStatus = 'error';
                errorMessage = testResult.error ?? testResult.status;
            }
        }

        const { data, error } = await supabaseAdmin
            .from('data_source_configs')
            .insert({
                organization_id: req.organizationId!,
                name: rawName,
                source_type: normalizedType,
                status: initialStatus,
                host,
                port,
                database_name: databaseName,
                schema_name: schemaName,
                warehouse,
                username,
                encrypted_credentials: encryptedCredentials,
                last_sync_at: lastSyncAt,
                record_count: recordCount,
                error_message: errorMessage,
                metadata: { region },
                created_by: req.userId!,
            })
            .select(SAFE_SELECT_COLS)
            .single();

        if (error || !data) {
            return res.status(500).json({ error: error?.message || 'Failed to save data source configuration' });
        }

        return res.status(201).json({
            ...formatConfiguredRow(data),
            testResult,
        });
    } catch (err: any) {
        return res.status(500).json({ error: sanitizeErrorMessage(err) });
    }
});

// ─── Test Existing Connector Live ─────────────────────────────────────────────

resourcesRouter.post('/data-sources/:id/test', async (req: Request, res: Response) => {
    try {
        const { data: row, error } = await supabaseAdmin
            .from('data_source_configs')
            .select('*')
            .eq('id', req.params.id)
            .eq('organization_id', req.organizationId!)
            .maybeSingle();

        if (error) return res.status(500).json({ error: error.message });
        if (!row) return res.status(404).json({ error: 'Data source configuration not found' });

        const resolved = rowToResolvedConfig(row);
        if (!resolved) {
            return res.status(400).json({ error: `Unsupported connector type '${row.source_type}'` });
        }

        const result = await testConnectorConnection(resolved);

        const nextStatus = result.connected
            ? 'connected'
            : result.status === 'Not Configured'
                ? 'not_configured'
                : 'error';

        await supabaseAdmin
            .from('data_source_configs')
            .update({
                status: nextStatus,
                last_sync_at: result.connected ? new Date().toISOString() : row.last_sync_at,
                record_count: result.recordCount ?? row.record_count ?? 0,
                error_message: result.connected ? null : (result.error ?? result.status),
                updated_at: new Date().toISOString(),
            })
            .eq('id', row.id)
            .eq('organization_id', req.organizationId!);

        return res.json(result);
    } catch (err: any) {
        return res.status(500).json({ error: sanitizeErrorMessage(err) });
    }
});

// ─── Execute Real Read-Only Query Against Configured Connector ────────────────

resourcesRouter.post('/data-sources/:id/query', async (req: Request, res: Response) => {
    try {
        const { query, purpose } = (req.body ?? {}) as { query?: string; purpose?: string };
        if (purpose === 'ai') {
            const allowed = await isConsentGranted(req.organizationId!, req.userId!, 'enterprise_connectors');
            if (!allowed) {
                return res.status(403).json({
                    error: 'Consent denied: enterprise_connectors sharing is disabled for AI processing.',
                });
            }
        }
        const { data: row, error } = await supabaseAdmin
            .from('data_source_configs')
            .select('*')
            .eq('id', req.params.id)
            .eq('organization_id', req.organizationId!)
            .maybeSingle();

        if (error) return res.status(500).json({ error: error.message });
        if (!row) return res.status(404).json({ error: 'Data source configuration not found' });

        const resolved = rowToResolvedConfig(row);
        if (!resolved) {
            return res.status(400).json({ error: `Unsupported connector type '${row.source_type}'` });
        }

        const result = await executeConnectorQuery(resolved, query ?? '');

        await supabaseAdmin
            .from('data_source_configs')
            .update({
                status: result.connected ? 'connected' : (result.status === 'Not Configured' ? 'not_configured' : 'error'),
                last_sync_at: result.retrieved ? new Date().toISOString() : row.last_sync_at,
                record_count: result.retrieved ? result.rowCount : (row.record_count ?? 0),
                error_message: result.retrieved ? null : (result.error ?? result.status),
                updated_at: new Date().toISOString(),
            })
            .eq('id', row.id)
            .eq('organization_id', req.organizationId!);

        const httpStatus = result.retrieved
            ? 200
            : result.status === 'Not Configured'
                ? 422
                : result.status === 'Authentication Failed'
                    ? 401
                    : result.status === 'Query Failed'
                        ? 400
                        : 502;

        return res.status(httpStatus).json(result);
    } catch (err: any) {
        return res.status(500).json({ error: sanitizeErrorMessage(err) });
    }
});

// ─── Delete Configured Source ─────────────────────────────────────────────────

resourcesRouter.delete('/data-sources/:id', async (req: Request, res: Response) => {
    try {
        const { data, error } = await supabaseAdmin
            .from('data_source_configs')
            .delete()
            .eq('id', req.params.id)
            .eq('organization_id', req.organizationId!)
            .select('id');

        if (error) return res.status(500).json({ error: error.message });
        if (!data || data.length === 0) return res.status(404).json({ error: 'Data source not found' });
        return res.json({ deleted: true, id: req.params.id });
    } catch (err: any) {
        return res.status(500).json({ error: sanitizeErrorMessage(err) });
    }
});

resourcesRouter.get('/models', (_req, res) => res.json(MODELS));
resourcesRouter.get('/suites', (_req, res) => res.json(SUITES));
resourcesRouter.get('/architecture', (_req, res) => res.json(ARCH_SECTIONS));
