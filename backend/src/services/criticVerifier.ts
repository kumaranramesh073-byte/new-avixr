/* ═══════════════════════════════════════════════════════════════════════════
   Q-SIMUTRON — Stage 5: Independent Critic / Verifier Service
   Verifies factual claims, deterministic arithmetic, source grounding, and
   cross-agent contradictions without fabricating evidence or rewriting outputs.
   - Reuses Stage 2 (`utils/math.ts`) and Stage 4 (`utils/fmea.ts`) utilities.
   - Never marks unsupported or uncertain claims as VERIFIED.
   ═══════════════════════════════════════════════════════════════════════════ */

import {
    assertFinite,
    computeMorningSimulationMetrics,
} from '../utils/math.js';
import { calculateFmeaRpn, type FmeaAssessmentResult } from '../utils/fmea.js';
import {
    sanitizeProvenanceUrl,
    type EvidenceProvenanceRecord,
} from '../utils/provenance.js';
import type { BloombergOutput } from '../agents/bloombergAgent.js';
import type { BlackRockOutput } from '../agents/blackrockAgent.js';
import type { VanguardOutput } from '../agents/vanguardAgent.js';

export type VerificationStatus =
    | 'VERIFIED'
    | 'PARTIALLY_VERIFIED'
    | 'UNSUPPORTED'
    | 'CONTRADICTORY'
    | 'UNVERIFIABLE';

export const VERIFICATION_STATUS_DEFINITIONS: Record<VerificationStatus, string> = {
    VERIFIED:
        'Claim is supported by accessible retrieved evidence and/or passes all deterministic numerical checks with no contradictions.',
    PARTIALLY_VERIFIED:
        'Claim passes partial checks or has partial source support, but lacks complete verification for all sub-details.',
    UNSUPPORTED:
        'Claim asserts a factual or numerical statement without supporting retrieved evidence or cites an unverified/missing source.',
    CONTRADICTORY:
        'Claim directly conflicts with retrieved source content, deterministic recalculation, or another agent under matching scope, unit, and period.',
    UNVERIFIABLE:
        'Insufficient evidence or missing formula inputs prevent verification; uncertainty is never promoted to VERIFIED.',
};

export type ClaimType = 'factual' | 'numerical' | 'fmea' | 'composite' | 'strategic';

export interface VerifiableSource {
    url: string;
    title?: string;
    content?: string;
    accessible?: boolean;
    provenance?: EvidenceProvenanceRecord;
}

export interface NumericalFormulaCheck {
    kind: 'morning_composites' | 'fmea_rpn' | 'exact_value';
    inputs?: Record<string, number>;
    expected?: number;
    actual?: number;
    passed?: boolean;
}

export interface VerifiableClaim {
    id: string;
    agent: string;
    claim: string;
    claimType: ClaimType;
    metricKey?: string;
    numericValue?: number;
    unit?: string;
    scope?: string;
    timePeriod?: string;
    assumptions?: string;
    sourceUrls?: string[];
    numericalCheck?: NumericalFormulaCheck;
}

export interface ClaimVerificationResult {
    claimId: string;
    originalClaim: string;
    claimType: ClaimType;
    agent: string;
    status: VerificationStatus;
    supportingEvidence: string[];
    contradictingEvidence: string[];
    numericalChecks: string[];
    explanation: string;
    missingInformation: string[];
    verifiedAt: string;
}

export interface CrossAgentContradiction {
    metricKey: string;
    claims: Array<{
        claimId: string;
        agent: string;
        claim: string;
        numericValue?: number;
        unit?: string;
        scope?: string;
        timePeriod?: string;
    }>;
    isGenuineContradiction: boolean;
    reason: string;
}

export interface CriticVerificationReport {
    available: boolean;
    verifiedAt: string;
    summary: {
        totalClaims: number;
        verifiedCount: number;
        partiallyVerifiedCount: number;
        unsupportedCount: number;
        contradictoryCount: number;
        unverifiableCount: number;
    };
    results: ClaimVerificationResult[];
    crossAgentContradictions: CrossAgentContradiction[];
    limitations: string[];
    provenanceSummary?: {
        totalRecords: number;
        retrievedCount: number;
        freshCount: number;
        staleCount: number;
        unknownFreshnessCount: number;
        inaccessibleCount: number;
    };
}

