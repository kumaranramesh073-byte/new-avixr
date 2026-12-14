/* ═══════════════════════════════════════════════════════════════════════════
   Q-SIMUTRON — Market Intelligence & Brain Types
   Shared contracts for news ingestion, deduplication, event clustering,
   Business DNA relevance scoring, event simulation, weak signals, and
   probabilistic competitor forecasting.
   ═══════════════════════════════════════════════════════════════════════════ */

import type { EvidenceProvenanceRecord } from '../../utils/provenance.js';
import type { CriticVerificationReport } from '../criticVerifier.js';
import type { DecisionScore } from '../../engines/decisionScoring.js';
import type { SimulationResult } from '../../engines/simulationEngine.js';

export type NewsProviderName = 'gdelt' | 'newsapi' | 'rss';

export interface MarketTenantContext {
    organizationId: string;
    userId: string;
    role: 'user' | 'admin' | 'superadmin';
}

export interface RawIngestedArticle {
    providerName: NewsProviderName;
    providerItemId?: string | null;
    title: string;
    summary?: string | null;
    url: string;
    sourceDomain?: string | null;
    publishedAt?: string | null;
    category?: string | null;
    entities?: string[];
    rawLanguage?: string | null;
}

export interface NormalizedNewsItem {
    id: string;
    providerName: NewsProviderName;
    providerItemId: string | null;
    url: string;
    normalizedUrl: string;
    urlHash: string;
    contentSha256: string;
    title: string;
    summary: string;
    sourceDomain: string | null;
    category: string;
    entities: string[];
    publishedAt: string | null;
    ingestedAt: string;
    canonicalEventId: string | null;
    duplicateOfId: string | null;
    corroboratingSources: Array<{
        providerName: NewsProviderName;
        url: string;
        sourceDomain: string | null;
        publishedAt: string | null;
    }>;
    verificationStatus: 'verified' | 'unverified' | 'rejected';
    provenance: EvidenceProvenanceRecord;
    retentionExpiresAt: string;
}

export interface MarketEventCluster {
    id: string;
    organizationId: string | null;
    canonicalTitle: string;
    summary: string;
    category: string;
    entities: string[];
    eventDate: string;
    ingestedAt: string;
    sourceCount: number;
    evidenceConfidence: number; // 0..1 deterministic from corroborating independent sources
    articleIds: string[];
    sourceCitations: Array<{
        url: string;
        sourceDomain: string | null;
        providerName: NewsProviderName;
        publishedAt: string | null;
    }>;
    clusterHistory: Array<{
        timestamp: string;
        action: 'created' | 'merged_article';
        articleId: string;
    }>;
    provenance: EvidenceProvenanceRecord;
}

export interface IngestionJobState {
    sourceName: NewsProviderName;
    enabled: boolean;
    intervalMinutes: number;
    retentionDays: number;
    status: 'idle' | 'running' | 'healthy' | 'degraded' | 'error';
    lastRunAt: string | null;
    lastSuccessAt: string | null;
    lastError: string | null;
    cursorState: Record<string, unknown>;
}

export interface IngestionRunRecord {
    id: string;
    sourceName: NewsProviderName;
    status: 'running' | 'completed' | 'failed';
    startedAt: string;
    completedAt: string | null;
    articlesFetched: number;
    articlesDeduplicated: number;
    eventsCreated: number;
    errorMessage: string | null;
}

export interface ExtendedBusinessDNAProfile {
    companyName: string;
    companyDescription?: string;
    industry: string;
    productsServices?: string[];
    goals?: string[];
    competitors?: string[];
    strategicInterests?: string[];
    customerSegments?: string[];
    geographicMarkets?: string[];
}

export interface DnaRelevanceAssessment {
    eventId: string;
    relevanceScore: number; // 0..100
    explanation: string;
    matchedAttributes: Array<{
        attribute: string;
        matchedTerms: string[];
        weight: number;
    }>;
    opportunities: string[];
    threats: string[];
    estimatedBusinessImpact: 'high' | 'moderate' | 'low' | 'minimal';
    supportingEvidence: string[];
}

export interface EventSimulationRecord {
    id: string;
    organizationId: string;
    userId: string;
    eventId: string;
    extractedParams: {
        industry: string;
        companyName: string;
        eventTitle: string;
        eventCategory: string;
        entities: string[];
        marketVelocityInput: number;
        riskSeverityInput: number;
        stabilityInput: number;
    };
    composites: {
        marketScore: number;
        competitorThreat: number;
        volatilityIndex: number;
    };
    simulationResult: SimulationResult;
    decisionScore: DecisionScore;
    verificationReport: CriticVerificationReport;
    assumptions: string[];
    uncertaintyNotes: string;
    evidenceReferences: string[];
    createdAt: string;
}

export type WeakSignalType = 'patent' | 'research' | 'hiring';

export interface MarketWeakSignal {
    id: string;
    organizationId: string;
    signalType: WeakSignalType;
    source: string;
    timestamp: string | null;
    detectedAt: string;
    entity: string;
    title: string;
    evidence: string;
    sourceUrl: string | null;
    relevance: number; // 0..100
    signalStrength: number; // 0..100
    explanation: string;
    limitations: string[];
    signalHash: string;
    provenance: EvidenceProvenanceRecord;
    disclaimer: string;
}

export interface CompetitorForecast {
    id: string;
    organizationId: string;
    userId: string;
    competitorEntity: string;
    predictedAction: string;
    probabilityEstimate: number | null; // 0..1, null when insufficientEvidence
    historicalBaseRate: number | null;
    forecastHorizon: string;
    version: number;
    insufficientEvidence: boolean;
    observedFacts: string[];
    assumptions: string[];
    supportingEvidence: Array<{
        evidenceId: string;
        reference: string;
        timestamp: string | null;
        sourceType: string;
    }>;
    alternativeExplanations: string[];
    invalidationConditions: string[];
    uncertaintyNotes: string;
    actualOutcome: boolean | null;
    outcomeNotes: string | null;
    outcomeRecordedAt: string | null;
    brierScore: number | null;
    createdAt: string;
    updatedAt: string;
}
