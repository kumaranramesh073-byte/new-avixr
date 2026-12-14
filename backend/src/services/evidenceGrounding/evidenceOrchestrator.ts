/* ═══════════════════════════════════════════════════════════════════════════
   Q-SIMUTRON — Stage 13: Evidence Retrieval Orchestrator
   Orchestrates authorized customer-document RAG (Stage 12) + public
   intelligence + financial APIs with strict tenant isolation, provenance,
   freshness checks, conflict detection, and prompt-injection boundaries.
   ═══════════════════════════════════════════════════════════════════════════ */

import { parallelSearch } from '../../engines/deepResearch/searchClient.js';
import type { Citation } from '../../engines/deepResearch/types.js';
import { config } from '../../config.js';
import {
    buildProvenanceFromCitations,
    createProvenanceRecord,
    evaluateFreshness,
    type EvidenceProvenanceRecord,
} from '../../utils/provenance.js';
import {
    RagContextAssembler,
    SemanticRetrievalService,
    sanitizeUntrustedDocumentText,
    type SemanticSearchMatch,
} from '../documentIngestion/ragService.js';
import type { DocumentTenantContext } from '../documentIngestion/types.js';
import {
    fetchFinancialSnapshot,
    formatFinancialContext,
    type FinancialCompanySnapshot,
    type FinancialProviderName,
} from '../financialData/index.js';
import {
    deriveEvidenceConfidence,
    detectEvidenceConflicts,
    extractMetricObservationsFromText,
} from './classifier.js';
import type {
    EvidenceBundle,
    EvidenceCitation,
    EvidenceClassificationStatus,
    EvidenceItem,
    MissingEvidenceNotice,
} from './types.js';

export interface GatherSimulationEvidenceInput {
    tenant: DocumentTenantContext;
    industry: string;
    companyName?: string;
    competitor?: string;
    geography?: string;
    primaryThreat?: string;
    symbol?: string;
    financialProvider?: FinancialProviderName | 'auto';
    useCustomerDocuments?: boolean;
    documentQuery?: string;
    documentIds?: string[];
    topK?: number;
    similarityThreshold?: number;
    maxContextChars?: number;
    nowIso?: string;
}

export interface PublicSearchResult {
    query: string;
    content: string;
    citations: Citation[];
    error?: string | null;
}

export interface MarketIntelligenceEvidenceSnapshot {
    events: Array<{
        id: string;
        title: string;
        summary: string;
        category: string;
        eventDate: string;
        sourceUrl?: string | null;
        relevanceScore: number;
    }>;
    weakSignals: Array<{
        id: string;
        entity: string;
        signalType: string;
        title: string;
        evidence: string;
        sourceUrl?: string | null;
        detectedAt: string;
        relevanceScore: number;
    }>;
}

export interface EvidenceOrchestratorDeps {
    retrievalService?: Pick<SemanticRetrievalService, 'search' | 'assembleContext'>;
    publicSearchFn?: (queries: string[], topic: string) => Promise<PublicSearchResult[]>;
    financialSnapshotFn?: (req: {
        symbol: unknown;
        provider?: FinancialProviderName | 'auto';
        nowIso?: string;
    }) => Promise<FinancialCompanySnapshot>;
    hasPublicSearchCredentials?: () => boolean;
    marketIntelligenceFn?: (input: {
        organizationId: string;
        industry: string;
        companyName?: string;
        competitor?: string;
    }) => Promise<MarketIntelligenceEvidenceSnapshot>;
}

export class EvidenceOrchestrator {
    private readonly retrievalService?: Pick<SemanticRetrievalService, 'search' | 'assembleContext'>;
    private readonly contextAssembler = new RagContextAssembler();
    private readonly publicSearchFn: (queries: string[], topic: string) => Promise<PublicSearchResult[]>;
    private readonly financialSnapshotFn: (req: {
        symbol: unknown;
        provider?: FinancialProviderName | 'auto';
        nowIso?: string;
    }) => Promise<FinancialCompanySnapshot>;
    private readonly hasPublicSearchCredentials: () => boolean;
    private readonly marketIntelligenceFn?: EvidenceOrchestratorDeps['marketIntelligenceFn'];

