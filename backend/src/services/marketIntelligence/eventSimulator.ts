/* ═══════════════════════════════════════════════════════════════════════════
   Q-SIMUTRON — "Simulate This Event" Workflow
   Passes a verified MarketEventCluster into the existing Q-Simutron
   simulation engine, deterministic mathematics, and Stage 5 Critic/Verifier.
   - Preserves original eventId and source citations
   - Never mutates real customer business data
   - Stores simulation history & uncertainty transparently
   ═══════════════════════════════════════════════════════════════════════════ */

import crypto from 'node:crypto';
import { scoreDecision, type DecisionScore } from '../../engines/decisionScoring.js';
import { runSimulation, type SimulationResult } from '../../engines/simulationEngine.js';
import { clampRange, computeMorningSimulationMetrics } from '../../utils/math.js';
import { verifyClaims } from '../criticVerifier.js';
import { scoreEventAgainstBusinessDna } from './dnaRelevanceEngine.js';
import type { MarketIntelligenceStore } from './store.js';
import type {
    EventSimulationRecord,
    ExtendedBusinessDNAProfile,
    MarketEventCluster,
    MarketTenantContext,
} from './types.js';

export interface EventSimulationDeps {
    store: MarketIntelligenceStore;
    runSimulationFn?: typeof runSimulation;
    scoreDecisionFn?: typeof scoreDecision;
}

export async function simulateMarketEvent(
    eventId: string,
    tenant: MarketTenantContext,
    dna: ExtendedBusinessDNAProfile,
    deps: EventSimulationDeps
): Promise<EventSimulationRecord> {
    if (!tenant.organizationId || !tenant.userId) {
        throw new Error('Authenticated organizationId and userId are required.');
    }

    const event: MarketEventCluster | null = await deps.store.getEventById(eventId);
    if (!event) {
        throw new Error(`Market event '${eventId}' not found.`);
    }
    if (event.organizationId && event.organizationId !== tenant.organizationId) {
        throw new Error('Cross-tenant access to market event denied.');
    }

    const relevance = scoreEventAgainstBusinessDna(event, dna);
    const hasThreatSignal = relevance.threats.length > 0;
    const marketVelocityInput = clampRange(
        Math.round(45 + event.sourceCount * 8 + relevance.relevanceScore * 0.25),
        10,
        95,
        'marketVelocityInput'
    );
    const riskSeverityInput = clampRange(
        Math.round(35 + (hasThreatSignal ? 25 : 5) + relevance.relevanceScore * 0.2),
        10,
        95,
        'riskSeverityInput'
    );
    const stabilityInput = clampRange(
        Math.round(75 - (hasThreatSignal ? 20 : 5) - (1 - event.evidenceConfidence) * 15),
        15,
        90,
        'stabilityInput'
    );

    const composites = computeMorningSimulationMetrics({
        marketVelocity: marketVelocityInput,
        rpn: riskSeverityInput,
        stabilityScore: stabilityInput,
    });

    const queryPrompt =
        `Analyze market event "${event.canonicalTitle}" (${event.category}) for ${dna.companyName} (${dna.industry}). ` +
        `Summary: ${event.summary}. Entities: ${event.entities.join(', ') || 'N/A'}. ` +
        `DNA relevance: ${relevance.relevanceScore}/100.`;

    const simFn = deps.runSimulationFn ?? runSimulation;
    const scoreFn = deps.scoreDecisionFn ?? scoreDecision;

    const eventContext = [
        {
            eventId: event.id,
            eventTitle: event.canonicalTitle,
            eventDate: event.eventDate,
            sourceCount: event.sourceCount,
            evidenceConfidence: event.evidenceConfidence,
            dnaRelevanceScore: relevance.relevanceScore,
        },
    ];

    const simulationResult: SimulationResult = await simFn(queryPrompt, eventContext);

    const decisionScore: DecisionScore = await scoreFn(
        queryPrompt,
        eventContext,
        simulationResult.summary
    );

    const evidenceReferences = event.sourceCitations.map((c) => c.url);
    const verificationReport = verifyClaims({
        claims: [
            {
                id: `event-${event.id}-source-grounding`,
                agent: 'MarketEventSimulator',
                claim: `Event '${event.canonicalTitle}' is grounded in ${event.sourceCount} retrieved source citation(s).`,
                claimType: 'factual',
                sourceUrls: evidenceReferences,
            },
            {
                id: 'composite-market-score',
                agent: 'SimulationComposites',
                claim: `Market Score is ${composites.marketScore}/100`,
                claimType: 'composite',
                metricKey: 'market_score',
                numericValue: composites.marketScore,
                unit: '/100',
                numericalCheck: {
                    kind: 'morning_composites',
                    inputs: {
                        marketVelocity: marketVelocityInput,
                        rpn: riskSeverityInput,
                        stabilityScore: stabilityInput,
                    },
                    actual: composites.marketScore,
                },
            },
        ],
        sources: event.sourceCitations.map((c) => ({
            url: c.url,
            title: event.canonicalTitle,
            content: event.summary,
            accessible: true,
            provenance: event.provenance,
        })),
    });

    const assumptions = [
        `Scenario derived from clustered market event '${event.canonicalTitle}' (${event.sourceCount} source(s), confidence ${event.evidenceConfidence.toFixed(2)}).`,
        `Business DNA relevance score ${relevance.relevanceScore}/100 used to parameterize market velocity (${marketVelocityInput}) and risk severity (${riskSeverityInput}).`,
        'Simulation is advisory only and does not modify live customer business records.',
    ];

    const record: EventSimulationRecord = {
        id: crypto.randomUUID(),
        organizationId: tenant.organizationId,
        userId: tenant.userId,
        eventId: event.id,
        extractedParams: {
            industry: dna.industry,
            companyName: dna.companyName,
            eventTitle: event.canonicalTitle,
            eventCategory: event.category,
            entities: event.entities,
            marketVelocityInput,
            riskSeverityInput,
            stabilityInput,
        },
        composites,
        simulationResult,
        decisionScore,
        verificationReport,
        assumptions,
        uncertaintyNotes:
            event.sourceCount < 2
                ? 'Single-source event: higher uncertainty until corroborated by additional independent sources.'
                : 'Multi-source clustered event; downstream causal projections remain scenario-based estimates.',
        evidenceReferences,
        createdAt: new Date().toISOString(),
    };

    await deps.store.saveEventSimulation(record);
    return record;
}
