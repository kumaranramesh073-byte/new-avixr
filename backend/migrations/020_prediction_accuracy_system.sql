-- Migration 020: Immutable Prediction Snapshots, Actual Outcomes & SEC Filing Revisions
-- Safe, non-destructive, organization-isolated with RLS.

CREATE TABLE IF NOT EXISTS public.prediction_snapshots (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    prediction_id TEXT NOT NULL,
    organization_id UUID NOT NULL,
    user_id UUID NOT NULL,
    entity_id TEXT NOT NULL,
    entity_name TEXT NOT NULL,
    entity_type TEXT NOT NULL CHECK (entity_type IN ('real_public', 'synthetic')),
    metric_key TEXT NOT NULL,
    unit TEXT NOT NULL,
    predicted_value DOUBLE PRECISION NOT NULL,
    previous_actual_value DOUBLE PRECISION,
    lower_bound DOUBLE PRECISION,
    upper_bound DOUBLE PRECISION,
    confidence_score DOUBLE PRECISION,
    model_name TEXT NOT NULL,
    model_version TEXT NOT NULL,
    feature_timestamp TIMESTAMPTZ NOT NULL,
    forecast_timestamp TIMESTAMPTZ NOT NULL,
    expected_observation_date DATE NOT NULL,
    input_snapshot_ref TEXT NOT NULL,
    source_refs JSONB NOT NULL DEFAULT '[]'::jsonb,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (organization_id, prediction_id)
);

CREATE INDEX IF NOT EXISTS idx_prediction_snapshots_org_obs
    ON public.prediction_snapshots (organization_id, expected_observation_date DESC);

CREATE TABLE IF NOT EXISTS public.prediction_outcomes (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    prediction_snapshot_id UUID NOT NULL REFERENCES public.prediction_snapshots(id) ON DELETE CASCADE,
    organization_id UUID NOT NULL,
    actual_value DOUBLE PRECISION NOT NULL,
    filed_date DATE NOT NULL,
    accession_number TEXT NOT NULL,
    form TEXT NOT NULL,
    source_url TEXT NOT NULL,
    recorded_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (prediction_snapshot_id)
);

CREATE TABLE IF NOT EXISTS public.prediction_outcome_revisions (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    prediction_snapshot_id UUID NOT NULL REFERENCES public.prediction_snapshots(id) ON DELETE CASCADE,
    organization_id UUID NOT NULL,
    revised_value DOUBLE PRECISION NOT NULL,
    filed_date DATE NOT NULL,
    accession_number TEXT NOT NULL,
    form TEXT NOT NULL,
    source_url TEXT NOT NULL,
    recorded_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (prediction_snapshot_id, accession_number)
);

ALTER TABLE public.prediction_snapshots ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.prediction_outcomes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.prediction_outcome_revisions ENABLE ROW LEVEL SECURITY;

CREATE POLICY prediction_snapshots_org_isolation ON public.prediction_snapshots
    USING (organization_id = auth.uid());

CREATE POLICY prediction_outcomes_org_isolation ON public.prediction_outcomes
    USING (organization_id = auth.uid());

CREATE POLICY prediction_outcome_revisions_org_isolation ON public.prediction_outcome_revisions
    USING (organization_id = auth.uid());
