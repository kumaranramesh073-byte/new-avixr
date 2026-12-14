/* ═══════════════════════════════════════════════════════════════════════════
   Q-SIMUTRON — Market Intelligence Persistence Store
   Provides `InMemoryMarketIntelligenceStore` (offline tests) and
   `SupabaseMarketIntelligenceStore` (production PostgreSQL persistence).
   ═══════════════════════════════════════════════════════════════════════════ */

import type { SupabaseClient } from '@supabase/supabase-js';
import type {
    CompetitorForecast,
    EventSimulationRecord,
    IngestionJobState,
    IngestionRunRecord,
    MarketEventCluster,
    MarketWeakSignal,
    NewsProviderName,
    NormalizedNewsItem,
} from './types.js';

export interface MarketIntelligenceStore {
    getJobState(sourceName: NewsProviderName): Promise<IngestionJobState | null>;
    saveJobState(job: IngestionJobState): Promise<void>;
    listJobStates(): Promise<IngestionJobState[]>;
    saveRun(run: IngestionRunRecord): Promise<void>;
    listRuns(sourceName?: NewsProviderName, limit?: number): Promise<IngestionRunRecord[]>;

    findNewsByUrlHash(urlHash: string): Promise<NormalizedNewsItem | null>;
    listRecentNews(limit?: number): Promise<NormalizedNewsItem[]>;
    saveNewsItem(item: NormalizedNewsItem): Promise<void>;
    pruneExpiredNews(nowIso: string): Promise<number>;

    getEventById(eventId: string): Promise<MarketEventCluster | null>;
    listEvents(organizationId?: string | null, limit?: number): Promise<MarketEventCluster[]>;
    saveEvent(event: MarketEventCluster): Promise<void>;

    saveEventSimulation(sim: EventSimulationRecord): Promise<void>;
    listEventSimulations(organizationId: string, eventId?: string): Promise<EventSimulationRecord[]>;

    saveWeakSignal(signal: MarketWeakSignal): Promise<boolean>;
    listWeakSignals(organizationId: string, signalType?: MarketWeakSignal['signalType']): Promise<MarketWeakSignal[]>;

    saveForecast(forecast: CompetitorForecast): Promise<void>;
    getForecastById(forecastId: string, organizationId: string): Promise<CompetitorForecast | null>;
    listForecasts(organizationId: string, competitorEntity?: string): Promise<CompetitorForecast[]>;
}

async function getDefaultSupabaseAdmin(): Promise<SupabaseClient> {
    const mod = await import('../../middleware/auth.js');
    return mod.supabaseAdmin;
}

export class InMemoryMarketIntelligenceStore implements MarketIntelligenceStore {
    private readonly jobs = new Map<NewsProviderName, IngestionJobState>();
    private readonly runs: IngestionRunRecord[] = [];
    private readonly news = new Map<string, NormalizedNewsItem>();
    private readonly newsByUrlHash = new Map<string, string>();
    private readonly events = new Map<string, MarketEventCluster>();
    private readonly simulations: EventSimulationRecord[] = [];
    private readonly weakSignals = new Map<string, MarketWeakSignal>();
    private readonly forecasts = new Map<string, CompetitorForecast>();

    async getJobState(sourceName: NewsProviderName): Promise<IngestionJobState | null> {
        const j = this.jobs.get(sourceName);
        return j ? { ...j, cursorState: { ...j.cursorState } } : null;
    }

    async saveJobState(job: IngestionJobState): Promise<void> {
        this.jobs.set(job.sourceName, { ...job, cursorState: { ...job.cursorState } });
    }

    async listJobStates(): Promise<IngestionJobState[]> {
        return Array.from(this.jobs.values()).map((j) => ({
            ...j,
            cursorState: { ...j.cursorState },
        }));
    }

    async saveRun(run: IngestionRunRecord): Promise<void> {
        const idx = this.runs.findIndex((r) => r.id === run.id);
        if (idx >= 0) this.runs[idx] = { ...run };
        else this.runs.unshift({ ...run });
    }

    async listRuns(sourceName?: NewsProviderName, limit = 20): Promise<IngestionRunRecord[]> {
        return this.runs
            .filter((r) => !sourceName || r.sourceName === sourceName)
            .slice(0, limit);
    }

