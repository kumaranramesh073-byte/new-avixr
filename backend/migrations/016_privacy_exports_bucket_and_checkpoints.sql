-- ═══════════════════════════════════════════════════════════════════════════
-- Q-Simutron — Migration 016: Dedicated Privacy Exports Bucket, Stale Lease
-- Recovery, and Per-Table Deletion Checkpoints
-- Preserves 014 and 015 intact and leaves `customer-uploads` unchanged.
-- NOTE: Prepared in Stage 2 worktree; NOT applied to Supabase without approval.
-- ═══════════════════════════════════════════════════════════════════════════

-- ── 1. Dedicated Private Storage Bucket (`privacy-exports`) ──────────────────
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES (
    'privacy-exports',
    'privacy-exports',
    false,
    52428800,
    ARRAY['application/json']
)
ON CONFLICT (id) DO UPDATE SET
    public = false,
    file_size_limit = 52428800,
    allowed_mime_types = EXCLUDED.allowed_mime_types;

-- Block all direct client (anon/authenticated) access to privacy-exports without
-- affecting existing `customer-uploads` permissive policies.
DROP POLICY IF EXISTS privacy_exports_block_clients ON storage.objects;
CREATE POLICY privacy_exports_block_clients ON storage.objects
    AS RESTRICTIVE
    FOR ALL TO anon, authenticated
    USING (bucket_id <> 'privacy-exports')
    WITH CHECK (bucket_id <> 'privacy-exports');

DROP POLICY IF EXISTS privacy_exports_service_role_only ON storage.objects;
CREATE POLICY privacy_exports_service_role_only ON storage.objects
    FOR ALL TO service_role
    USING (bucket_id = 'privacy-exports')
    WITH CHECK (bucket_id = 'privacy-exports');

-- ── 2. Stale Lease, Retry Bound & Per-Table Checkpoints ──────────────────────
ALTER TABLE public.privacy_deletion_requests
    ADD COLUMN IF NOT EXISTS processing_started_at timestamptz,
    ADD COLUMN IF NOT EXISTS lease_expires_at timestamptz,
    ADD COLUMN IF NOT EXISTS retry_count integer NOT NULL DEFAULT 0 CHECK (retry_count >= 0),
    ADD COLUMN IF NOT EXISTS max_retries integer NOT NULL DEFAULT 3 CHECK (max_retries >= 1),
    ADD COLUMN IF NOT EXISTS checkpoints jsonb NOT NULL DEFAULT '{}'::jsonb;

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
            'manual_review_required',
            'completed',
            'rejected'
        )
    );

CREATE INDEX IF NOT EXISTS idx_privacy_deletion_stale_lease
    ON public.privacy_deletion_requests (status, lease_expires_at)
    WHERE status = 'processing';
