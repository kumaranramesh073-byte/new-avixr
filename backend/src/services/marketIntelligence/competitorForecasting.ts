/* ═══════════════════════════════════════════════════════════════════════════
   Q-SIMUTRON — Probabilistic Competitor Forecasting Service
   Evidence-based, base-rate calibrated competitor forecasting.
   - Separates observed facts, assumptions, and predictions
   - Computes probability deterministically from historical base rates + evidence
   - Returns insufficientEvidence=true when supporting evidence is weak
   - Tracks forecast versions, actual outcomes, and Brier calibration scores
   ═══════════════════════════════════════════════════════════════════════════ */

import crypto from 'node:crypto';
import type { MarketIntelligenceStore } from './store.js';
import type { CompetitorForecast, MarketTenantContext } from './types.js';

export interface CreateForecastInput {
    competitorEntity: string;
    predictedAction: string;
    forecastHorizon: string;
    historicalBaseRate?: number;
    observedFacts: string[];
    assumptions?: string[];
    supportingEvidence: Array<{
        evidenceId: string;
        reference: string;
        timestamp: string | null;
        sourceType: string;
        signalStrength?: number; // 0..100
    }>;
    alternativeExplanations?: string[];
    invalidationConditions?: string[];
}

const DEFAULT_BASE_RATE = 0.35;
const MIN_REQUIRED_EVIDENCE_ITEMS = 2;

export class CompetitorForecastingService {
    private readonly store: MarketIntelligenceStore;

    constructor(store: MarketIntelligenceStore) {
        this.store = store;
    }

    async createForecast(
        input: CreateForecastInput,
        tenant: MarketTenantContext
    ): Promise<CompetitorForecast> {
        if (!tenant.organizationId || !tenant.userId) {
            throw new Error('Authenticated organizationId and userId are required.');
        }
        if (!input.competitorEntity?.trim() || !input.predictedAction?.trim() || !input.forecastHorizon?.trim()) {
            throw new Error('competitorEntity, predictedAction, and forecastHorizon are required.');
        }

        const existing = await this.store.listForecasts(
            tenant.organizationId,
            input.competitorEntity.trim()
        );
        const matchingActionCount = existing.filter(
            (f) => f.predictedAction.toLowerCase() === input.predictedAction.trim().toLowerCase()
        ).length;
        const version = matchingActionCount + 1;

        const nowIso = new Date().toISOString();
        const evidenceList = Array.isArray(input.supportingEvidence) ? input.supportingEvidence : [];
        const insufficientEvidence = evidenceList.length < MIN_REQUIRED_EVIDENCE_ITEMS;

        const baseRate =
            typeof input.historicalBaseRate === 'number' &&
            Number.isFinite(input.historicalBaseRate) &&
            input.historicalBaseRate > 0 &&
            input.historicalBaseRate < 1
                ? input.historicalBaseRate
                : DEFAULT_BASE_RATE;

        let probabilityEstimate: number | null = null;
        let uncertaintyNotes: string;

        if (insufficientEvidence) {
            uncertaintyNotes =
                `Insufficient evidence (${evidenceList.length}/${MIN_REQUIRED_EVIDENCE_ITEMS} minimum independent items): ` +
                'probability estimate withheld rather than fabricating a numeric forecast.';
        } else {
            const meanStrength =
                evidenceList.reduce(
                    (acc, e) => acc + (typeof e.signalStrength === 'number' ? Math.max(0, Math.min(100, e.signalStrength)) : 55),
                    0
                ) / evidenceList.length;

            // Deterministic log-odds update anchored on historicalBaseRate and mean evidence strength
            const priorOdds = baseRate / (1 - baseRate);
            const likelihoodMultiplier = 0.75 + (meanStrength / 100) * 1.1; // [0.75, 1.85]
            const posteriorOdds = priorOdds * likelihoodMultiplier;
            const rawProb = posteriorOdds / (1 + posteriorOdds);
            probabilityEstimate = Number(Math.max(0.05, Math.min(0.95, rawProb)).toFixed(4));

            uncertaintyNotes =
                `Forecast anchored on historical base rate ${(baseRate * 100).toFixed(1)}% ` +
                `and ${evidenceList.length} supporting evidence items (mean strength ${meanStrength.toFixed(1)}/100). ` +
                'Probabilistic estimate only — not a confirmed fact.';
        }

        const assumptions = [
            ...(input.assumptions ?? []),
            ...(typeof input.historicalBaseRate !== 'number'
                ? [`No empirical category base rate supplied; used documented default prior ${(baseRate * 100).toFixed(0)}%.`]
                : []),
        ];

        const forecast: CompetitorForecast = {
            id: crypto.randomUUID(),
            organizationId: tenant.organizationId,
            userId: tenant.userId,
            competitorEntity: input.competitorEntity.trim(),
            predictedAction: input.predictedAction.trim(),
            probabilityEstimate,
            historicalBaseRate: baseRate,
            forecastHorizon: input.forecastHorizon.trim(),
            version,
            insufficientEvidence,
            observedFacts: input.observedFacts ?? [],
            assumptions,
            supportingEvidence: evidenceList.map((e) => ({
                evidenceId: e.evidenceId,
                reference: e.reference,
                timestamp: e.timestamp,
                sourceType: e.sourceType,
            })),
            alternativeExplanations:
                input.alternativeExplanations && input.alternativeExplanations.length > 0
                    ? input.alternativeExplanations
                    : ['Observed signals may reflect routine operational maintenance or defensive positioning rather than the predicted strategic move.'],
            invalidationConditions:
                input.invalidationConditions && input.invalidationConditions.length > 0
                    ? input.invalidationConditions
                    : ['Competitor leadership publicly announces an alternative roadmap or freezes hiring/R&D in this domain.'],
            uncertaintyNotes,
            actualOutcome: null,
            outcomeNotes: null,
            outcomeRecordedAt: null,
            brierScore: null,
            createdAt: nowIso,
            updatedAt: nowIso,
        };

        await this.store.saveForecast(forecast);
        return forecast;
    }

