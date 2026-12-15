/* ═══════════════════════════════════════════════════════════════════════════
   Q-SIMUTRON — Deterministic Mathematical Utility Layer
   Pure, validated, deterministic functions for backend scoring & analytics.
   - Rejects NaN, +/-Infinity, and non-numeric inputs explicitly.
   - Never silently substitutes fabricated fallback values.
   - Avoids intermediate rounding in multi-step calculations.
   ═══════════════════════════════════════════════════════════════════════════ */

export interface WeightedEntry {
    value: number;
    weight: number;
}

export interface MinMaxRange {
    min: number;
    max: number;
    range: number;
}

export type DecisionRank =
    | 'EXECUTE_NOW'
    | 'PLAN_AND_EXECUTE'
    | 'MONITOR_AND_WAIT'
    | 'DEPRIORITIZE';

/**
 * Validates that `value` is a finite number (`!NaN && !Infinity && !-Infinity`).
 */
export function assertFinite(value: number, name = 'value'): number {
    if (typeof value !== 'number' || !Number.isFinite(value)) {
        throw new RangeError(`${name} must be a finite number (received ${String(value)})`);
    }
    return value;
}

/**
 * Validates a non-empty array of finite numbers.
 */
function assertFiniteArray(values: readonly number[], name = 'values', minLength = 1): void {
    if (!Array.isArray(values)) {
        throw new TypeError(`${name} must be an array`);
    }
    if (values.length < minLength) {
        throw new RangeError(`${name} must contain at least ${minLength} element(s)`);
    }
    for (let i = 0; i < values.length; i++) {
        assertFinite(values[i], `${name}[${i}]`);
    }
}

/**
 * Deterministic decimal rounding.
 * Formula: Math.round((value + Number.EPSILON * sign) * 10^decimals) / 10^decimals
 */
export function roundTo(value: number, decimals = 2): number {
    assertFinite(value, 'value');
    if (!Number.isInteger(decimals) || decimals < 0 || decimals > 12) {
        throw new RangeError(`decimals must be an integer between 0 and 12 (received ${decimals})`);
    }
    if (decimals === 0) {
        const rounded = Math.round(value);
        return Object.is(rounded, -0) ? 0 : rounded;
    }
    const factor = 10 ** decimals;
    const rounded = Math.round((value + Math.sign(value) * Number.EPSILON) * factor) / factor;
    return Object.is(rounded, -0) ? 0 : rounded;
}

/**
 * Clamps a finite number into [min, max]. Rejects NaN and +/-Infinity instead of silently clamping them.
 */
export function clampRange(value: number, min: number, max: number, name = 'value'): number {
    assertFinite(value, name);
    assertFinite(min, 'min');
    assertFinite(max, 'max');
    if (min > max) {
        throw new RangeError(`min (${min}) cannot exceed max (${max})`);
    }
    return Math.max(min, Math.min(max, value));
}

/**
 * Safe percentage: (part / total) * 100.
 * Unit: percentage points (0-100 when 0 <= part <= total).
 * Throws explicitly on zero denominator or non-finite inputs.
 */
export function safePercentage(part: number, total: number, decimals?: number): number {
    assertFinite(part, 'part');
    assertFinite(total, 'total');
    if (total === 0) {
        throw new RangeError('Division by zero: total cannot be 0 in safePercentage');
    }
    const pct = (part / total) * 100;
    assertFinite(pct, 'percentage');
    return decimals !== undefined ? roundTo(pct, decimals) : pct;
}

/**
 * Percentage change: ((current - previous) / previous) * 100.
 * Unit: percentage points.
 * Throws explicitly when previous === 0 or inputs are non-finite.
 */
export function percentageChange(previous: number, current: number, decimals?: number): number {
    assertFinite(previous, 'previous');
    assertFinite(current, 'current');
    if (previous === 0) {
        throw new RangeError('Division by zero: percentage change cannot be calculated from a zero baseline (previous = 0)');
    }
    const change = ((current - previous) / previous) * 100;
    assertFinite(change, 'percentageChange');
    return decimals !== undefined ? roundTo(change, decimals) : change;
}

