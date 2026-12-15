/* ═══════════════════════════════════════════════════════════════════════════
   Q-SIMUTRON — Prediction Accuracy & SEC EDGAR Forward Validation Routes
   Mounted at /api/accuracy (requireAuth applied in server.ts)
   ═══════════════════════════════════════════════════════════════════════════ */

import { Router, type Request, type Response } from 'express';
import { PredictionCaptureService } from '../services/predictionCaptureService.js';
import { HistoricalBenchmarkPipeline } from '../services/historicalBenchmarkPipeline.js';

export const accuracyRouter = Router();
const captureService = new PredictionCaptureService();
const benchmarkPipeline = new HistoricalBenchmarkPipeline();

accuracyRouter.post('/predictions', (req: Request, res: Response) => {
    const organizationId = req.organizationId!;
    const userId = req.userId!;
    const body = (req.body ?? {}) as Record<string, unknown>;

    try {
        const record = captureService.capturePrediction({
            predictionId: String(body.predictionId || `pred_${Date.now()}`),
            organizationId,
            userId,
            entityId: String(body.entityId || ''),
            entityName: String(body.entityName || ''),
            entityType: body.entityType === 'real_public' ? 'real_public' : 'synthetic',
            metricKey: String(body.metricKey || 'revenue_usd'),
            unit: String(body.unit || 'USD'),
            predictedValue: Number(body.predictedValue),
            previousActualValue: body.previousActualValue !== undefined ? Number(body.previousActualValue) : undefined,
            lowerBound: body.lowerBound !== undefined ? Number(body.lowerBound) : undefined,
            upperBound: body.upperBound !== undefined ? Number(body.upperBound) : undefined,
            confidenceScore: body.confidenceScore !== undefined ? Number(body.confidenceScore) : undefined,
            modelName: String(body.modelName || 'Q-Simutron-OCT'),
            modelVersion: String(body.modelVersion || '2.0.0'),
            featureTimestamp: String(body.featureTimestamp || ''),
            forecastTimestamp: String(body.forecastTimestamp || new Date().toISOString()),
            expectedObservationDate: String(body.expectedObservationDate || ''),
            inputSnapshotRef: String(body.inputSnapshotRef || 'manual'),
            sourceRefs: Array.isArray(body.sourceRefs) ? body.sourceRefs.map(String) : [],
        });
        return res.status(201).json({ prediction: record });
    } catch (err) {
        const msg = err instanceof Error ? err.message : 'Invalid prediction payload';
        const status = msg.includes('IMMUTABLE_PREDICTION_RECORD') ? 409 : 400;
        return res.status(status).json({ error: msg });
    }
});

accuracyRouter.get('/predictions', (req: Request, res: Response) => {
    const organizationId = req.organizationId!;
    const awaitingOnly = req.query.awaitingOnly === 'true';
    const page = Math.max(1, Number.parseInt(String(req.query.page ?? '1'), 10) || 1);
    const pageSize = Math.min(50, Math.max(1, Number.parseInt(String(req.query.pageSize ?? '20'), 10) || 20));

    let items = captureService.listPredictionsForOrg(organizationId);
    if (awaitingOnly) {
        items = items.filter((i) => !i.initialOutcome);
    }
    const start = (page - 1) * pageSize;
    return res.json({
        items: items.slice(start, start + pageSize),
        page,
        pageSize,
        total: items.length,
    });
});

accuracyRouter.post('/match-sec', async (req: Request, res: Response) => {
    const organizationId = req.organizationId!;
    const body = (req.body ?? {}) as Record<string, unknown>;
    const cik = String(body.cik || '').trim();
    const entityName = String(body.entityName || '').trim();
    const ticker = String(body.ticker || '').trim();

    if (!cik || !entityName) {
        return res.status(400).json({ error: 'cik and entityName are required' });
    }

    const ingest = await benchmarkPipeline.ingestSecEdgarCompanyFacts({ cik, entityName, ticker });
    if (ingest.status === 'failed') {
        return res.status(502).json({ error: ingest.error || 'SEC EDGAR fetch failed', ingest });
    }

    const snapshots = benchmarkPipeline.listSnapshots(cik);
    const matched = captureService.matchOutcomesFromSnapshots(organizationId, snapshots);
    return res.json({ ingest, matched });
});

accuracyRouter.get('/evaluation', (req: Request, res: Response) => {
    const organizationId = req.organizationId!;
    const minSamples = Math.max(1, Number.parseInt(String(req.query.minSamples ?? '3'), 10) || 3);
    const evaluation = captureService.evaluateOrganizationAccuracy(organizationId, minSamples);
    return res.json({ evaluation });
});