export interface CriticVerificationRequest {
    claims: VerifiableClaim[];
    sources?: VerifiableSource[];
    provenance?: EvidenceProvenanceRecord[];
}

function normalizeUrl(url: string): string {
    return sanitizeProvenanceUrl(url).normalizedUrl ?? url.trim().replace(/\/+$/, '').toLowerCase();
}

function hasNegationConflict(claim: string, sourceContent: string): boolean {
    const c = claim.toLowerCase();
    const s = sourceContent.toLowerCase();
    const pairs: Array<[RegExp, RegExp]> = [
        [/\bincreased\b|\brose\b|\bgrowth\b|\bup\b/, /\bdecreased\b|\bfell\b|\bdeclined\b|\bdown\b/],
        [/\bdecreased\b|\bfell\b|\bdeclined\b|\bdown\b/, /\bincreased\b|\brose\b|\bgrowth\b|\bup\b/],
        [/\bprofitable\b|\bprofit\b/, /\bloss\b|\bunprofitable\b/],
    ];
    return pairs.some(([a, b]) => a.test(c) && b.test(s));
}

function extractFiniteNumbers(text: string): number[] {
    const matches = text.match(/-?\d+(?:,\d{3})*(?:\.\d+)?/g);
    if (!matches) return [];
    const nums: number[] = [];
    for (const raw of matches) {
        const parsed = Number(raw.replace(/,/g, ''));
        if (Number.isFinite(parsed)) nums.push(parsed);
    }
    return nums;
}