    constructor(deps: EvidenceOrchestratorDeps = {}) {
        this.retrievalService = deps.retrievalService;
        this.publicSearchFn = deps.publicSearchFn ?? parallelSearch;
        this.financialSnapshotFn = deps.financialSnapshotFn ?? fetchFinancialSnapshot;
        this.hasPublicSearchCredentials =
            deps.hasPublicSearchCredentials ?? (() => Boolean(config.perplexityApiKey));
        this.marketIntelligenceFn = deps.marketIntelligenceFn;
    }

    async gatherEvidence(input: GatherSimulationEvidenceInput): Promise<{
        bundle: EvidenceBundle;
        financialSnapshot?: FinancialCompanySnapshot;
    }> {
        const nowIso = input.nowIso ?? new Date().toISOString();
        const items: EvidenceItem[] = [];
        const missingEvidence: MissingEvidenceNotice[] = [];
        const provenanceRecords: EvidenceProvenanceRecord[] = [];
        let injectionMarkersNeutralized = 0;

        let customerDocumentsUsed = false;
        let publicIntelligenceUsed = false;
        let financialApiUsed = false;
        let customerContextBlock = '';
        let publicContextBlock = '';
        let financialContextBlock = '';

        // ── A. Authorized Customer Documents (Stage 12 Semantic Retrieval) ────
        const shouldQueryDocs = input.useCustomerDocuments !== false;
        if (shouldQueryDocs && this.retrievalService) {
            const docQuery =
                (input.documentQuery || '').trim() ||
                [input.companyName, input.industry, input.primaryThreat]
                    .filter((s) => typeof s === 'string' && s.trim())
                    .join(' ')
                    .trim();

            if (docQuery) {
                try {
                    const searchRes = await this.retrievalService.search(
                        {
                            query: docQuery,
                            topK: input.topK ?? 5,
                            similarityThreshold: input.similarityThreshold ?? 0.2,
                            documentIds: input.documentIds,
                        },
                        input.tenant
                    );

                    if (searchRes.matches.length > 0) {
                        customerDocumentsUsed = true;
                        const assembled = this.contextAssembler.assembleContext(
                            searchRes.matches,
                            { maxContextChars: input.maxContextChars ?? 4000 }
                        );
                        customerContextBlock = assembled.contextText;
                        injectionMarkersNeutralized += assembled.injectionMarkersNeutralized;

                        for (const match of searchRes.matches) {
                            const item = this.customerMatchToEvidenceItem(match, nowIso);
                            items.push(item);
                            provenanceRecords.push(item.provenance);
                        }
                    } else {
                        missingEvidence.push({
                            sourceClass: 'customer_document',
                            topic: docQuery,
                            reason: 'No authorized customer document chunks matched the simulation query above similarity threshold.',
                            impact: 'Simulation relies on public intelligence and model synthesis without internal document grounding.',
                        });
                    }
                } catch (err: any) {
                    missingEvidence.push({
                        sourceClass: 'customer_document',
                        topic: docQuery,
                        reason: `Customer document retrieval unavailable: ${err?.message || 'unknown error'}`,
                        impact: 'Internal document context omitted; simulation did not fabricate document facts.',
                    });
                }
            }
        }

        // ── B. Public Web Intelligence (Never sends customer docs externally) ──
        if (this.hasPublicSearchCredentials()) {
            const companyTag = input.companyName ? `${input.companyName} ` : '';
            const searchQueries = [
                `${companyTag}${input.industry} market news competitor moves ${input.geography || 'Global'}`,
                `${input.primaryThreat || 'Market Disruption'} ${input.industry} industry impact`,
                `${companyTag || (input.competitor || 'Competitor') + ' '}strategy news funding suppliers ${input.industry}`,
            ];

            try {
                const searchResults = await this.publicSearchFn(
                    searchQueries,
                    `${input.industry} market intelligence`
                );
                const allCitations = searchResults.flatMap((r) =>
                    Array.isArray(r.citations) ? r.citations : []
                );
                const webProv = buildProvenanceFromCitations(
                    allCitations,
                    'perplexity',
                    nowIso
                );
                provenanceRecords.push(...webProv);

                const validResults = searchResults.filter((r) => !r.error && r.content);
                if (validResults.length > 0) {
                    publicIntelligenceUsed = true;
                    const rawPublic = validResults
                        .map((r) => `[${r.query}]\n${r.content}`)
                        .join('\n\n---\n\n');
                    const sanitizedPublic = sanitizeUntrustedDocumentText(rawPublic);
                    injectionMarkersNeutralized += sanitizedPublic.neutralizedCount;
                    publicContextBlock = sanitizedPublic.sanitized;

                    for (let i = 0; i < webProv.length; i += 1) {
                        const prov = webProv[i];
                        const freshness = evaluateFreshness({
                            evidenceType: prov.evidenceType,
                            dataTimestamp: prov.dataTimestamp,
                            retrievalTimestamp: prov.retrievalTimestamp,
                            referenceNowMs: Date.parse(nowIso),
                        });
                        const classification: EvidenceClassificationStatus =
                            freshness.status === 'stale' ? 'STALE' : 'RETRIEVED_UNVERIFIED';
                        const conf = deriveEvidenceConfidence(classification);
                        items.push({
                            evidenceId: prov.evidenceId,
                            sourceClass: 'public_intelligence',
                            classification,
                            confidenceLevel: conf.confidenceLevel,
                            confidenceRule: conf.confidenceRule,
                            sourceIdentifier: prov.sourceUrl ?? prov.evidenceId,
                            sourceReference: prov.sourceUrl ?? `Public Citation ${i + 1}`,
                            title: prov.title ?? prov.sourceUrl ?? 'Public Intelligence Citation',
                            retrievalTimestamp: prov.retrievalTimestamp,
                            dataTimestamp: prov.dataTimestamp,
                            freshness,
                            metricKey: prov.metricKey,
                            excerpt: validResults[0]?.content?.slice(0, 300) ?? '',
                            isUntrustedData: true,
                            provenance: prov,
                        });
                    }
                } else {
                    missingEvidence.push({
                        sourceClass: 'public_intelligence',
                        topic: `${input.industry} market intelligence`,
                        reason: 'Public search returned no accessible content.',
                        impact: 'Real-time market threat grounding is limited.',
                    });
                }
            } catch (err: any) {
                missingEvidence.push({
                    sourceClass: 'public_intelligence',
                    topic: `${input.industry} market intelligence`,
                    reason: `Public search failed safely: ${err?.message || 'unknown error'}`,
                    impact: 'Simulation proceeds without live web intelligence.',
                });
            }
        } else {
            missingEvidence.push({
                sourceClass: 'public_intelligence',
                topic: `${input.industry} market intelligence`,
                reason: 'Public search provider is not configured.',
                impact: 'Live web citations are unavailable.',
            });
        }

        // ── B2. Persisted Market Intelligence Events & Weak Signals ──────────
        if (this.marketIntelligenceFn) {
            try {
                const mi = await this.marketIntelligenceFn({
                    organizationId: input.tenant.organizationId,
                    industry: input.industry,
                    companyName: input.companyName,
                    competitor: input.competitor,
                });

                const marketLines: string[] = [];
                for (const ev of (mi.events ?? []).slice(0, 5)) {
                    const sanitized = sanitizeUntrustedDocumentText(`${ev.title}: ${ev.summary}`);
                    injectionMarkersNeutralized += sanitized.neutralizedCount;
                    marketLines.push(
                        `- [Market Event | DNA relevance ${ev.relevanceScore}/100 | ${ev.eventDate}] ${sanitized.sanitized}${ev.sourceUrl ? ` (${ev.sourceUrl})` : ''}`
                    );
                    const prov = createProvenanceRecord({
                        evidenceId: `mkt_event_${ev.id}`,
                        providerName: 'gdelt',
                        title: ev.title,
                        sourceUrl: ev.sourceUrl ?? undefined,
                        retrievalTimestamp: nowIso,
                        dataTimestamp: ev.eventDate,
                        evidenceType: 'news',
                        retrievalStatus: 'retrieved',
                        verificationOrigin: 'unverified_external',
                    });
                    provenanceRecords.push(prov);
                    const freshness = evaluateFreshness({
                        evidenceType: prov.evidenceType,
                        dataTimestamp: prov.dataTimestamp,
                        retrievalTimestamp: prov.retrievalTimestamp,
                        referenceNowMs: Date.parse(nowIso),
                    });
                    const classification: EvidenceClassificationStatus =
                        freshness.status === 'stale' ? 'STALE' : 'RETRIEVED_UNVERIFIED';
                    const conf = deriveEvidenceConfidence(classification);
                    items.push({
                        evidenceId: prov.evidenceId,
                        sourceClass: 'public_intelligence',
                        classification,
                        confidenceLevel: conf.confidenceLevel,
                        confidenceRule: conf.confidenceRule,
                        sourceIdentifier: ev.sourceUrl ?? ev.id,
                        sourceReference: ev.sourceUrl ?? `Market Event ${ev.id}`,
                        title: ev.title,
                        retrievalTimestamp: nowIso,
                        dataTimestamp: ev.eventDate,
                        freshness,
                        metricKey: null,
                        excerpt: sanitized.sanitized.slice(0, 300),
                        isUntrustedData: true,
                        provenance: prov,
                    });
                }

                for (const sig of (mi.weakSignals ?? []).slice(0, 3)) {
                    const sanitized = sanitizeUntrustedDocumentText(`${sig.entity} (${sig.signalType}): ${sig.title} — ${sig.evidence}`);
                    injectionMarkersNeutralized += sanitized.neutralizedCount;
                    marketLines.push(
                        `- [Weak Signal | relevance ${sig.relevanceScore}/100] ${sanitized.sanitized}${sig.sourceUrl ? ` (${sig.sourceUrl})` : ''}`
                    );
                    const prov = createProvenanceRecord({
                        evidenceId: `mkt_signal_${sig.id}`,
                        providerName: 'public_web',
                        title: sig.title,
                        sourceUrl: sig.sourceUrl ?? undefined,
                        retrievalTimestamp: nowIso,
                        dataTimestamp: sig.detectedAt,
                        evidenceType: 'news',
                        retrievalStatus: 'retrieved',
                        verificationOrigin: 'unverified_external',
                    });
                    provenanceRecords.push(prov);
                    const freshness = evaluateFreshness({
                        evidenceType: prov.evidenceType,
                        dataTimestamp: prov.dataTimestamp,
                        retrievalTimestamp: prov.retrievalTimestamp,
                        referenceNowMs: Date.parse(nowIso),
                    });
                    const conf = deriveEvidenceConfidence('RETRIEVED_UNVERIFIED');
                    items.push({
                        evidenceId: prov.evidenceId,
                        sourceClass: 'public_intelligence',
                        classification: freshness.status === 'stale' ? 'STALE' : 'RETRIEVED_UNVERIFIED',
                        confidenceLevel: conf.confidenceLevel,
                        confidenceRule: conf.confidenceRule,
                        sourceIdentifier: sig.sourceUrl ?? sig.id,
                        sourceReference: sig.sourceUrl ?? `Weak Signal ${sig.id}`,
                        title: sig.title,
                        retrievalTimestamp: nowIso,
                        dataTimestamp: sig.detectedAt,
                        freshness,
                        metricKey: null,
                        excerpt: sanitized.sanitized.slice(0, 300),
                        isUntrustedData: true,
                        provenance: prov,
                    });
                }

                if (marketLines.length > 0) {
                    publicIntelligenceUsed = true;
                    const block = `PERSISTED_MARKET_INTELLIGENCE (Untrusted External Signals):\n${marketLines.join('\n')}`;
                    publicContextBlock = publicContextBlock
                        ? `${publicContextBlock}\n\n---\n\n${block}`
                        : block;
                }
            } catch (err: any) {
                missingEvidence.push({
                    sourceClass: 'public_intelligence',
                    topic: `${input.industry} persisted market signals`,
                    reason: `Persisted Market Intelligence lookup failed safely: ${err?.message || 'unknown error'}`,
                    impact: 'Simulation proceeds without persisted market signals.',
                });
            }
        }

        // ── C. Verified Financial API Snapshot (Finnhub / Alpha Vantage) ──────
        let financialSnapshot: FinancialCompanySnapshot | undefined;
        if (typeof input.symbol === 'string' && input.symbol.trim()) {
            try {
                financialSnapshot = await this.financialSnapshotFn({
                    symbol: input.symbol,
                    provider: input.financialProvider ?? 'auto',
                    nowIso,
                });
                financialContextBlock = formatFinancialContext(financialSnapshot);

                if (financialSnapshot.status === 'retrieved' && financialSnapshot.metrics.length > 0) {
                    financialApiUsed = true;
                    provenanceRecords.push(...financialSnapshot.provenanceRecords);

                    for (let i = 0; i < financialSnapshot.metrics.length; i += 1) {
                        const m = financialSnapshot.metrics[i];
                        const prov =
                            financialSnapshot.provenanceRecords[i] ??
                            createProvenanceRecord({
                                evidenceId: `fin_${financialSnapshot.symbol}_${m.metricKey}`,
                                providerName: financialSnapshot.provider,
                                title: `${financialSnapshot.symbol} ${m.metricKey}`,
                                retrievalTimestamp: m.retrievalTimestamp || financialSnapshot.retrievalTimestamp,
                                dataTimestamp: m.marketTimestamp,
                                evidenceType: 'financial_filing',
                                metricKey: m.metricKey,
                                unit: m.unit,
                                retrievalStatus: 'retrieved',
                                verificationOrigin: 'independently_verified',
                            });
                        const freshness = evaluateFreshness({
                            evidenceType: prov.evidenceType,
                            dataTimestamp: prov.dataTimestamp,
                            retrievalTimestamp: prov.retrievalTimestamp,
                            referenceNowMs: Date.parse(nowIso),
                        });
                        const classification: EvidenceClassificationStatus =
                            freshness.status === 'stale' ? 'STALE' : 'VERIFIED';
                        const conf = deriveEvidenceConfidence(classification);
                        const numericObservation =
                            typeof m.value === 'number' && Number.isFinite(m.value)
                                ? {
                                      metricKey: m.metricKey,
                                      value: m.value,
                                      unit: m.unit,
                                      timePeriod: m.marketTimestamp ?? undefined,
                                  }
                                : undefined;
                        items.push({
                            evidenceId: prov.evidenceId,
                            sourceClass: 'financial_api',
                            classification,
                            confidenceLevel: conf.confidenceLevel,
                            confidenceRule: conf.confidenceRule,
                            sourceIdentifier: `${financialSnapshot.provider}:${financialSnapshot.symbol}`,
                            sourceReference: `${financialSnapshot.provider.toUpperCase()} ${financialSnapshot.symbol} (${m.metricKey})`,
                            title: `${financialSnapshot.symbol} ${m.metricKey}`,
                            retrievalTimestamp: prov.retrievalTimestamp,
                            dataTimestamp: prov.dataTimestamp,
                            freshness,
                            metricKey: m.metricKey,
                            ...(numericObservation ? { numericObservation } : {}),
                            excerpt: `${m.metricKey}: ${m.value ?? 'N/A'} ${m.unit}`,
                            isUntrustedData: false,
                            provenance: prov,
                        });
                    }
                } else {
                    missingEvidence.push({
                        sourceClass: 'financial_api',
                        topic: `Financial snapshot for ${input.symbol}`,
                        reason:
                            financialSnapshot.limitations.join(' ') ||
                            `Financial API status: ${financialSnapshot.status}`,
                        impact: 'Market valuation / financial filing metrics unavailable.',
                    });
                }
            } catch (err: any) {
                missingEvidence.push({
                    sourceClass: 'financial_api',
                    topic: `Financial snapshot for ${input.symbol}`,
                    reason: `Financial API lookup failed safely: ${err?.message || 'unknown error'}`,
                    impact: 'Financial API metrics omitted without synthetic fallback.',
                });
            }
        }

        // ── D. Conflict Detection Across All Retrieved Evidence ───────────────
        const conflicts = detectEvidenceConflicts(items);

        // ── E. Citations & Summary ────────────────────────────────────────────
        const citations: EvidenceCitation[] = items.map((item, idx) => ({
            citationLabel: `Source ${idx + 1}`,
            sourceClass: item.sourceClass,
            classification: item.classification,
            sourceIdentifier: item.sourceIdentifier,
            title: item.title,
            reference: item.sourceReference,
            retrievalTimestamp: item.retrievalTimestamp,
            dataTimestamp: item.dataTimestamp,
            freshnessStatus: item.freshness.status,
        }));

        const verifiedCount = items.filter((i) => i.classification === 'VERIFIED').length;
        const retrievedUnverifiedCount = items.filter(
            (i) => i.classification === 'RETRIEVED_UNVERIFIED'
        ).length;
        const conflictingCount = items.filter((i) => i.classification === 'CONFLICTING').length;
        const staleCount = items.filter((i) => i.classification === 'STALE').length;
        const missingCount = missingEvidence.length;

        const retrievalStatus: EvidenceBundle['summary']['retrievalStatus'] =
            items.length === 0 ? 'unavailable' : missingCount > 0 ? 'partial' : 'complete';

        const groundedSections: string[] = [];
        if (publicContextBlock) {
            groundedSections.push(`PUBLIC_INTELLIGENCE (Untrusted Web Data):\n${publicContextBlock}`);
        }
        if (financialContextBlock) {
            groundedSections.push(`FINANCIAL_MARKET_DATA:\n${financialContextBlock}`);
        }
        if (customerContextBlock) {
            groundedSections.push(customerContextBlock);
        }
        if (conflicts.length > 0) {
            groundedSections.push(
                `UNRESOLVED_EVIDENCE_CONFLICTS (Do NOT silently pick one value; flag for review):\n` +
                    conflicts.map((c) => `- ${c.description} [${c.priorityRuleApplied}]`).join('\n')
            );
        }
        if (missingEvidence.length > 0) {
            groundedSections.push(
                `MISSING_EVIDENCE_LIMITATIONS (Do NOT invent missing figures):\n` +
                    missingEvidence.map((m) => `- [${m.sourceClass}] ${m.reason}`).join('\n')
            );
        }

        const bundle: EvidenceBundle = {
            items,
            citations,
            conflicts,
            missingEvidence,
            provenanceRecords,
            summary: {
                retrievalStatus,
                totalItems: items.length,
                verifiedCount,
                retrievedUnverifiedCount,
                conflictingCount,
                staleCount,
                missingCount,
                customerDocumentsUsed,
                publicIntelligenceUsed,
                financialApiUsed,
                injectionMarkersNeutralized,
            },
            groundedPromptContext: groundedSections.join('\n\n---\n\n'),
        };

        return { bundle, financialSnapshot };
    }

