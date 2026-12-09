/* ═══════════════════════════════════════════════════════════════════════════
   Q-SIMUTRON OCT — Simulate Route
   POST /api/sessions/simulate-morning
   Orchestrates: Public Search → Bloomberg → BlackRock → Vanguard → Ecosystem
   Hydrates persisted Business DNA & persists simulation results to Supabase.
   ═══════════════════════════════════════════════════════════════════════════ */

import { Router, type Request, type Response } from 'express';
import { runBloombergAgent } from '../agents/bloombergAgent.js';
import { runBlackRockAgent } from '../agents/blackrockAgent.js';
import { runVanguardAgent } from '../agents/vanguardAgent.js';
import { runEcosystemAgent, type EcosystemOutput } from '../agents/ecosystemAgent.js';
import { supabaseAdmin } from '../middleware/auth.js';
import { config } from '../config.js';
import {
    loadActiveBusinessDNA,
    dnaToUserParams,
    getOrganizationPlan,
    logAgentActivity,
} from '../services/userContext.js';
import { isConsentGranted } from '../services/consentService.js';
import {
    defaultEntitlementService,
    FreeLimitReachedError,
} from '../services/simulationEntitlementService.js';
import { computeMorningSimulationMetrics } from '../utils/math.js';
import {
    runMorningUncertaintySimulation,
    type MorningUncertaintyAnalysis,
} from '../engines/monteCarloEngine.js';
import {
    verifyMorningSimulation,
    type CriticVerificationReport,
} from '../services/criticVerifier.js';
import { type EvidenceProvenanceRecord } from '../utils/provenance.js';
import {
    evaluateBacktestSuite,
    type BacktestCalibrationReport,
    type BacktestObservationInput,
} from '../utils/backtesting.js';
import {
    type FinancialCompanySnapshot,
    type FinancialProviderName,
} from '../services/financialData/index.js';
import {
    DocumentAuditLogger,
    OpenAICompatibleEmbeddingProvider,
    SemanticRetrievalService,
    SupabaseDocumentAuditSink,
    SupabasePgvectorStore,
} from '../services/documentIngestion/index.js';
import {
    EvidenceOrchestrator,
    annotateGroundedClaims,
    buildVerifiableSourcesFromBundle,
    type EvidenceBundleSummary,
    type EvidenceCitation,
    type EvidenceConflict,
    type GroundedClaimAnnotation,
    type MissingEvidenceNotice,
} from '../services/evidenceGrounding/index.js';
import {
    SupabaseMarketIntelligenceStore,
    scoreEventAgainstBusinessDna,
} from '../services/marketIntelligence/index.js';

export const simulateRouter = Router();

export interface WhatIfModifiers {
    demandShockPct: number;
    pricingChangePct: number;
    supplyCostPct: number;
    mitigationEffortPct: number;
}

function clampNum(val: unknown, min: number, max: number): number {
    const n = typeof val === 'number' ? val : Number(val);
    if (!Number.isFinite(n)) return 0;
    return Math.max(min, Math.min(max, n));
}

export function parseWhatIfModifiers(raw: unknown): WhatIfModifiers | null {
    if (!raw || typeof raw !== 'object') return null;
    const obj = raw as Record<string, unknown>;
    const parsed: WhatIfModifiers = {
        demandShockPct: clampNum(obj.demandShockPct, -50, 50),
        pricingChangePct: clampNum(obj.pricingChangePct, -50, 50),
        supplyCostPct: clampNum(obj.supplyCostPct, -50, 50),
        mitigationEffortPct: clampNum(obj.mitigationEffortPct, 0, 50),
    };
    if (
        parsed.demandShockPct === 0 &&
        parsed.pricingChangePct === 0 &&
        parsed.supplyCostPct === 0 &&
        parsed.mitigationEffortPct === 0
    ) {
        return null;
    }
    return parsed;
}