/**
 * Sum of finite numbers. Returns 0 for an empty array.
 */
export function safeSum(values: readonly number[]): number {
    assertFiniteArray(values, 'values', 0);
    let total = 0;
    for (const v of values) {
        total += v;
    }
    return assertFinite(total, 'sum');
}

/**
 * Arithmetic mean: (1 / n) * sum(values).
 * Throws on empty array or non-finite elements.
 */
export function arithmeticMean(values: readonly number[]): number {
    assertFiniteArray(values, 'values', 1);
    let total = 0;
    for (const v of values) {
        total += v;
    }
    return assertFinite(total / values.length, 'mean');
}

/**
 * Weighted average: sum(value_i * weight_i) / sum(weight_i).
 * - Requires non-empty entries, finite values, and finite non-negative weights with total weight > 0.
 * - By default requires weights to sum to 1 within `tolerance` (1e-6); pass `{ normalize: true }` to normalize arbitrary positive weights.
 */
export function weightedAverage(
    entries: readonly WeightedEntry[],
    options: { normalize?: boolean; tolerance?: number } = {}
): number {
    if (!Array.isArray(entries) || entries.length === 0) {
        throw new RangeError('entries must be a non-empty array');
    }
    const { normalize = false, tolerance = 1e-6 } = options;
    let weightedSum = 0;
    let weightTotal = 0;

    for (let i = 0; i < entries.length; i++) {
        const entry = entries[i];
        const v = assertFinite(entry?.value, `entries[${i}].value`);
        const w = assertFinite(entry?.weight, `entries[${i}].weight`);
        if (w < 0) {
            throw new RangeError(`entries[${i}].weight must be >= 0 (received ${w})`);
        }
        weightedSum += v * w;
        weightTotal += w;
    }

    if (weightTotal <= 0) {
        throw new RangeError('Total weight must be greater than 0');
    }
    if (!normalize && Math.abs(weightTotal - 1) > tolerance) {
        throw new RangeError(`Weights must sum to 1 (±${tolerance}), received ${weightTotal}`);
    }

    return assertFinite(weightedSum / weightTotal, 'weightedAverage');
}

/**
 * Variance using two-pass centered sum of squares for numerical stability.
 * - `sample = false` (default): population variance (divides by n, requires n >= 1).
 * - `sample = true`: unbiased sample variance (divides by n - 1, requires n >= 2).
 */
export function variance(values: readonly number[], sample = false): number {
    assertFiniteArray(values, 'values', sample ? 2 : 1);
    const mean = arithmeticMean(values);
    let sqDiffSum = 0;
    for (const v of values) {
        const d = v - mean;
        sqDiffSum += d * d;
    }
    const denom = sample ? values.length - 1 : values.length;
    return assertFinite(sqDiffSum / denom, 'variance');
}

/**
 * Standard deviation: sqrt(variance(values, sample)).
 */
export function standardDeviation(values: readonly number[], sample = false): number {
    return assertFinite(Math.sqrt(variance(values, sample)), 'standardDeviation');
}

/**
 * Minimum, maximum, and range (max - min) over a non-empty array of finite numbers.
 */
export function minMaxRange(values: readonly number[]): MinMaxRange {
    assertFiniteArray(values, 'values', 1);
    let min = values[0];
    let max = values[0];
    for (let i = 1; i < values.length; i++) {
        if (values[i] < min) min = values[i];
        if (values[i] > max) max = values[i];
    }
    return {
        min,
        max,
        range: assertFinite(max - min, 'range'),
    };
}

/**
 * Deterministic Morning Briefing composite metrics (from simulate.ts).
 * All inputs are 0-100 scores:
 * - competitorThreat = round(0.5 * marketVelocity + 0.5 * rpn), clamped [0, 100]
 * - volatilityIndex  = round(0.7 * marketVelocity + 0.3 * (100 - stabilityScore)), clamped [0, 100]
 * - marketScore      = round(0.4 * (100 - rpn) + 0.4 * stabilityScore + 0.2 * (100 - marketVelocity)), clamped [0, 100]
 */