    async recordOutcome(
        forecastId: string,
        tenant: MarketTenantContext,
        input: { actualOutcome: boolean; outcomeNotes?: string }
    ): Promise<CompetitorForecast> {
        const forecast = await this.store.getForecastById(forecastId, tenant.organizationId);
        if (!forecast) {
            throw new Error(`Forecast '${forecastId}' not found for this organization.`);
        }

        const nowIso = new Date().toISOString();
        const outcomeNum = input.actualOutcome ? 1 : 0;
        const brierScore =
            forecast.probabilityEstimate !== null
                ? Number(((forecast.probabilityEstimate - outcomeNum) ** 2).toFixed(6))
                : null;

        const updated: CompetitorForecast = {
            ...forecast,
            actualOutcome: input.actualOutcome,
            outcomeNotes: input.outcomeNotes ?? null,
            outcomeRecordedAt: nowIso,
            brierScore,
            updatedAt: nowIso,
        };

        await this.store.saveForecast(updated);
        return updated;
    }

    async getCalibrationSummary(organizationId: string): Promise<{
        totalForecasts: number;
        resolvedCount: number;
        meanBrierScore: number | null;
    }> {
        const all = await this.store.listForecasts(organizationId);
        const resolved = all.filter((f) => typeof f.brierScore === 'number');
        const meanBrierScore =
            resolved.length > 0
                ? Number(
                      (
                          resolved.reduce((acc, f) => acc + (f.brierScore ?? 0), 0) /
                          resolved.length
                      ).toFixed(6)
                  )
                : null;
        return {
            totalForecasts: all.length,
            resolvedCount: resolved.length,
            meanBrierScore,
        };
    }
}
