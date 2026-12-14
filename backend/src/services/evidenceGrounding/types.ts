/* ═══════════════════════════════════════════════════════════════════════════
   Q-SIMUTRON — Stage 13: Evidence-Grounded Simulation Types
   Defines transparent evidence classification, provenance, conflicts,
   missing-evidence notices, and claim-grounding contracts.
   ═══════════════════════════════════════════════════════════════════════════ */

import type { EvidenceProvenanceRecord, FreshnessEvaluation } from '../../utils/provenance.js';

export type EvidenceSourceClass =
    | 'customer_document'
    | 'public_intelligence'
    | 'financial_api'
    | 'deterministic_calculation';

export type EvidenceClassificationStatus =
    | 'VERIFIED'
    | 'RETRIEVED_UNVERIFIED'
    | 'CONFLICTING'
    | 'MISSING'
    | 'STALE';

export type EvidenceConfidenceLevel = 'high' | 'moderate' | 'low' | 'insufficient';

export interface EvidenceNumericObservation {
    metricKey: string;
    value: number;
    unit: string;
    timePeriod?: string;
    scope?: string;
}

export interface EvidenceCitation {
    citationLabel: string;
    sourceClass: EvidenceSourceClass;
    classification: EvidenceClassificationStatus;
    sourceIdentifier: string;
    title: string;
    reference: string;
    retrievalTimestamp: string | null;
    dataTimestamp: string | null;
    freshnessStatus: FreshnessEvaluation['status'];
}

export interface EvidenceItem {
    evidenceId: string;
    sourceClass: EvidenceSourceClass;
    classification: EvidenceClassificationStatus;
    confidenceLevel: EvidenceConfidenceLevel;
    confidenceRule: string;
    sourceIdentifier: string;
    sourceReference: string;
    title: string;
    retrievalTimestamp: string | null;
    dataTimestamp: string | null;
    freshness: FreshnessEvaluation;
    metricKey: string | null;
    numericObservation?: EvidenceNumericObservation;
    excerpt: string;
    isUntrustedData: boolean;
    provenance: EvidenceProvenanceRecord;
}

export interface EvidenceConflict {
    conflictId: string;
    metricKey: string;
    unit: string | null;
    timePeriod: string | null;
    description: string;
    conflictingSources: Array<{
        evidenceId: string;
        sourceClass: EvidenceSourceClass;
        sourceReference: string;
        value?: number;
        excerpt?: string;
        dataTimestamp: string | null;
    }>;
    priorityRuleApplied: string;
    resolutionStatus: 'unresolved_review_required';
}

export interface MissingEvidenceNotice {
    sourceClass: EvidenceSourceClass;
    topic: string;
    reason: string;
    impact: string;
}

export interface EvidenceBundleSummary {
    retrievalStatus: 'complete' | 'partial' | 'unavailable';
    totalItems: number;
    verifiedCount: number;
    retrievedUnverifiedCount: number;
    conflictingCount: number;
    staleCount: number;
    missingCount: number;
    customerDocumentsUsed: boolean;
    publicIntelligenceUsed: boolean;
    financialApiUsed: boolean;
    injectionMarkersNeutralized: number;
}

export interface EvidenceBundle {
    items: EvidenceItem[];
    citations: EvidenceCitation[];
    conflicts: EvidenceConflict[];
    missingEvidence: MissingEvidenceNotice[];
    provenanceRecords: EvidenceProvenanceRecord[];
    summary: EvidenceBundleSummary;
    groundedPromptContext: string;
}

export type GroundedClaimOrigin = 'source_backed' | 'deterministic_calculation' | 'model_interpretation';

export interface GroundedClaimAnnotation {
    claimId: string;
    agent: string;
    claim: string;
    origin: GroundedClaimOrigin;
    supported: boolean;
    citationLabels: string[];
    sourceReferences: string[];
    hasUnresolvedConflict: boolean;
    limitations: string[];
}