export function computeMorningSimulationMetrics(inputs: {
    marketVelocity: number;
    rpn: number;
    stabilityScore: number;
}): { competitorThreat: number; volatilityIndex: number; marketScore: number } {
    const marketVelocity = clampRange(inputs.marketVelocity, 0, 100, 'marketVelocity');
    const rpn = clampRange(inputs.rpn, 0, 100, 'rpn');
    const stabilityScore = clampRange(inputs.stabilityScore, 0, 100, 'stabilityScore');

    const competitorThreat = clampRange(
        roundTo(
            weightedAverage([
                { value: marketVelocity, weight: 0.5 },
                { value: rpn, weight: 0.5 },
            ]),
            0
        ),
        0,
        100,
        'competitorThreat'
    );

    const volatilityIndex = clampRange(
        roundTo(
            weightedAverage([
                { value: marketVelocity, weight: 0.7 },
                { value: 100 - stabilityScore, weight: 0.3 },
            ]),
            0
        ),
        0,
        100,
        'volatilityIndex'
    );

    const marketScore = clampRange(
        roundTo(
            weightedAverage([
                { value: 100 - rpn, weight: 0.4 },
                { value: stabilityScore, weight: 0.4 },
                { value: 100 - marketVelocity, weight: 0.2 },
            ]),
            0
        ),
        0,
        100,
        'marketScore'
    );

    return { competitorThreat, volatilityIndex, marketScore };
}

/**
 * Deterministic Decision Scoring composite & rank (from decisionScoring.ts).
 * Weights: Confidence 25%, Impact 35%, Urgency 20%, Feasibility 20%.
 * Rank: >= 80 EXECUTE_NOW, 60-79 PLAN_AND_EXECUTE, 40-59 MONITOR_AND_WAIT, <40 DEPRIORITIZE.
 */
export interface DecisionWeights {
    confidence: number;
    impact: number;
    urgency: number;
    feasibility: number;
}

/**
 * Derive normalized decision scoring weights from selected Business DNA goals.
 * Default baseline when no goals match: 25% confidence, 35% impact, 20% urgency, 20% feasibility.
 */
export function computeGoalAdjustedWeights(businessGoals?: string[]): DecisionWeights {
    let confidence = 0.25;
    let impact = 0.35;
    let urgency = 0.20;
    let feasibility = 0.20;

    if (Array.isArray(businessGoals) && businessGoals.length > 0) {
        const joined = businessGoals.join(' ').toLowerCase();
        if (/growth|revenue|expan|market|acqui|scale/.test(joined)) {
            impact += 0.08;
            urgency += 0.04;
        }
        if (/cost|efficien|operat|risk|margin|profit|stabil|complian|retention|hiring|supply/.test(joined)) {
            feasibility += 0.08;
            confidence += 0.04;
        }
    }

    const total = confidence + impact + urgency + feasibility;
    return {
        confidence: confidence / total,
        impact: impact / total,
        urgency: urgency / total,
        feasibility: feasibility / total,
    };
}

export function computeDecisionComposite(
    scores: {
        confidence: number;
        impact: number;
        urgency: number;
        feasibility: number;
    },
    businessGoals?: string[]
): { compositeScore: number; rank: DecisionRank } {
    const confidence = clampRange(scores.confidence, 0, 100, 'confidence');
    const impact = clampRange(scores.impact, 0, 100, 'impact');
    const urgency = clampRange(scores.urgency, 0, 100, 'urgency');
    const feasibility = clampRange(scores.feasibility, 0, 100, 'feasibility');
    const weights = computeGoalAdjustedWeights(businessGoals);

    const compositeScore = roundTo(
        weightedAverage([
            { value: confidence, weight: weights.confidence },
            { value: impact, weight: weights.impact },
            { value: urgency, weight: weights.urgency },
            { value: feasibility, weight: weights.feasibility },
        ]),
        0
    );

    let rank: DecisionRank;
    if (compositeScore >= 80) rank = 'EXECUTE_NOW';
    else if (compositeScore >= 60) rank = 'PLAN_AND_EXECUTE';
    else if (compositeScore >= 40) rank = 'MONITOR_AND_WAIT';
    else rank = 'DEPRIORITIZE';

    return { compositeScore, rank };
}
