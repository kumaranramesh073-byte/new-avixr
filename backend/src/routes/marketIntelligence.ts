/* ═══════════════════════════════════════════════════════════════════════════
   Q-SIMUTRON — Market Intelligence & Brain Authenticated API Routes
   Mounted at /api/market-intelligence behind `requireAuth`.
   ═══════════════════════════════════════════════════════════════════════════ */

import { Router, type Request, type Response } from 'express';
import {
    CompetitorForecastingService,
    MarketIngestionWorker,
    MarketNewsIngestionService,
    SupabaseMarketIntelligenceStore,
    collectAllWeakSignals,
    scoreEventAgainstBusinessDna,
    simulateMarketEvent,
    type ExtendedBusinessDNAProfile,
    type MarketIntelligenceStore,
    type MarketTenantContext,
} from '../services/marketIntelligence/index.js';
import { loadActiveBusinessDNA } from '../services/userContext.js';
import { sanitizeErrorMessage } from '../services/credentialVault.js';
import type { runSimulation } from '../engines/simulationEngine.js';
import type { scoreDecision } from '../engines/decisionScoring.js';

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function assertValidUuid(id: string, label = 'id'): string {
    if (!UUID_REGEX.test(id)) {
        throw Object.assign(new Error(`Invalid ${label}: must be a valid UUID.`), { status: 400 });
    }
    return id;
}

function extractTenant(req: Request): MarketTenantContext {
    if (!req.organizationId || !req.userId) {
        throw Object.assign(new Error('Authenticated organizationId and userId are required.'), {
            status: 401,
        });
    }
    return {
        organizationId: req.organizationId,
        userId: req.userId,
        role: req.userRole ?? 'user',
    };
}

function handleError(res: Response, err: unknown): void {
    const status = (err as { status?: number })?.status;
    const message = sanitizeErrorMessage(err) || 'Market intelligence error';
    if (status === 401 || status === 403 || status === 400 || status === 404) {
        res.status(status).json({ error: message });
        return;
    }
    if (/cross-tenant/i.test(message)) {
        res.status(403).json({ error: message });
        return;
    }
    if (/not found/i.test(message)) {
        res.status(404).json({ error: message });
        return;
    }
    if (/required|invalid/i.test(message)) {
        res.status(400).json({ error: message });
        return;
    }
    res.status(500).json({ error: message });
}

export interface MarketIntelligenceRouterDeps {
    store?: MarketIntelligenceStore;
    ingestionService?: MarketNewsIngestionService;
    forecastingService?: CompetitorForecastingService;
    loadDnaFn?: (userId: string) => Promise<ExtendedBusinessDNAProfile | null>;
    runSimulationFn?: typeof runSimulation;
    scoreDecisionFn?: typeof scoreDecision;
    collectWeakSignalsFn?: typeof collectAllWeakSignals;
}

