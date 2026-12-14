/* ═══════════════════════════════════════════════════════════════════════════
   Q-SIMUTRON — Standardized FMEA Scoring Utility (Stage 4)
   Failure Mode and Effects Analysis (FMEA) with deterministic RPN = S × O × D.
   - Standard 1-10 integer scale for Severity (S), Occurrence (O), Detection (D).
   - Explicit Detection direction: higher D = harder to detect before impact.
   - Reuses Stage 2 math utilities (`assertFinite`, `roundTo`, `safePercentage`,
     `arithmeticMean`, `minMaxRange`).
   - Never fabricates ratings, evidence, or source references.
   ═══════════════════════════════════════════════════════════════════════════ */

import {
    arithmeticMean,
    assertFinite,
    minMaxRange,
    roundTo,
    safePercentage,
} from './math.js';

export type FmeaPriority = 'LOW' | 'MODERATE' | 'HIGH' | 'CRITICAL';

export interface FmeaScaleBand {
    range: [number, number];
    level: 'low' | 'moderate' | 'high';
    definition: string;
}

export const FMEA_SCALE_DEFINITIONS: Record<
    'severity' | 'occurrence' | 'detection',
    {
        dimension: string;
        direction: string;
        bands: FmeaScaleBand[];
    }
> = {
    severity: {
        dimension: 'Severity (S)',
        direction: 'Higher score (1-10) means greater business/operational impact if failure occurs.',
        bands: [
            { range: [1, 3], level: 'low', definition: 'Negligible or minor localized impact; minimal disruption.' },
            { range: [4, 6], level: 'moderate', definition: 'Moderate operational, financial, or customer impact; recoverable.' },
            { range: [7, 10], level: 'high', definition: 'Major to catastrophic impact; severe revenue, compliance, or continuity loss.' },
        ],
    },
    occurrence: {
        dimension: 'Occurrence (O)',
        direction: 'Higher score (1-10) means higher likelihood or frequency of the failure cause.',
        bands: [
            { range: [1, 3], level: 'low', definition: 'Remote or isolated occurrence; rare historical precedent.' },
            { range: [4, 6], level: 'moderate', definition: 'Occasional or moderate likelihood under normal operating variance.' },
            { range: [7, 10], level: 'high', definition: 'Frequent or near-certain occurrence without intervention.' },
        ],
    },
    detection: {
        dimension: 'Detection (D)',
        direction: 'Higher score (1-10) means HARDER to detect before impact (1 = certain early detection, 10 = undetectable).',
        bands: [
            { range: [1, 3], level: 'low', definition: 'Automated real-time monitoring or controls detect failure well before impact.' },
            { range: [4, 6], level: 'moderate', definition: 'Periodic audits or manual reviews provide moderate detection lead time.' },
            { range: [7, 10], level: 'high', definition: 'Weak or absent controls; failure is discovered late or only after impact.' },
        ],
    },
};

/**
 * Q-Simutron-specific RPN priority bands on the 1-1000 scale
 * (project-defined thresholds, not a universal FMEA standard):
 * - 1-99:     LOW
 * - 100-249:  MODERATE
 * - 250-499:  HIGH
 * - 500-1000: CRITICAL
 */
export const FMEA_PRIORITY_THRESHOLDS: ReadonlyArray<{
    priority: FmeaPriority;
    minRpn: number;
    maxRpn: number;
}> = [
    { priority: 'LOW', minRpn: 1, maxRpn: 99 },
    { priority: 'MODERATE', minRpn: 100, maxRpn: 249 },
    { priority: 'HIGH', minRpn: 250, maxRpn: 499 },
    { priority: 'CRITICAL', minRpn: 500, maxRpn: 1000 },
];