export function applyWhatIfModifiersToResponse<T extends Record<string, any>>(
    response: T,
    modifiers: WhatIfModifiers
): T & { whatIfApplied: WhatIfModifiers } {
    const { demandShockPct, pricingChangePct, supplyCostPct, mitigationEffortPct } = modifiers;
    const marketDelta = demandShockPct * 0.45 + pricingChangePct * 0.25 - supplyCostPct * 0.15;
    const rpnDelta = -demandShockPct * 0.2 + supplyCostPct * 0.55 - mitigationEffortPct * 0.45;
    const stabilityDelta = demandShockPct * 0.2 - supplyCostPct * 0.3 + mitigationEffortPct * 0.4;

    const clampScore = (v: number, min = 0, max = 100) => Math.round(Math.max(min, Math.min(max, v)) * 10) / 10;

    const nextMarketScore = clampScore((Number(response.market_score) || 0) + marketDelta);
    const nextRpn = clampScore((Number(response.blackrock_output?.rpn) || 0) + rpnDelta, 1, 100);
    const nextStability = clampScore((Number(response.vanguard_output?.stability_score) || 0) + stabilityDelta);

    const baseProj = Array.isArray(response.ecosystem_output?.financial_projection)
        ? response.ecosystem_output.financial_projection
        : [];
    const nextProj = baseProj.map((row: any) => {
        const rev = Math.round((Number(row.revenue) || 0) * (1 + demandShockPct / 100) * (1 + pricingChangePct / 100));
        const cost = Math.round((Number(row.cost) || 0) * (1 + supplyCostPct / 100 + mitigationEffortPct * 0.002));
        return { ...row, revenue: rev, cost, profit: rev - cost };
    });

    return {
        ...response,
        market_score: nextMarketScore,
        blackrock_output: response.blackrock_output
            ? { ...response.blackrock_output, rpn: nextRpn }
            : response.blackrock_output,
        vanguard_output: response.vanguard_output
            ? { ...response.vanguard_output, stability_score: nextStability }
            : response.vanguard_output,
        ecosystem_output: response.ecosystem_output
            ? { ...response.ecosystem_output, financial_projection: nextProj }
            : response.ecosystem_output,
        whatIfApplied: modifiers,
    };
}

function createDefaultEvidenceOrchestrator(
    persistedDna?: {
        companyName?: string;
        industry?: string;
        companyDescription?: string;
        goals?: string[];
    } | null
): EvidenceOrchestrator {
    const retrievalService = new SemanticRetrievalService({
        vectorStore: new SupabasePgvectorStore(),
        embeddingProvider: new OpenAICompatibleEmbeddingProvider(),
        auditLogger: new DocumentAuditLogger(new SupabaseDocumentAuditSink()),
    });
    const marketStore = new SupabaseMarketIntelligenceStore();
    return new EvidenceOrchestrator({
        retrievalService,
        marketIntelligenceFn: async ({ organizationId, industry, companyName }) => {
            const [events, weakSignals] = await Promise.all([
                marketStore.listEvents(organizationId, 15).catch(() => []),
                marketStore.listWeakSignals(organizationId).catch(() => []),
            ]);
            const dnaProfile = {
                companyName: persistedDna?.companyName || companyName || 'Enterprise Workspace',
                industry: persistedDna?.industry || industry || 'Technology',
                companyDescription: persistedDna?.companyDescription,
                goals: persistedDna?.goals,
            };
            const scoredEvents = events
                .map((ev) => ({
                    id: ev.id,
                    title: ev.canonicalTitle,
                    summary: ev.summary,
                    category: ev.category,
                    eventDate: ev.eventDate,
                    sourceUrl: ev.sourceCitations[0]?.url ?? null,
                    relevanceScore: scoreEventAgainstBusinessDna(ev, dnaProfile).relevanceScore,
                }))
                .sort((a, b) => b.relevanceScore - a.relevanceScore)
                .slice(0, 5);
            return {
                events: scoredEvents,
                weakSignals: weakSignals.slice(0, 3).map((sig) => ({
                    id: sig.id,
                    entity: sig.entity,
                    signalType: sig.signalType,
                    title: sig.title,
                    evidence: sig.evidence,
                    sourceUrl: sig.sourceUrl,
                    detectedAt: sig.detectedAt,
                    relevanceScore: sig.relevance,
                })),
            };
        },
    });
}

