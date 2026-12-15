/* ═══════════════════════════════════════════════════════════════════════════
   Q-SIMUTRON — Immutable Prediction Snapshot Capture & Forward Accuracy
   - Captures immutable point-in-time prediction snapshots per organization.
   - Enforces featureTimestamp <= forecastTimestamp < expectedObservationDate.
   - Matches actual outcomes from HistoricalBenchmarkPipeline (SEC EDGAR).
   - Preserves original reported outcomes and records SEC filing revisions separately.
   - Enforces strict organization isolation (multi-tenant safe).
   ═══════════════════════════════════════════════════════════════════════════ */

import {
    evaluatePointInTimeAccuracy,
    type ExtendedAccuracyReport,
    type PointInTimeRecord,
} from '../utils/historicalAccuracyFramework.js';
import type { HistoricalSnapshotRecord } from './historicalBenchmarkPipeline.js';

export interface CapturePredictionInput {
    predictionId: string;
    organizationId: string;
    userId: string;
    entityId: string;
    entityName: string;
    entityType: 'real_public' | 'synthetic';
    metricKey: string;
    unit: string;
    predictedValue: number;
    previousActualValue?: number;
    lowerBound?: number;
    upperBound?: number;
    confidenceScore?: number;
    modelName: string;
    modelVersion: string;
    featureTimestamp: string;
    forecastTimestamp: string;
    expectedObservationDate: string; // YYYY-MM-DD
    inputSnapshotRef: string;
    sourceRefs: string[];
}

export interface OutcomeRecord {
    value: number;
    filedDate: string;
    accessionNumber: string;
    form: string;
    sourceUrl: string;
    recordedAt: string;
}

export interface CapturedPrediction {
    readonly snapshot: Readonly<CapturePredictionInput>;
    initialOutcome: OutcomeRecord | null;
    revisions: OutcomeRecord[];
}

export class PredictionCaptureService {
    private readonly records = new Map<string, CapturedPrediction>();

    capturePrediction(input: CapturePredictionInput): CapturedPrediction {
        if (this.records.has(input.predictionId)) {
            throw new Error(`IMMUTABLE_PREDICTION_RECORD: Prediction ${input.predictionId} already exists and cannot be overwritten.`);
        }

        const featTs = Date.parse(input.featureTimestamp);
        const fcstTs = Date.parse(input.forecastTimestamp);
        const obsTs = Date.parse(`${input.expectedObservationDate}T00:00:00Z`);

        if (Number.isNaN(featTs) || Number.isNaN(fcstTs) || Number.isNaN(obsTs)) {
            throw new Error('INVALID_TIMESTAMPS: featureTimestamp, forecastTimestamp, and expectedObservationDate must be valid ISO dates.');
        }
        if (featTs > fcstTs || fcstTs >= obsTs) {
            throw new Error('LOOKAHEAD_BIAS_DETECTED: Must satisfy featureTimestamp <= forecastTimestamp < expectedObservationDate.');
        }

        const frozen: CapturedPrediction = {
            snapshot: Object.freeze({ ...input, sourceRefs: [...input.sourceRefs] }),
            initialOutcome: null,
            revisions: [],
        };
        this.records.set(input.predictionId, frozen);
        return frozen;
    }

    getPredictionForOrg(predictionId: string, organizationId: string): CapturedPrediction | null {
        const rec = this.records.get(predictionId);
        if (!rec || rec.snapshot.organizationId !== organizationId) return null;
        return rec;
    }

    listPredictionsForOrg(organizationId: string): CapturedPrediction[] {
        return Array.from(this.records.values()).filter((r) => r.snapshot.organizationId === organizationId);
    }

    matchOutcomesFromSnapshots(organizationId: string, snapshots: HistoricalSnapshotRecord[]): {
        matched: number;
        revised: number;
    } {
        let matched = 0;
        let revised = 0;

        for (const rec of this.listPredictionsForOrg(organizationId)) {
            const matching = snapshots.filter(
                (s) =>
                    (s.cik === rec.snapshot.entityId.replace(/\D/g, '').padStart(10, '0') || s.entityName === rec.snapshot.entityName) &&
                    s.metricKey === rec.snapshot.metricKey &&
                    s.periodEnd === rec.snapshot.expectedObservationDate,
            );
            for (const snap of matching) {
                const outcome: OutcomeRecord = {
                    value: snap.value,
                    filedDate: snap.filedDate,
                    accessionNumber: snap.accessionNumber,
                    form: snap.form,
                    sourceUrl: snap.sourceUrl,
                    recordedAt: new Date().toISOString(),
                };
                if (!rec.initialOutcome) {
                    rec.initialOutcome = outcome;
                    matched += 1;
                } else if (
                    rec.initialOutcome.accessionNumber !== outcome.accessionNumber &&
                    !rec.revisions.some((rev) => rev.accessionNumber === outcome.accessionNumber)
                ) {
                    rec.revisions.push(outcome);
                    revised += 1;
                }
            }
        }
        return { matched, revised };
    }

    evaluateOrganizationAccuracy(organizationId: string, minSamples = 3): {
        capturedCount: number;
        awaitingOutcomeCount: number;
        evaluatedCount: number;
        overall: ExtendedAccuracyReport;
        byModelVersion: Record<string, ExtendedAccuracyReport>;
    } {
        const orgPreds = this.listPredictionsForOrg(organizationId);
        const awaitingOutcomeCount = orgPreds.filter((r) => !r.initialOutcome).length;

        const toPit = (items: CapturedPrediction[]): PointInTimeRecord[] =>
            items
                .filter((r) => r.initialOutcome !== null)
                .map((r) => {
                    const out = r.initialOutcome!;
                    return {
                        observationId: r.snapshot.predictionId,
                        forecastId: r.snapshot.predictionId,
                        metricKey: r.snapshot.metricKey,
                        forecastValue: r.snapshot.predictedValue,
                        actualValue: out.value,
                        previousActualValue: r.snapshot.previousActualValue,
                        lowerBound: r.snapshot.lowerBound,
                        upperBound: r.snapshot.upperBound,
                        unit: r.snapshot.unit,
                        scope: r.snapshot.entityName,
                        timePeriod: r.snapshot.expectedObservationDate,
                        featureTimestamp: r.snapshot.featureTimestamp,
                        forecastTimestamp: r.snapshot.forecastTimestamp,
                        observationTimestamp: `${out.filedDate}T00:00:00Z`,
                        entityType: r.snapshot.entityType,
                        dataQuality: 'official_reported',
                        provenance: {
                            sourceUrl: out.sourceUrl,
                            providerName: 'SEC EDGAR',
                            retrievalStatus: 'retrieved',
                            verificationOrigin: 'primary_source',
                        },
                    };
                });

        const overall = evaluatePointInTimeAccuracy(toPit(orgPreds), minSamples);
        const byModelVersion: Record<string, ExtendedAccuracyReport> = {};
        const versions = new Set(orgPreds.map((p) => `${p.snapshot.modelName}@${p.snapshot.modelVersion}`));
        for (const v of versions) {
            const subset = orgPreds.filter((p) => `${p.snapshot.modelName}@${p.snapshot.modelVersion}` === v);
            byModelVersion[v] = evaluatePointInTimeAccuracy(toPit(subset), minSamples);
        }

        return {
            capturedCount: orgPreds.length,
            awaitingOutcomeCount,
            evaluatedCount: overall.sampleSize,
            overall,
            byModelVersion,
        };
    }
}
