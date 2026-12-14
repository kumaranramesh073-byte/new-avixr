import { Router, type Request, type Response } from 'express';
import {
  analyzeCompetitorWebsite,
  collectWeakSignalsForCompetitor,
  deleteCompetitor,
  discoverPublicCompetitors,
  generateCompetitorComparison,
  generateProbabilisticForecastsFromSignals,
  getCompetitorById,
  listCompetitiveSimulations,
  listCompetitors,
  runCompetitiveScenarioSimulation,
  upsertCompetitor,
  type CompetitiveScenarioType,
  type CompetitorClassification,
  type CompetitorRecord,
  type DiscoveryOrigin,
} from '../services/competitorIntelligence.js';
import {
  getMonitorStatus,
  runMonitoringSweepForOrg,
} from '../services/competitorMonitor.js';
import {
  defaultEntitlementService,
  FreeLimitReachedError,
} from '../services/simulationEntitlementService.js';

export interface CompetitorsRouterDeps {
  getCompetitorById?: typeof getCompetitorById;
  runCompetitiveScenarioSimulation?: typeof runCompetitiveScenarioSimulation;
  entitlementService?: Pick<typeof defaultEntitlementService, 'assertAndReserveFreeSlot'>;
}

const ALLOWED_SCENARIOS = new Set<CompetitiveScenarioType>([
  'price_cut_10',
  'price_cut_20',
  'price_cut_30',
  'new_product_launch',
  'new_market_entry',
  'new_features',
  'marketing_surge',
  'workforce_expansion',
  'new_business_model',
]);

// Lightweight per-user sliding-window rate limiter for external network / AI actions
const actionBuckets = new Map<string, number[]>();
function checkRateLimit(userId: string, limit = 20, windowMs = 60_000): boolean {
  const now = Date.now();
  const prev = actionBuckets.get(userId) || [];
  const recent = prev.filter((ts) => now - ts < windowMs);
  if (recent.length >= limit) {
    actionBuckets.set(userId, recent);
    return false;
  }
  recent.push(now);
  actionBuckets.set(userId, recent);
  return true;
}

function getAuthContext(req: Request, res: Response): { userId: string; organizationId: string } | null {
  if (!req.userId || !req.organizationId) {
    res.status(401).json({ error: 'Authentication and organization context required.' });
    return null;
  }
  return { userId: req.userId, organizationId: req.organizationId };
}

function isValidationOrSsrfError(message: string): boolean {
  const lower = message.toLowerCase();
  return (
    lower.includes('invalid') ||
    lower.includes('blocked') ||
    lower.includes('private') ||
    lower.includes('localhost') ||
    lower.includes('ssrf') ||
    lower.includes('protocol') ||
    lower.includes('required')
  );
}

