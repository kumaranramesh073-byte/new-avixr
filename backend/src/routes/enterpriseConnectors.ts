/* ═══════════════════════════════════════════════════════════════════════════
   Q-SIMUTRON — Stage 8: Authenticated Enterprise Connector Routes
   Mounted at /api/enterprise-connectors behind `requireAuth`.
   Supports Snowflake SQL (Stage 8) via `EnterpriseConnectorManager`,
   `SupabaseConnectorStore`, and `SnowflakeEnterpriseDriver`.
   ═══════════════════════════════════════════════════════════════════════════ */

import { Router, type Request, type Response } from 'express';
import {
    BigQueryEnterpriseDriver,
    DeltaLakeEnterpriseDriver,
    EnterpriseAuditLogger,
    EnterpriseConnectorManager,
    SnowflakeEnterpriseDriver,
    StructuredConnectorError,
    SupabaseAuditLogSink,
    SupabaseConnectorStore,
    type ConnectorErrorCode,
    type TenantContext,
} from '../services/enterpriseConnectors/index.js';

function mapErrorStatus(code: ConnectorErrorCode): number {
    switch (code) {
        case 'UNAUTHORIZED':
            return 401;
        case 'CROSS_TENANT_DENIED':
            return 403;
        case 'NOT_CONFIGURED':
            return 404;
        case 'INVALID_CONFIG':
        case 'INVALID_SQL':
        case 'LLM_SQL_REJECTED':
            return 400;
        case 'TIMEOUT':
            return 504;
        case 'NOT_IMPLEMENTED':
            return 501;
        case 'CONNECTION_FAILED':
        case 'QUERY_FAILED':
        default:
            return 502;
    }
}

function handleRouteError(res: Response, err: unknown): void {
    if (err instanceof StructuredConnectorError) {
        res.status(mapErrorStatus(err.code)).json({
            error: err.message,
            code: err.code,
            connectorId: err.connectorId,
            retryable: err.retryable,
        });
        return;
    }
    const msg = err instanceof Error ? err.message : 'Unexpected enterprise connector error';
    res.status(500).json({ error: msg, code: 'INTERNAL_ERROR' });
}

function extractTenant(req: Request): TenantContext {
    if (!req.organizationId || !req.userId) {
        throw new StructuredConnectorError(
            'UNAUTHORIZED',
            'Authenticated userId and organizationId are required.'
        );
    }
    return {
        organizationId: req.organizationId,
        userId: req.userId,
        role: req.userRole ?? 'user',
    };
}

export function createDefaultEnterpriseConnectorManager(): EnterpriseConnectorManager {
    const manager = new EnterpriseConnectorManager({
        store: new SupabaseConnectorStore(),
        auditLogger: new EnterpriseAuditLogger(new SupabaseAuditLogSink()),
    });
    manager.registerDriver(new SnowflakeEnterpriseDriver());
    manager.registerDriver(new BigQueryEnterpriseDriver());
    manager.registerDriver(new DeltaLakeEnterpriseDriver());
    return manager;
}