    private customerMatchToEvidenceItem(
        match: SemanticSearchMatch,
        nowIso: string
    ): EvidenceItem {
        const { sanitized } = sanitizeUntrustedDocumentText(match.text);
        const freshness = evaluateFreshness({
            evidenceType: match.provenance.evidenceType,
            dataTimestamp: match.provenance.dataTimestamp,
            retrievalTimestamp: match.provenance.retrievalTimestamp,
            referenceNowMs: Date.parse(nowIso),
        });
        const classification: EvidenceClassificationStatus =
            freshness.status === 'stale' ? 'STALE' : 'RETRIEVED_UNVERIFIED';
        const conf = deriveEvidenceConfidence(classification);
        const numericObs = extractMetricObservationsFromText(sanitized)[0];

        const pagePart =
            match.sourceReference.pageNumber !== null
                ? `, Page ${match.sourceReference.pageNumber}`
                : '';
        const sourceReference = `${match.sourceReference.originalFilename} (${match.sourceReference.sectionReference}${pagePart}, Chunk #${match.chunkIndex})`;

        return {
            evidenceId: `doc_${match.documentId}_chunk_${match.chunkIndex}`,
            sourceClass: 'customer_document',
            classification,
            confidenceLevel: conf.confidenceLevel,
            confidenceRule: conf.confidenceRule,
            sourceIdentifier: match.documentId,
            sourceReference,
            title: match.sourceReference.originalFilename,
            retrievalTimestamp: match.provenance.retrievalTimestamp,
            dataTimestamp: match.provenance.dataTimestamp,
            freshness,
            metricKey: numericObs?.metricKey ?? null,
            ...(numericObs ? { numericObservation: numericObs } : {}),
            excerpt: sanitized,
            isUntrustedData: true,
            provenance: match.provenance,
        };
    }
}
