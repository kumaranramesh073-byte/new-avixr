/* ═══════════════════════════════════════════════════════════════════════════
   Q-SIMUTRON — Statistical & Probability Distribution Utilities (Stage 3)
   Reuses Stage 2 deterministic math primitives (`src/utils/math.ts`).
   - Seeded Mulberry32 PRNG for reproducible Monte Carlo sampling.
   - Rejects NaN, +/-Infinity, invalid probabilities, and invalid ranges.
   - Never silently coerces invalid inputs into zero.
   ═══════════════════════════════════════════════════════════════════════════ */

import {
    arithmeticMean,
    assertFinite,
    minMaxRange,
    roundTo,
    standardDeviation,
    variance,
} from './math.js';

export type SeededRng = () => number;

export interface QuantileSummary {
    p5: number;
    p10: number;
    p25: number;
    p50: number;
    p75: number;
    p90: number;
    p95: number;
}

export interface ConfidenceInterval {
    level: number;
    lower: number;
    upper: number;
    marginOfError: number;
}

export interface SampleSummary {
    count: number;
    mean: number;
    median: number;
    variance: number;
    standardDeviation: number;
    min: number;
    max: number;
    range: number;
    quantiles: QuantileSummary;
    confidenceInterval: ConfidenceInterval | null;
}

/**
 * Validates that `samples` is an array of finite numbers with at least `minCount` elements.
 */
export function validateSamples(samples: readonly number[], minCount = 1): readonly number[] {
    if (!Array.isArray(samples)) {
        throw new TypeError('samples must be an array');
    }
    if (samples.length < minCount) {
        throw new RangeError(`samples must contain at least ${minCount} element(s)`);
    }
    for (let i = 0; i < samples.length; i++) {
        assertFinite(samples[i], `samples[${i}]`);
    }
    return samples;
}

/**
 * Deterministic 32-bit Mulberry32 PRNG returning floats in [0, 1).
 * Requires a finite integer seed so identical seeds always produce identical sequences.
 */