interface UserParams {
    industry: string;
    competitor: string;
    priority: string;
    companySize: string;
    geography: string;
    revenueRange: string;
    businessModel: string;
    growthStage: string;
    riskTolerance: string;
    timeHorizon: string;
    primaryThreat: string;
    companyName?: string;
    companyDescription?: string;
}

interface SimulationResponse {
    simulation_id?: string;
    is_simulated: true;
    data_classification: 'AI_SIMULATION';
    market_score: number;
    competitor_threat: number;
    volatility_index: number;
    bloomberg_output: {
        headline: string;
        threats: Array<{ signal: string; severity: string; timestamp: string }>;
        market_velocity: number;
    };
    blackrock_output: {
        rpn: number;
        risk_category: string;
        ripple_effects: string[];
        capital_recommendation: string;
    };
    vanguard_output: {
        stability_score: number;
        actions: Array<{ step: string; rationale: string; timeline: string }>;
        long_term_outlook: string;
    };
    mermaid_graph_code: string;
    ecosystem_output: EcosystemOutput;
    company_name: string;
    generated_at: string;
    uncertainty_analysis?: MorningUncertaintyAnalysis;
    verification_report?: CriticVerificationReport;
    provenance_records?: EvidenceProvenanceRecord[];
    calibration_report?: BacktestCalibrationReport;
    financial_data?: FinancialCompanySnapshot;
    evidence_summary?: EvidenceBundleSummary;
    evidence_citations?: EvidenceCitation[];
    evidence_conflicts?: EvidenceConflict[];
    missing_evidence?: MissingEvidenceNotice[];
    claim_grounding?: GroundedClaimAnnotation[];
}

