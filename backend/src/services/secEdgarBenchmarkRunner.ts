/* ═══════════════════════════════════════════════════════════════════════════
   Q-SIMUTRON — 50-Scenario SEC EDGAR Ground-Truth Benchmark Runner
   - Validates scenario schema, accession numbers, SEC URLs, and point-in-time
     ordering (priorFiscalYear < targetFiscalYear).
   - Evaluates deterministic predictions against audited historical actuals
     using MAE, RMSE, and safe MAPE (excluding zero denominators).
   ═══════════════════════════════════════════════════════════════════════════ */

export interface SecBenchmarkScenario {
    scenarioId: string;
    companyName: string;
    ticker: string;
    cik: string;
    industry: string;
    inputDataset: {
        priorFiscalYear: number;
        priorValueUsd: number;
        targetFiscalYear: number;
        metric: string;
        xbrlTag: string;
        prompt: string;
    };
    expectedResult: number;
    actualHistoricalResult: number;
    unit: string;
    fiscalYearEnd: string;
    accessionNumber: string;
    sourceUrl: string;
}

export interface ScenarioEvaluationResult {
    scenarioId: string;
    ticker: string;
    metric: string;
    predicted: number | null;
    actual: number;
    absoluteError: number | null;
    percentageError: number | null;
    status: 'EVALUATED' | 'MISSING_PREDICTION' | 'INVALID_SCENARIO';
    reason?: string;
}

export interface BenchmarkAggregateReport {
    totalScenarios: number;
    evaluatedCount: number;
    missingPredictionCount: number;
    invalidScenarioCount: number;
    mae: number | null;
    rmse: number | null;
    mape: number | null;
    results: ScenarioEvaluationResult[];
}

export function validateSecScenario(s: SecBenchmarkScenario): string | null {
    if (!s.scenarioId || !s.companyName || !s.ticker) return 'Missing scenario identity';
    if (!/^\d{10}-\d{2}-\d{6}$/.test(s.accessionNumber)) return 'Invalid SEC accessionNumber';
    if (!/^https:\/\/www\.sec\.gov\/Archives\/edgar\/data\//.test(s.sourceUrl)) return 'Invalid SEC sourceUrl';
    if (!Number.isFinite(s.actualHistoricalResult)) return 'Non-finite actualHistoricalResult';
    if (s.inputDataset.priorFiscalYear > s.inputDataset.targetFiscalYear) {
        return 'Look-ahead violation: priorFiscalYear cannot follow targetFiscalYear';
    }
    return null;
}

export function evaluateSecBenchmark(
    scenarios: SecBenchmarkScenario[],
    predictor: (scenario: SecBenchmarkScenario) => number | null
): BenchmarkAggregateReport {
    const results: ScenarioEvaluationResult[] = [];
    let evaluatedCount = 0;
    let missingPredictionCount = 0;
    let invalidScenarioCount = 0;
    let absErrSum = 0;
    let sqErrSum = 0;
    let pctErrSum = 0;
    let pctErrCount = 0;

    for (const s of scenarios) {
        const invalidReason = validateSecScenario(s);
        if (invalidReason) {
            invalidScenarioCount++;
            results.push({
                scenarioId: s.scenarioId,
                ticker: s.ticker,
                metric: s.inputDataset.metric,
                predicted: null,
                actual: s.actualHistoricalResult,
                absoluteError: null,
                percentageError: null,
                status: 'INVALID_SCENARIO',
                reason: invalidReason,
            });
            continue;
        }

        const pred = predictor(s);
        if (pred === null || !Number.isFinite(pred)) {
            missingPredictionCount++;
            results.push({
                scenarioId: s.scenarioId,
                ticker: s.ticker,
                metric: s.inputDataset.metric,
                predicted: null,
                actual: s.actualHistoricalResult,
                absoluteError: null,
                percentageError: null,
                status: 'MISSING_PREDICTION',
            });
            continue;
        }

        const absErr = Math.abs(pred - s.actualHistoricalResult);
        const pctErr = s.actualHistoricalResult !== 0 ? (absErr / Math.abs(s.actualHistoricalResult)) * 100 : null;
        evaluatedCount++;
        absErrSum += absErr;
        sqErrSum += absErr * absErr;
        if (pctErr !== null) {
            pctErrSum += pctErr;
            pctErrCount++;
        }

        results.push({
            scenarioId: s.scenarioId,
            ticker: s.ticker,
            metric: s.inputDataset.metric,
            predicted: pred,
            actual: s.actualHistoricalResult,
            absoluteError: absErr,
            percentageError: pctErr !== null ? Number(pctErr.toFixed(4)) : null,
            status: 'EVALUATED',
        });
    }

    return {
        totalScenarios: scenarios.length,
        evaluatedCount,
        missingPredictionCount,
        invalidScenarioCount,
        mae: evaluatedCount > 0 ? Number((absErrSum / evaluatedCount).toFixed(2)) : null,
        rmse: evaluatedCount > 0 ? Number(Math.sqrt(sqErrSum / evaluatedCount).toFixed(2)) : null,
        mape: pctErrCount > 0 ? Number((pctErrSum / pctErrCount).toFixed(4)) : null,
        results,
    };
}