export function createCompetitorsRouter(deps: CompetitorsRouterDeps = {}): Router {
  const competitorsRouter = Router();
  const findCompetitorById = deps.getCompetitorById ?? getCompetitorById;
  const executeScenarioSimulation = deps.runCompetitiveScenarioSimulation ?? runCompetitiveScenarioSimulation;
  const entitlementService = deps.entitlementService ?? defaultEntitlementService;

// GET /api/competitors — List all competitors for organization + monitor status
competitorsRouter.get('/', async (req: Request, res: Response) => {
  const auth = getAuthContext(req, res);
  if (!auth) return;

  try {
    const competitors = await listCompetitors(auth.organizationId);
    res.json({
      competitors,
      count: competitors.length,
      monitorStatus: getMonitorStatus(),
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Failed to list competitors';
    res.status(500).json({ error: message });
  }
});

// GET /api/competitors/simulations — List competitive scenario simulations for org
competitorsRouter.get('/simulations', async (req: Request, res: Response) => {
  const auth = getAuthContext(req, res);
  if (!auth) return;

  try {
    const simulations = await listCompetitiveSimulations(auth.organizationId);
    res.json({ simulations, count: simulations.length });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Failed to list competitive simulations';
    res.status(500).json({ error: message });
  }
});

// POST /api/competitors/discover — Discover direct/indirect/substitute competitors via public search
competitorsRouter.post('/discover', async (req: Request, res: Response) => {
  const auth = getAuthContext(req, res);
  if (!auth) return;
  if (!checkRateLimit(auth.userId, 15, 60_000)) {
    res.status(429).json({ error: 'Rate limit exceeded. Please wait before running another discovery.' });
    return;
  }

  try {
    const customQuery = typeof req.body?.query === 'string' ? req.body.query.trim() : undefined;
    const timeoutMs = 12_000;
    const result = await Promise.race([
      discoverPublicCompetitors(auth.organizationId, auth.userId, customQuery),
      new Promise<never>((_, reject) =>
        setTimeout(() => reject(new Error('Competitor discovery timed out after 12s. Please try again or add competitors manually.')), timeoutMs)
      ),
    ]);
    res.json(result);
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Competitor discovery failed';
    const status = message.includes('timed out') ? 504 : 500;
    res.status(status).json({ error: message });
  }
});

// POST /api/competitors/monitor/run — Trigger a manual monitoring sweep for the organization
competitorsRouter.post('/monitor/run', async (req: Request, res: Response) => {
  const auth = getAuthContext(req, res);
  if (!auth) return;
  if (!checkRateLimit(auth.userId, 6, 60_000)) {
    res.status(429).json({ error: 'Rate limit exceeded for monitoring sweeps.' });
    return;
  }

  try {
    const sweep = await runMonitoringSweepForOrg(auth.organizationId);
    res.json({
      ...sweep,
      monitorStatus: getMonitorStatus(),
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Monitoring sweep failed';
    res.status(500).json({ error: message });
  }
});

// POST /api/competitors — Create or update competitor (deduplicated per org)
competitorsRouter.post('/', async (req: Request, res: Response) => {
  const auth = getAuthContext(req, res);
  if (!auth) return;

  const competitorName = typeof req.body?.competitorName === 'string' ? req.body.competitorName.trim() : '';
  const websiteUrl = typeof req.body?.websiteUrl === 'string' ? req.body.websiteUrl.trim() : undefined;
  const industry = typeof req.body?.industry === 'string' ? req.body.industry.trim() : undefined;
  const competitorType: CompetitorClassification | undefined =
    req.body?.competitorType === 'direct' ||
    req.body?.competitorType === 'indirect' ||
    req.body?.competitorType === 'substitute'
      ? req.body.competitorType
      : undefined;
  const discoverySource: DiscoveryOrigin | undefined =
    req.body?.discoverySource === 'discovered' || req.body?.discoverySource === 'manual'
      ? req.body.discoverySource
      : 'manual';
  const analyzeNow = Boolean(req.body?.analyzeNow);

  if (!competitorName) {
    res.status(400).json({ error: 'competitorName is required.' });
    return;
  }

  if (analyzeNow && !checkRateLimit(auth.userId, 15, 60_000)) {
    res.status(429).json({ error: 'Rate limit exceeded for live website analysis.' });
    return;
  }

  try {
    if (analyzeNow && websiteUrl) {
      const precheck = await analyzeCompetitorWebsite(websiteUrl);
      if (precheck.scrapeStatus === 'blocked_ssrf' || precheck.scrapeStatus === 'invalid_url') {
        res.status(400).json({ error: precheck.warnings[0] || `Blocked or invalid URL (${precheck.scrapeStatus})` });
        return;
      }
    }
    const competitor = await upsertCompetitor(auth.organizationId, auth.userId, {
      competitorName,
      websiteUrl,
      industry,
      competitorType,
      discoverySource,
      analyzeNow,
    });
    res.status(201).json({ competitor });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Failed to save competitor';
    res.status(isValidationOrSsrfError(message) ? 400 : 500).json({ error: message });
  }
});

// PATCH /api/competitors/:id — Update competitor metadata or re-analyze
competitorsRouter.patch('/:id', async (req: Request, res: Response) => {
  const auth = getAuthContext(req, res);
  if (!auth) return;

  try {
    const existing = await getCompetitorById(auth.organizationId, req.params.id);
    if (!existing) {
      res.status(404).json({ error: 'Competitor not found.' });
      return;
    }

    const competitorName =
      typeof req.body?.competitorName === 'string' && req.body.competitorName.trim()
        ? req.body.competitorName.trim()
        : existing.competitorName;
    const websiteUrl =
      typeof req.body?.websiteUrl === 'string' ? req.body.websiteUrl.trim() : existing.websiteUrl || undefined;
    const industry =
      typeof req.body?.industry === 'string' ? req.body.industry.trim() : existing.industry || undefined;
    const competitorType: CompetitorClassification | undefined =
      req.body?.competitorType === 'direct' ||
      req.body?.competitorType === 'indirect' ||
      req.body?.competitorType === 'substitute'
        ? req.body.competitorType
        : existing.competitorType;
    const analyzeNow = Boolean(req.body?.analyzeNow);

    const competitor = await upsertCompetitor(auth.organizationId, auth.userId, {
      competitorName,
      websiteUrl,
      industry,
      competitorType,
      discoverySource: existing.discoverySource,
      analyzeNow,
    });

    res.json({ competitor });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Failed to update competitor';
    res.status(isValidationOrSsrfError(message) ? 400 : 500).json({ error: message });
  }
});

// DELETE /api/competitors/:id — Delete competitor
competitorsRouter.delete('/:id', async (req: Request, res: Response) => {
  const auth = getAuthContext(req, res);
  if (!auth) return;

  try {
    const deleted = await deleteCompetitor(auth.organizationId, req.params.id);
    if (!deleted) {
      res.status(404).json({ error: 'Competitor not found.' });
      return;
    }
    res.json({ deleted: true, id: req.params.id });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Failed to delete competitor';
    res.status(500).json({ error: message });
  }
});

// POST /api/competitors/:id/analyze — Run SSRF-safe website & pricing extraction
competitorsRouter.post('/:id/analyze', async (req: Request, res: Response) => {
  const auth = getAuthContext(req, res);
  if (!auth) return;
  if (!checkRateLimit(auth.userId, 15, 60_000)) {
    res.status(429).json({ error: 'Rate limit exceeded for website analysis.' });
    return;
  }

  try {
    const existing = await getCompetitorById(auth.organizationId, req.params.id);
    if (!existing) {
      res.status(404).json({ error: 'Competitor not found.' });
      return;
    }

    const targetUrl =
      typeof req.body?.websiteUrl === 'string' && req.body.websiteUrl.trim()
        ? req.body.websiteUrl.trim()
        : existing.websiteUrl;

    if (!targetUrl) {
      res.status(400).json({ error: 'A valid public websiteUrl is required to analyze this competitor.' });
      return;
    }

    // Validate & analyze first so SSRF/invalid URL errors return 400 cleanly
    const analysis = await analyzeCompetitorWebsite(targetUrl);
    if (analysis.scrapeStatus === 'blocked_ssrf' || analysis.scrapeStatus === 'invalid_url') {
      res.status(400).json({ error: analysis.warnings[0] || `Blocked or invalid URL (${analysis.scrapeStatus})` });
      return;
    }

    const updated = await upsertCompetitor(auth.organizationId, auth.userId, {
      competitorName: existing.competitorName,
      websiteUrl: targetUrl,
      industry: existing.industry || undefined,
      competitorType: existing.competitorType,
      discoverySource: existing.discoverySource,
      analyzeNow: true,
    });

    res.json({ competitor: updated });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Website analysis failed';
    res.status(isValidationOrSsrfError(message) ? 400 : 500).json({ error: message });
  }
});

// POST /api/competitors/:id/compare — Compare Business DNA against competitor
competitorsRouter.post('/:id/compare', async (req: Request, res: Response) => {
  const auth = getAuthContext(req, res);
  if (!auth) return;

  try {
    const comparison = await generateCompetitorComparison(
      auth.organizationId,
      auth.userId,
      req.params.id
    );
    res.json({ comparison });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Comparison failed';
    res.status(message.toLowerCase().includes('not found') ? 404 : 500).json({ error: message });
  }
});

// POST /api/competitors/:id/signals — Collect weak signals & probabilistic forecasts
competitorsRouter.post('/:id/signals', async (req: Request, res: Response) => {
  const auth = getAuthContext(req, res);
  if (!auth) return;
  if (!checkRateLimit(auth.userId, 15, 60_000)) {
    res.status(429).json({ error: 'Rate limit exceeded for signal collection.' });
    return;
  }

  try {
    const result = await collectWeakSignalsForCompetitor(auth.organizationId, req.params.id);
    const forecasts = generateProbabilisticForecastsFromSignals(
      result.competitor.competitorName,
      result.competitor.signals
    );
    res.json({
      ...result,
      forecasts,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Signal collection failed';
    res.status(message.toLowerCase().includes('not found') ? 404 : 500).json({ error: message });
  }
});

// POST /api/competitors/:id/simulate — Run competitive scenario simulation using existing engine
competitorsRouter.post('/:id/simulate', async (req: Request, res: Response) => {
  const auth = getAuthContext(req, res);
  if (!auth) return;
  if (!checkRateLimit(auth.userId, 10, 60_000)) {
    res.status(429).json({ error: 'Rate limit exceeded for simulations.' });
    return;
  }

  const scenarioType = req.body?.scenarioType as CompetitiveScenarioType;
  if (!scenarioType || !ALLOWED_SCENARIOS.has(scenarioType)) {
    res.status(400).json({
      error: `Invalid scenarioType. Must be one of: ${Array.from(ALLOWED_SCENARIOS).join(', ')}`,
    });
    return;
  }

  const customDetails =
    typeof req.body?.customDetails === 'string' ? req.body.customDetails.trim().slice(0, 500) : undefined;

  let competitor: CompetitorRecord | null;
  try {
    competitor = await findCompetitorById(auth.organizationId, req.params.id);
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Failed to load competitor';
    res.status(500).json({ error: message });
    return;
  }

  if (!competitor) {
    res.status(404).json({ error: 'Competitor not found.' });
    return;
  }

  let slot;
  try {
    slot = await entitlementService.assertAndReserveFreeSlot({
      organizationId: auth.organizationId,
      userId: auth.userId,
      requestKey: req.header('idempotency-key') || undefined,
      sourceEndpoint: 'POST /api/competitors/:id/simulate',
    });
  } catch (limitErr) {
    if (limitErr instanceof FreeLimitReachedError) {
      res.status(403).json({
        success: false,
        code: limitErr.code,
        message: limitErr.message,
      });
      return;
    }
    res.status(500).json({ error: 'Failed to verify simulation entitlement.' });
    return;
  }

  try {
    const simulation = await executeScenarioSimulation(
      auth.organizationId,
      auth.userId,
      req.params.id,
      scenarioType,
      customDetails,
      competitor
    );
    if (simulation.simulationId) {
      await slot.complete();
    } else {
      await slot.release();
    }
    res.json({ simulation });
  } catch (err) {
    await slot.release();
    const message = err instanceof Error ? err.message : 'Competitive simulation failed';
    res.status(message.toLowerCase().includes('not found') ? 404 : 500).json({ error: message });
  }
});

  return competitorsRouter;
}

export const competitorsRouter = createCompetitorsRouter();
