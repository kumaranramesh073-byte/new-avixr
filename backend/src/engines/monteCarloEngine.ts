/* ═══════════════════════════════════════════════════════════════════════════
   Q-SIMUTRON — Monte Carlo Reliability Engine (Stage 3)
   Deterministic, seeded, LLM-independent uncertainty simulation engine.
   - Reproduces identical distributions and summaries for identical seed + inputs.
   - Enforces iteration bounds [1, MAX_MONTE_CARLO_ITERATIONS].
   - Tracks successful vs failed runs; rejects invalid configs or 0-success runs.
   ═══════════════════════════════════════════════════════════════════════════ */

import {
    assertFinite,
    clampRange,
    computeMorningSimulationMetrics,
} from '../utils/math.js';
import {
    createSeededRng,
    sampleNormal,
    sampleTriangular,
    sampleUniform,
    summarizeSamples,
    type SampleSummary,
    type SeededRng,
} from '../utils/statistics.js';

export const MAX_MONTE_CARLO_ITERATIONS = 50_000;
export const DEFAULT_MONTE_CARLO_ITERATIONS = 1_000;

export type DistributionSpec =
    | { type: 'uniform'; min: number; max: number }
    | { type: 'normal'; mean: number; stdDev: number }
    | { type: 'triangular'; min: number; mode: number; max: number };

export interface MonteCarloConfig<TOutput extends Record<string, number>> {
    distributions: Record<string, DistributionSpec>;
    evaluate: (inputs: Record<string, number>) => TOutput;
    iterations?: number;
    seed: number;
    confidenceLevel?: number;
}

export interface MonteCarloResult<TOutput extends Record<string, number>> {
    seed: number;
    iterationsRequested: number;
    successfulRuns: number;
    failedRuns: number;
    confidenceLevel: number;
    metrics: Record<keyof TOutput, SampleSummary>;
}

function validateDistributionSpec(name: string, spec: DistributionSpec): void {
    if (!spec || typeof spec !== 'object') {
        throw new TypeError(`Distribution '${name}' must be an object`);
    }
    switch (spec.type) {
        case 'uniform':
            assertFinite(spec.min, `${name}.min`);
            assertFinite(spec.max, `${name}.max`);
            if (spec.min > spec.max) {
                throw new RangeError(`Distribution '${name}': min (${spec.min}) cannot exceed max (${spec.max})`);
            }
            break;
        case 'normal':
            assertFinite(spec.mean, `${name}.mean`);
            assertFinite(spec.stdDev, `${name}.stdDev`);
            if (spec.stdDev < 0) {
                throw new RangeError(`Distribution '${name}': stdDev (${spec.stdDev}) must be >= 0`);
            }
            break;
        case 'triangular':
            assertFinite(spec.min, `${name}.min`);
            assertFinite(spec.mode, `${name}.mode`);
            assertFinite(spec.max, `${name}.max`);
            if (spec.min > spec.mode || spec.mode > spec.max) {
                throw new RangeError(
                    `Distribution '${name}': triangular requires min <= mode <= max`
                );
            }
            break;
        default:
            throw new TypeError(`Unsupported distribution type for '${name}': ${String((spec as any).type)}`);
    }
}

function drawFromSpec(rng: SeededRng, spec: DistributionSpec): number {
    switch (spec.type) {
        case 'uniform':
            return sampleUniform(rng, spec.min, spec.max);
        case 'normal':
            return sampleNormal(rng, spec.mean, spec.stdDev);
        case 'triangular':
            return sampleTriangular(rng, spec.min, spec.mode, spec.max);
    }
}

/**
 * Executes a seeded Monte Carlo simulation over validated uncertainty distributions.
 */