export function classifyFmeaPriority(rpn: number): FmeaPriority {
    assertFinite(rpn, 'rpn');
    if (rpn < 1 || rpn > 1000) {
        throw new RangeError(`RPN must be between 1 and 1000 (received ${rpn})`);
    }
    for (const band of FMEA_PRIORITY_THRESHOLDS) {
        if (rpn >= band.minRpn && rpn <= band.maxRpn) {
            return band.priority;
        }
    }
    /* c8 ignore next */
    return 'CRITICAL';
}

/**
 * Validates a single FMEA rating on the strict 1-10 integer scale.
 */
export function validateFmeaRating(value: number, name: string): number {
    assertFinite(value, name);
    if (!Number.isInteger(value)) {
        throw new RangeError(`${name} must be an integer between 1 and 10 (received ${value})`);
    }
    if (value < 1 || value > 10) {
        throw new RangeError(`${name} must be between 1 and 10 (received ${value})`);
    }
    return value;
}

export interface FmeaRatingsInput {
    severity: number;
    occurrence: number;
    detection: number;
}

export interface FmeaRpnResult {
    severity: number;
    occurrence: number;
    detection: number;
    rpn: number;
    priority: FmeaPriority;
    /** Linear 0-100 scaling of RPN/1000 (not a probability or confidence score). */
    normalizedRpn100: number;
}

/**
 * Deterministic FMEA Risk Priority Number: RPN = Severity × Occurrence × Detection.
 * Valid RPN range: 1 to 1000.
 */
export function calculateFmeaRpn(ratings: FmeaRatingsInput): FmeaRpnResult {
    if (!ratings || typeof ratings !== 'object') {
        throw new TypeError('FMEA ratings must be an object');
    }
    const severity = validateFmeaRating(ratings.severity, 'severity');
    const occurrence = validateFmeaRating(ratings.occurrence, 'occurrence');
    const detection = validateFmeaRating(ratings.detection, 'detection');

    const rpn = assertFinite(severity * occurrence * detection, 'rpn');
    const priority = classifyFmeaPriority(rpn);
    const normalizedRpn100 = roundTo(safePercentage(rpn, 1000), 0);

    return {
        severity,
        occurrence,
        detection,
        rpn,
        priority,
        normalizedRpn100,
    };
}

export interface FmeaAssessmentProposal {
    failureMode?: unknown;
    failureEffect?: unknown;
    potentialCause?: unknown;
    severity?: unknown;
    severityRationale?: unknown;
    occurrence?: unknown;
    occurrenceRationale?: unknown;
    detection?: unknown;
    detectionRationale?: unknown;
    sourceReferences?: unknown;
}

export type FmeaAssessmentResult =
    | {
          available: true;
          failureMode: string;
          failureEffect: string;
          potentialCause: string;
          severity: number;
          severityRationale: string;
          occurrence: number;
          occurrenceRationale: string;
          detection: number;
          detectionRationale: string;
          sourceReferences: string[];
          rpn: number;
          priority: FmeaPriority;
          normalizedRpn100: number;
      }
    | {
          available: false;
          failureMode: string | null;
          reason: string;
          missingOrInvalidFields: string[];
      };

function nonEmptyString(val: unknown): string | null {
    if (typeof val !== 'string') return null;
    const trimmed = val.trim();
    return trimmed.length > 0 ? trimmed : null;
}

/**
 * Validates an untrusted FMEA proposal (e.g., from an LLM or external payload)
 * and computes RPN deterministically. Never invents missing ratings or evidence.
 */
