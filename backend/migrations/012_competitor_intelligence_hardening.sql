-- ═══════════════════════════════════════════════════════════════════════════
-- Q-SIMUTRON — Migration 012: Competitor Intelligence Schema & RLS Hardening
-- Idempotent, NON-DESTRUCTIVE migration for review prior to production run.
-- Ensures all columns used by competitorIntelligence.ts exist, adds
-- organization-scoped index, and aligns authenticated org-member write RLS.
-- ═══════════════════════════════════════════════════════════════════════════

ALTER TABLE public.competitor_intelligence
    ADD COLUMN IF NOT EXISTS user_id TEXT,
    ADD COLUMN IF NOT EXISTS industry TEXT DEFAULT 'Unverified',
    ADD COLUMN IF NOT EXISTS threat_level TEXT,
    ADD COLUMN IF NOT EXISTS market_velocity INTEGER NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS signals JSONB NOT NULL DEFAULT '[]'::jsonb,
    ADD COLUMN IF NOT EXISTS source_data JSONB NOT NULL DEFAULT '{}'::jsonb,
    ADD COLUMN IF NOT EXISTS last_detected_at TIMESTAMPTZ DEFAULT now();

CREATE INDEX IF NOT EXISTS idx_competitor_intel_org_created
    ON public.competitor_intelligence (organization_id, created_at DESC);

ALTER TABLE public.competitor_intelligence ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "competitor_intel_select_org_member" ON public.competitor_intelligence;
CREATE POLICY "competitor_intel_select_org_member" ON public.competitor_intelligence
    FOR SELECT TO authenticated
    USING (public.is_org_member(organization_id) OR public.is_platform_admin());

DROP POLICY IF EXISTS "competitor_intel_insert_org_member" ON public.competitor_intelligence;
CREATE POLICY "competitor_intel_insert_org_member" ON public.competitor_intelligence
    FOR INSERT TO authenticated
    WITH CHECK (
        public.is_org_member(organization_id)
        AND (user_id IS NULL OR user_id::text = (select auth.uid())::text)
    );

DROP POLICY IF EXISTS "competitor_intel_update_org_member" ON public.competitor_intelligence;
CREATE POLICY "competitor_intel_update_org_member" ON public.competitor_intelligence
    FOR UPDATE TO authenticated
    USING (public.is_org_member(organization_id) OR public.is_platform_admin())
    WITH CHECK (public.is_org_member(organization_id) OR public.is_platform_admin());

DROP POLICY IF EXISTS "competitor_intel_delete_org_member" ON public.competitor_intelligence;
CREATE POLICY "competitor_intel_delete_org_member" ON public.competitor_intelligence
    FOR DELETE TO authenticated
    USING (public.is_org_member(organization_id) OR public.is_platform_admin());
