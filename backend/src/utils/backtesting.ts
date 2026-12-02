/* ═══════════════════════════════════════════════════════════════════════════
   Q-SIMUTRON — Stage 7: Outcome Calibration & Backtesting Engineering
   Deterministic, provenance-aware evaluation of forecasts against genuine
   observed outcomes.
   - Never fabricates actual outcomes, timestamps, or historical records.
   - Rejects NaN, +/-Infinity, and unit/scope/time-period mismatches.
   - Computes MAE, MSE, RMSE, mean signed error, and valid-denominator MAPE.
   - Never treats error metrics as confidence scores or probabilities.
   - Never modifies simulation weights or forecast outputs.
   ═══════════════════════════════════════════════════════════════════════════ */

import { arithmeticMean, assertFinite, roundTo } from './math.js';
import {
    createProvenanceRecord,
    type EvidenceProvenanceRecord,
    type FreshnessStatus,
    type ProvenanceInput,
    type RetrievalStatus,
    type VerificationOrigin,
} from './provenance.js';

export const DEFAULT_MIN_CALIBRATION_SAMPLES = 3;
export const MAX_BACKTEST_OBSERVATIONS = 200;
export const MAX_BACKTEST_FIELD_LENGTH = 256;

export type ObservationOrigin = 'caller_supplied' | 'persisted_record';

export type PairEvaluationStatus =
    | 'EVALUATED'
    | 'MISSING_ACTUAL'
    | 'INVALID_INPUT'
    | 'METADATA_MISMATCH'
    | 'MISSING_EVIDENCE'
    | 'UNVERIFIABLE_EVIDENCE';

export type CalibrationStatus =
    | 'CALIBRATED'
    | 'INSUFFICIENT_SAMPLE_SIZE'
    | 'UNAVAILABLE';

export interface BacktestObservationInput {
    observationId?: unknown;
    forecastId: unknown;
    metricKey: unknown;
    forecastValue: unknown;
    actualValue?: unknown;
    unit: unknown;
    scope: unknown;
    timePeriod: unknown;
    actualUnit?: unknown;
    actualScope?: unknown;
    actualTimePeriod?: unknown;
    forecastTimestamp: unknown;
    observationTimestamp?: unknown;
    provenance?: EvidenceProvenanceRecord | ProvenanceInput | null;
}

export interface ProvenanceSummaryRef {
    evidenceId: string;
    sourceUrl: string | null;
    providerName: string;
    retrievalStatus: RetrievalStatus;
    verificationOrigin: VerificationOrigin;
    freshnessStatus: FreshnessStatus;
}

export interface BacktestPairEvaluation {
    observationId: string;
    forecastId: string;
    metricKey: string;
    forecastValue: number | null;
    actualValue: number | null;
    unit: string | null;
    scope: string | null;
    timePeriod: string | null;
    forecastTimestamp: string | null;
    observationTimestamp: string | null;
    provenanceRef: ProvenanceSummaryRef | null;
    outcomeVerified: false;
    status: PairEvaluationStatus;
    absoluteError: number | null;
    signedError: number | null;
    squaredError: number | null;
    percentageError: number | null;
    limitations: string[];
}

export interface BacktestErrorMetrics {
    sampleSize: number;
    mae: number | null;
    mse: number | null;
    rmse: number | null;
    meanSignedError: number | null;
    mape: number | null;
    zeroDenominatorCount: number;
    unit: string | null;
    isConfidenceScore: false;
    formulas: {
        mae: string;
        mse: string;
        rmse: string;
        meanSignedError: string;
        mape: string;
    };
}

export interface BacktestCalibrationReport {
    available: boolean;
    calibrationStatus: CalibrationStatus;
    observationOrigin: ObservationOrigin;
    minRequiredSamples: number;
    totalObservations: number;
    evaluatedCount: number;
    excludedCount: number;
    evaluatedAt: string;
    metricKey: string | null;
    unit: string | null;
    scope: string | null;
    metrics: BacktestErrorMetrics;
    evaluations: BacktestPairEvaluation[];
    limitations: string[];
}

