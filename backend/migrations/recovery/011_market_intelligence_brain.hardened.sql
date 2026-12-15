-- ═══════════════════════════════════════════════════════════════════════════
-- Q-SIMUTRON — Market Intelligence & Brain Schema (HARDENED)
-- Adds explicit WITH CHECK clauses on tenant-scoped FOR ALL policies.
-- ═══════════════════════════════════════════════════════════════════════════

CREATE TABLE IF NOT EXISTS public.market_ingestion_jobs (
    source_name TEXT PRIMARY KEY,
    enabled BOOLEAN NOT NULL DEFAULT true,
    interval_minutes INTEGER NOT NULL DEFAULT 60 CHECK (interval_minutes >= 5),
    retention_days INTEGER NOT NULL DEFAULT 90 CHECK (retention_days >= 1),
    status TEXT NOT NULL DEFAULT 'idle' CHECK (status IN ('idle', 'running', 'healthy', 'degraded', 'error')),
    last_run_at TIMESTAMPTZ,
    last_success_at TIMESTAMPTZ,
    last_error TEXT,
    cursor_state JSONB NOT NULL DEFAULT '{}'::jsonb,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.market_ingestion_runs (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    source_name TEXT NOT NULL REFERENCES public.market_ingestion_jobs(source_name) ON DELETE CASCADE,
    status TEXT NOT NULL CHECK (status IN ('running', 'completed', 'failed')),
    started_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    completed_at TIMESTAMPTZ,
    articles_fetched INTEGER NOT NULL DEFAULT 0,
    articles_deduplicated INTEGER NOT NULL DEFAULT 0,
    events_created INTEGER NOT NULL DEFAULT 0,
    error_message TEXT,
    metadata JSONB NOT NULL DEFAULT '{}'::jsonb
);

CREATE INDEX IF NOT EXISTS idx_market_ingestion_runs_source_started
    ON public.market_ingestion_runs (source_name, started_at DESC);

CREATE TABLE IF NOT EXISTS public.market_events (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    organization_id UUID REFERENCES public.organizations(id) ON DELETE CASCADE,
    canonical_title TEXT NOT NULL,
    summary TEXT NOT NULL,
    category TEXT NOT NULL DEFAULT 'market_news',
    entities TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
    event_date TIMESTAMPTZ NOT NULL,
    ingested_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    source_count INTEGER NOT NULL DEFAULT 1,
    evidence_confidence DOUBLE PRECISION NOT NULL DEFAULT 0.5 CHECK (evidence_confidence >= 0 AND evidence_confidence <= 1),
    source_citations JSONB NOT NULL DEFAULT '[]'::jsonb,
    cluster_metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
    provenance JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_market_events_org_date
    ON public.market_events (organization_id, event_date DESC);

CREATE TABLE IF NOT EXISTS public.market_news_items (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    provider_name TEXT NOT NULL,
    provider_item_id TEXT,
    url TEXT NOT NULL,
    normalized_url TEXT NOT NULL,
    url_hash TEXT NOT NULL,
    content_sha256 TEXT NOT NULL,
    title TEXT NOT NULL,
    summary TEXT,
    source_domain TEXT,
    category TEXT NOT NULL DEFAULT 'market_news',
    entities TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
    published_at TIMESTAMPTZ,
    ingested_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    canonical_event_id UUID REFERENCES public.market_events(id) ON DELETE SET NULL,
    duplicate_of_id UUID REFERENCES public.market_news_items(id) ON DELETE SET NULL,
    corroborating_sources JSONB NOT NULL DEFAULT '[]'::jsonb,
    verification_status TEXT NOT NULL DEFAULT 'unverified',
    provenance JSONB NOT NULL DEFAULT '{}'::jsonb,
    retention_expires_at TIMESTAMPTZ
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_market_news_url_hash
    ON public.market_news_items (url_hash);

CREATE INDEX IF NOT EXISTS idx_market_news_content_sha256
    ON public.market_news_items (content_sha256);

CREATE INDEX IF NOT EXISTS idx_market_news_event_id
    ON public.market_news_items (canonical_event_id);

CREATE TABLE IF NOT EXISTS public.market_event_simulations (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    organization_id UUID NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
    user_id TEXT NOT NULL,
    event_id UUID NOT NULL REFERENCES public.market_events(id) ON DELETE CASCADE,
    extracted_params JSONB NOT NULL DEFAULT '{}'::jsonb,
    simulation_result JSONB NOT NULL DEFAULT '{}'::jsonb,
    decision_score JSONB NOT NULL DEFAULT '{}'::jsonb,
    verification_report JSONB NOT NULL DEFAULT '{}'::jsonb,
    assumptions TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
    evidence_references TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_market_event_sims_org_created
    ON public.market_event_simulations (organization_id, created_at DESC);

CREATE TABLE IF NOT EXISTS public.market_weak_signals (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    organization_id UUID NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
    signal_type TEXT NOT NULL CHECK (signal_type IN ('patent', 'research', 'hiring')),
    source TEXT NOT NULL,
    entity TEXT NOT NULL,
    title TEXT NOT NULL,
    signal_timestamp TIMESTAMPTZ,
    detected_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    evidence TEXT NOT NULL,
    source_url TEXT,
    relevance_score INTEGER NOT NULL DEFAULT 0 CHECK (relevance_score >= 0 AND relevance_score <= 100),
    signal_strength INTEGER NOT NULL DEFAULT 0 CHECK (signal_strength >= 0 AND signal_strength <= 100),
    explanation TEXT NOT NULL,
    limitations TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
    signal_hash TEXT NOT NULL,
    provenance JSONB NOT NULL DEFAULT '{}'::jsonb
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_market_weak_signals_org_hash
    ON public.market_weak_signals (organization_id, signal_hash);

CREATE TABLE IF NOT EXISTS public.competitor_forecasts (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    organization_id UUID NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
    user_id TEXT NOT NULL,
    competitor_entity TEXT NOT NULL,
    predicted_action TEXT NOT NULL,
    probability_estimate DOUBLE PRECISION CHECK (probability_estimate >= 0 AND probability_estimate <= 1),
    historical_base_rate DOUBLE PRECISION CHECK (historical_base_rate >= 0 AND historical_base_rate <= 1),
    forecast_horizon TEXT NOT NULL,
    version INTEGER NOT NULL DEFAULT 1,
    insufficient_evidence BOOLEAN NOT NULL DEFAULT false,
    observed_facts TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
    assumptions TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
    supporting_evidence JSONB NOT NULL DEFAULT '[]'::jsonb,
    alternative_explanations TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
    invalidation_conditions TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
    uncertainty_notes TEXT NOT NULL,
    actual_outcome BOOLEAN,
    outcome_notes TEXT,
    outcome_recorded_at TIMESTAMPTZ,
    brier_score DOUBLE PRECISION,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_competitor_forecasts_org_entity
    ON public.competitor_forecasts (organization_id, competitor_entity, created_at DESC);

ALTER TABLE public.market_ingestion_jobs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.market_ingestion_runs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.market_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.market_news_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.market_event_simulations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.market_weak_signals ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.competitor_forecasts ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS market_events_select_auth ON public.market_events;
CREATE POLICY market_events_select_auth ON public.market_events
    FOR SELECT TO authenticated
    USING (
        organization_id IS NULL
        OR EXISTS (
            SELECT 1 FROM public.organization_memberships m
            WHERE m.organization_id = market_events.organization_id
              AND m.user_id::text = (select auth.uid())::text
        )
    );

DROP POLICY IF EXISTS market_news_select_auth ON public.market_news_items;
CREATE POLICY market_news_select_auth ON public.market_news_items
    FOR SELECT TO authenticated
    USING (true);

DROP POLICY IF EXISTS market_event_sims_org ON public.market_event_simulations;
CREATE POLICY market_event_sims_org ON public.market_event_simulations
    FOR ALL TO authenticated
    USING (
        EXISTS (
            SELECT 1 FROM public.organization_memberships m
            WHERE m.organization_id = market_event_simulations.organization_id
              AND m.user_id::text = (select auth.uid())::text
        )
    )
    WITH CHECK (
        EXISTS (
            SELECT 1 FROM public.organization_memberships m
            WHERE m.organization_id = market_event_simulations.organization_id
              AND m.user_id::text = (select auth.uid())::text
        )
    );

DROP POLICY IF EXISTS market_weak_signals_org ON public.market_weak_signals;
CREATE POLICY market_weak_signals_org ON public.market_weak_signals
    FOR ALL TO authenticated
    USING (
        EXISTS (
            SELECT 1 FROM public.organization_memberships m
            WHERE m.organization_id = market_weak_signals.organization_id
              AND m.user_id::text = (select auth.uid())::text
        )
    )
    WITH CHECK (
        EXISTS (
            SELECT 1 FROM public.organization_memberships m
            WHERE m.organization_id = market_weak_signals.organization_id
              AND m.user_id::text = (select auth.uid())::text
        )
    );

DROP POLICY IF EXISTS competitor_forecasts_org ON public.competitor_forecasts;
CREATE POLICY competitor_forecasts_org ON public.competitor_forecasts
    FOR ALL TO authenticated
    USING (
        EXISTS (
            SELECT 1 FROM public.organization_memberships m
            WHERE m.organization_id = competitor_forecasts.organization_id
              AND m.user_id::text = (select auth.uid())::text
        )
    )
    WITH CHECK (
        EXISTS (
            SELECT 1 FROM public.organization_memberships m
            WHERE m.organization_id = competitor_forecasts.organization_id
              AND m.user_id::text = (select auth.uid())::text
        )
    );

REVOKE ALL ON public.market_ingestion_jobs, public.market_ingestion_runs, public.market_events, public.market_news_items, public.market_event_simulations, public.market_weak_signals, public.competitor_forecasts FROM anon, public;
GRANT SELECT ON public.market_events, public.market_news_items TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.market_event_simulations, public.market_weak_signals, public.competitor_forecasts TO authenticated;
GRANT ALL ON public.market_ingestion_jobs, public.market_ingestion_runs, public.market_events, public.market_news_items, public.market_event_simulations, public.market_weak_signals, public.competitor_forecasts TO service_role;
