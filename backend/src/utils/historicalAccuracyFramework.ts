/* ═══════════════════════════════════════════════════════════════════════════
   Q-SIMUTRON — Point-in-Time Historical AI Accuracy Verification Framework
   - Enforces strict point-in-time cutoff (featureTimestamp <= forecastTimestamp < observationTimestamp)
     to prevent look-ahead bias and data leakage.
   - Preserves historical data quality classifications:
     official_reported | normalized_reported | derived_calculated | estimated | unavailable
   - Evaluates MAE, RMSE, MAPE (via backtesting.ts), Directional Accuracy, and Interval Coverage.
   - Never fabricates predictions, historical outcomes, or comparative percentages.
   ═══════════════════════════════════════════════════════════════════════════ */

import { roundTo } from './math.js';
import {
    evaluateBacktestSuite,
    type BacktestObservationInput,
    type BacktestErrorMetrics,
} from './backtesting.js';

export type HistoricalDataQuality =
    | 'official_reported'
    | 'normalized_reported'
    | 'derived_calculated'
    | 'estimated'
    | 'unavailable';

export interface PointInTimeRecord extends BacktestObservationInput {
    entityType: 'real_public' | 'synthetic';
    dataQuality: HistoricalDataQuality;
    featureTimestamp: string;
    previousActualValue?: number;
    lowerBound?: number;
    upperBound?: number;
}

export interface PointInTimeValidationResult {
    validRecords: PointInTimeRecord[];
    rejectedRecords: Array<{
        observationId: string;
        reason: 'LOOKAHEAD_BIAS_DETECTED' | 'SYNTHETIC_NO_GROUND_TRUTH' | 'INVALID_TIMESTAMPS' | 'UNAVAILABLE_DATA';
        detail: string;
    }>;
}

export interface ExtendedAccuracyReport {
    sampleSize: number;
    errorMetrics: BacktestErrorMetrics;
    directionalAccuracyPct: number | null;
    directionalSampleSize: number;
    intervalCoveragePct: number | null;
    intervalSampleSize: number;
    qualityBreakdown: Record<HistoricalDataQuality, number>;
    rejectedCount: number;
    rejectedReasons: PointInTimeValidationResult['rejectedRecords'];
    status: 'VERIFIED' | 'INSUFFICIENT_GROUND_TRUTH';
}

export interface OldVsNewAccuracyComparison {
    status: 'COMPARED' | 'NOT_VERIFIED';
    reason: string;
    original: ExtendedAccuracyReport;
    newPlatform: ExtendedAccuracyReport;
    maeImprovement: number | null;
    rmseImprovement: number | null;
    directionalAccuracyDeltaPp: number | null;
}

/**
 * Enforce strict point-in-time temporal ordering and exclude synthetic entities.
 * Requirement: featureTimestamp <= forecastTimestamp < observationTimestamp
 */
export function validatePointInTimeRecords(records: PointInTimeRecord[]): PointInTimeValidationResult {
    const validRecords: PointInTimeRecord[] = [];
    const rejectedRecords: PointInTimeValidationResult['rejectedRecords'] = [];

    for (let i = 0; i < records.length; i++) {
        const rec = records[i];
        const obsId = String(rec.observationId || `rec_${i + 1}`);

        if (rec.entityType === 'synthetic') {
            rejectedRecords.push({
                observationId: obsId,
                reason: 'SYNTHETIC_NO_GROUND_TRUTH',
                detail: 'Synthetic benchmark entity has no independently verifiable historical ground truth.',
            });
            continue;
        }

        if (rec.dataQuality === 'unavailable') {
            rejectedRecords.push({
                observationId: obsId,
                reason: 'UNAVAILABLE_DATA',
                detail: 'Record marked unavailable; excluded from verified accuracy metrics.',
            });
            continue;
        }

        const featTs = Date.parse(String(rec.featureTimestamp || ''));
        const fcstTs = Date.parse(String(rec.forecastTimestamp || ''));
        const obsTs = Date.parse(String(rec.observationTimestamp || ''));

        if (Number.isNaN(featTs) || Number.isNaN(fcstTs) || Number.isNaN(obsTs)) {
            rejectedRecords.push({
                observationId: obsId,
                reason: 'INVALID_TIMESTAMPS',
                detail: 'Missing or unparseable featureTimestamp, forecastTimestamp, or observationTimestamp.',
            });
            continue;
        }

        if (featTs > fcstTs || fcstTs >= obsTs) {
            rejectedRecords.push({
                observationId: obsId,
                reason: 'LOOKAHEAD_BIAS_DETECTED',
                detail: `Temporal leakage detected: feature(${rec.featureTimestamp}) <= forecast(${rec.forecastTimestamp}) < observation(${rec.observationTimestamp}) violated.`,
            });
            continue;
        }

        validRecords.push(rec);
    }

    return { validRecords, rejectedRecords };
}

