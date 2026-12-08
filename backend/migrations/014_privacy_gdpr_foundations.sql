-- ═════════════════════════════════════════════════════════════════════════════
-- Q-Simutron — Migration 014: Privacy & GDPR Technical Foundations
-- Adds:
--   1. consent_version & policy_version tracking on data_consent_preferences
--      and data_consent_audit_log (preserving immutable history)
--   2. public.privacy_export_requests (scoped, bounded, expiring token hash)
--   3. public.privacy_deletion_requests (explicit auditable lifecycle)
--   4. public.legal_document_versions & public.legal_document_acceptances
--   5. Least-privilege RLS policies and REVOKE/GRANT table hardening
-- NOTE: Prepared in Stage 2 worktree; NOT applied to live Supabase without approval.
-- ═════════════════════════════════════════════════════════════════════════════

-- ── 1. Extend Consent Preferences & Audit Log with Version Tracking ──────────
ALTER TABLE public.data_consent_preferences
    ADD COLUMN IF NOT EXISTS consent_version text NOT NULL DEFAULT '1.0',
    ADD COLUMN IF NOT EXISTS policy_version text NOT NULL DEFAULT '1.0';

ALTER TABLE public.data_consent_audit_log
    ADD COLUMN IF NOT EXISTS consent_version text NOT NULL DEFAULT '1.0',
    ADD COLUMN IF NOT EXISTS policy_version text NOT NULL DEFAULT '1.0';

-- ── 2. Auditable Personal Data Export Requests ───────────────────────────────
CREATE TABLE IF NOT EXISTS public.privacy_export_requests (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
    user_id uuid NOT NULL,
    status text NOT NULL CHECK (status IN ('requested', 'processing', 'completed', 'failed', 'expired')),
    scope text NOT NULL DEFAULT 'personal' CHECK (scope IN ('personal', 'personal_and_org')),
    token_hash text UNIQUE,
    storage_path text,
    download_expires_at timestamptz,
    downloaded_at timestamptz,
    record_counts jsonb NOT NULL DEFAULT '{}'::jsonb,
    truncated_tables text[] NOT NULL DEFAULT '{}',
    error_message text,
    created_at timestamptz NOT NULL DEFAULT now(),
    completed_at timestamptz
);

CREATE INDEX IF NOT EXISTS idx_privacy_export_org_user_created
    ON public.privacy_export_requests (organization_id, user_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_privacy_export_token_hash
    ON public.privacy_export_requests (token_hash)
    WHERE token_hash IS NOT NULL;

ALTER TABLE public.privacy_export_requests ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS privacy_export_select_own ON public.privacy_export_requests;
CREATE POLICY privacy_export_select_own ON public.privacy_export_requests
    FOR SELECT TO authenticated
    USING (
        ((select auth.uid()) = user_id AND public.is_org_member(organization_id))
        OR public.is_platform_admin()
    );

-- ── 3. Auditable Account & Data Deletion Requests ────────────────────────────
CREATE TABLE IF NOT EXISTS public.privacy_deletion_requests (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    organization_id uuid NOT NULL,
    user_id uuid NOT NULL,
    idempotency_key text,
    scope text NOT NULL DEFAULT 'user_only' CHECK (scope IN ('user_only', 'user_and_org')),
    status text NOT NULL CHECK (status IN ('requested', 'pending_review', 'processing', 'completed', 'rejected')),
    reason text,
    reviewer_user_id uuid,
    review_note text,
    retention_exceptions jsonb NOT NULL DEFAULT '[]'::jsonb,
    execution_summary jsonb NOT NULL DEFAULT '{}'::jsonb,
    requested_at timestamptz NOT NULL DEFAULT now(),
    reviewed_at timestamptz,
    completed_at timestamptz,
    updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_privacy_deletion_req_org_user
    ON public.privacy_deletion_requests (organization_id, user_id, requested_at DESC);

CREATE UNIQUE INDEX IF NOT EXISTS uq_privacy_deletion_req_idempotency
    ON public.privacy_deletion_requests (organization_id, user_id, idempotency_key)
    WHERE idempotency_key IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS uq_privacy_deletion_req_active
    ON public.privacy_deletion_requests (organization_id, user_id)
    WHERE status IN ('requested', 'pending_review', 'processing');

ALTER TABLE public.privacy_deletion_requests ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS privacy_deletion_req_select_own ON public.privacy_deletion_requests;
CREATE POLICY privacy_deletion_req_select_own ON public.privacy_deletion_requests
    FOR SELECT TO authenticated
    USING (
        ((select auth.uid()) = user_id AND public.is_org_member(organization_id))
        OR public.is_platform_admin()
    );

-- ── 4. Legal Document Versions & Acceptance Tracking ─────────────────────────
CREATE TABLE IF NOT EXISTS public.legal_document_versions (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    document_type text NOT NULL CHECK (document_type IN ('terms_of_service', 'privacy_policy')),
    version text NOT NULL,
    title text NOT NULL,
    effective_at timestamptz NOT NULL DEFAULT now(),
    is_current boolean NOT NULL DEFAULT false,
    requires_reacceptance boolean NOT NULL DEFAULT true,
    created_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (document_type, version)
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_legal_document_current_type
    ON public.legal_document_versions (document_type)
    WHERE is_current = true;

ALTER TABLE public.legal_document_versions ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS legal_doc_versions_select_auth ON public.legal_document_versions;
CREATE POLICY legal_doc_versions_select_auth ON public.legal_document_versions
    FOR SELECT TO authenticated
    USING (true);

CREATE TABLE IF NOT EXISTS public.legal_document_acceptances (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id uuid NOT NULL,
    organization_id uuid REFERENCES public.organizations(id) ON DELETE SET NULL,
    document_type text NOT NULL CHECK (document_type IN ('terms_of_service', 'privacy_policy')),
    document_version text NOT NULL,
    acceptance_source text NOT NULL DEFAULT 'web_ui',
    accepted_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (user_id, document_type, document_version)
);

CREATE INDEX IF NOT EXISTS idx_legal_acceptances_user_type
    ON public.legal_document_acceptances (user_id, document_type, accepted_at DESC);

ALTER TABLE public.legal_document_acceptances ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS legal_acceptances_select_own ON public.legal_document_acceptances;
CREATE POLICY legal_acceptances_select_own ON public.legal_document_acceptances
    FOR SELECT TO authenticated
    USING ((select auth.uid()) = user_id OR public.is_platform_admin());

-- ── 5. Privilege Hardening (Server-Only Writes via service_role) ─────────────
REVOKE ALL ON TABLE
    public.privacy_export_requests,
    public.privacy_deletion_requests,
    public.legal_document_versions,
    public.legal_document_acceptances
FROM PUBLIC, anon, authenticated;

GRANT SELECT ON TABLE
    public.privacy_export_requests,
    public.privacy_deletion_requests,
    public.legal_document_versions,
    public.legal_document_acceptances
TO authenticated;

GRANT ALL ON TABLE
    public.privacy_export_requests,
    public.privacy_deletion_requests,
    public.legal_document_versions,
    public.legal_document_acceptances
TO service_role;