// POST /api/sessions/simulate-morning
simulateRouter.post('/simulate-morning', async (req: Request, res: Response) => {
    const userId = req.userId!;
    const organizationId = req.organizationId!;
    const userEmail = req.userEmail || 'unknown@qsimutron.com';

    const rawBodyParams = (req.body as { userParams?: Partial<UserParams> & { whatIfModifiers?: unknown } })?.userParams ?? {};
    const whatIfModifiers = parseWhatIfModifiers(rawBodyParams.whatIfModifiers);
    const dnaConsent = await isConsentGranted(organizationId, userId, 'business_dna');
    const persistedDNA = dnaConsent ? await loadActiveBusinessDNA(userId).catch(() => null) : null;
    const mergedParams = dnaToUserParams(persistedDNA, rawBodyParams as Record<string, string>);

    const userParams: UserParams = {
        industry: mergedParams.industry || '',
        competitor: mergedParams.competitor || 'Fast-Growing Challenger',
        priority: mergedParams.priority || 'Growth & Resilience',
        companySize: mergedParams.companySize || '',
        geography: mergedParams.geography || 'Global',
        revenueRange: mergedParams.revenueRange || '',
        businessModel: mergedParams.businessModel || '',
        growthStage: mergedParams.growthStage || mergedParams.riskTolerance || '',
        riskTolerance: mergedParams.riskTolerance || '',
        timeHorizon: mergedParams.timeHorizon || 'Next 12 Months',
        primaryThreat: mergedParams.primaryThreat || 'Market & Technology Disruption',
        companyName: mergedParams.companyName,
        companyDescription: mergedParams.companyDescription,
    };

    if (!userParams.industry) {
        return res.status(400).json({ error: 'Business DNA or userParams.industry is required' });
    }

    console.log(`[Simulate] Morning briefing for: ${userParams.companyName || userParams.industry}`);

    const startTime = Date.now();
    const orgPlan = await getOrganizationPlan(organizationId);

    let slot;
    try {
        slot = await defaultEntitlementService.assertAndReserveFreeSlot({
            organizationId,
            userId,
            requestKey: req.header('idempotency-key') || undefined,
            sourceEndpoint: 'POST /api/sessions/simulate-morning',
        });
    } catch (limitErr) {
        if (limitErr instanceof FreeLimitReachedError) {
            return res.status(403).json({
                success: false,
                code: limitErr.code,
                message: limitErr.message,
            });
        }
        console.error('[Entitlement] simulate-morning entitlement check failed:', limitErr);
        return res.status(500).json({ error: 'Failed to verify simulation entitlement' });
    }

    try {
        const body = (req.body ?? {}) as {
            symbol?: unknown;
            financialProvider?: unknown;
            useCustomerDocuments?: unknown;
            documentQuery?: unknown;
            documentIds?: unknown;
            maxEvidenceChars?: unknown;
            userParams?: { symbol?: unknown };
        };
        const requestedSymbol = body.symbol ?? body.userParams?.symbol;
        const rawProvider = body.financialProvider;
        const financialProvider: FinancialProviderName | 'auto' =
            rawProvider === 'finnhub' || rawProvider === 'alpha_vantage' ? rawProvider : 'auto';

        const orchestrator = createDefaultEvidenceOrchestrator(persistedDNA);
        const { bundle: evidenceBundle, financialSnapshot: financial_data } =
            await orchestrator.gatherEvidence({
                tenant: {
                    organizationId,
                    userId,
                    role: req.userRole ?? 'user',
                },
                industry: userParams.industry,
                companyName: userParams.companyName,
                competitor: userParams.competitor,
                geography: userParams.geography,
                primaryThreat: userParams.primaryThreat,
                symbol: typeof requestedSymbol === 'string' ? requestedSymbol : undefined,
                financialProvider,
                useCustomerDocuments: body.useCustomerDocuments !== false,
                documentQuery: typeof body.documentQuery === 'string' ? body.documentQuery : undefined,
                documentIds: Array.isArray(body.documentIds)
                    ? body.documentIds.filter((d): d is string => typeof d === 'string')
                    : undefined,
                maxContextChars:
                    typeof body.maxEvidenceChars === 'number' ? body.maxEvidenceChars : undefined,
            });

        const provenance_records = evidenceBundle.provenanceRecords;
        const publicDataContext = evidenceBundle.groundedPromptContext;

        const bloombergOutput = await runBloombergAgent(publicDataContext, mergedParams);
        const blackrockOutput = await runBlackRockAgent(publicDataContext, bloombergOutput, mergedParams);
        const vanguardOutput = await runVanguardAgent(bloombergOutput, blackrockOutput, mergedParams);
        const ecosystemOutput = await runEcosystemAgent(publicDataContext, mergedParams);

        const {
            competitorThreat: competitor_threat,
            volatilityIndex: volatility_index,
            marketScore: market_score,
        } = computeMorningSimulationMetrics({
            marketVelocity: bloombergOutput.market_velocity,
            rpn: blackrockOutput.rpn,
            stabilityScore: vanguardOutput.stability_score,
        });

        const uncertainty_analysis: MorningUncertaintyAnalysis = req.body?.uncertainty
            ? runMorningUncertaintySimulation({
                  baseline: {
                      marketVelocity: bloombergOutput.market_velocity,
                      rpn: blackrockOutput.rpn,
                      stabilityScore: vanguardOutput.stability_score,
                  },
                  distributions: req.body.uncertainty.distributions,
                  iterations: req.body.uncertainty.iterations,
                  seed: req.body.uncertainty.seed,
                  confidenceLevel: req.body.uncertainty.confidenceLevel,
              })
            : runMorningUncertaintySimulation(null);

        let verification_report: CriticVerificationReport;
        try {
            verification_report = verifyMorningSimulation({
                bloomberg: bloombergOutput,
                blackrock: blackrockOutput,
                vanguard: vanguardOutput,
                composites: {
                    competitor_threat,
                    volatility_index,
                    market_score,
                },
                sources: buildVerifiableSourcesFromBundle(evidenceBundle),
            });
            for (const conflict of evidenceBundle.conflicts) {
                verification_report.limitations.push(`Unresolved evidence conflict: ${conflict.description}`);
            }
            for (const gap of evidenceBundle.missingEvidence) {
                verification_report.limitations.push(`Missing evidence (${gap.sourceClass}): ${gap.reason}`);
            }
        } catch (verifyErr: any) {
            verification_report = {
                available: false,
                verifiedAt: new Date().toISOString(),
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
                limitations: [`Critic verification unavailable: ${verifyErr?.message || 'unknown error'}`],
            };
        }

        const companyName = userParams.companyName || `${userParams.industry} Co.`;
        const generatedAt = new Date().toISOString();

        let calibration_report: BacktestCalibrationReport | undefined;
        const rawBacktestObs = (req.body as { backtestObservations?: unknown })?.backtestObservations;
        if (Array.isArray(rawBacktestObs)) {
            try {
                calibration_report = evaluateBacktestSuite(
                    rawBacktestObs as BacktestObservationInput[],
                    {
                        evaluatedAt: generatedAt,
                        observationOrigin: 'caller_supplied',
                    }
                );
            } catch (calErr: any) {
                calibration_report = {
                    available: false,
                    calibrationStatus: 'UNAVAILABLE',
                    observationOrigin: 'caller_supplied',
                    minRequiredSamples: 3,
                    totalObservations: rawBacktestObs.length,
                    evaluatedCount: 0,
                    excludedCount: rawBacktestObs.length,
                    evaluatedAt: generatedAt,
                    metricKey: null,
                    unit: null,
                    scope: null,
                    metrics: {
                        sampleSize: 0,
                        mae: null,
                        mse: null,
                        rmse: null,
                        meanSignedError: null,
                        mape: null,
                        zeroDenominatorCount: 0,
                        unit: null,
                        isConfidenceScore: false,
                        formulas: {
                            mae: '(1 / n) * sum(|forecast_i - actual_i|)',
                            mse: '(1 / n) * sum((forecast_i - actual_i)^2)',
                            rmse: 'sqrt(MSE)',
                            meanSignedError: '(1 / n) * sum(forecast_i - actual_i)',
                            mape: '(100 / k) * sum(|forecast_i - actual_i| / |actual_i|) for actual_i != 0',
                        },
                    },
                    evaluations: [],
                    limitations: [`Backtest calibration unavailable: ${calErr?.message || 'unknown error'}`],
                };
            }
        }

        const claim_grounding = annotateGroundedClaims({
            bloomberg: bloombergOutput,
            blackrock: blackrockOutput,
            vanguard: vanguardOutput,
            composites: {
                competitor_threat,
                volatility_index,
                market_score,
            },
            bundle: evidenceBundle,
        });

        const response: SimulationResponse = {
            is_simulated: true,
            data_classification: 'AI_SIMULATION',
            market_score,
            competitor_threat,
            volatility_index,
            uncertainty_analysis,
            verification_report,
            provenance_records,
            evidence_summary: evidenceBundle.summary,
            evidence_citations: evidenceBundle.citations,
            evidence_conflicts: evidenceBundle.conflicts,
            missing_evidence: evidenceBundle.missingEvidence,
            claim_grounding,
            ...(calibration_report ? { calibration_report } : {}),
            ...(financial_data ? { financial_data } : {}),
            bloomberg_output: {
                headline: bloombergOutput.headline,
                threats: bloombergOutput.threats,
                market_velocity: bloombergOutput.market_velocity,
            },
            blackrock_output: {
                rpn: blackrockOutput.rpn,
                risk_category: blackrockOutput.risk_category,
                ripple_effects: blackrockOutput.ripple_effects,
                capital_recommendation: blackrockOutput.capital_recommendation,
            },
            vanguard_output: {
                stability_score: vanguardOutput.stability_score,
                actions: vanguardOutput.actions,
                long_term_outlook: vanguardOutput.long_term_outlook,
            },
            mermaid_graph_code: blackrockOutput.mermaid_graph_code,
            ecosystem_output: ecosystemOutput,
            company_name: companyName,
            generated_at: generatedAt,
        };

        // Persist simulation to Supabase `simulations`
        const simBasePayload: Record<string, unknown> = {
            organization_id: organizationId,
            user_id: userId,
            simulation_type: 'morning_briefing',
            title: `${companyName} — OCT Simulation`,
            user_params: mergedParams,
            market_score,
            competitor_threat,
            volatility_index,
            system_stability: vanguardOutput.stability_score,
            composite_score: market_score,
            decision_rank: blackrockOutput.risk_category,
            summary: bloombergOutput.headline,
            results: response,
            mermaid_graph_code: blackrockOutput.mermaid_graph_code,
        };

        let { data: simRow, error: simErr } = await supabaseAdmin
            .from('simulations')
            .insert({
                ...simBasePayload,
                is_simulated: true,
                data_classification: 'AI_SIMULATION',
            })
            .select('id')
            .single();

        if (simErr && (simErr.code === 'PGRST204' || /column .* does not exist/i.test(simErr.message))) {
            const fallbackRes = await supabaseAdmin
                .from('simulations')
                .insert(simBasePayload)
                .select('id')
                .single();
            simRow = fallbackRes.data;
            simErr = fallbackRes.error;
        }

        if (simErr) {
            await slot.release();
            console.error('[Simulate] Failed to persist simulation:', simErr.message);
            return res.status(500).json({ error: `Simulation generated but database persistence failed: ${simErr.message}` });
        }
        await slot.complete();
        if (simRow?.id) {
            response.simulation_id = simRow.id;
        }

        // Persist alerts for critical/high threats (non-fatal)
        const highThreats = (bloombergOutput.threats ?? []).filter(
            t => t.severity === 'critical' || t.severity === 'high'
        );
        if (highThreats.length > 0) {
            await supabaseAdmin.from('alerts_notifications').insert(
                highThreats.slice(0, 3).map(t => ({
                    organization_id: organizationId,
                    user_id: userId,
                    severity: t.severity,
                    title: `[SIMULATION] ${t.signal.slice(0, 120)}`,
                    message: t.signal,
                    source_module: 'morning_briefing',
                    timeline: t.timestamp,
                    status: 'unread',
                }))
            );
        }

        await logAgentActivity({
            agentType: 'OCT_Simulator',
            action: 'SimulateMorning',
            status: 'success',
            organizationId,
            userId,
        });

        // Log LLM request telemetry
        const latencyMs = Date.now() - startTime;
        const estimatedCompletionTokens = Math.round(JSON.stringify(response).length / 4);
        const estimatedPromptTokens = 4000;

        const llmRow: Record<string, unknown> = {
            user_id: userId,
            user_email: userEmail,
            company: companyName,
            plan: orgPlan,
            module: 'Morning Briefing Simulation',
            provider: config.llmProvider,
            model: config.model,
            prompt_tokens: estimatedPromptTokens,
            completion_tokens: estimatedCompletionTokens,
            cost_usd: (estimatedPromptTokens / 1_000_000 * 0.15) + (estimatedCompletionTokens / 1_000_000 * 0.60),
            latency_ms: latencyMs,
            status: 'success',
        };
        const { error: logErr } = await supabaseAdmin.from('llm_requests').insert({
            ...llmRow,
            organization_id: organizationId,
        });
        if (logErr && (logErr.code === 'PGRST204' || /column .* does not exist/i.test(logErr.message))) {
            await supabaseAdmin.from('llm_requests').insert(llmRow);
        }

        const finalResponse = whatIfModifiers
            ? applyWhatIfModifiersToResponse(response, whatIfModifiers)
            : response;

        return res.json(finalResponse);
    } catch (err: any) {
        await slot.release();
        const latencyMs = Date.now() - startTime;
        await logAgentActivity({
            agentType: 'OCT_Simulator',
            action: 'SimulateMorning',
            status: 'error',
            organizationId,
            userId,
        });

        await supabaseAdmin.from('llm_requests').insert({
            organization_id: organizationId,
            user_id: userId,
            user_email: userEmail,
            company: userParams.companyName || userParams.industry || 'Unknown',
            plan: orgPlan,
            module: 'Morning Briefing Simulation',
            provider: config.llmProvider,
            model: config.model,
            prompt_tokens: 4000,
            completion_tokens: 0,
            cost_usd: 0,
            latency_ms: latencyMs,
            status: 'error',
        });

        console.error('[Simulate] Fatal error:', err.message);
        return res.status(500).json({ error: `Simulation failed: ${err.message}` });
    }
});