export function createSeededRng(seed: number): SeededRng {
    assertFinite(seed, 'seed');
    if (!Number.isInteger(seed)) {
        throw new RangeError(`seed must be an integer (received ${seed})`);
    }
    let state = seed >>> 0;
    return () => {
        state = (state + 0x6d2b79f5) | 0;
        let t = Math.imul(state ^ (state >>> 15), 1 | state);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

/**
 * Uniform distribution U(min, max).
 */
export function sampleUniform(rng: SeededRng, min: number, max: number): number {
    assertFinite(min, 'min');
    assertFinite(max, 'max');
    if (min > max) {
        throw new RangeError(`Uniform min (${min}) cannot exceed max (${max})`);
    }
    if (min === max) return min;
    return assertFinite(min + rng() * (max - min), 'uniformSample');
}

/**
 * Normal distribution N(mean, stdDev^2) via Box-Muller transform.
 */
export function sampleNormal(rng: SeededRng, mean: number, stdDev: number): number {
    assertFinite(mean, 'mean');
    assertFinite(stdDev, 'stdDev');
    if (stdDev < 0) {
        throw new RangeError(`Normal stdDev must be >= 0 (received ${stdDev})`);
    }
    if (stdDev === 0) return mean;
    // Clamp u1 away from 0 so Math.log(u1) is always finite
    const u1 = Math.max(rng(), Number.MIN_VALUE);
    const u2 = rng();
    const z0 = Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
    return assertFinite(mean + z0 * stdDev, 'normalSample');
}

/**
 * Triangular distribution Tri(min, mode, max) via inverse CDF.
 */
export function sampleTriangular(
    rng: SeededRng,
    min: number,
    mode: number,
    max: number
): number {
    assertFinite(min, 'min');
    assertFinite(mode, 'mode');
    assertFinite(max, 'max');
    if (min > mode || mode > max) {
        throw new RangeError(
            `Triangular parameters must satisfy min <= mode <= max (received min=${min}, mode=${mode}, max=${max})`
        );
    }
    if (min === max) return min;

    const u = rng();
    const fc = (mode - min) / (max - min);
    const sample =
        u < fc
            ? min + Math.sqrt(u * (max - min) * (mode - min))
            : max - Math.sqrt((1 - u) * (max - min) * (max - mode));
    return assertFinite(sample, 'triangularSample');
}

/**
 * Median (50th percentile) of a non-empty array of finite numbers.
 */
export function median(samples: readonly number[]): number {
    validateSamples(samples, 1);
    const sorted = [...samples].sort((a, b) => a - b);
    const mid = Math.floor(sorted.length / 2);
    return sorted.length % 2 === 1
        ? sorted[mid]
        : (sorted[mid - 1] + sorted[mid]) / 2;
}

/**
 * Linear-interpolated percentile (p in [0, 100]) using R-7 / PERCENTILE.INC method.
 */
export function percentile(samples: readonly number[], p: number): number {
    validateSamples(samples, 1);
    assertFinite(p, 'percentile');
    if (p < 0 || p > 100) {
        throw new RangeError(`percentile p must be between 0 and 100 (received ${p})`);
    }
    const sorted = [...samples].sort((a, b) => a - b);
    if (sorted.length === 1) return sorted[0];
    const index = (p / 100) * (sorted.length - 1);
    const lo = Math.floor(index);
    const hi = Math.ceil(index);
    if (lo === hi) return sorted[lo];
    const weight = index - lo;
    return assertFinite(sorted[lo] * (1 - weight) + sorted[hi] * weight, 'percentileResult');
}

/**
 * Standard quantile summary (p5, p10, p25, p50, p75, p90, p95).
 */
export function quantiles(samples: readonly number[]): QuantileSummary {
    validateSamples(samples, 1);
    return {
        p5: percentile(samples, 5),
        p10: percentile(samples, 10),
        p25: percentile(samples, 25),
        p50: percentile(samples, 50),
        p75: percentile(samples, 75),
        p90: percentile(samples, 90),
        p95: percentile(samples, 95),
    };
}

/**
 * Inverse standard normal CDF (Acklam's rational approximation) for p in (0, 1).
 */
function inverseNormalCdf(p: number): number {
    const a = [
        -3.969683028665376e1, 2.209460984245205e2, -2.759285104469687e2,
        1.38357751867269e2, -3.066479806614716e1, 2.506628277459239e0,
    ];
    const b = [
        -5.447609879822406e1, 1.615858368580409e2, -1.556989798598866e2,
        6.680131188771972e1, -1.328068155288572e1,
    ];
    const c = [
        -7.784894002430293e-3, -3.223964580411365e-1, -2.400758277161838e0,
        -2.549732539343734e0, 4.374664141464968e0, 2.938163982698783e0,
    ];
    const d = [
        7.784695709041462e-3, 3.224671290700398e-1, 2.445134137142996e0,
        3.754408661907416e0,
    ];
    const pLow = 0.02425;
    const pHigh = 1 - pLow;

    if (p < pLow) {
        const q = Math.sqrt(-2 * Math.log(p));
        return (((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) /
            ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1);
    }
    if (p <= pHigh) {
        const q = p - 0.5;
        const r = q * q;
        return (((((a[0] * r + a[1]) * r + a[2]) * r + a[3]) * r + a[4]) * r + a[5]) * q /
            (((((b[0] * r + b[1]) * r + b[2]) * r + b[3]) * r + b[4]) * r + 1);
    }
    const q = Math.sqrt(-2 * Math.log(1 - p));
    return -(((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) /
        ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1);
}

/**
 * Large-sample confidence interval for the sample mean: mean ± z * (s / sqrt(n)).
 * Requires n >= 2 and confidenceLevel strictly in (0, 1).
 */
export function confidenceInterval(
    samples: readonly number[],
    confidenceLevel = 0.95
): ConfidenceInterval {
    validateSamples(samples, 2);
    assertFinite(confidenceLevel, 'confidenceLevel');
    if (confidenceLevel <= 0 || confidenceLevel >= 1) {
        throw new RangeError(
            `confidenceLevel must be strictly between 0 and 1 (received ${confidenceLevel})`
        );
    }
    const mean = arithmeticMean(samples);
    const sd = standardDeviation(samples, true);
    const z = inverseNormalCdf(1 - (1 - confidenceLevel) / 2);
    const margin = z * (sd / Math.sqrt(samples.length));
    return {
        level: confidenceLevel,
        lower: assertFinite(mean - margin, 'ciLower'),
        upper: assertFinite(mean + margin, 'ciUpper'),
        marginOfError: assertFinite(margin, 'ciMargin'),
    };
}

/**
 * Complete statistical summary over a finite sample set.
 * Uses sample variance/SD (n - 1) when n >= 2; for n === 1 returns variance/SD 0 and confidenceInterval: null.
 */
export function summarizeSamples(
    samples: readonly number[],
    confidenceLevel = 0.95,
    decimals = 4
): SampleSummary {
    validateSamples(samples, 1);
    const { min, max, range } = minMaxRange(samples);
    const mean = arithmeticMean(samples);
    const med = median(samples);
    const q = quantiles(samples);
    const isMulti = samples.length >= 2;
    const varVal = isMulti ? variance(samples, true) : 0;
    const sdVal = isMulti ? standardDeviation(samples, true) : 0;
    const ci = isMulti ? confidenceInterval(samples, confidenceLevel) : null;

    return {
        count: samples.length,
        mean: roundTo(mean, decimals),
        median: roundTo(med, decimals),
        variance: roundTo(varVal, decimals),
        standardDeviation: roundTo(sdVal, decimals),
        min: roundTo(min, decimals),
        max: roundTo(max, decimals),
        range: roundTo(range, decimals),
        quantiles: {
            p5: roundTo(q.p5, decimals),
            p10: roundTo(q.p10, decimals),
            p25: roundTo(q.p25, decimals),
            p50: roundTo(q.p50, decimals),
            p75: roundTo(q.p75, decimals),
            p90: roundTo(q.p90, decimals),
            p95: roundTo(q.p95, decimals),
        },
        confidenceInterval: ci
            ? {
                  level: ci.level,
                  lower: roundTo(ci.lower, decimals),
                  upper: roundTo(ci.upper, decimals),
                  marginOfError: roundTo(ci.marginOfError, decimals),
              }
            : null,
    };
}