    async findNewsByUrlHash(urlHash: string): Promise<NormalizedNewsItem | null> {
        const id = this.newsByUrlHash.get(urlHash);
        if (!id) return null;
        const item = this.news.get(id);
        return item ? { ...item } : null;
    }

    async listRecentNews(limit = 200): Promise<NormalizedNewsItem[]> {
        return Array.from(this.news.values())
            .sort((a, b) => b.ingestedAt.localeCompare(a.ingestedAt))
            .slice(0, limit);
    }

    async saveNewsItem(item: NormalizedNewsItem): Promise<void> {
        this.news.set(item.id, { ...item });
        this.newsByUrlHash.set(item.urlHash, item.id);
    }

    async pruneExpiredNews(nowIso: string): Promise<number> {
        const nowMs = Date.parse(nowIso);
        let pruned = 0;
        for (const [id, item] of this.news.entries()) {
            const expMs = Date.parse(item.retentionExpiresAt);
            if (Number.isFinite(expMs) && expMs <= nowMs) {
                this.news.delete(id);
                this.newsByUrlHash.delete(item.urlHash);
                pruned += 1;
            }
        }
        return pruned;
    }

    async getEventById(eventId: string): Promise<MarketEventCluster | null> {
        const ev = this.events.get(eventId);
        return ev ? { ...ev } : null;
    }

    async listEvents(organizationId?: string | null, limit = 100): Promise<MarketEventCluster[]> {
        return Array.from(this.events.values())
            .filter((e) => e.organizationId === null || (organizationId && e.organizationId === organizationId))
            .sort((a, b) => b.eventDate.localeCompare(a.eventDate))
            .slice(0, limit);
    }

    async saveEvent(event: MarketEventCluster): Promise<void> {
        this.events.set(event.id, { ...event });
    }

    async saveEventSimulation(sim: EventSimulationRecord): Promise<void> {
        this.simulations.unshift({ ...sim });
    }

    async listEventSimulations(
        organizationId: string,
        eventId?: string
    ): Promise<EventSimulationRecord[]> {
        return this.simulations.filter(
            (s) => s.organizationId === organizationId && (!eventId || s.eventId === eventId)
        );
    }

    async saveWeakSignal(signal: MarketWeakSignal): Promise<boolean> {
        const key = `${signal.organizationId}:${signal.signalHash}`;
        if (this.weakSignals.has(key)) return false;
        this.weakSignals.set(key, { ...signal });
        return true;
    }

    async listWeakSignals(
        organizationId: string,
        signalType?: MarketWeakSignal['signalType']
    ): Promise<MarketWeakSignal[]> {
        return Array.from(this.weakSignals.values())
            .filter((s) => s.organizationId === organizationId && (!signalType || s.signalType === signalType))
            .sort((a, b) => b.detectedAt.localeCompare(a.detectedAt));
    }

    async saveForecast(forecast: CompetitorForecast): Promise<void> {
        this.forecasts.set(`${forecast.organizationId}:${forecast.id}`, { ...forecast });
    }

    async getForecastById(
        forecastId: string,
        organizationId: string
    ): Promise<CompetitorForecast | null> {
        const f = this.forecasts.get(`${organizationId}:${forecastId}`);
        return f ? { ...f } : null;
    }

    async listForecasts(
        organizationId: string,
        competitorEntity?: string
    ): Promise<CompetitorForecast[]> {
        return Array.from(this.forecasts.values())
            .filter(
                (f) =>
                    f.organizationId === organizationId &&
                    (!competitorEntity || f.competitorEntity.toLowerCase() === competitorEntity.toLowerCase())
            )
            .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    }
}

export class SupabaseMarketIntelligenceStore implements MarketIntelligenceStore {
    private readonly db?: SupabaseClient;

    constructor(db?: SupabaseClient) {
        this.db = db;
    }

    private async client(): Promise<SupabaseClient> {
        return this.db ?? getDefaultSupabaseAdmin();
    }