function verifySingleNumericalCheck(
    claim: VerifiableClaim,
    citedSources: VerifiableSource[] = []
): {
    statusOverride?: VerificationStatus;
    checks: string[];
    contradictions: string[];
    missing: string[];
} {
    const checks: string[] = [];
    const contradictions: string[] = [];
    const missing: string[] = [];

    if (claim.numericValue !== undefined) {
        try {
            assertFinite(claim.numericValue, `${claim.id}.numericValue`);
            if (!claim.unit) {
                missing.push('unit');
            }
        } catch {
            contradictions.push(`Non-finite numericValue (${String(claim.numericValue)})`);
            return { statusOverride: 'CONTRADICTORY', checks, contradictions, missing };
        }
    }

    const nc = claim.numericalCheck;
    if (!nc) {
        if (claim.numericValue !== undefined && citedSources.length > 0) {
            const sourceNumbers = citedSources.flatMap(s =>
                typeof s.content === 'string' ? extractFiniteNumbers(s.content) : []
            );
            if (sourceNumbers.length > 0) {
                const tol = Math.max(0.01, Math.abs(claim.numericValue) * 1e-3);
                const matched = sourceNumbers.some(n => Math.abs(n - claim.numericValue!) <= tol);
                if (!matched) {
                    contradictions.push(
                        `Reported numericValue (${claim.numericValue}) does not match any number in cited source content.`
                    );
                    return { statusOverride: 'CONTRADICTORY', checks, contradictions, missing };
                }
                checks.push(`Free-text numeric cross-check matched ${claim.numericValue} in cited source content.`);
            }
        }
        return { checks, contradictions, missing };
    }

    if (nc.kind === 'morning_composites') {
        const mv = nc.inputs?.marketVelocity;
        const rpn = nc.inputs?.rpn;
        const ss = nc.inputs?.stabilityScore;
        if (mv === undefined || rpn === undefined || ss === undefined || nc.actual === undefined) {
            missing.push('morning_composites inputs or actual value');
            return { statusOverride: 'UNVERIFIABLE', checks, contradictions, missing };
        }
        try {
            const recalc = computeMorningSimulationMetrics({
                marketVelocity: mv,
                rpn,
                stabilityScore: ss,
            });
            const expected =
                claim.metricKey === 'competitor_threat'
                    ? recalc.competitorThreat
                    : claim.metricKey === 'volatility_index'
                      ? recalc.volatilityIndex
                      : recalc.marketScore;
            if (nc.actual === expected) {
                checks.push(`Recalculated ${claim.metricKey || 'composite'} = ${expected} (matches actual ${nc.actual}).`);
                return { statusOverride: 'VERIFIED', checks, contradictions, missing };
            }
            contradictions.push(
                `Deterministic recalculation of ${claim.metricKey || 'composite'} yielded ${expected}, contradicting reported ${nc.actual}.`
            );
            return { statusOverride: 'CONTRADICTORY', checks, contradictions, missing };
        } catch (err: any) {
            contradictions.push(`Numerical validation failed: ${err.message}`);
            return { statusOverride: 'CONTRADICTORY', checks, contradictions, missing };
        }
    }

    if (nc.kind === 'fmea_rpn') {
        const s = nc.inputs?.severity;
        const o = nc.inputs?.occurrence;
        const d = nc.inputs?.detection;
        if (s === undefined || o === undefined || d === undefined || nc.actual === undefined) {
            missing.push('FMEA S/O/D inputs or actual RPN');
            return { statusOverride: 'UNVERIFIABLE', checks, contradictions, missing };
        }
        try {
            const recalc = calculateFmeaRpn({ severity: s, occurrence: o, detection: d });
            if (nc.actual === recalc.rpn) {
                checks.push(`Recalculated FMEA RPN = ${s}x${o}x${d} = ${recalc.rpn} (${recalc.priority}).`);
                return { statusOverride: 'VERIFIED', checks, contradictions, missing };
            }
            contradictions.push(`FMEA RPN ${nc.actual} contradicts SxOxD = ${recalc.rpn}.`);
            return { statusOverride: 'CONTRADICTORY', checks, contradictions, missing };
        } catch (err: any) {
            contradictions.push(`FMEA validation failed: ${err.message}`);
            return { statusOverride: 'CONTRADICTORY', checks, contradictions, missing };
        }
    }

    if (nc.kind === 'exact_value') {
        if (nc.expected === undefined || nc.actual === undefined) {
            missing.push('expected or actual numeric value');
            return { statusOverride: 'UNVERIFIABLE', checks, contradictions, missing };
        }
        try {
            assertFinite(nc.expected, 'expected');
            assertFinite(nc.actual, 'actual');
            if (nc.actual === nc.expected) {
                checks.push(`Numeric value ${nc.actual} matches expected ${nc.expected}.`);
                return { statusOverride: 'VERIFIED', checks, contradictions, missing };
            }
            contradictions.push(`Reported ${nc.actual} contradicts expected ${nc.expected}.`);
            return { statusOverride: 'CONTRADICTORY', checks, contradictions, missing };
        } catch (err: any) {
            contradictions.push(`Numeric comparison failed: ${err.message}`);
            return { statusOverride: 'CONTRADICTORY', checks, contradictions, missing };
        }
    }

    return { checks, contradictions, missing };
}

/**
 * Independently verifies structured claims against retrieved sources, deterministic
 * math/FMEA formulas, and cross-agent consistency.
 */