export interface EvaluateBacktestOptions {
    minCalibrationSamples?: number;
    requireProvenance?: boolean;
    observationOrigin?: ObservationOrigin;
    evaluatedAt?: string;
    referenceNowMs?: number;
}

function cleanStr(raw: unknown): string | null {
    if (typeof raw !== 'string') return null;
    const trimmed = raw.trim();
    if (trimmed.length === 0 || trimmed.length > MAX_BACKTEST_FIELD_LENGTH) return null;
    return trimmed;
}

function parseIsoTimestamp(raw: unknown): string | null {
    if (typeof raw !== 'string' || !raw.trim()) return null;
    const ms = Date.parse(raw.trim());
    if (!Number.isFinite(ms)) return null;
    return new Date(ms).toISOString();
}

function isProvenanceRecord(
    value: EvidenceProvenanceRecord | ProvenanceInput
): value is EvidenceProvenanceRecord {
    return (
        typeof value === 'object' &&
        value !== null &&
        'evidenceId' in value &&
        typeof value.evidenceId === 'string' &&
        'freshness' in value &&
        typeof value.freshness === 'object' &&
        value.freshness !== null
    );
}

function normalizeProvenance(
    raw: EvidenceProvenanceRecord | ProvenanceInput | null | undefined,
    referenceNowMs?: number
): EvidenceProvenanceRecord | null {
    if (!raw || typeof raw !== 'object') return null;
    if (isProvenanceRecord(raw)) {
        return createProvenanceRecord(
            {
                evidenceId: raw.evidenceId,
                sourceUrl: raw.sourceUrl,
                providerName: raw.providerName,
                title: raw.title,
                retrievalTimestamp: raw.retrievalTimestamp,
                dataTimestamp: raw.dataTimestamp,
                evidenceType: raw.evidenceType,
                metricKey: raw.metricKey,
                unit: raw.unit,
                scope: raw.scope,
                timePeriod: raw.timePeriod,
                retrievalStatus: raw.retrievalStatus,
                verificationOrigin: raw.verificationOrigin,
                maxAgeMs: raw.freshness.maxAgeMs,
            },
            referenceNowMs
        );
    }
    return createProvenanceRecord(raw, referenceNowMs);
}

const EMPTY_FORMULAS: BacktestErrorMetrics['formulas'] = {
    mae: '(1 / n) * sum(|forecast_i - actual_i|)',
    mse: '(1 / n) * sum((forecast_i - actual_i)^2)',
    rmse: 'sqrt(MSE)',
    meanSignedError: '(1 / n) * sum(forecast_i - actual_i)',
    mape: '(100 / k) * sum(|forecast_i - actual_i| / |actual_i|) for actual_i != 0',
};

/**
 * Evaluates a single forecast vs. actual observation pair deterministically.
 */
