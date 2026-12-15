-- ═══════════════════════════════════════════════════════════════════════════
-- Q-SIMUTRON — Stage 12: Supabase pgvector Embeddings & Secure RAG Schema (HARDENED)
-- Ensures UPDATE/DELETE RLS policies on document_chunks also verify
-- organization_memberships (or public.is_platform_admin()).
-- ═══════════════════════════════════════════════════════════════════════════

CREATE EXTENSION IF NOT EXISTS vector;

ALTER TABLE public.ingested_documents
    ADD COLUMN IF NOT EXISTS embedding_status TEXT NOT NULL DEFAULT 'pending'
        CHECK (embedding_status IN ('pending', 'processing', 'completed', 'failed')),
    ADD COLUMN IF NOT EXISTS embedding_error TEXT,
    ADD COLUMN IF NOT EXISTS embedding_model TEXT,
    ADD COLUMN IF NOT EXISTS embedding_dimensions INTEGER,
    ADD COLUMN IF NOT EXISTS chunk_count INTEGER NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS document_version TEXT,
    ADD COLUMN IF NOT EXISTS embedded_at TIMESTAMPTZ;

CREATE INDEX IF NOT EXISTS idx_ingested_documents_org_embedding_status
    ON public.ingested_documents (organization_id, embedding_status);

CREATE TABLE IF NOT EXISTS public.document_chunks (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    document_id UUID NOT NULL REFERENCES public.ingested_documents(id) ON DELETE CASCADE,
    organization_id UUID NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
    chunk_index INTEGER NOT NULL CHECK (chunk_index >= 0),
    chunk_text TEXT NOT NULL CHECK (char_length(chunk_text) > 0),
    chunk_sha256 TEXT NOT NULL,
    token_estimate INTEGER NOT NULL DEFAULT 0 CHECK (token_estimate >= 0),
    embedding vector(1536) NOT NULL,
    embedding_model TEXT NOT NULL,
    embedding_dimensions INTEGER NOT NULL CHECK (embedding_dimensions > 0),
    document_version TEXT NOT NULL,
    page_number INTEGER,
    section_reference TEXT,
    source_metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT uq_document_chunks_doc_version_idx
        UNIQUE (document_id, document_version, chunk_index)
);

CREATE INDEX IF NOT EXISTS idx_document_chunks_org_doc
    ON public.document_chunks (organization_id, document_id, chunk_index);

CREATE INDEX IF NOT EXISTS idx_document_chunks_doc_version
    ON public.document_chunks (document_id, document_version);

CREATE INDEX IF NOT EXISTS idx_document_chunks_embedding_hnsw
    ON public.document_chunks USING hnsw (embedding vector_cosine_ops);

ALTER TABLE public.document_chunks ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS document_chunks_select_org ON public.document_chunks;
CREATE POLICY document_chunks_select_org ON public.document_chunks
    FOR SELECT TO authenticated
    USING (
        EXISTS (
            SELECT 1 FROM public.organization_memberships m
            WHERE m.organization_id = document_chunks.organization_id
              AND m.user_id::text = (select auth.uid())::text
        )
        AND EXISTS (
            SELECT 1 FROM public.ingested_documents d
            WHERE d.id = document_chunks.document_id
              AND d.organization_id = document_chunks.organization_id
        )
    );

DROP POLICY IF EXISTS document_chunks_insert_owner_or_admin ON public.document_chunks;
CREATE POLICY document_chunks_insert_owner_or_admin ON public.document_chunks
    FOR INSERT TO authenticated
    WITH CHECK (
        EXISTS (
            SELECT 1 FROM public.organization_memberships m
            WHERE m.organization_id = document_chunks.organization_id
              AND m.user_id::text = (select auth.uid())::text
        )
        AND EXISTS (
            SELECT 1 FROM public.ingested_documents d
            WHERE d.id = document_chunks.document_id
              AND d.organization_id = document_chunks.organization_id
              AND (
                  d.owner_user_id = (select auth.uid())::text
                  OR public.is_platform_admin()
              )
        )
    );