    async getJobState(sourceName: NewsProviderName): Promise<IngestionJobState | null> {
        const db = await this.client();
        const { data, error } = await db
            .from('market_ingestion_jobs')
            .select('*')
            .eq('source_name', sourceName)
            .maybeSingle();
        if (error || !data) return null;
        return {
            sourceName: data.source_name,
            enabled: Boolean(data.enabled),
            intervalMinutes: Number(data.interval_minutes),
            retentionDays: Number(data.retention_days),
            status: data.status,
            lastRunAt: data.last_run_at ?? null,
            lastSuccessAt: data.last_success_at ?? null,
            lastError: data.last_error ?? null,
            cursorState: (data.cursor_state ?? {}) as Record<string, unknown>,
        };
    }

    async saveJobState(job: IngestionJobState): Promise<void> {
        const db = await this.client();
        const { error } = await db.from('market_ingestion_jobs').upsert({
            source_name: job.sourceName,
            enabled: job.enabled,
            interval_minutes: job.intervalMinutes,
            retention_days: job.retentionDays,
            status: job.status,
            last_run_at: job.lastRunAt,
            last_success_at: job.lastSuccessAt,
            last_error: job.lastError,
            cursor_state: job.cursorState,
            updated_at: new Date().toISOString(),
        });
        if (error) throw new Error(`Failed to persist ingestion job state: ${error.message}`);
    }

    async listJobStates(): Promise<IngestionJobState[]> {
        const db = await this.client();
        const { data, error } = await db.from('market_ingestion_jobs').select('*');
        if (error) throw new Error(`Failed to list ingestion jobs: ${error.message}`);
        return (data ?? []).map((row: any) => ({
            sourceName: row.source_name,
            enabled: Boolean(row.enabled),
            intervalMinutes: Number(row.interval_minutes),
            retentionDays: Number(row.retention_days),
            status: row.status,
            lastRunAt: row.last_run_at ?? null,
            lastSuccessAt: row.last_success_at ?? null,
            lastError: row.last_error ?? null,
            cursorState: (row.cursor_state ?? {}) as Record<string, unknown>,
        }));
    }

    async saveRun(run: IngestionRunRecord): Promise<void> {
        const db = await this.client();
        const { error } = await db.from('market_ingestion_runs').upsert({
            id: run.id,
            source_name: run.sourceName,
            status: run.status,
            started_at: run.startedAt,
            completed_at: run.completedAt,
            articles_fetched: run.articlesFetched,
            articles_deduplicated: run.articlesDeduplicated,
            events_created: run.eventsCreated,
            error_message: run.errorMessage,
        });
        if (error) throw new Error(`Failed to persist ingestion run: ${error.message}`);
    }

    async listRuns(sourceName?: NewsProviderName, limit = 20): Promise<IngestionRunRecord[]> {
        const db = await this.client();
        let query = db
            .from('market_ingestion_runs')
            .select('*')
            .order('started_at', { ascending: false })
            .limit(limit);
        if (sourceName) query = query.eq('source_name', sourceName);
        const { data, error } = await query;
        if (error) throw new Error(`Failed to list ingestion runs: ${error.message}`);
        return (data ?? []).map((r: any) => ({
            id: r.id,
            sourceName: r.source_name,
            status: r.status,
            startedAt: r.started_at,
            completedAt: r.completed_at ?? null,
            articlesFetched: Number(r.articles_fetched ?? 0),
            articlesDeduplicated: Number(r.articles_deduplicated ?? 0),
            eventsCreated: Number(r.events_created ?? 0),
            errorMessage: r.error_message ?? null,
        }));
    }

    async findNewsByUrlHash(urlHash: string): Promise<NormalizedNewsItem | null> {
        const db = await this.client();
        const { data, error } = await db
            .from('market_news_items')
            .select('*')
            .eq('url_hash', urlHash)
            .maybeSingle();
        if (error || !data) return null;
        return this.rowToNewsItem(data);
    }

    async listRecentNews(limit = 200): Promise<NormalizedNewsItem[]> {
        const db = await this.client();
        const { data, error } = await db
            .from('market_news_items')
            .select('*')
            .order('ingested_at', { ascending: false })
            .limit(limit);
        if (error) throw new Error(`Failed to list market news: ${error.message}`);
        return (data ?? []).map((r: any) => this.rowToNewsItem(r));
    }

