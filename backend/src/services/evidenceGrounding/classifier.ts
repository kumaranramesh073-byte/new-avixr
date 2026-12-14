/* ═══════════════════════════════════════════════════════════════════════════
   Q-SIMUTRON — Stage 13: Evidence Classification & Conflict Detection
   - Transparent, rule-based confidence classification (never arbitrary numbers)
   - Detects numeric conflicts across customer docs, public filings & sources
   - Preserves conflicting source references without picking favorable values
   ═══════════════════════════════════════════════════════════════════════════ */

import crypto from 'node:crypto';
import type {
    EvidenceClassificationStatus,
    EvidenceConfidenceLevel,
    EvidenceConflict,
    EvidenceItem,
    EvidenceNumericObservation,
} from './types.js';

export function deriveEvidenceConfidence(classification: EvidenceClassificationStatus): {
    confidenceLevel: EvidenceConfidenceLevel;
    confidenceRule: string;
} {
    switch (classification) {
        case 'VERIFIED':
            return {
                confidenceLevel: 'high',
                confidenceRule: 'Rule: Independently verified or deterministic evidence within freshness threshold.',
            };
        case 'RETRIEVED_UNVERIFIED':
            return {
                confidenceLevel: 'moderate',
                confidenceRule: 'Rule: Retrieved from authorized customer document or provider metadata within freshness threshold, but not independently cross-verified.',
            };
        case 'STALE':
            return {
                confidenceLevel: 'low',
                confidenceRule: 'Rule: Evidence exceeded its documented freshness threshold and may reflect outdated assumptions.',
            };
        case 'CONFLICTING':
            return {
                confidenceLevel: 'low',
                confidenceRule: 'Rule: Materially contradicts another retrieved source under matching metric/period; requires human review.',
            };
        case 'MISSING':
        default:
            return {
                confidenceLevel: 'insufficient',
                confidenceRule: 'Rule: Required evidence could not be retrieved or was unavailable.',
            };
    }
}

/**
 * Extracts explicit labeled numeric metrics from text only when formatted as
 * recognizable metric statements (e.g. "Revenue: $12.5M" or "EBITDA margin: 18%").
 * Used purely for conflict detection across retrieved sources, never to invent data.
 */
export function extractMetricObservationsFromText(
    text: string
): EvidenceNumericObservation[] {
    if (!text) return [];
    const observations: EvidenceNumericObservation[] = [];
    const patterns: Array<{ metricKey: string; regex: RegExp; defaultUnit: string }> = [
        {
            metricKey: 'revenue',
            regex: /\b(?:annual\s+)?revenue(?:\s+was|\s+is|\s*:)?\s*\$?\s*([\d,]+(?:\.\d+)?)\s*(B|billion|M|million|K|thousand)?\b/gi,
            defaultUnit: 'USD',
        },
        {
            metricKey: 'ebitda_margin',
            regex: /\bebitda\s+margin(?:\s+was|\s+is|\s*:)?\s*([\d]+(?:\.\d+)?)\s*%/gi,
            defaultUnit: '%',
        },
        {
            metricKey: 'gross_margin',
            regex: /\bgross\s+margin(?:\s+was|\s+is|\s*:)?\s*([\d]+(?:\.\d+)?)\s*%/gi,
            defaultUnit: '%',
        },
    ];

    for (const { metricKey, regex, defaultUnit } of patterns) {
        let match: RegExpExecArray | null;
        while ((match = regex.exec(text)) !== null) {
            const rawNum = Number.parseFloat(match[1].replace(/,/g, ''));
            if (!Number.isFinite(rawNum)) continue;
            const scaleToken = (match[2] || '').toLowerCase();
            let multiplier = 1;
            if (scaleToken === 'b' || scaleToken === 'billion') multiplier = 1_000_000_000;
            else if (scaleToken === 'm' || scaleToken === 'million') multiplier = 1_000_000;
            else if (scaleToken === 'k' || scaleToken === 'thousand') multiplier = 1_000;

            observations.push({
                metricKey,
                value: rawNum * multiplier,
                unit: defaultUnit,
            });
        }
    }

    return observations;
}

const CONFLICT_RELATIVE_TOLERANCE = 0.05; // 5% tolerance before flagging conflict

export function detectEvidenceConflicts(items: EvidenceItem[]): EvidenceConflict[] {
    const byMetric = new Map<string, EvidenceItem[]>();
    for (const item of items) {
        if (!item.numericObservation) continue;
        const key = `${item.numericObservation.metricKey}::${item.numericObservation.unit}`;
        const list = byMetric.get(key) ?? [];
        list.push(item);
        byMetric.set(key, list);
    }

    const conflicts: EvidenceConflict[] = [];

    for (const [, group] of byMetric.entries()) {
        if (group.length < 2) continue;

        const values = group.map((g) => g.numericObservation!.value);
        const minVal = Math.min(...values);
        const maxVal = Math.max(...values);
        const denom = Math.max(Math.abs(maxVal), Math.abs(minVal), 1);
        const relDiff = (maxVal - minVal) / denom;

        if (relDiff <= CONFLICT_RELATIVE_TOLERANCE) continue;

        const metricKey = group[0].numericObservation!.metricKey;
        const unit = group[0].numericObservation!.unit;

        for (const item of group) {
            item.classification = 'CONFLICTING';
            const conf = deriveEvidenceConfidence('CONFLICTING');
            item.confidenceLevel = conf.confidenceLevel;
            item.confidenceRule = conf.confidenceRule;
        }

        const hasPublic = group.some(
            (g) => g.sourceClass === 'financial_api' || g.sourceClass === 'public_intelligence'
        );
        const hasCustomer = group.some((g) => g.sourceClass === 'customer_document');

        const priorityRuleApplied =
            hasPublic && hasCustomer
                ? 'Preserved both sources for review: verified public financial filings and authorized internal documents differ materially; neither is silently discarded.'
                : 'Preserved all conflicting sources for review without selecting a favorable figure.';

        conflicts.push({
            conflictId: `conflict_${crypto.createHash('sha1').update(`${metricKey}:${group.map((g) => g.evidenceId).join(',')}`).digest('hex').slice(0, 12)}`,
            metricKey,
            unit,
            timePeriod: group[0].numericObservation?.timePeriod ?? null,
            description: `Conflicting values for ${metricKey} (${unit}): observed range ${minVal} to ${maxVal} (${(relDiff * 100).toFixed(1)}% divergence).`,
            conflictingSources: group.map((g) => ({
                evidenceId: g.evidenceId,
                sourceClass: g.sourceClass,
                sourceReference: g.sourceReference,
                value: g.numericObservation?.value,
                excerpt: g.excerpt.slice(0, 200),
                dataTimestamp: g.dataTimestamp,
            })),
            priorityRuleApplied,
            resolutionStatus: 'unresolved_review_required',
        });
    }

    return conflicts;
}