export function assessFmeaItem(proposal: FmeaAssessmentProposal | null | undefined): FmeaAssessmentResult {
    if (!proposal || typeof proposal !== 'object') {
        return {
            available: false,
            failureMode: null,
            reason: 'Insufficient FMEA data: proposal object is missing.',
            missingOrInvalidFields: ['proposal'],
        };
    }

    const missingOrInvalidFields: string[] = [];
    const failureMode = nonEmptyString(proposal.failureMode);
    const failureEffect = nonEmptyString(proposal.failureEffect);
    const potentialCause = nonEmptyString(proposal.potentialCause);
    const severityRationale = nonEmptyString(proposal.severityRationale);
    const occurrenceRationale = nonEmptyString(proposal.occurrenceRationale);
    const detectionRationale = nonEmptyString(proposal.detectionRationale);

    if (!failureMode) missingOrInvalidFields.push('failureMode');
    if (!failureEffect) missingOrInvalidFields.push('failureEffect');
    if (!potentialCause) missingOrInvalidFields.push('potentialCause');
    if (!severityRationale) missingOrInvalidFields.push('severityRationale');
    if (!occurrenceRationale) missingOrInvalidFields.push('occurrenceRationale');
    if (!detectionRationale) missingOrInvalidFields.push('detectionRationale');

    let ratingsResult: FmeaRpnResult | null = null;
    const tryRating = (val: unknown, field: string): number | null => {
        try {
            return validateFmeaRating(val as number, field);
        } catch {
            missingOrInvalidFields.push(field);
            return null;
        }
    };

    const s = tryRating(proposal.severity, 'severity');
    const o = tryRating(proposal.occurrence, 'occurrence');
    const d = tryRating(proposal.detection, 'detection');

    if (missingOrInvalidFields.length > 0 || s === null || o === null || d === null) {
        return {
            available: false,
            failureMode,
            reason: `Insufficient or invalid FMEA data: ${missingOrInvalidFields.join(', ')}.`,
            missingOrInvalidFields,
        };
    }

    ratingsResult = calculateFmeaRpn({ severity: s, occurrence: o, detection: d });

    const sourceReferences = Array.isArray(proposal.sourceReferences)
        ? proposal.sourceReferences
              .filter((ref): ref is string => typeof ref === 'string' && ref.trim().length > 0)
              .map(ref => ref.trim())
        : [];

    return {
        available: true,
        failureMode: failureMode!,
        failureEffect: failureEffect!,
        potentialCause: potentialCause!,
        severity: ratingsResult.severity,
        severityRationale: severityRationale!,
        occurrence: ratingsResult.occurrence,
        occurrenceRationale: occurrenceRationale!,
        detection: ratingsResult.detection,
        detectionRationale: detectionRationale!,
        sourceReferences,
        rpn: ratingsResult.rpn,
        priority: ratingsResult.priority,
        normalizedRpn100: ratingsResult.normalizedRpn100,
    };
}

export interface FmeaRegisterSummary {
    available: boolean;
    items: FmeaAssessmentResult[];
    availableCount: number;
    unavailableCount: number;
    maxRpn: number | null;
    meanRpn: number | null;
    highestPriority: FmeaPriority | null;
}

/**
 * Evaluates a list of FMEA proposals and computes aggregate register metrics
 * strictly from valid items (never fabricates scores from invalid items).
 */
export function assessFmeaRegister(
    proposals: readonly FmeaAssessmentProposal[] | null | undefined
): FmeaRegisterSummary {
    if (!Array.isArray(proposals) || proposals.length === 0) {
        return {
            available: false,
            items: [],
            availableCount: 0,
            unavailableCount: 0,
            maxRpn: null,
            meanRpn: null,
            highestPriority: null,
        };
    }

    const items = proposals.map(p => assessFmeaItem(p));
    const validItems = items.filter((item): item is Extract<FmeaAssessmentResult, { available: true }> => item.available);

    if (validItems.length === 0) {
        return {
            available: false,
            items,
            availableCount: 0,
            unavailableCount: items.length,
            maxRpn: null,
            meanRpn: null,
            highestPriority: null,
        };
    }

    const rpns = validItems.map(i => i.rpn);
    const { max } = minMaxRange(rpns);
    const meanRpn = roundTo(arithmeticMean(rpns), 2);

    return {
        available: true,
        items,
        availableCount: validItems.length,
        unavailableCount: items.length - validItems.length,
        maxRpn: max,
        meanRpn,
        highestPriority: classifyFmeaPriority(max),
    };
}