export function evaluateForecastObservationPair(
    input: BacktestObservationInput,
    index = 0,
    options: {
        requireProvenance?: boolean;
        observationOrigin?: ObservationOrigin;
        referenceNowMs?: number;
    } = {}
): BacktestPairEvaluation {
    const requireProvenance = options.requireProvenance ?? true;
    const observationOrigin = options.observationOrigin ?? 'caller_supplied';
    const limitations: string[] = [];

    if (!input || typeof input !== 'object' || Array.isArray(input)) {
        return {
            observationId: `obs-${index + 1}`,
            forecastId: `forecast-${index + 1}`,
            metricKey: 'unknown_metric',
            forecastValue: null,
            actualValue: null,
            unit: null,
            scope: null,
            timePeriod: null,
            forecastTimestamp: null,
            observationTimestamp: null,
            provenanceRef: null,
            outcomeVerified: false,
            status: 'INVALID_INPUT',
            absoluteError: null,
            signedError: null,
            squaredError: null,
            percentageError: null,
            limitations: ['Observation entry must be a non-null object.'],
        };
    }

    const forecastId = cleanStr(input?.forecastId) ?? `forecast-${index + 1}`;
    const observationId = cleanStr(input?.observationId) ?? `obs-${index + 1}`;
    const metricKey = cleanStr(input?.metricKey) ?? 'unknown_metric';
    const unit = cleanStr(input?.unit);
    const scope = cleanStr(input?.scope);
    const timePeriod = cleanStr(input?.timePeriod);
    const forecastTimestamp = parseIsoTimestamp(input?.forecastTimestamp);
    const observationTimestamp = parseIsoTimestamp(input?.observationTimestamp);

    const provenanceRecord = normalizeProvenance(input?.provenance, options.referenceNowMs);
    let effectiveVerificationOrigin: VerificationOrigin | undefined =
        provenanceRecord?.verificationOrigin;
    if (
        observationOrigin === 'caller_supplied' &&
        effectiveVerificationOrigin === 'independently_verified'
    ) {
        effectiveVerificationOrigin = 'unverified';
        limitations.push(
            'Caller-supplied provenance cannot claim independently_verified; downgraded to unverified.'
        );
    }
    const provenanceRef: ProvenanceSummaryRef | null = provenanceRecord
        ? {
              evidenceId: provenanceRecord.evidenceId,
              sourceUrl: provenanceRecord.sourceUrl,
              providerName: provenanceRecord.providerName,
              retrievalStatus: provenanceRecord.retrievalStatus,
              verificationOrigin: effectiveVerificationOrigin!,
              freshnessStatus: provenanceRecord.freshness.status,
          }
        : null;

    if (!cleanStr(input?.forecastId) || !cleanStr(input?.metricKey) || !unit || !scope || !timePeriod) {
        limitations.push('Missing required forecastId, metricKey, unit, scope, or timePeriod.');
        return {
            observationId,
            forecastId,
            metricKey,
            forecastValue: null,
            actualValue: null,
            unit,
            scope,
            timePeriod,
            forecastTimestamp,
            observationTimestamp,
            provenanceRef,
            outcomeVerified: false,
            status: 'INVALID_INPUT',
            absoluteError: null,
            signedError: null,
            squaredError: null,
            percentageError: null,
            limitations,
        };
    }

    if (typeof input.forecastValue !== 'number' || !Number.isFinite(input.forecastValue)) {
        limitations.push('forecastValue must be a finite number.');
        return {
            observationId,
            forecastId,
            metricKey,
            forecastValue: null,
            actualValue: null,
            unit,
            scope,
            timePeriod,
            forecastTimestamp,
            observationTimestamp,
            provenanceRef,
            outcomeVerified: false,
            status: 'INVALID_INPUT',
            absoluteError: null,
            signedError: null,
            squaredError: null,
            percentageError: null,
            limitations,
        };
    }
    const forecastValue = assertFinite(input.forecastValue, 'forecastValue');

    if (input.actualValue === undefined || input.actualValue === null) {
        limitations.push('Actual observed outcome is missing; cannot evaluate forecast error.');
        return {
            observationId,
            forecastId,
            metricKey,
            forecastValue,
            actualValue: null,
            unit,
            scope,
            timePeriod,
            forecastTimestamp,
            observationTimestamp,
            provenanceRef,
            outcomeVerified: false,
            status: 'MISSING_ACTUAL',
            absoluteError: null,
            signedError: null,
            squaredError: null,
            percentageError: null,
            limitations,
        };
    }

    if (typeof input.actualValue !== 'number' || !Number.isFinite(input.actualValue)) {
        limitations.push('actualValue must be a finite number.');
        return {
            observationId,
            forecastId,
            metricKey,
            forecastValue,
            actualValue: null,
            unit,
            scope,
            timePeriod,
            forecastTimestamp,
            observationTimestamp,
            provenanceRef,
            outcomeVerified: false,
            status: 'INVALID_INPUT',
            absoluteError: null,
            signedError: null,
            squaredError: null,
            percentageError: null,
            limitations,
        };
    }
    const actualValue = assertFinite(input.actualValue, 'actualValue');

    // Check metadata alignment between forecast and actual observation / provenance
    const actualUnit = cleanStr(input.actualUnit);
    const actualScope = cleanStr(input.actualScope);
    const actualTimePeriod = cleanStr(input.actualTimePeriod);

    if (actualUnit && actualUnit !== unit) {
        limitations.push(`Unit mismatch between forecast ('${unit}') and actual ('${actualUnit}').`);
    }
    if (actualScope && actualScope !== scope) {
        limitations.push(`Scope mismatch between forecast ('${scope}') and actual ('${actualScope}').`);
    }
    if (actualTimePeriod && actualTimePeriod !== timePeriod) {
        limitations.push(
            `Time period mismatch between forecast ('${timePeriod}') and actual ('${actualTimePeriod}').`
        );
    }
    if (provenanceRecord) {
        if (provenanceRecord.unit && provenanceRecord.unit !== unit) {
            limitations.push(
                `Provenance unit ('${provenanceRecord.unit}') does not match forecast unit ('${unit}').`
            );
        }
        if (provenanceRecord.scope && provenanceRecord.scope !== scope) {
            limitations.push(
                `Provenance scope ('${provenanceRecord.scope}') does not match forecast scope ('${scope}').`
            );
        }
        if (provenanceRecord.timePeriod && provenanceRecord.timePeriod !== timePeriod) {
            limitations.push(
                `Provenance timePeriod ('${provenanceRecord.timePeriod}') does not match forecast timePeriod ('${timePeriod}').`
            );
        }
    }

    if (limitations.length > 0) {
        return {
            observationId,
            forecastId,
            metricKey,
            forecastValue,
            actualValue,
            unit,
            scope,
            timePeriod,
            forecastTimestamp,
            observationTimestamp,
            provenanceRef,
            outcomeVerified: false,
            status: 'METADATA_MISMATCH',
            absoluteError: null,
            signedError: null,
            squaredError: null,
            percentageError: null,
            limitations,
        };
    }

    if (requireProvenance && !provenanceRecord) {
        limitations.push('Missing provenance record for observed outcome.');
        return {
            observationId,
            forecastId,
            metricKey,
            forecastValue,
            actualValue,
            unit,
            scope,
            timePeriod,
            forecastTimestamp,
            observationTimestamp,
            provenanceRef: null,
            outcomeVerified: false,
            status: 'MISSING_EVIDENCE',
            absoluteError: null,
            signedError: null,
            squaredError: null,
            percentageError: null,
            limitations,
        };
    }

    if (
        requireProvenance &&
        provenanceRecord &&
        provenanceRecord.retrievalStatus !== 'retrieved'
    ) {
        limitations.push(
            `Observed outcome provenance retrievalStatus is '${provenanceRecord.retrievalStatus}'.`
        );
        return {
            observationId,
            forecastId,
            metricKey,
            forecastValue,
            actualValue,
            unit,
            scope,
            timePeriod,
            forecastTimestamp,
            observationTimestamp,
            provenanceRef,
            outcomeVerified: false,
            status: 'UNVERIFIABLE_EVIDENCE',
            absoluteError: null,
            signedError: null,
            squaredError: null,
            percentageError: null,
            limitations,
        };
    }

    if (!forecastTimestamp || !observationTimestamp) {
        limitations.push('Missing or malformed forecastTimestamp/observationTimestamp.');
    } else if (Date.parse(observationTimestamp) < Date.parse(forecastTimestamp)) {
        limitations.push(
            'observationTimestamp precedes forecastTimestamp; verify out-of-sample ordering.'
        );
    }

    if (provenanceRecord?.freshness.status === 'stale') {
        limitations.push(`Observed outcome provenance is stale: ${provenanceRecord.freshness.reason}`);
    }

    const signedError = roundTo(forecastValue - actualValue, 6);
    const absoluteError = roundTo(Math.abs(forecastValue - actualValue), 6);
    const squaredError = roundTo((forecastValue - actualValue) ** 2, 6);
    let percentageError: number | null = null;
    if (actualValue === 0) {
        limitations.push('Percentage error undefined because actualValue is 0.');
    } else {
        percentageError = roundTo((Math.abs(forecastValue - actualValue) / Math.abs(actualValue)) * 100, 4);
    }

    return {
        observationId,
        forecastId,
        metricKey,
        forecastValue,
        actualValue,
        unit,
        scope,
        timePeriod,
        forecastTimestamp,
        observationTimestamp,
        provenanceRef,
        outcomeVerified: false,
        status: 'EVALUATED',
        absoluteError,
        signedError,
        squaredError,
        percentageError,
        limitations,
    };
}

