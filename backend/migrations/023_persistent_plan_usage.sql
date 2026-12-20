-- ═══════════════════════════════════════════════════════════════════════════
-- Q-SIMUTRON — Migration 023: Persistent Plan Usage Counters & Atomic RPCs
--
-- Replaces ephemeral in-memory daily OCT simulation and monthly report
-- counters so usage limits survive Render restarts, spin-downs, and
-- horizontal scaling, with strict row-level locking (`FOR UPDATE`) to
-- prevent concurrent requests from bypassing plan limits.
--
-- SAFETY:
--   - 100% additive and idempotent.
--   - Does NOT drop, alter, or delete any existing table or data.
--   - Locked strictly to `service_role` (zero PUBLIC/anon/authenticated access).
--   - DO NOT run against production without explicit review & approval.
-- ═══════════════════════════════════════════════════════════════════════════

BEGIN;

CREATE TABLE IF NOT EXISTS public.plan_usage_counters (
    organization_id UUID NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
    period_type TEXT NOT NULL CHECK (period_type IN ('daily_oct', 'monthly_report')),
    period_key TEXT NOT NULL,
    used_count INTEGER NOT NULL DEFAULT 0 CHECK (used_count >= 0),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (organization_id, period_type, period_key)
);

CREATE INDEX IF NOT EXISTS idx_plan_usage_counters_org_updated
    ON public.plan_usage_counters (organization_id, updated_at DESC);

ALTER TABLE public.plan_usage_counters ENABLE ROW LEVEL SECURITY;

REVOKE ALL PRIVILEGES ON TABLE public.plan_usage_counters FROM PUBLIC, anon, authenticated;
GRANT ALL PRIVILEGES ON TABLE public.plan_usage_counters TO service_role;

-- Atomic check-and-increment RPC (prevents race-condition quota bypasses)
CREATE OR REPLACE FUNCTION public.reserve_plan_usage_slot(
    p_organization_id UUID,
    p_period_type TEXT,
    p_period_key TEXT,
    p_limit INTEGER
)
RETURNS TABLE (
    allowed BOOLEAN,
    used_count INTEGER
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_used INTEGER;
BEGIN
    IF p_period_type NOT IN ('daily_oct', 'monthly_report') THEN
        RAISE EXCEPTION 'Invalid period_type: %', p_period_type;
    END IF;

    INSERT INTO public.plan_usage_counters (organization_id, period_type, period_key, used_count, updated_at)
    VALUES (p_organization_id, p_period_type, p_period_key, 0, now())
    ON CONFLICT (organization_id, period_type, period_key) DO NOTHING;

    SELECT c.used_count INTO v_used
    FROM public.plan_usage_counters c
    WHERE c.organization_id = p_organization_id
      AND c.period_type = p_period_type
      AND c.period_key = p_period_key
    FOR UPDATE;

    IF v_used >= p_limit THEN
        RETURN QUERY SELECT false, v_used;
        RETURN;
    END IF;

    UPDATE public.plan_usage_counters
    SET used_count = used_count + 1,
        updated_at = now()
    WHERE organization_id = p_organization_id
      AND period_type = p_period_type
      AND period_key = p_period_key
    RETURNING plan_usage_counters.used_count INTO v_used;

    RETURN QUERY SELECT true, v_used;
END;
$$;

-- Safe rollback RPC (failed runs release their reserved slot without burning quota)
CREATE OR REPLACE FUNCTION public.release_plan_usage_slot(
    p_organization_id UUID,
    p_period_type TEXT,
    p_period_key TEXT
)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
    UPDATE public.plan_usage_counters
    SET used_count = GREATEST(0, used_count - 1),
        updated_at = now()
    WHERE organization_id = p_organization_id
      AND period_type = p_period_type
      AND period_key = p_period_key;
END;
$$;

REVOKE ALL ON FUNCTION public.reserve_plan_usage_slot(UUID, TEXT, TEXT, INTEGER) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.release_plan_usage_slot(UUID, TEXT, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.reserve_plan_usage_slot(UUID, TEXT, TEXT, INTEGER) TO service_role;
GRANT EXECUTE ON FUNCTION public.release_plan_usage_slot(UUID, TEXT, TEXT) TO service_role;

COMMIT;
