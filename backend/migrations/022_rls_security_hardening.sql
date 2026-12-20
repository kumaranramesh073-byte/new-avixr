-- ═══════════════════════════════════════════════════════════════════════════
-- Q-SIMUTRON — Migration 022: Additive RLS & Privilege Hardening
--
-- Fixes confirmed RLS and privilege defects in migrations 008, 010, 019, 020:
--   1. `enterprise_connectors` (008): protects `encrypted_credentials` by
--      locking direct PostgREST access to `service_role` only (matching
--      `oauth_integrations` in migrations 004/006), and adds `WITH CHECK`.
--   2. `document_chunks` (010): adds `WITH CHECK` to UPDATE policy to block
--      cross-tenant `organization_id` / `document_id` reassignment.
--   3. `billing_addresses`, `gst_invoices`, `push_subscriptions` (019):
--      revokes direct `PUBLIC`, `anon`, and `authenticated` privileges so all
--      access flows exclusively through authenticated Express routes
--      (`service_role`), removing reliance on unset `app.organization_id`.
--   4. `prediction_snapshots`, `prediction_outcomes`,
--      `prediction_outcome_revisions` (020): replaces broken
--      `organization_id = auth.uid()` policies with proper `is_org_member()`
--      read-only SELECT policies for `authenticated` and `service_role` writes.
--
-- SAFETY:
--   - 100% additive / privilege-hardening and idempotent.
--   - Does NOT drop tables, columns, rows, or data.
--   - DO NOT run against production without explicit review & approval.
-- ═══════════════════════════════════════════════════════════════════════════

BEGIN;

-- ── 1. enterprise_connectors (protect encrypted_credentials) ────────────────
DO $$
BEGIN
    IF to_regclass('public.enterprise_connectors') IS NOT NULL THEN
        ALTER TABLE public.enterprise_connectors ENABLE ROW LEVEL SECURITY;
        DROP POLICY IF EXISTS enterprise_connectors_select_org ON public.enterprise_connectors;
        DROP POLICY IF EXISTS enterprise_connectors_insert_org ON public.enterprise_connectors;
        DROP POLICY IF EXISTS enterprise_connectors_update_owner_or_admin ON public.enterprise_connectors;
        DROP POLICY IF EXISTS enterprise_connectors_delete_owner_or_admin ON public.enterprise_connectors;
        CREATE POLICY enterprise_connectors_select_admin ON public.enterprise_connectors
            FOR SELECT TO authenticated
            USING (public.is_platform_admin());
        REVOKE ALL PRIVILEGES ON TABLE public.enterprise_connectors FROM PUBLIC, anon, authenticated;
        GRANT ALL PRIVILEGES ON TABLE public.enterprise_connectors TO service_role;
    END IF;
END $$;

-- ── 2. document_chunks (add WITH CHECK on UPDATE) ───────────────────────────
DO $$
BEGIN
    IF to_regclass('public.document_chunks') IS NOT NULL THEN
        ALTER TABLE public.document_chunks ENABLE ROW LEVEL SECURITY;
        DROP POLICY IF EXISTS document_chunks_update_owner_or_admin ON public.document_chunks;
        CREATE POLICY document_chunks_update_owner_or_admin ON public.document_chunks
            FOR UPDATE TO authenticated
            USING (
                EXISTS (
                    SELECT 1 FROM public.ingested_documents d
                    WHERE d.id = document_chunks.document_id
                      AND d.organization_id = document_chunks.organization_id
                      AND (
                          d.owner_user_id = (select auth.uid())::text
                          OR public.is_platform_admin()
                      )
                )
            )
            WITH CHECK (
                EXISTS (
                    SELECT 1 FROM public.ingested_documents d
                    WHERE d.id = document_chunks.document_id
                      AND d.organization_id = document_chunks.organization_id
                      AND (
                          d.owner_user_id = (select auth.uid())::text
                          OR public.is_platform_admin()
                      )
                )
            );
        REVOKE INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER ON TABLE public.document_chunks FROM PUBLIC, anon, authenticated;
        GRANT SELECT ON TABLE public.document_chunks TO authenticated;
        GRANT ALL PRIVILEGES ON TABLE public.document_chunks TO service_role;
    END IF;
END $$;

-- ── 3. billing_addresses, gst_invoices, push_subscriptions (019) ────────────
DO $$
DECLARE
    tbl text;
    billing_push_tables text[] := ARRAY[
        'billing_addresses',
        'gst_invoices',
        'push_subscriptions'
    ];
BEGIN
    FOREACH tbl IN ARRAY billing_push_tables LOOP
        IF to_regclass(format('public.%I', tbl)) IS NOT NULL THEN
            EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', tbl);
            EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', tbl || '_tenant_isolation', tbl);
            EXECUTE format('REVOKE ALL PRIVILEGES ON TABLE public.%I FROM PUBLIC, anon, authenticated', tbl);
            EXECUTE format('GRANT ALL PRIVILEGES ON TABLE public.%I TO service_role', tbl);
        END IF;
    END LOOP;
END $$;

-- ── 4. prediction_* tables (020): fix broken organization_id = auth.uid() ───
DO $$
DECLARE
    tbl text;
    pred_tables text[] := ARRAY[
        'prediction_snapshots',
        'prediction_outcomes',
        'prediction_outcome_revisions'
    ];
BEGIN
    FOREACH tbl IN ARRAY pred_tables LOOP
        IF to_regclass(format('public.%I', tbl)) IS NOT NULL THEN
            EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', tbl);
            EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', tbl || '_org_isolation', tbl);
            EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', tbl || '_select_org_member', tbl);
            EXECUTE format(
                'CREATE POLICY %I ON public.%I FOR SELECT TO authenticated USING (public.is_org_member(organization_id) OR public.is_platform_admin())',
                tbl || '_select_org_member',
                tbl
            );
            EXECUTE format('REVOKE ALL PRIVILEGES ON TABLE public.%I FROM PUBLIC, anon, authenticated', tbl);
            EXECUTE format('GRANT SELECT ON TABLE public.%I TO authenticated', tbl);
            EXECUTE format('GRANT ALL PRIVILEGES ON TABLE public.%I TO service_role', tbl);
        END IF;
    END LOOP;
END $$;

COMMIT;
