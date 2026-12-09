-- ═══════════════════════════════════════════════════════════════════════════
-- Q-SIMUTRON — Migration 020: Historical Financial Records & Backtesting Runs
-- Forward-only, additive, RLS-isolated. Not yet applied to staging/production.
-- ═══════════════════════════════════════════════════════════════════════════

CREATE TABLE IF NOT EXISTS public.historical_financial_records (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    organization_id TEXT NOT NULL,
    company_name TEXT NOT NULL,
    cik TEXT,
    xbrl_tag TEXT NOT NULL,
    fiscal_year INTEGER NOT NULL,
    period_end DATE NOT NULL,
    reported_value NUMERIC,
    normalized_value NUMERIC,
    currency TEXT NOT NULL DEFAULT 'USD',
    unit TEXT NOT NULL DEFAULT 'USD',
    data_tier TEXT NOT NULL CHECK (
        data_tier IN ('official_reported', 'normalized_reported', 'derived_calculated', 'estimated', 'unavailable')
    ),
    source_identity TEXT NOT NULL,
    source_url TEXT,
    accession_number TEXT,
    is_restated BOOLEAN NOT NULL DEFAULT false,
    retrieved_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_hist_fin_org_cik_fy
    ON public.historical_financial_records (organization_id, cik, fiscal_year DESC);

ALTER TABLE public.historical_financial_records ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS historical_financial_records_tenant_isolation ON public.historical_financial_records;
CREATE POLICY historical_financial_records_tenant_isolation ON public.historical_financial_records
    USING (organization_id = current_setting('app.organization_id', true))
    WITH CHECK (organization_id = current_setting('app.organization_id', true));

CREATE TABLE IF NOT EXISTS public.backtest_benchmark_runs (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    organization_id TEXT NOT NULL,
    benchmark_name TEXT NOT NULL,
    total_scenarios INTEGER NOT NULL CHECK (total_scenarios >= 0),
    evaluated_count INTEGER NOT NULL CHECK (evaluated_count >= 0),
    mae NUMERIC,
    rmse NUMERIC,
    mape NUMERIC,
    results_json JSONB NOT NULL DEFAULT '[]'::jsonb,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_backtest_runs_org_created
    ON public.backtest_benchmark_runs (organization_id, created_at DESC);

ALTER TABLE public.backtest_benchmark_runs ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS backtest_benchmark_runs_tenant_isolation ON public.backtest_benchmark_runs;
CREATE POLICY backtest_benchmark_runs_tenant_isolation ON public.backtest_benchmark_runs
    USING (organization_id = current_setting('app.organization_id', true))
    WITH CHECK (organization_id = current_setting('app.organization_id', true));
