/* ═══════════════════════════════════════════════════════════════════════════
   Q-SIMUTRON — Stage 13: Claim Grounding & Critic/Verifier Bridge
   - Attaches source citations to material factual claims
   - Distinguishes source-backed claims from model interpretations
   - Bridges customer-document & public evidence into Stage 5 Critic/Verifier
   - Never bypasses or overwrites Stage 5 Critic/Verifier results
   ═══════════════════════════════════════════════════════════════════════════ */

import type { BloombergOutput } from '../../agents/bloombergAgent.js';
import type { BlackRockOutput } from '../../agents/blackrockAgent.js';
import type { VanguardOutput } from '../../agents/vanguardAgent.js';
import type { VerifiableSource } from '../criticVerifier.js';
import type { EvidenceBundle, GroundedClaimAnnotation } from './types.js';

function tokenize(text: string): string[] {
    return text
        .toLowerCase()
        .replace(/[^a-z0-9\s]/g, ' ')
        .split(/\s+/)
        .filter((t) => t.length >= 4);
}

function findMatchingCitations(claimText: string, bundle: EvidenceBundle) {
    const claimTokens = new Set(tokenize(claimText));
    if (claimTokens.size === 0) return [];

    const matched: Array<{
        citationLabel: string;
        sourceReference: string;
        metricKey: string | null;
    }> = [];

    for (let i = 0; i < bundle.items.length; i += 1) {
        const item = bundle.items[i];
        const citation = bundle.citations[i];
        const itemTokens = tokenize(`${item.title} ${item.excerpt}`);
        let overlap = 0;
        for (const tok of claimTokens) {
            if (itemTokens.includes(tok)) overlap += 1;
        }
        if (overlap >= 2 || (claimTokens.size <= 3 && overlap >= 1)) {
            matched.push({
                citationLabel: citation?.citationLabel ?? `Source ${i + 1}`,
                sourceReference: item.sourceReference,
                metricKey: item.metricKey,
            });
        }
    }
    return matched;
}

export function buildVerifiableSourcesFromBundle(bundle: EvidenceBundle): VerifiableSource[] {
    return bundle.items
        .filter((item) => item.classification !== 'MISSING')
        .map((item) => ({
            url: item.provenance.sourceUrl ?? `internal://document/${item.sourceIdentifier}`,
            title: item.sourceReference,
            content: item.excerpt,
            accessible: true,
            provenance: item.provenance,
        }));
}

export function annotateGroundedClaims(params: {
    bloomberg: BloombergOutput;
    blackrock: BlackRockOutput;
    vanguard: VanguardOutput;
    composites: {
        competitor_threat: number;
        volatility_index: number;
        market_score: number;
    };
    bundle: EvidenceBundle;
}): GroundedClaimAnnotation[] {
    const annotations: GroundedClaimAnnotation[] = [];
    const conflictMetrics = new Set(params.bundle.conflicts.map((c) => c.metricKey.toLowerCase()));

    // 1. Deterministic composite metrics
    annotations.push(
        {
            claimId: 'composite-competitor-threat',
            agent: 'SimulationComposites',
            claim: `Competitor Threat is ${params.composites.competitor_threat}/100`,
            origin: 'deterministic_calculation',
            supported: true,
            citationLabels: [],
            sourceReferences: ['Deterministic formula: computeMorningSimulationMetrics'],
            hasUnresolvedConflict: false,
            limitations: [],
        },
        {
            claimId: 'composite-volatility-index',
            agent: 'SimulationComposites',
            claim: `Volatility Index is ${params.composites.volatility_index}/100`,
            origin: 'deterministic_calculation',
            supported: true,
            citationLabels: [],
            sourceReferences: ['Deterministic formula: computeMorningSimulationMetrics'],
            hasUnresolvedConflict: false,
            limitations: [],
        },
        {
            claimId: 'composite-market-score',
            agent: 'SimulationComposites',
            claim: `Market Score is ${params.composites.market_score}/100`,
            origin: 'deterministic_calculation',
            supported: true,
            citationLabels: [],
            sourceReferences: ['Deterministic formula: computeMorningSimulationMetrics'],
            hasUnresolvedConflict: false,
            limitations: [],
        }
    );

    // 2. Bloomberg headline + factual threat signals
    const rawClaims: Array<{ id: string; agent: string; text: string }> = [
        { id: 'bloomberg-headline', agent: 'BloombergAgent', text: params.bloomberg.headline },
        ...(params.bloomberg.threats ?? []).map((t, idx) => ({
            id: `bloomberg-threat-${idx + 1}`,
            agent: 'BloombergAgent',
            text: t.signal,
        })),
        ...(params.blackrock.ripple_effects ?? []).map((r, idx) => ({
            id: `blackrock-ripple-${idx + 1}`,
            agent: 'BlackRockAgent',
            text: r,
        })),
        ...(params.vanguard.actions ?? []).map((a, idx) => ({
            id: `vanguard-action-${idx + 1}`,
            agent: 'VanguardAgent',
            text: `${a.step}: ${a.rationale}`,
        })),
    ];

    for (const c of rawClaims) {
        if (!c.text || !c.text.trim()) continue;
        const matches = findMatchingCitations(c.text, params.bundle);
        const supported = matches.length > 0;
        const hasUnresolvedConflict = matches.some(
            (m) => m.metricKey && conflictMetrics.has(m.metricKey.toLowerCase())
        );

        annotations.push({
            claimId: c.id,
            agent: c.agent,
            claim: c.text,
            origin: supported ? 'source_backed' : 'model_interpretation',
            supported,
            citationLabels: matches.map((m) => m.citationLabel),
            sourceReferences: matches.map((m) => m.sourceReference),
            hasUnresolvedConflict,
            limitations: [
                ...(supported ? [] : ['No direct supporting excerpt found in retrieved evidence; treated as model interpretation.']),
                ...(hasUnresolvedConflict ? ['References a metric with an unresolved conflict across retrieved sources.'] : []),
            ],
        });
    }

    return annotations;
}