export function evaluatePointInTimeAccuracy(
    records: PointInTimeRecord[],
    minSamples = 3,
): ExtendedAccuracyReport {
    const { validRecords, rejectedRecords } = validatePointInTimeRecords(records);

    const qualityBreakdown: Record<HistoricalDataQuality, number> = {
        official_reported: 0,
        normalized_reported: 0,
        derived_calculated: 0,
        estimated: 0,
        unavailable: 0,
    };
    for (const r of records) {
        qualityBreakdown[r.dataQuality] = (qualityBreakdown[r.dataQuality] || 0) + 1;
    }

    const backtest = evaluateBacktestSuite(validRecords, { minCalibrationSamples: minSamples });

    let dirTotal = 0;
    let dirCorrect = 0;
    let covTotal = 0;
    let covHits = 0;

    for (const rec of validRecords) {
        const f = Number(rec.forecastValue);
        const a = Number(rec.actualValue);
        if (!Number.isFinite(f) || !Number.isFinite(a)) continue;

        if (typeof rec.previousActualValue === 'number' && Number.isFinite(rec.previousActualValue)) {
            dirTotal += 1;
            const predDir = Math.sign(f - rec.previousActualValue);
            const actDir = Math.sign(a - rec.previousActualValue);
            if (predDir === actDir) dirCorrect += 1;
        }

        if (
            typeof rec.lowerBound === 'number' && Number.isFinite(rec.lowerBound) &&
            typeof rec.upperBound === 'number' && Number.isFinite(rec.upperBound)
        ) {
            covTotal += 1;
            if (a >= rec.lowerBound && a <= rec.upperBound) covHits += 1;
        }
    }

    const sampleSize = backtest.metrics.sampleSize;
    const status = sampleSize >= minSamples ? 'VERIFIED' : 'INSUFFICIENT_GROUND_TRUTH';

    return {
        sampleSize,
        errorMetrics: backtest.metrics,
        directionalAccuracyPct: dirTotal > 0 ? roundTo((dirCorrect / dirTotal) * 100, 2) : null,
        directionalSampleSize: dirTotal,
        intervalCoveragePct: covTotal > 0 ? roundTo((covHits / covTotal) * 100, 2) : null,
        intervalSampleSize: covTotal,
        qualityBreakdown,
        rejectedCount: rejectedRecords.length,
        rejectedReasons: rejectedRecords,
        status,
    };
}

export function compareHistoricalAccuracy(
    originalRecords: PointInTimeRecord[],
    newRecords: PointInTimeRecord[],
    minSamples = 3,
): OldVsNewAccuracyComparison {
    const original = evaluatePointInTimeAccuracy(originalRecords, minSamples);
    const newPlatform = evaluatePointInTimeAccuracy(newRecords, minSamples);

    if (original.status !== 'VERIFIED' || newPlatform.status !== 'VERIFIED') {
        const missing: string[] = [];
        if (original.status !== 'VERIFIED') missing.push(`Original AVIXR (${original.sampleSize}/${minSamples} verified pairs)`);
        if (newPlatform.status !== 'VERIFIED') missing.push(`New Q-Simutron (${newPlatform.sampleSize}/${minSamples} verified pairs)`);
        return {
            status: 'NOT_VERIFIED',
            reason: `Valid old-vs-new comparison cannot be established: insufficient verified point-in-time records for ${missing.join(' and ')}.`,
            original,
            newPlatform,
            maeImprovement: null,
            rmseImprovement: null,
            directionalAccuracyDeltaPp: null,
        };
    }

    const maeImprovement =
        original.errorMetrics.mae !== null && newPlatform.errorMetrics.mae !== null
            ? roundTo(original.errorMetrics.mae - newPlatform.errorMetrics.mae, 4)
            : null;
    const rmseImprovement =
        original.errorMetrics.rmse !== null && newPlatform.errorMetrics.rmse !== null
            ? roundTo(original.errorMetrics.rmse - newPlatform.errorMetrics.rmse, 4)
            : null;
    const directionalAccuracyDeltaPp =
        original.directionalAccuracyPct !== null && newPlatform.directionalAccuracyPct !== null
            ? roundTo(newPlatform.directionalAccuracyPct - original.directionalAccuracyPct, 2)
            : null;

    return {
        status: 'COMPARED',
        reason: 'Both platforms evaluated against shared point-in-time ground-truth records.',
        original,
        newPlatform,
        maeImprovement,
        rmseImprovement,
        directionalAccuracyDeltaPp,
    };
}
