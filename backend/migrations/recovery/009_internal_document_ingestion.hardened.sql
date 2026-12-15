-- ═══════════════════════════════════════════════════════════════════════════
-- Q-SIMUTRON — Stage 11: Secure Internal Document Ingestion Schema (HARDENED)
-- Tightens UPDATE/DELETE RLS policies to require organization_memberships
-- in addition to owner_user_id (or public.is_platform_admin()).
-- ═══════════════════════════════════════════════════════════════════════════

UPDATE storage.buckets
SET allowed_mime_types = ARRAY[
    'application/pdf',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    'text/plain',
    'text/csv',
    'application/csv',
    'application/vnd.ms-excel',
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
]
WHERE id = 'customer-uploads';

CREATE TABLE IF NOT EXISTS public.ingested_documents (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    organization_id UUID NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
    owner_user_id TEXT NOT NULL,
    original_filename TEXT NOT NULL,
    safe_storage_name TEXT NOT NULL,
    storage_bucket TEXT NOT NULL DEFAULT 'customer-uploads',
    storage_path TEXT NOT NULL,
    mime_type TEXT NOT NULL,
    document_type TEXT NOT NULL CHECK (document_type IN ('pdf', 'docx', 'txt', 'csv', 'xlsx')),
    file_size_bytes BIGINT NOT NULL CHECK (file_size_bytes > 0),
    content_sha256 TEXT NOT NULL,
    processing_status TEXT NOT NULL DEFAULT 'pending' CHECK (
        processing_status IN ('pending', 'processing', 'completed', 'failed')
    ),
    processing_error TEXT,
    section_count INTEGER NOT NULL DEFAULT 0,
    character_count INTEGER NOT NULL DEFAULT 0,
    provenance JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_ingested_documents_org_created
    ON public.ingested_documents (organization_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_ingested_documents_org_sha256
    ON public.ingested_documents (organization_id, content_sha256);

ALTER TABLE public.ingested_documents ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS ingested_documents_select_org ON public.ingested_documents;
CREATE POLICY ingested_documents_select_org ON public.ingested_documents
    FOR SELECT TO authenticated
    USING (
        EXISTS (
            SELECT 1 FROM public.organization_memberships m
            WHERE m.organization_id = ingested_documents.organization_id
              AND m.user_id::text = (select auth.uid())::text
        )
    );

DROP POLICY IF EXISTS ingested_documents_insert_org ON public.ingested_documents;
CREATE POLICY ingested_documents_insert_org ON public.ingested_documents
    FOR INSERT TO authenticated
    WITH CHECK (
        owner_user_id = (select auth.uid())::text
        AND EXISTS (
            SELECT 1 FROM public.organization_memberships m
            WHERE m.organization_id = ingested_documents.organization_id
              AND m.user_id::text = (select auth.uid())::text
        )
    );

DROP POLICY IF EXISTS ingested_documents_update_owner_or_admin ON public.ingested_documents;
CREATE POLICY ingested_documents_update_owner_or_admin ON public.ingested_documents
    FOR UPDATE TO authenticated
    USING (
        (
            owner_user_id = (select auth.uid())::text
            AND EXISTS (
                SELECT 1 FROM public.organization_memberships m
                WHERE m.organization_id = ingested_documents.organization_id
                  AND m.user_id::text = (select auth.uid())::text
            )
        )
        OR public.is_platform_admin()
    )
    WITH CHECK (
        (
            owner_user_id = (select auth.uid())::text
            AND EXISTS (
                SELECT 1 FROM public.organization_memberships m
                WHERE m.organization_id = ingested_documents.organization_id
                  AND m.user_id::text = (select auth.uid())::text
            )
        )
        OR public.is_platform_admin()
    );

DROP POLICY IF EXISTS ingested_documents_delete_owner_or_admin ON public.ingested_documents;
CREATE POLICY ingested_documents_delete_owner_or_admin ON public.ingested_documents
    FOR DELETE TO authenticated
    USING (
        (
            owner_user_id = (select auth.uid())::text
            AND EXISTS (
                SELECT 1 FROM public.organization_memberships m
                WHERE m.organization_id = ingested_documents.organization_id
                  AND m.user_id::text = (select auth.uid())::text
            )
        )
        OR public.is_platform_admin()
    );

CREATE TABLE IF NOT EXISTS public.document_ingestion_audit_log (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    document_id UUID,
    organization_id UUID NOT NULL,
    actor_user_id TEXT NOT NULL,
    event_type TEXT NOT NULL CHECK (
        event_type IN (
            'upload_started',
            'upload_completed',
            'validation_failed',
            'processing_started',
            'processing_completed',
            'processing_failed',
            'document_downloaded',
            'document_deleted',
            'authorization_failure'
        )
    ),
    outcome TEXT NOT NULL CHECK (outcome IN ('success', 'failure', 'denied')),
    error_code TEXT,
    details JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_document_audit_org_created
    ON public.document_ingestion_audit_log (organization_id, created_at DESC);

ALTER TABLE public.document_ingestion_audit_log ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS document_audit_select_org ON public.document_ingestion_audit_log;
CREATE POLICY document_audit_select_org ON public.document_ingestion_audit_log
    FOR SELECT TO authenticated
    USING (
        EXISTS (
            SELECT 1 FROM public.organization_memberships m
            WHERE m.organization_id = document_ingestion_audit_log.organization_id
              AND m.user_id::text = (select auth.uid())::text
        )
    );

REVOKE ALL ON public.ingested_documents FROM anon, public;
REVOKE ALL ON public.document_ingestion_audit_log FROM anon, public;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.ingested_documents TO authenticated;
GRANT SELECT ON public.document_ingestion_audit_log TO authenticated;
GRANT ALL ON public.ingested_documents TO service_role;
GRANT ALL ON public.document_ingestion_audit_log TO service_role;