export function verifyClaims(request: CriticVerificationRequest): CriticVerificationReport {
    const verifiedAt = new Date().toISOString();
    const claims = Array.isArray(request?.claims) ? request.claims : [];
    const sources = Array.isArray(request?.sources) ? request.sources : [];

    if (claims.length === 0) {
        return {
            available: false,
            verifiedAt,
            summary: {
                totalClaims: 0,
                verifiedCount: 0,
                partiallyVerifiedCount: 0,
                unsupportedCount: 0,
                contradictoryCount: 0,
                unverifiableCount: 0,
            },
            results: [],
            crossAgentContradictions: [],
            limitations: ['No verifiable claims were supplied to the Critic Verifier.'],
        };
    }

    const sourceByUrl = new Map<string, VerifiableSource>();
    for (const s of sources) {
        if (s && typeof s.url === 'string' && s.url.trim()) {
            sourceByUrl.set(normalizeUrl(s.url), s);
        }
    }

    const results: ClaimVerificationResult[] = [];
    const limitations: string[] = [];
    if (sources.length === 0) {
        limitations.push('No retrieved external sources were supplied; factual claims cannot be externally grounded.');
    }

    for (const claim of claims) {
        const supportingEvidence: string[] = [];
        const contradictingEvidence: string[] = [];
        const missingInformation: string[] = [];

        const citedUrls = Array.isArray(claim.sourceUrls)
            ? claim.sourceUrls.filter(u => typeof u === 'string' && u.trim().length > 0)
            : [];
        const citedAccessibleSources = sources.filter(
            s => s.accessible !== false && citedUrls.includes(s.url)
        );

        const numRes = verifySingleNumericalCheck(claim, citedAccessibleSources);
        contradictingEvidence.push(...numRes.contradictions);
        missingInformation.push(...numRes.missing);

        let inaccessibleOrMissingSource = false;
        let hasMatchedSource = false;

        for (const url of citedUrls) {
            const matched = sourceByUrl.get(normalizeUrl(url));
            if (!matched) {
                inaccessibleOrMissingSource = true;
                missingInformation.push(`Cited source not found in retrieved evidence: ${url}`);
                continue;
            }
            if (matched.accessible === false) {
                inaccessibleOrMissingSource = true;
                missingInformation.push(`Cited source is inaccessible: ${url}`);
                continue;
            }
            hasMatchedSource = true;
            if (matched.content && hasNegationConflict(claim.claim, matched.content)) {
                contradictingEvidence.push(`Source ${matched.url} content conflicts with claim.`);
            } else {
                supportingEvidence.push(matched.url);
            }
        }

        let status: VerificationStatus;
        let explanation: string;

        if (contradictingEvidence.length > 0 || numRes.statusOverride === 'CONTRADICTORY') {
            status = 'CONTRADICTORY';
            explanation = contradictingEvidence.join(' ');
        } else if (numRes.statusOverride === 'VERIFIED') {
            if (citedUrls.length > 0 && inaccessibleOrMissingSource) {
                status = 'PARTIALLY_VERIFIED';
                explanation = `${numRes.checks.join(' ')} However, some cited sources were missing or inaccessible.`;
            } else {
                status = 'VERIFIED';
                explanation = numRes.checks.join(' ');
            }
        } else if (numRes.statusOverride === 'UNVERIFIABLE') {
            status = 'UNVERIFIABLE';
            explanation = `Cannot verify numerical calculation due to missing inputs: ${missingInformation.join(', ')}.`;
        } else if (claim.claimType === 'factual') {
            if (hasMatchedSource && !inaccessibleOrMissingSource) {
                status = 'VERIFIED';
                explanation = `Supported by ${supportingEvidence.length} accessible retrieved source(s).`;
            } else if (hasMatchedSource && inaccessibleOrMissingSource) {
                status = 'PARTIALLY_VERIFIED';
                explanation = 'Partially supported, but at least one cited source is missing or inaccessible.';
            } else if (citedUrls.length > 0) {
                status = 'UNSUPPORTED';
                explanation = 'All cited source references are missing from retrieved evidence or inaccessible.';
            } else {
                status = 'UNSUPPORTED';
                explanation = 'Factual claim has no supporting source references.';
                missingInformation.push('sourceUrls');
            }
        } else if (claim.numericValue !== undefined && numRes.checks.length === 0) {
            status = hasMatchedSource ? 'VERIFIED' : 'UNVERIFIABLE';
            explanation = hasMatchedSource
                ? `Numeric claim supported by retrieved source(s).`
                : 'Numeric value is finite, but no retrieved source or deterministic formula was provided to verify it.';
            if (!hasMatchedSource) missingInformation.push('retrieved source or formula inputs');
        } else {
            status = hasMatchedSource ? 'VERIFIED' : 'UNVERIFIABLE';
            explanation = hasMatchedSource
                ? 'Supported by retrieved evidence.'
                : 'Insufficient evidence to independently verify claim.';
        }

        results.push({
            claimId: claim.id,
            originalClaim: claim.claim,
            claimType: claim.claimType,
            agent: claim.agent,
            status,
            supportingEvidence,
            contradictingEvidence,
            numericalChecks: numRes.checks,
            explanation,
            missingInformation: Array.from(new Set(missingInformation)),
            verifiedAt,
        });
    }

    // Cross-agent contradiction detection
    const crossAgentContradictions: CrossAgentContradiction[] = [];
    const byMetric = new Map<string, VerifiableClaim[]>();
    for (const c of claims) {
        if (c.metricKey && c.numericValue !== undefined && Number.isFinite(c.numericValue)) {
            const arr = byMetric.get(c.metricKey) ?? [];
            arr.push(c);
            byMetric.set(c.metricKey, arr);
        }
    }

    for (const [metricKey, group] of byMetric.entries()) {
        const distinctAgents = new Set(group.map(g => g.agent));
        if (distinctAgents.size < 2) continue;

        const first = group[0];
        for (let i = 1; i < group.length; i++) {
            const other = group[i];
            if (other.agent === first.agent) continue;

            const unitMatch = (first.unit || '') === (other.unit || '');
            const scopeMatch = (first.scope || '') === (other.scope || '');
            const periodMatch = (first.timePeriod || '') === (other.timePeriod || '');

            if (first.numericValue !== other.numericValue) {
                const isGenuine = unitMatch && scopeMatch && periodMatch;
                crossAgentContradictions.push({
                    metricKey,
                    claims: [first, other].map(x => ({
                        claimId: x.id,
                        agent: x.agent,
                        claim: x.claim,
                        numericValue: x.numericValue,
                        unit: x.unit,
                        scope: x.scope,
                        timePeriod: x.timePeriod,
                    })),
                    isGenuineContradiction: isGenuine,
                    reason: isGenuine
                        ? `Conflicting values (${first.numericValue} vs ${other.numericValue}) for '${metricKey}' under matching unit/scope/period.`
                        : `Values differ (${first.numericValue} vs ${other.numericValue}), but differ in unit (${first.unit || 'unspecified'} vs ${other.unit || 'unspecified'}), scope (${first.scope || 'unspecified'} vs ${other.scope || 'unspecified'}), or period (${first.timePeriod || 'unspecified'} vs ${other.timePeriod || 'unspecified'}).`,
                });

                if (isGenuine) {
                    for (const r of results) {
                        if (r.claimId === first.id || r.claimId === other.id) {
                            r.status = 'CONTRADICTORY';
                            r.contradictingEvidence.push(
                                `Conflicts with ${r.claimId === first.id ? other.agent : first.agent} on '${metricKey}'.`
                            );
                            r.explanation = `${r.explanation} Cross-agent contradiction detected on '${metricKey}'.`.trim();
                        }
                    }
                }
            }
        }
    }

    const summary = {
        totalClaims: results.length,
        verifiedCount: results.filter(r => r.status === 'VERIFIED').length,
        partiallyVerifiedCount: results.filter(r => r.status === 'PARTIALLY_VERIFIED').length,
        unsupportedCount: results.filter(r => r.status === 'UNSUPPORTED').length,
        contradictoryCount: results.filter(r => r.status === 'CONTRADICTORY').length,
        unverifiableCount: results.filter(r => r.status === 'UNVERIFIABLE').length,
    };

    const provRecords: EvidenceProvenanceRecord[] = [
        ...(Array.isArray(request?.provenance) ? request.provenance : []),
        ...sources.map(s => s.provenance).filter((p): p is EvidenceProvenanceRecord => Boolean(p)),
    ];
    const staleCount = provRecords.filter(p => p.freshness.status === 'stale').length;
    if (staleCount > 0) {
        limitations.push(`${staleCount} provenance record(s) are stale relative to freshness thresholds.`);
    }
    const provenanceSummary =
        provRecords.length > 0
            ? {
                  totalRecords: provRecords.length,
                  retrievedCount: provRecords.filter(p => p.retrievalStatus === 'retrieved').length,
                  freshCount: provRecords.filter(p => p.freshness.status === 'fresh').length,
                  staleCount,
                  unknownFreshnessCount: provRecords.filter(p => p.freshness.status === 'unknown').length,
                  inaccessibleCount: provRecords.filter(
                      p => p.retrievalStatus === 'inaccessible' || p.retrievalStatus === 'failed'
                  ).length,
              }
            : undefined;

    return {
        available: true,
        verifiedAt,
        summary,
        results,
        crossAgentContradictions,
        limitations,
        ...(provenanceSummary ? { provenanceSummary } : {}),
    };
}