export function runMonteCarloSimulation<TOutput extends Record<string, number>>(
    config: MonteCarloConfig<TOutput>
): MonteCarloResult<TOutput> {
    if (!config || typeof config !== 'object') {
        throw new TypeError('Monte Carlo config must be an object');
    }
    if (typeof config.evaluate !== 'function') {
        throw new TypeError('Monte Carlo config.evaluate must be a function');
    }

    const iterations = config.iterations ?? DEFAULT_MONTE_CARLO_ITERATIONS;
    assertFinite(iterations, 'iterations');
    if (!Number.isInteger(iterations) || iterations < 1 || iterations > MAX_MONTE_CARLO_ITERATIONS) {
        throw new RangeError(
            `iterations must be an integer between 1 and ${MAX_MONTE_CARLO_ITERATIONS} (received ${iterations})`
        );
    }

    const confidenceLevel = config.confidenceLevel ?? 0.95;
    assertFinite(confidenceLevel, 'confidenceLevel');
    if (confidenceLevel <= 0 || confidenceLevel >= 1) {
        throw new RangeError(
            `confidenceLevel must be strictly between 0 and 1 (received ${confidenceLevel})`
        );
    }

    const distEntries = Object.entries(config.distributions ?? {});
    if (distEntries.length === 0) {
        throw new RangeError('At least one uncertainty distribution must be provided');
    }
    for (const [key, spec] of distEntries) {
        validateDistributionSpec(key, spec);
    }

    const rng = createSeededRng(config.seed);
    const collectors = new Map<string, number[]>();
    let successfulRuns = 0;
    let failedRuns = 0;

    for (let i = 0; i < iterations; i++) {
        const sampledInputs: Record<string, number> = {};
        for (const [key, spec] of distEntries) {
            sampledInputs[key] = drawFromSpec(rng, spec);
        }

        try {
            const output = config.evaluate(sampledInputs);
            if (!output || typeof output !== 'object') {
                failedRuns++;
                continue;
            }
            const outEntries = Object.entries(output);
            if (outEntries.length === 0) {
                failedRuns++;
                continue;
            }
            // Validate all output fields are finite before accepting this run
            for (const [metricName, val] of outEntries) {
                assertFinite(val, `output.${metricName}`);
            }
            for (const [metricName, val] of outEntries) {
                const arr = collectors.get(metricName) ?? [];
                arr.push(val);
                collectors.set(metricName, arr);
            }
            successfulRuns++;
        } catch {
            failedRuns++;
        }
    }

    if (successfulRuns === 0) {
        throw new Error(
            `Monte Carlo simulation failed: 0 of ${iterations} runs succeeded (${failedRuns} failed)`
        );
    }

    const metrics = {} as Record<keyof TOutput, SampleSummary>;
    for (const [metricName, samples] of collectors.entries()) {
        metrics[metricName as keyof TOutput] = summarizeSamples(samples, confidenceLevel);
    }

    return {
        seed: config.seed,
        iterationsRequested: iterations,
        successfulRuns,
        failedRuns,
        confidenceLevel,
        metrics,
    };
}

export interface MorningUncertaintyInput {
    baseline: {
        marketVelocity: number;
        rpn: number;
        stabilityScore: number;
    };
    distributions: Partial<Record<'marketVelocity' | 'rpn' | 'stabilityScore', DistributionSpec>>;
    iterations?: number;
    seed: number;
    confidenceLevel?: number;
}

export type MorningUncertaintyAnalysis =
    | {
          available: true;
          seed: number;
          iterationsRequested: number;
          successfulRuns: number;
          failedRuns: number;
          confidenceLevel: number;
          metrics: Record<'competitorThreat' | 'volatilityIndex' | 'marketScore', SampleSummary>;
      }
    | {
          available: false;
          reason: string;
      };

/**
 * Evaluates Monte Carlo uncertainty on Morning Briefing composite metrics
 * ONLY when explicit uncertainty distributions are supplied.
 */
export function runMorningUncertaintySimulation(
    input: MorningUncertaintyInput | null | undefined
): MorningUncertaintyAnalysis {
    if (!input || !input.distributions || Object.keys(input.distributions).length === 0) {
        return {
            available: false,
            reason: 'No explicit uncertainty distributions supplied; deterministic Stage 2 baseline preserved.',
        };
    }

    const activeDists: Record<string, DistributionSpec> = {};
    for (const key of ['marketVelocity', 'rpn', 'stabilityScore'] as const) {
        const spec = input.distributions[key];
        if (spec) activeDists[key] = spec;
    }
    if (Object.keys(activeDists).length === 0) {
        return {
            available: false,
            reason: 'No valid Morning Briefing uncertainty distributions supplied; deterministic baseline preserved.',
        };
    }

    const result = runMonteCarloSimulation({
        distributions: activeDists,
        iterations: input.iterations,
        seed: input.seed,
        confidenceLevel: input.confidenceLevel,
        evaluate: (sampled) => {
            const mv = clampRange(
                sampled.marketVelocity ?? input.baseline.marketVelocity,
                0,
                100,
                'marketVelocity'
            );
            const rpn = clampRange(sampled.rpn ?? input.baseline.rpn, 0, 100, 'rpn');
            const ss = clampRange(
                sampled.stabilityScore ?? input.baseline.stabilityScore,
                0,
                100,
                'stabilityScore'
            );
            return computeMorningSimulationMetrics({
                marketVelocity: mv,
                rpn,
                stabilityScore: ss,
            });
        },
    });

    return {
        available: true,
        seed: result.seed,
        iterationsRequested: result.iterationsRequested,
        successfulRuns: result.successfulRuns,
        failedRuns: result.failedRuns,
        confidenceLevel: result.confidenceLevel,
        metrics: result.metrics,
    };
}
