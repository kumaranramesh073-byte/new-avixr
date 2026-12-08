-- ═══════════════════════════════════════════════════════════════════════════
-- Q-SIMUTRON — Migration 018: AVIXR Intelligence (Memory, Actions & Audit)
-- Local migration only — DO NOT apply to production without staging verification.
-- ═══════════════════════════════════════════════════════════════════════════

CREATE TABLE IF NOT EXISTS public.avixr_memories (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    organization_id TEXT NOT NULL,
    owner_user_id TEXT NOT NULL,
    category TEXT NOT NULL CHECK (category IN ('user', 'organization', 'decision', 'session')),
    content TEXT NOT NULL,
    content_hash TEXT NOT NULL,
    source_type TEXT NOT NULL,
    source_id TEXT,
    extraction_method TEXT NOT NULL,
    confidence NUMERIC(4,3) NOT NULL DEFAULT 0.800 CHECK (confidence >= 0 AND confidence <= 1),
    verification_status TEXT NOT NULL CHECK (verification_status IN ('user_confirmed', 'org_approved', 'ai_inferred', 'unverified')),
    expires_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_avixr_memories_org_cat ON public.avixr_memories (organization_id, category);
CREATE INDEX IF NOT EXISTS idx_avixr_memories_owner ON public.avixr_memories (owner_user_id, organization_id);
CREATE INDEX IF NOT EXISTS idx_avixr_memories_hash ON public.avixr_memories (organization_id, content_hash);

ALTER TABLE public.avixr_memories ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS avixr_memories_tenant_isolation ON public.avixr_memories;
CREATE POLICY avixr_memories_tenant_isolation ON public.avixr_memories
    USING (organization_id = current_setting('app.organization_id', true))
    WITH CHECK (organization_id = current_setting('app.organization_id', true));

CREATE TABLE IF NOT EXISTS public.avixr_action_confirmations (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    organization_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    action_id TEXT NOT NULL,
    params_hash TEXT NOT NULL,
    parameters JSONB NOT NULL DEFAULT '{}'::jsonb,
    risk_level TEXT NOT NULL CHECK (risk_level IN ('read_only', 'low_risk', 'high_impact')),
    status TEXT NOT NULL CHECK (status IN ('pending', 'executing', 'confirmed', 'cancelled', 'expired', 'executed', 'failed', 'recovery_required')),
    idempotency_key TEXT NOT NULL,
    claim_owner TEXT,
    claimed_at TIMESTAMPTZ,
    lease_expires_at TIMESTAMPTZ,
    attempt_count INTEGER NOT NULL DEFAULT 0,
    last_error TEXT,
    execution_result JSONB,
    expires_at TIMESTAMPTZ NOT NULL,
    executed_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_avixr_confirmations_org_user ON public.avixr_action_confirmations (organization_id, user_id, status);

ALTER TABLE public.avixr_action_confirmations ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS avixr_confirmations_tenant_isolation ON public.avixr_action_confirmations;
CREATE POLICY avixr_confirmations_tenant_isolation ON public.avixr_action_confirmations
    USING (organization_id = current_setting('app.organization_id', true))
    WITH CHECK (organization_id = current_setting('app.organization_id', true));

CREATE TABLE IF NOT EXISTS public.avixr_intelligence_audit (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    organization_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    event_type TEXT NOT NULL,
    action_id TEXT,
    outcome TEXT NOT NULL,
    latency_ms INTEGER,
    metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_avixr_intel_audit_org ON public.avixr_intelligence_audit (organization_id, created_at DESC);

ALTER TABLE public.avixr_intelligence_audit ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS avixr_intel_audit_tenant_isolation ON public.avixr_intelligence_audit;
CREATE POLICY avixr_intel_audit_tenant_isolation ON public.avixr_intelligence_audit
    USING (organization_id = current_setting('app.organization_id', true))
    WITH CHECK (organization_id = current_setting('app.organization_id', true));