/**
 * Verifies Morning Briefing simulation outputs (Stage 2 composites + Stage 4 FMEA +
 * headline/threat grounding against retrieved search sources).
 */
export function verifyMorningSimulation(params: {
    bloomberg: BloombergOutput;
    blackrock: BlackRockOutput;
    vanguard: VanguardOutput;
    composites: {
        competitor_threat: number;
        volatility_index: number;
        market_score: number;
    };
    sources?: VerifiableSource[];
}): CriticVerificationReport {
    const claims: VerifiableClaim[] = [
        {
            id: 'composite-competitor-threat',
            agent: 'SimulationComposites',
            claim: `Competitor Threat is ${params.composites.competitor_threat}/100`,
            claimType: 'composite',
            metricKey: 'competitor_threat',
            numericValue: params.composites.competitor_threat,
            unit: '/100',
            numericalCheck: {
                kind: 'morning_composites',
                inputs: {
                    marketVelocity: params.bloomberg.market_velocity,
                    rpn: params.blackrock.rpn,
                    stabilityScore: params.vanguard.stability_score,
                },
                actual: params.composites.competitor_threat,
            },
        },
        {
            id: 'composite-volatility-index',
            agent: 'SimulationComposites',
            claim: `Volatility Index is ${params.composites.volatility_index}/100`,
            claimType: 'composite',
            metricKey: 'volatility_index',
            numericValue: params.composites.volatility_index,
            unit: '/100',
            numericalCheck: {
                kind: 'morning_composites',
                inputs: {
                    marketVelocity: params.bloomberg.market_velocity,
                    rpn: params.blackrock.rpn,
                    stabilityScore: params.vanguard.stability_score,
                },
                actual: params.composites.volatility_index,
            },
        },
        {
            id: 'composite-market-score',
            agent: 'SimulationComposites',
            claim: `Market Score is ${params.composites.market_score}/100`,
            claimType: 'composite',
            metricKey: 'market_score',
            numericValue: params.composites.market_score,
            unit: '/100',
            numericalCheck: {
                kind: 'morning_composites',
                inputs: {
                    marketVelocity: params.bloomberg.market_velocity,
                    rpn: params.blackrock.rpn,
                    stabilityScore: params.vanguard.stability_score,
                },
                actual: params.composites.market_score,
            },
        },
    ];

    if (params.blackrock.fmea?.available) {
        params.blackrock.fmea.items.forEach((item: FmeaAssessmentResult, idx: number) => {
            if (item.available) {
                claims.push({
                    id: `fmea-item-${idx + 1}`,
                    agent: 'BlackRockAgent',
                    claim: `FMEA '${item.failureMode}' RPN is ${item.rpn} (${item.priority})`,
                    claimType: 'fmea',
                    numericValue: item.rpn,
                    unit: 'RPN(1-1000)',
                    sourceUrls: item.sourceReferences,
                    numericalCheck: {
                        kind: 'fmea_rpn',
                        inputs: {
                            severity: item.severity,
                            occurrence: item.occurrence,
                            detection: item.detection,
                        },
                        actual: item.rpn,
                    },
                });
            }
        });
    }

    if (Array.isArray(params.bloomberg.threats)) {
        params.bloomberg.threats.forEach((t, idx) => {
            claims.push({
                id: `bloomberg-threat-${idx + 1}`,
                agent: 'BloombergAgent',
                claim: t.signal,
                claimType: 'factual',
                sourceUrls: [],
            });
        });
    }

    return verifyClaims({
        claims,
        sources: params.sources ?? [],
    });
}
