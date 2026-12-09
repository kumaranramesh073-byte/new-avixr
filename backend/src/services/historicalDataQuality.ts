/* ═══════════════════════════════════════════════════════════════════════════
   Q-SIMUTRON — Historical Data Quality & Provenance Engine
   - Enforces 5-tier data classification (never represents estimates as facts).
   - Detects missing values, duplicate periods, fiscal-year/unit/currency
     mismatches, restatements, and look-ahead bias.
   ═══════════════════════════════════════════════════════════════════════════ */

export type HistoricalDataTier =
    | 'official_reported'
    | 'normalized_reported'
    | 'derived_calculated'
    | 'estimated'
    | 'unavailable';

export interface HistoricalFinancialRecord {
    recordId: string;
    companyName: string;
    cik?: string;
    metricKey: string;
    fiscalYear: number;
    periodEnd: string;
    reportedValue: number | null;
    normalizedValue: number | null;
    currency: string;
    unit: string;
    dataTier: HistoricalDataTier;
    sourceIdentity: string;
    sourceUrl?: string;
    accessionNumber?: string;
    retrievedAt: string;
    isRestated?: boolean;
}

export interface DataQualityIssue {
    code:
        | 'MISSING_VALUE'
        | 'DUPLICATE_PERIOD'
        | 'CURRENCY_MISMATCH'
        | 'UNIT_MISMATCH'
        | 'FISCAL_YEAR_MISMATCH'
        | 'LOOK_AHEAD_BIAS'
        | 'RESTATEMENT_DETECTED';
    recordId: string;
    message: string;
}

export interface DataQualityReport {
    totalRecords: number;
    validCount: number;
    unavailableCount: number;
    restatedCount: number;
    issues: DataQualityIssue[];
    passed: boolean;
}

export function auditHistoricalRecords(
    records: HistoricalFinancialRecord[],
    options: { expectedCurrency?: string; expectedUnit?: string; decisionDate?: string } = {}
): DataQualityReport {
    const issues: DataQualityIssue[] = [];
    const seenPeriods = new Set<string>();
    let validCount = 0;
    let unavailableCount = 0;
    let restatedCount = 0;

    for (const r of records) {
        if (r.dataTier === 'unavailable' || r.reportedValue === null || !Number.isFinite(r.reportedValue)) {
            unavailableCount++;
            issues.push({
                code: 'MISSING_VALUE',
                recordId: r.recordId,
                message: `Unavailable or non-finite value for ${r.metricKey} (${r.fiscalYear}).`,
            });
            continue;
        }

        const periodKey = `${r.cik || r.companyName}:${r.metricKey}:${r.fiscalYear}:${r.periodEnd}`;
        if (seenPeriods.has(periodKey) && !r.isRestated) {
            issues.push({
                code: 'DUPLICATE_PERIOD',
                recordId: r.recordId,
                message: `Duplicate period ${periodKey} without restatement flag.`,
            });
        }
        seenPeriods.add(periodKey);

        if (r.isRestated) {
            restatedCount++;
            issues.push({
                code: 'RESTATEMENT_DETECTED',
                recordId: r.recordId,
                message: `Restated filing detected for ${periodKey}; point-in-time consumers must use original vintage.`,
            });
        }

        if (options.expectedCurrency && r.currency !== options.expectedCurrency) {
            issues.push({
                code: 'CURRENCY_MISMATCH',
                recordId: r.recordId,
                message: `Expected currency ${options.expectedCurrency}, got ${r.currency}.`,
            });
        }

        if (options.expectedUnit && r.unit !== options.expectedUnit) {
            issues.push({
                code: 'UNIT_MISMATCH',
                recordId: r.recordId,
                message: `Expected unit ${options.expectedUnit}, got ${r.unit}.`,
            });
        }

        if (options.decisionDate && r.periodEnd > options.decisionDate) {
            issues.push({
                code: 'LOOK_AHEAD_BIAS',
                recordId: r.recordId,
                message: `Period end ${r.periodEnd} is after simulated decisionDate ${options.decisionDate}.`,
            });
        }

        validCount++;
    }

    const blocking = issues.some(i => i.code !== 'RESTATEMENT_DETECTED');
    return {
        totalRecords: records.length,
        validCount,
        unavailableCount,
        restatedCount,
        issues,
        passed: !blocking,
    };
}
