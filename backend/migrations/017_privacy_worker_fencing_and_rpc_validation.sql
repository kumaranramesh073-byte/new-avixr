-- ═══════════════════════════════════════════════════════════════════════════
-- Q-Simutron — Migration 017: Legal RPC Input Validation & Fencing Indexes
-- Preserves migrations 014, 015, and 016 intact.
-- Adds:
--   1. SQL-side non-empty / trimmed / bounds validation inside
--      public.publish_legal_document_version(...) BEFORE any state mutation
--   2. Composite index on privacy_deletion_requests (id, status, retry_count)
--      supporting fenced checkpoint and status updates
-- NOTE: Prepared in Stage 2 worktree; NOT applied to Supabase without approval.
-- ═══════════════════════════════════════════════════════════════════════════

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
    v_doc_type text;
    v_version text;
    v_title text;
    v_effective_at timestamptz;
    v_row public.legal_document_versions;
BEGIN
    v_doc_type := trim(COALESCE(p_document_type, ''));
    IF v_doc_type NOT IN ('terms_of_service', 'privacy_policy') THEN
        RAISE EXCEPTION 'Invalid document_type: %', COALESCE(p_document_type, '<null>');
    END IF;

    v_version := trim(COALESCE(p_version, ''));
    IF v_version = '' OR length(v_version) > 32 THEN
        RAISE EXCEPTION 'p_version must be a non-empty string (1..32 chars)';
    END IF;

    v_title := trim(COALESCE(p_title, ''));
    IF v_title = '' OR length(v_title) > 200 THEN
        RAISE EXCEPTION 'p_title must be a non-empty string (1..200 chars)';
    END IF;

    IF p_effective_at IS NULL THEN
        RAISE EXCEPTION 'p_effective_at cannot be null';
    END IF;
    v_effective_at := p_effective_at;

    UPDATE public.legal_document_versions
    SET is_current = false
    WHERE document_type = v_doc_type
      AND is_current = true
      AND version <> v_version;

    INSERT INTO public.legal_document_versions (
        document_type,
        version,
        title,
        effective_at,
        is_current,
        requires_reacceptance
    )
    VALUES (
        v_doc_type,
        v_version,
        v_title,
        v_effective_at,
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

CREATE INDEX IF NOT EXISTS idx_privacy_deletion_fencing
    ON public.privacy_deletion_requests (id, status, retry_count);