DROP POLICY IF EXISTS document_chunks_update_owner_or_admin ON public.document_chunks;
CREATE POLICY document_chunks_update_owner_or_admin ON public.document_chunks
    FOR UPDATE TO authenticated
    USING (
        (
            EXISTS (
                SELECT 1 FROM public.organization_memberships m
                WHERE m.organization_id = document_chunks.organization_id
                  AND m.user_id::text = (select auth.uid())::text
            )
            AND EXISTS (
                SELECT 1 FROM public.ingested_documents d
                WHERE d.id = document_chunks.document_id
                  AND d.organization_id = document_chunks.organization_id
                  AND d.owner_user_id = (select auth.uid())::text
            )
        )
        OR public.is_platform_admin()
    )
    WITH CHECK (
        (
            EXISTS (
                SELECT 1 FROM public.organization_memberships m
                WHERE m.organization_id = document_chunks.organization_id
                  AND m.user_id::text = (select auth.uid())::text
            )
            AND EXISTS (
                SELECT 1 FROM public.ingested_documents d
                WHERE d.id = document_chunks.document_id
                  AND d.organization_id = document_chunks.organization_id
                  AND d.owner_user_id = (select auth.uid())::text
            )
        )
        OR public.is_platform_admin()
    );

DROP POLICY IF EXISTS document_chunks_delete_owner_or_admin ON public.document_chunks;
CREATE POLICY document_chunks_delete_owner_or_admin ON public.document_chunks
    FOR DELETE TO authenticated
    USING (
        (
            EXISTS (
                SELECT 1 FROM public.organization_memberships m
                WHERE m.organization_id = document_chunks.organization_id
                  AND m.user_id::text = (select auth.uid())::text
            )
            AND EXISTS (
                SELECT 1 FROM public.ingested_documents d
                WHERE d.id = document_chunks.document_id
                  AND d.organization_id = document_chunks.organization_id
                  AND d.owner_user_id = (select auth.uid())::text
            )
        )
        OR public.is_platform_admin()
    );

REVOKE ALL ON public.document_chunks FROM anon, public;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.document_chunks TO authenticated;
GRANT ALL ON public.document_chunks TO service_role;

ALTER TABLE public.document_ingestion_audit_log
    DROP CONSTRAINT IF EXISTS document_ingestion_audit_log_event_type_check;

ALTER TABLE public.document_ingestion_audit_log
    ADD CONSTRAINT document_ingestion_audit_log_event_type_check
    CHECK (
        event_type IN (
            'upload_started',
            'upload_completed',
            'validation_failed',
            'processing_started',
            'processing_completed',
            'processing_failed',
            'document_downloaded',
            'document_deleted',
            'authorization_failure',
            'embedding_started',
            'embedding_completed',
            'embedding_failed',
            'semantic_search_executed'
        )
    );

CREATE OR REPLACE FUNCTION public.match_document_chunks(
    p_organization_id UUID,
    p_query_embedding vector(1536),
    p_match_count INTEGER DEFAULT 8,
    p_similarity_threshold DOUBLE PRECISION DEFAULT 0.2,
    p_document_ids UUID[] DEFAULT NULL
)
RETURNS TABLE (
    chunk_id UUID,
    document_id UUID,
    organization_id UUID,
    chunk_index INTEGER,
    chunk_text TEXT,
    embedding_model TEXT,
    embedding_dimensions INTEGER,
    document_version TEXT,
    page_number INTEGER,
    section_reference TEXT,
    source_metadata JSONB,
    similarity DOUBLE PRECISION
)
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = public, extensions
AS $$
    SELECT
        c.id AS chunk_id,
        c.document_id,
        c.organization_id,
        c.chunk_index,
        c.chunk_text,
        c.embedding_model,
        c.embedding_dimensions,
        c.document_version,
        c.page_number,
        c.section_reference,
        c.source_metadata,
        (1.0 - (c.embedding <=> p_query_embedding))::DOUBLE PRECISION AS similarity
    FROM public.document_chunks c
    INNER JOIN public.ingested_documents d
        ON d.id = c.document_id
       AND d.organization_id = c.organization_id
    WHERE c.organization_id = p_organization_id
      AND d.organization_id = p_organization_id
      AND d.processing_status = 'completed'
      AND d.embedding_status = 'completed'
      AND (p_document_ids IS NULL OR c.document_id = ANY(p_document_ids))
      AND (1.0 - (c.embedding <=> p_query_embedding)) >= p_similarity_threshold
    ORDER BY c.embedding <=> p_query_embedding ASC
    LIMIT LEAST(GREATEST(COALESCE(p_match_count, 8), 1), 50);
$$;

REVOKE ALL ON FUNCTION public.match_document_chunks(UUID, vector, INTEGER, DOUBLE PRECISION, UUID[]) FROM anon, public;
GRANT EXECUTE ON FUNCTION public.match_document_chunks(UUID, vector, INTEGER, DOUBLE PRECISION, UUID[]) TO authenticated, service_role;