export function createMarketIntelligenceRouter(
    deps: MarketIntelligenceRouterDeps = {}
): Router {
    const router = Router();
    const store = deps.store ?? new SupabaseMarketIntelligenceStore();
    const ingestion = deps.ingestionService ?? new MarketNewsIngestionService({ store });
    const forecasting = deps.forecastingService ?? new CompetitorForecastingService(store);
    const worker = new MarketIngestionWorker({ store, ingestionService: ingestion });
    const loadDna =
        deps.loadDnaFn ??
        (async (userId: string) => {
            const dna = await loadActiveBusinessDNA(userId);
            if (!dna) return null;
            return {
                companyName: dna.companyName,
                companyDescription: dna.companyDescription,
                industry: dna.industry,
                goals: dna.goals,
            };
        });
    const collectWeakSignals = deps.collectWeakSignalsFn ?? collectAllWeakSignals;

    // GET /api/market-intelligence/status
    router.get('/status', async (req: Request, res: Response) => {
        try {
            extractTenant(req);
            const status = await ingestion.getHealthAndStatus();
            res.json(status);
        } catch (err) {
            handleError(res, err);
        }
    });

    // POST /api/market-intelligence/worker/tick — restricted to platform admins
    router.post('/worker/tick', async (req: Request, res: Response) => {
        try {
            const tenant = extractTenant(req);
            if (tenant.role !== 'admin' && tenant.role !== 'superadmin') {
                throw Object.assign(
                    new Error('Access restricted to verified administrators for global worker execution.'),
                    { status: 403 }
                );
            }
            const result = await worker.runTick({ force: req.body?.force === true });
            res.json({ tick: result });
        } catch (err) {
            handleError(res, err);
        }
    });

    // GET /api/market-intelligence/news
    router.get('/news', async (req: Request, res: Response) => {
        try {
            extractTenant(req);
            const limit = Math.min(200, Math.max(1, Number(req.query.limit ?? 50) || 50));
            const articles = await store.listRecentNews(limit);
            res.json({ articles, count: articles.length });
        } catch (err) {
            handleError(res, err);
        }
    });

    // POST /api/market-intelligence/ingest
    router.post('/ingest', async (req: Request, res: Response) => {
        try {
            const tenant = extractTenant(req);
            const query = String(req.body?.query ?? '').trim();
            if (!query) {
                return res.status(400).json({ error: 'query is required for news ingestion.' });
            }
            const pageSize =
                typeof req.body?.pageSize === 'number' ? Math.min(50, Math.max(1, req.body.pageSize)) : 20;
            const results = await ingestion.ingestAllConfigured(query, {
                organizationId: tenant.organizationId,
                pageSize,
            });
            res.json({ results });
        } catch (err) {
            handleError(res, err);
        }
    });

    // GET /api/market-intelligence/events
    router.get('/events', async (req: Request, res: Response) => {
        try {
            const tenant = extractTenant(req);
            const limit = Math.min(100, Math.max(1, Number(req.query.limit ?? 50) || 50));
            const events = await store.listEvents(tenant.organizationId, limit);

            if (req.query.includeDnaRelevance === 'true') {
                const dna = await loadDna(tenant.userId);
                if (dna) {
                    const enriched = events.map((ev) => ({
                        ...ev,
                        dnaRelevance: scoreEventAgainstBusinessDna(ev, dna),
                    }));
                    return res.json({ events: enriched, count: enriched.length });
                }
            }

            res.json({ events, count: events.length });
        } catch (err) {
            handleError(res, err);
        }
    });

    // GET /api/market-intelligence/simulations — tenant-scoped event simulation history
    router.get('/simulations', async (req: Request, res: Response) => {
        try {
            const tenant = extractTenant(req);
            const rawEventId =
                typeof req.query.eventId === 'string' && req.query.eventId.trim()
                    ? assertValidUuid(req.query.eventId.trim(), 'eventId')
                    : undefined;
            const simulations = await store.listEventSimulations(tenant.organizationId, rawEventId);
            res.json({ simulations, count: simulations.length });
        } catch (err) {
            handleError(res, err);
        }
    });

    // POST /api/market-intelligence/events/:eventId/simulate
    router.post('/events/:eventId/simulate', async (req: Request, res: Response) => {
        try {
            const tenant = extractTenant(req);
            const eventId = assertValidUuid(String(req.params.eventId), 'eventId');
            const dnaFromDb = await loadDna(tenant.userId);
            const bodyDna = req.body?.businessDna as Partial<ExtendedBusinessDNAProfile> | undefined;
            const dna: ExtendedBusinessDNAProfile | null =
                typeof bodyDna?.companyName === 'string' &&
                bodyDna.companyName.trim() &&
                typeof bodyDna?.industry === 'string' &&
                bodyDna.industry.trim()
                    ? {
                          companyName: bodyDna.companyName.trim(),
                          industry: bodyDna.industry.trim(),
                          companyDescription:
                              typeof bodyDna.companyDescription === 'string'
                                  ? bodyDna.companyDescription
                                  : undefined,
                          goals: Array.isArray(bodyDna.goals)
                              ? bodyDna.goals.map(String).slice(0, 20)
                              : undefined,
                      }
                    : dnaFromDb;

            if (!dna) {
                return res.status(400).json({
                    error: 'Active Business DNA profile (or businessDna in request body) is required.',
                });
            }

            const simulation = await simulateMarketEvent(eventId, tenant, dna, {
                store,
                runSimulationFn: deps.runSimulationFn,
                scoreDecisionFn: deps.scoreDecisionFn,
            });
            res.status(201).json({ simulation });
        } catch (err) {
            handleError(res, err);
        }
    });

    // GET /api/market-intelligence/weak-signals
    router.get('/weak-signals', async (req: Request, res: Response) => {
        try {
            const tenant = extractTenant(req);
            const typeParam = req.query.type;
            const signalType =
                typeParam === 'patent' || typeParam === 'research' || typeParam === 'hiring'
                    ? typeParam
                    : undefined;
            const signals = await store.listWeakSignals(tenant.organizationId, signalType);
            res.json({ signals, count: signals.length });
        } catch (err) {
            handleError(res, err);
        }
    });

    // POST /api/market-intelligence/weak-signals/collect
    router.post('/weak-signals/collect', async (req: Request, res: Response) => {
        try {
            const tenant = extractTenant(req);
            const entity = String(req.body?.entity ?? '').trim();
            if (!entity) {
                return res.status(400).json({ error: 'entity is required to collect weak signals.' });
            }
            const result = await collectWeakSignals({
                store,
                organizationId: tenant.organizationId,
                entity,
                greenhouseBoardToken:
                    typeof req.body?.greenhouseBoardToken === 'string'
                        ? req.body.greenhouseBoardToken
                        : undefined,
            });
            res.json(result);
        } catch (err) {
            handleError(res, err);
        }
    });

    // GET /api/market-intelligence/forecasts
    router.get('/forecasts', async (req: Request, res: Response) => {
        try {
            const tenant = extractTenant(req);
            const competitor =
                typeof req.query.competitor === 'string' ? req.query.competitor : undefined;
            const forecasts = await store.listForecasts(tenant.organizationId, competitor);
            const calibration = await forecasting.getCalibrationSummary(tenant.organizationId);
            res.json({ forecasts, count: forecasts.length, calibration });
        } catch (err) {
            handleError(res, err);
        }
    });

    // POST /api/market-intelligence/forecasts
    router.post('/forecasts', async (req: Request, res: Response) => {
        try {
            const tenant = extractTenant(req);
            const forecast = await forecasting.createForecast(req.body ?? {}, tenant);
            res.status(201).json({ forecast });
        } catch (err) {
            handleError(res, err);
        }
    });

    // POST /api/market-intelligence/forecasts/:id/outcome
    router.post('/forecasts/:id/outcome', async (req: Request, res: Response) => {
        try {
            const tenant = extractTenant(req);
            const forecastId = assertValidUuid(String(req.params.id), 'forecastId');
            if (typeof req.body?.actualOutcome !== 'boolean') {
                return res.status(400).json({ error: 'actualOutcome (boolean) is required.' });
            }
            const forecast = await forecasting.recordOutcome(forecastId, tenant, {
                actualOutcome: req.body.actualOutcome,
                outcomeNotes:
                    typeof req.body?.outcomeNotes === 'string' ? req.body.outcomeNotes : undefined,
            });
            res.json({ forecast });
        } catch (err) {
            handleError(res, err);
        }
    });

    return router;
}

export const marketIntelligenceRouter = createMarketIntelligenceRouter();
