-- ═════════════════════════════════════════════════════════════════════════════
-- Q-Simutron — Migration 015: Privacy Hardening & Atomic Lifecycle Fixes
-- Preserves 014 intact and adds:
--   1. Expanded privacy_deletion_requests.status CHECK constraint supporting
--      'partial_failure' and 'failed' states for safe reconciliation
--   2. Atomic SECURITY DEFINER RPC public.publish_legal_document_version()
--      restricted strictly to service_role
-- NOTE: Prepared in Stage 2 worktree; NOT applied to Supabase without approval.
-- ═════════════════════════════════════════════════════════════════════════════

-- ── 1. Expand privacy_deletion_requests status lifecycle CHECK constraint ────
ALTER TABLE public.privacy_deletion_requests
    DROP CONSTRAINT IF EXISTS privacy_deletion_requests_status_check;

ALTER TABLE public.privacy_deletion_requests
    ADD CONSTRAINT privacy_deletion_requests_status_check
    CHECK (
        status IN (
            'requested',
            'pending_review',
            'processing',
            'partial_failure',
            'failed',
            'completed',
            'rejected'
        )
    );

-- ── 2. Atomic Legal Document Version Publication RPC ─────────────────────────
CREATE OR REPLACE FUNCTION public.publish_legal_document_version(
    p_document_type text,
    p_version text,
    p_title text,
    p_effective_at timestamptz DEFAULT now(),
    p_requires_reacceptance boolean DEFAULT true
)
RETURNS public.legal_document_versions
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_row public.legal_document_versions;
BEGIN
    IF p_document_type NOT IN ('terms_of_service', 'privacy_policy') THEN
        RAISE EXCEPTION 'Invalid document_type: %', p_document_type;
    END IF;

    UPDATE public.legal_document_versions
    SET is_current = false
    WHERE document_type = p_document_type
      AND is_current = true
      AND version <> p_version;

    INSERT INTO public.legal_document_versions (
        document_type,
        version,
        title,
        effective_at,
        is_current,
        requires_reacceptance
    )
    VALUES (
        p_document_type,
        p_version,
        p_title,
        COALESCE(p_effective_at, now()),
        true,
        COALESCE(p_requires_reacceptance, true)
    )
    ON CONFLICT (document_type, version) DO UPDATE
    SET title = EXCLUDED.title,
        effective_at = EXCLUDED.effective_at,
        is_current = true,
        requires_reacceptance = EXCLUDED.requires_reacceptance
    RETURNING * INTO v_row;

    RETURN v_row;
END;
$$;

REVOKE ALL ON FUNCTION public.publish_legal_document_version(text, text, text, timestamptz, boolean)
    FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.publish_legal_document_version(text, text, text, timestamptz, boolean)
    TO service_role;
