/* ═══════════════════════════════════════════════════════════════════════════
   Q-Simutron Deterministic Mathematical & FMEA Risk Engine
   Unifies Monte Carlo (10,000 iterations), Bayesian updates, financial
   projections, sensitivity analysis, and standardized FMEA (RPN = S × O × D).
   ═══════════════════════════════════════════════════════════════════════════ */

export * from '../monteCarloEngine.js';
export * from '../../utils/math.js';
export * from '../../utils/statistics.js';
export * from '../../utils/fmea.js';

export type ValueClassification = 'calculated' | 'reported' | 'estimated' | 'unavailable';

export interface DeterministicMetric<T = number> {
    value: T | null;
    classification: ValueClassification;
    assumptions: string[];
    source?: string;
}

/**
 * Deterministic Bayesian posterior probability update:
 * P(H|E) = (P(E|H) * P(H)) / (P(E|H) * P(H) + P(E|~H) * (1 - P(H)))
 */
export function bayesianUpdate(
    prior: number,
    likelihoodGivenTrue: number,
    likelihoodGivenFalse: number,
): DeterministicMetric<number> {
    const p = Math.min(1, Math.max(0, prior));
    const lTrue = Math.min(1, Math.max(0, likelihoodGivenTrue));
    const lFalse = Math.min(1, Math.max(0, likelihoodGivenFalse));
    const denom = lTrue * p + lFalse * (1 - p);
    if (denom === 0) {
        return {
            value: null,
            classification: 'unavailable',
            assumptions: ['Denominator is zero; posterior probability undefined.'],
        };
    }
    return {
        value: Number(((lTrue * p) / denom).toFixed(6)),
        classification: 'calculated',
        assumptions: [
            `Prior=${p}`,
            `P(E|H)=${lTrue}`,
            `P(E|~H)=${lFalse}`,
        ],
    };
}

/**
 * Deterministic Compound Annual Growth Rate (CAGR).
 */
export function calculateCagr(
    startValue: number,
    endValue: number,
    periods: number,
): DeterministicMetric<number> {
    if (startValue <= 0 || endValue < 0 || periods <= 0) {
        return {
            value: null,
            classification: 'unavailable',
            assumptions: ['Requires positive startValue, non-negative endValue, and periods > 0.'],
        };
    }
    const cagr = Math.pow(endValue / startValue, 1 / periods) - 1;
    return {
        value: Number(cagr.toFixed(6)),
        classification: 'calculated',
        assumptions: [`startValue=${startValue}`, `endValue=${endValue}`, `periods=${periods}`],
    };
}

/**
 * Deterministic Net Present Value (NPV).
 */
export function calculateNpv(
    discountRate: number,
    cashFlows: number[],
): DeterministicMetric<number> {
    if (!Array.isArray(cashFlows) || cashFlows.length === 0 || discountRate <= -1) {
        return {
            value: null,
            classification: 'unavailable',
            assumptions: ['Requires non-empty cashFlows and discountRate > -1.'],
        };
    }
    const npv = cashFlows.reduce((acc, cf, t) => acc + cf / Math.pow(1 + discountRate, t), 0);
    return {
        value: Number(npv.toFixed(2)),
        classification: 'calculated',
        assumptions: [`discountRate=${discountRate}`, `periods=${cashFlows.length}`],
    };
}

/**
 * Deterministic one-at-a-time sensitivity analysis.
 */
export function sensitivityAnalysis(
    baseInputs: Record<string, number>,
    evaluator: (inputs: Record<string, number>) => number,
    deltaFraction = 0.1,
): Array<{ variable: string; lowOutput: number; baseOutput: number; highOutput: number; swing: number }> {
    const baseOutput = evaluator(baseInputs);
    return Object.keys(baseInputs)
        .map((key) => {
            const val = baseInputs[key];
            const lowInputs = { ...baseInputs, [key]: val * (1 - deltaFraction) };
            const highInputs = { ...baseInputs, [key]: val * (1 + deltaFraction) };
            const lowOutput = evaluator(lowInputs);
            const highOutput = evaluator(highInputs);
            return {
                variable: key,
                lowOutput: Number(lowOutput.toFixed(4)),
                baseOutput: Number(baseOutput.toFixed(4)),
                highOutput: Number(highOutput.toFixed(4)),
                swing: Number(Math.abs(highOutput - lowOutput).toFixed(4)),
            };
        })
        .sort((a, b) => b.swing - a.swing);
}