export function createEnterpriseConnectorsRouter(
    injectedManager?: EnterpriseConnectorManager
): Router {
    const router = Router();
    const manager = injectedManager ?? createDefaultEnterpriseConnectorManager();

    // POST /api/enterprise-connectors — Register connector (Stage 8: snowflake)
    router.post('/', async (req: Request, res: Response) => {
        try {
            const tenant = extractTenant(req);
            const body = req.body ?? {};
            const type = body.type;
            if (type !== 'snowflake') {
                throw new StructuredConnectorError(
                    type === 'bigquery' || type === 'delta_lake'
                        ? 'NOT_IMPLEMENTED'
                        : 'INVALID_CONFIG',
                    type === 'bigquery' || type === 'delta_lake'
                        ? `Connector type '${type}' is reserved for Stages 9–10 and not enabled yet.`
                        : `Unsupported connector type '${String(type)}'.`
                );
            }

            const credentials: Record<string, string> = {};
            if (body.credentials && typeof body.credentials === 'object') {
                for (const [k, v] of Object.entries(body.credentials)) {
                    if (typeof v === 'string' && v.length > 0) {
                        credentials[k] = v;
                    }
                }
            }

            const config = await manager.createConnector(
                {
                    type: 'snowflake',
                    name: body.name,
                    host: body.host,
                    port: typeof body.port === 'number' ? body.port : undefined,
                    databaseName: body.databaseName,
                    schemaName: body.schemaName,
                    warehouse: body.warehouse,
                    credentials,
                    timeoutMs: typeof body.timeoutMs === 'number' ? body.timeoutMs : undefined,
                    maxRows: typeof body.maxRows === 'number' ? body.maxRows : undefined,
                    metadata: {
                        ...(body.metadata && typeof body.metadata === 'object' ? body.metadata : {}),
                        ...(typeof body.username === 'string' && body.username.trim()
                            ? { username: body.username.trim() }
                            : {}),
                    },
                },
                tenant
            );
            res.status(201).json({ connector: config });
        } catch (err) {
            handleRouteError(res, err);
        }
    });

    // GET /api/enterprise-connectors — List tenant connectors (no credentials)
    router.get('/', async (req: Request, res: Response) => {
        try {
            const tenant = extractTenant(req);
            const connectors = await manager.listConnectors(tenant);
            res.json({ connectors });
        } catch (err) {
            handleRouteError(res, err);
        }
    });

    // POST /api/enterprise-connectors/:id/initialize
    router.post('/:id/initialize', async (req: Request, res: Response) => {
        try {
            const tenant = extractTenant(req);
            const connector = await manager.initializeConnection(String(req.params.id), tenant);
            res.json({ connector });
        } catch (err) {
            handleRouteError(res, err);
        }
    });

    // GET /api/enterprise-connectors/:id/health
    router.get('/:id/health', async (req: Request, res: Response) => {
        try {
            const tenant = extractTenant(req);
            const health = await manager.healthCheck(String(req.params.id), tenant);
            res.json({ health });
        } catch (err) {
            handleRouteError(res, err);
        }
    });

    // GET /api/enterprise-connectors/:id/schema
    router.get('/:id/schema', async (req: Request, res: Response) => {
        try {
            const tenant = extractTenant(req);
            const schema = await manager.discoverSchema(String(req.params.id), tenant);
            res.json({ schema });
        } catch (err) {
            handleRouteError(res, err);
        }
    });

    // POST /api/enterprise-connectors/:id/query
    router.post('/:id/query', async (req: Request, res: Response) => {
        try {
            const tenant = extractTenant(req);
            const body = req.body ?? {};
            const result = await manager.executeReadOnlyQuery(
                String(req.params.id),
                {
                    sql: body.sql,
                    origin: body.origin,
                    params: Array.isArray(body.params) ? body.params : undefined,
                    timeoutMs: typeof body.timeoutMs === 'number' ? body.timeoutMs : undefined,
                    maxRows: typeof body.maxRows === 'number' ? body.maxRows : undefined,
                },
                tenant
            );
            res.json({ result });
        } catch (err) {
            handleRouteError(res, err);
        }
    });

    // POST /api/enterprise-connectors/:id/disconnect
    router.post('/:id/disconnect', async (req: Request, res: Response) => {
        try {
            const tenant = extractTenant(req);
            await manager.disconnectConnector(String(req.params.id), tenant);
            res.json({ disconnected: true });
        } catch (err) {
            handleRouteError(res, err);
        }
    });

    // DELETE /api/enterprise-connectors/:id
    router.delete('/:id', async (req: Request, res: Response) => {
        try {
            const tenant = extractTenant(req);
            const deleted = await manager.deleteConnector(String(req.params.id), tenant);
            res.json({ deleted });
        } catch (err) {
            handleRouteError(res, err);
        }
    });

    return router;
}

export const enterpriseConnectorsRouter = createEnterpriseConnectorsRouter();