    async saveNewsItem(item: NormalizedNewsItem): Promise<void> {
        const db = await this.client();
        const { error } = await db.from('market_news_items').upsert(
            {
                id: item.id,
                provider_name: item.providerName,
                provider_item_id: item.providerItemId,
                url: item.url,
                normalized_url: item.normalizedUrl,
                url_hash: item.urlHash,
                content_sha256: item.contentSha256,
                title: item.title,
                summary: item.summary,
                source_domain: item.sourceDomain,
                category: item.category,
                entities: item.entities,
                published_at: item.publishedAt,
                ingested_at: item.ingestedAt,
                canonical_event_id: item.canonicalEventId,
                duplicate_of_id: item.duplicateOfId,
                corroborating_sources: item.corroboratingSources,
                verification_status: item.verificationStatus,
                provenance: item.provenance,
                retention_expires_at: item.retentionExpiresAt,
            },
            { onConflict: 'url_hash' }
        );
        if (error) throw new Error(`Failed to save news item: ${error.message}`);
    }

    async pruneExpiredNews(nowIso: string): Promise<number> {
        const db = await this.client();
        const { data, error } = await db
            .from('market_news_items')
            .delete()
            .lte('retention_expires_at', nowIso)
            .select('id');
        if (error) throw new Error(`Failed to prune expired news: ${error.message}`);
        return Array.isArray(data) ? data.length : 0;
    }

    async getEventById(eventId: string): Promise<MarketEventCluster | null> {
        const db = await this.client();
        const { data, error } = await db
            .from('market_events')
            .select('*')
            .eq('id', eventId)
            .maybeSingle();
        if (error || !data) return null;
        return this.rowToEvent(data);
    }