/**
 * Evaluates a suite of forecast-vs-actual observations and computes deterministic
 * error metrics and calibration readiness without modifying simulation weights.
 */
export function evaluateBacktestSuite(
    observations: readonly BacktestObservationInput[] | null | undefined,
    options: EvaluateBacktestOptions = {}
): BacktestCalibrationReport {
    const minRequiredSamples = options.minCalibrationSamples ?? DEFAULT_MIN_CALIBRATION_SAMPLES;
    if (!Number.isInteger(minRequiredSamples) || minRequiredSamples < 2) {
        throw new RangeError(
            `minCalibrationSamples must be an integer >= 2 (received ${minRequiredSamples})`
        );
    }

    const evaluatedAt = parseIsoTimestamp(options.evaluatedAt) ?? new Date().toISOString();
    const observationOrigin: ObservationOrigin = options.observationOrigin ?? 'caller_supplied';
    const list = Array.isArray(observations) ? observations : [];
    const limitations: string[] = [];

    if (list.length === 0) {
        limitations.push('No historical forecast-outcome pairs provided; calibration is unavailable.');
        return {
            available: false,
            calibrationStatus: 'UNAVAILABLE',
            observationOrigin,
            minRequiredSamples,
            totalObservations: 0,
            evaluatedCount: 0,
            excludedCount: 0,
            evaluatedAt,
            metricKey: null,
            unit: null,
            scope: null,
            metrics: {
                sampleSize: 0,
                mae: null,
                mse: null,
                rmse: null,
                meanSignedError: null,
                mape: null,
                zeroDenominatorCount: 0,
                unit: null,
                isConfidenceScore: false,
                formulas: EMPTY_FORMULAS,
            },
            evaluations: [],
            limitations,
        };
    }

    if (list.length > MAX_BACKTEST_OBSERVATIONS) {
        limitations.push(
            `Observation count (${list.length}) exceeds maximum allowed limit (${MAX_BACKTEST_OBSERVATIONS}).`
        );
        return {
            available: false,
            calibrationStatus: 'UNAVAILABLE',
            observationOrigin,
            minRequiredSamples,
            totalObservations: list.length,
            evaluatedCount: 0,
            excludedCount: list.length,
            evaluatedAt,
            metricKey: null,
            unit: null,
            scope: null,
            metrics: {
                sampleSize: 0,
                mae: null,
                mse: null,
                rmse: null,
                meanSignedError: null,
                mape: null,
                zeroDenominatorCount: 0,
                unit: null,
                isConfidenceScore: false,
                formulas: EMPTY_FORMULAS,
            },
            evaluations: [],
            limitations,
        };
    }

    if (observationOrigin === 'caller_supplied') {
        limitations.push(
            'Observations are caller-supplied and unverified; do not treat as independently audited historical truth.'
        );
    }

    const evaluations = list.map((obs, idx) =>
        evaluateForecastObservationPair(obs, idx, {
            requireProvenance: options.requireProvenance ?? true,
            observationOrigin,
            referenceNowMs: options.referenceNowMs,
        })
    );

    const evaluated = evaluations.filter((e) => e.status === 'EVALUATED');
    const excludedCount = evaluations.length - evaluated.length;

    if (excludedCount > 0) {
        limitations.push(`${excludedCount} observation(s) excluded due to missing actuals, mismatches, or invalid/unverified inputs.`);
    }

    if (evaluated.length === 0) {
        limitations.push('No valid evaluated pairs available to compute error metrics.');
        return {
            available: false,
            calibrationStatus: 'UNAVAILABLE',
            observationOrigin,
            minRequiredSamples,
            totalObservations: evaluations.length,
            evaluatedCount: 0,
            excludedCount,
            evaluatedAt,
            metricKey: null,
            unit: null,
            scope: null,
            metrics: {
                sampleSize: 0,
                mae: null,
                mse: null,
                rmse: null,
                meanSignedError: null,
                mape: null,
                zeroDenominatorCount: 0,
                unit: null,
                isConfidenceScore: false,
                formulas: EMPTY_FORMULAS,
            },
            evaluations,
            limitations,
        };
    }

    const uniqueMetrics = new Set(evaluated.map((e) => e.metricKey));
    const uniqueUnits = new Set(evaluated.map((e) => e.unit));
    const uniqueScopes = new Set(evaluated.map((e) => e.scope));

    if (uniqueUnits.size > 1 || uniqueScopes.size > 1 || uniqueMetrics.size > 1) {
        limitations.push(
            'Evaluated observations span multiple metrics, units, or scopes; aggregate error metrics withheld to preserve comparability.'
        );
        return {
            available: false,
            calibrationStatus: 'UNAVAILABLE',
            observationOrigin,
            minRequiredSamples,
            totalObservations: evaluations.length,
            evaluatedCount: evaluated.length,
            excludedCount,
            evaluatedAt,
            metricKey: uniqueMetrics.size === 1 ? evaluated[0].metricKey : null,
            unit: uniqueUnits.size === 1 ? evaluated[0].unit : null,
            scope: uniqueScopes.size === 1 ? evaluated[0].scope : null,
            metrics: {
                sampleSize: evaluated.length,
                mae: null,
                mse: null,
                rmse: null,
                meanSignedError: null,
                mape: null,
                zeroDenominatorCount: evaluated.filter((e) => e.actualValue === 0).length,
                unit: uniqueUnits.size === 1 ? evaluated[0].unit : null,
                isConfidenceScore: false,
                formulas: EMPTY_FORMULAS,
            },
            evaluations,
            limitations,
        };
    }

    const absErrors = evaluated.map((e) => e.absoluteError!);
    const signedErrors = evaluated.map((e) => e.signedError!);
    const sqErrors = evaluated.map((e) => e.squaredError!);
    const validPctErrors = evaluated
        .map((e) => e.percentageError)
        .filter((p): p is number => p !== null);
    const zeroDenominatorCount = evaluated.length - validPctErrors.length;

    const mae = roundTo(arithmeticMean(absErrors), 6);
    const mse = roundTo(arithmeticMean(sqErrors), 6);
    const rmse = roundTo(Math.sqrt(mse), 6);
    const meanSignedError = roundTo(arithmeticMean(signedErrors), 6);
    const mape =
        validPctErrors.length > 0 && zeroDenominatorCount === 0
            ? roundTo(arithmeticMean(validPctErrors), 4)
            : null;

    if (zeroDenominatorCount > 0) {
        limitations.push(
            `MAPE withheld because ${zeroDenominatorCount} observation(s) have actualValue = 0.`
        );
    }

    let calibrationStatus: CalibrationStatus = 'CALIBRATED';
    if (evaluated.length < minRequiredSamples) {
        calibrationStatus = 'INSUFFICIENT_SAMPLE_SIZE';
        limitations.push(
            `Sample size (${evaluated.length}) is below minimum calibration threshold (${minRequiredSamples}); do not treat as calibrated.`
        );
    }

    return {
        available: true,
        calibrationStatus,
        observationOrigin,
        minRequiredSamples,
        totalObservations: evaluations.length,
        evaluatedCount: evaluated.length,
        excludedCount,
        evaluatedAt,
        metricKey: evaluated[0].metricKey,
        unit: evaluated[0].unit,
        scope: evaluated[0].scope,
        metrics: {
            sampleSize: evaluated.length,
            mae,
            mse,
            rmse,
            meanSignedError,
            mape,
            zeroDenominatorCount,
            unit: evaluated[0].unit,
            isConfidenceScore: false,
            formulas: EMPTY_FORMULAS,
        },
        evaluations,
        limitations,
    };
}