    async listEvents(organizationId?: string | null, limit = 100): Promise<MarketEventCluster[]> {
        const db = await this.client();
        let query = db
            .from('market_events')
            .select('*')
            .order('event_date', { ascending: false })
            .limit(limit);
        if (organizationId) {
            if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(organizationId)) {
                throw new Error('Invalid organizationId format.');
            }
            query = query.or(`organization_id.is.null,organization_id.eq.${organizationId}`);
        } else {
            query = query.is('organization_id', null);
        }
        const { data, error } = await query;
        if (error) throw new Error(`Failed to list market events: ${error.message}`);
        return (data ?? []).map((r: any) => this.rowToEvent(r));
    }

    async saveEvent(event: MarketEventCluster): Promise<void> {
        const db = await this.client();
        const { error } = await db.from('market_events').upsert({
            id: event.id,
            organization_id: event.organizationId,
            canonical_title: event.canonicalTitle,
            summary: event.summary,
            category: event.category,
            entities: event.entities,
            event_date: event.eventDate,
            ingested_at: event.ingestedAt,
            source_count: event.sourceCount,
            evidence_confidence: event.evidenceConfidence,
            source_citations: event.sourceCitations,
            cluster_metadata: {
                articleIds: event.articleIds,
                clusterHistory: event.clusterHistory,
            },
            provenance: event.provenance,
            updated_at: new Date().toISOString(),
        });
        if (error) throw new Error(`Failed to save market event: ${error.message}`);
    }

    async saveEventSimulation(sim: EventSimulationRecord): Promise<void> {
        const db = await this.client();
        const { error } = await db.from('market_event_simulations').insert({
            id: sim.id,
            organization_id: sim.organizationId,
            user_id: sim.userId,
            event_id: sim.eventId,
            extracted_params: sim.extractedParams,
            simulation_result: {
                ...sim.simulationResult,
                composites: sim.composites,
                uncertaintyNotes: sim.uncertaintyNotes,
            },
            decision_score: sim.decisionScore,
            verification_report: sim.verificationReport,
            assumptions: sim.assumptions,
            evidence_references: sim.evidenceReferences,
            created_at: sim.createdAt,
        });
        if (error) throw new Error(`Failed to save event simulation: ${error.message}`);
    }

    async listEventSimulations(
        organizationId: string,
        eventId?: string
    ): Promise<EventSimulationRecord[]> {
        const db = await this.client();
        let query = db
            .from('market_event_simulations')
            .select('*')
            .eq('organization_id', organizationId)
            .order('created_at', { ascending: false });
        if (eventId) query = query.eq('event_id', eventId);
        const { data, error } = await query;
        if (error) throw new Error(`Failed to list event simulations: ${error.message}`);
        return (data ?? []).map((r: any) => ({
            id: r.id,
            organizationId: r.organization_id,
            userId: r.user_id,
            eventId: r.event_id,
            extractedParams: r.extracted_params,
            composites: r.simulation_result?.composites ?? {
                marketScore: 0,
                competitorThreat: 0,
                volatilityIndex: 0,
            },
            simulationResult: r.simulation_result,
            decisionScore: r.decision_score,
            verificationReport: r.verification_report,
            assumptions: r.assumptions ?? [],
            uncertaintyNotes: r.simulation_result?.uncertaintyNotes ?? '',
            evidenceReferences: r.evidence_references ?? [],
            createdAt: r.created_at,
        }));
    }

    async saveWeakSignal(signal: MarketWeakSignal): Promise<boolean> {
        const db = await this.client();
        const { data, error } = await db
            .from('market_weak_signals')
            .upsert(
                {
                    id: signal.id,
                    organization_id: signal.organizationId,
                    signal_type: signal.signalType,
                    source: signal.source,
                    entity: signal.entity,
                    title: signal.title,
                    signal_timestamp: signal.timestamp,
                    detected_at: signal.detectedAt,
                    evidence: signal.evidence,
                    source_url: signal.sourceUrl,
                    relevance_score: signal.relevance,
                    signal_strength: signal.signalStrength,
                    explanation: signal.explanation,
                    limitations: signal.limitations,
                    signal_hash: signal.signalHash,
                    provenance: signal.provenance,
                },
                { onConflict: 'organization_id,signal_hash', ignoreDuplicates: true }
            )
            .select('id');
        if (error) throw new Error(`Failed to save weak signal: ${error.message}`);
        return Array.isArray(data) && data.length > 0;
    }

    async listWeakSignals(
        organizationId: string,
        signalType?: MarketWeakSignal['signalType']
    ): Promise<MarketWeakSignal[]> {
        const db = await this.client();
        let query = db
            .from('market_weak_signals')
            .select('*')
            .eq('organization_id', organizationId)
            .order('detected_at', { ascending: false });
        if (signalType) query = query.eq('signal_type', signalType);
        const { data, error } = await query;
        if (error) throw new Error(`Failed to list weak signals: ${error.message}`);
        return (data ?? []).map((r: any) => ({
            id: r.id,
            organizationId: r.organization_id,
            signalType: r.signal_type,
            source: r.source,
            timestamp: r.signal_timestamp ?? null,
            detectedAt: r.detected_at,
            entity: r.entity,
            title: r.title,
            evidence: r.evidence,
            sourceUrl: r.source_url ?? null,
            relevance: Number(r.relevance_score ?? 0),
            signalStrength: Number(r.signal_strength ?? 0),
            explanation: r.explanation,
            limitations: r.limitations ?? [],
            signalHash: r.signal_hash,
            provenance: r.provenance,
            disclaimer: 'Weak signal only — not a confirmed strategic decision.',
        }));
    }

    async saveForecast(forecast: CompetitorForecast): Promise<void> {
        const db = await this.client();
        const { error } = await db.from('competitor_forecasts').upsert({
            id: forecast.id,
            organization_id: forecast.organizationId,
            user_id: forecast.userId,
            competitor_entity: forecast.competitorEntity,
            predicted_action: forecast.predictedAction,
            probability_estimate: forecast.probabilityEstimate,
            historical_base_rate: forecast.historicalBaseRate,
            forecast_horizon: forecast.forecastHorizon,
            version: forecast.version,
            insufficient_evidence: forecast.insufficientEvidence,
            observed_facts: forecast.observedFacts,
            assumptions: forecast.assumptions,
            supporting_evidence: forecast.supportingEvidence,
            alternative_explanations: forecast.alternativeExplanations,
            invalidation_conditions: forecast.invalidationConditions,
            uncertainty_notes: forecast.uncertaintyNotes,
            actual_outcome: forecast.actualOutcome,
            outcome_notes: forecast.outcomeNotes,
            outcome_recorded_at: forecast.outcomeRecordedAt,
            brier_score: forecast.brierScore,
            created_at: forecast.createdAt,
            updated_at: forecast.updatedAt,
        });
        if (error) throw new Error(`Failed to save forecast: ${error.message}`);
    }

    async getForecastById(
        forecastId: string,
        organizationId: string
    ): Promise<CompetitorForecast | null> {
        const db = await this.client();
        const { data, error } = await db
            .from('competitor_forecasts')
            .select('*')
            .eq('id', forecastId)
            .eq('organization_id', organizationId)
            .maybeSingle();
        if (error || !data) return null;
        return this.rowToForecast(data);
    }

    async listForecasts(
        organizationId: string,
        competitorEntity?: string
    ): Promise<CompetitorForecast[]> {
        const db = await this.client();
        let query = db
            .from('competitor_forecasts')
            .select('*')
            .eq('organization_id', organizationId)
            .order('created_at', { ascending: false });
        if (competitorEntity) query = query.eq('competitor_entity', competitorEntity);
        const { data, error } = await query;
        if (error) throw new Error(`Failed to list forecasts: ${error.message}`);
        return (data ?? []).map((r: any) => this.rowToForecast(r));
    }

    private rowToNewsItem(r: any): NormalizedNewsItem {
        return {
            id: r.id,
            providerName: r.provider_name,
            providerItemId: r.provider_item_id ?? null,
            url: r.url,
            normalizedUrl: r.normalized_url,
            urlHash: r.url_hash,
            contentSha256: r.content_sha256,
            title: r.title,
            summary: r.summary ?? '',
            sourceDomain: r.source_domain ?? null,
            category: r.category ?? 'market_news',
            entities: r.entities ?? [],
            publishedAt: r.published_at ?? null,
            ingestedAt: r.ingested_at,
            canonicalEventId: r.canonical_event_id ?? null,
            duplicateOfId: r.duplicate_of_id ?? null,
            corroboratingSources: r.corroborating_sources ?? [],
            verificationStatus: r.verification_status ?? 'unverified',
            provenance: r.provenance ?? {},
            retentionExpiresAt: r.retention_expires_at,
        };
    }

    private rowToEvent(r: any): MarketEventCluster {
        return {
            id: r.id,
            organizationId: r.organization_id ?? null,
            canonicalTitle: r.canonical_title,
            summary: r.summary,
            category: r.category,
            entities: r.entities ?? [],
            eventDate: r.event_date,
            ingestedAt: r.ingested_at,
            sourceCount: Number(r.source_count ?? 1),
            evidenceConfidence: Number(r.evidence_confidence ?? 0.5),
            articleIds: r.cluster_metadata?.articleIds ?? [],
            sourceCitations: r.source_citations ?? [],
            clusterHistory: r.cluster_metadata?.clusterHistory ?? [],
            provenance: r.provenance ?? {},
        };
    }

    private rowToForecast(r: any): CompetitorForecast {
        return {
            id: r.id,
            organizationId: r.organization_id,
            userId: r.user_id,
            competitorEntity: r.competitor_entity,
            predictedAction: r.predicted_action,
            probabilityEstimate:
                typeof r.probability_estimate === 'number' ? r.probability_estimate : null,
            historicalBaseRate:
                typeof r.historical_base_rate === 'number' ? r.historical_base_rate : null,
            forecastHorizon: r.forecast_horizon,
            version: Number(r.version ?? 1),
            insufficientEvidence: Boolean(r.insufficient_evidence),
            observedFacts: r.observed_facts ?? [],
            assumptions: r.assumptions ?? [],
            supportingEvidence: r.supporting_evidence ?? [],
            alternativeExplanations: r.alternative_explanations ?? [],
            invalidationConditions: r.invalidation_conditions ?? [],
            uncertaintyNotes: r.uncertainty_notes ?? '',
            actualOutcome: typeof r.actual_outcome === 'boolean' ? r.actual_outcome : null,
            outcomeNotes: r.outcome_notes ?? null,
            outcomeRecordedAt: r.outcome_recorded_at ?? null,
            brierScore: typeof r.brier_score === 'number' ? r.brier_score : null,
            createdAt: r.created_at,
            updatedAt: r.updated_at,
        };
    }
}
