-- ═══════════════════════════════════════════════════════════════════════════
-- Q-SIMUTRON — Stage 7: Enterprise Connector Foundation Schema (HARDENED)
-- Tightens UPDATE/DELETE RLS policies to require organization_memberships
-- in addition to owner_user_id (or public.is_platform_admin()).
-- ═══════════════════════════════════════════════════════════════════════════

CREATE TABLE IF NOT EXISTS public.enterprise_connectors (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    organization_id UUID NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
    owner_user_id TEXT NOT NULL,
    connector_type TEXT NOT NULL CHECK (connector_type IN ('snowflake', 'bigquery', 'delta_lake')),
    name TEXT NOT NULL,
    host TEXT,
    port INTEGER,
    database_name TEXT,
    schema_name TEXT,
    warehouse TEXT,
    credential_ref_id TEXT NOT NULL,
    encrypted_credentials JSONB NOT NULL,
    status TEXT NOT NULL DEFAULT 'configured' CHECK (status IN ('configured', 'connected', 'disconnected', 'error')),
    read_only BOOLEAN NOT NULL DEFAULT true,
    timeout_ms INTEGER NOT NULL DEFAULT 10000 CHECK (timeout_ms BETWEEN 500 AND 30000),
    max_rows INTEGER NOT NULL DEFAULT 200 CHECK (max_rows BETWEEN 1 AND 1000),
    metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_enterprise_connectors_org
    ON public.enterprise_connectors (organization_id, created_at DESC);

ALTER TABLE public.enterprise_connectors ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS enterprise_connectors_select_org ON public.enterprise_connectors;
CREATE POLICY enterprise_connectors_select_org ON public.enterprise_connectors
    FOR SELECT TO authenticated
    USING (
        EXISTS (
            SELECT 1 FROM public.organization_memberships m
            WHERE m.organization_id = enterprise_connectors.organization_id
              AND m.user_id::text = (select auth.uid())::text
        )
    );

DROP POLICY IF EXISTS enterprise_connectors_insert_org ON public.enterprise_connectors;
CREATE POLICY enterprise_connectors_insert_org ON public.enterprise_connectors
    FOR INSERT TO authenticated
    WITH CHECK (
        owner_user_id = (select auth.uid())::text
        AND EXISTS (
            SELECT 1 FROM public.organization_memberships m
            WHERE m.organization_id = enterprise_connectors.organization_id
              AND m.user_id::text = (select auth.uid())::text
        )
    );

DROP POLICY IF EXISTS enterprise_connectors_update_owner_or_admin ON public.enterprise_connectors;
CREATE POLICY enterprise_connectors_update_owner_or_admin ON public.enterprise_connectors
    FOR UPDATE TO authenticated
    USING (
        (
            owner_user_id = (select auth.uid())::text
            AND EXISTS (
                SELECT 1 FROM public.organization_memberships m
                WHERE m.organization_id = enterprise_connectors.organization_id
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
                WHERE m.organization_id = enterprise_connectors.organization_id
                  AND m.user_id::text = (select auth.uid())::text
            )
        )
        OR public.is_platform_admin()
    );

DROP POLICY IF EXISTS enterprise_connectors_delete_owner_or_admin ON public.enterprise_connectors;
CREATE POLICY enterprise_connectors_delete_owner_or_admin ON public.enterprise_connectors
    FOR DELETE TO authenticated
    USING (
        (
            owner_user_id = (select auth.uid())::text
            AND EXISTS (
                SELECT 1 FROM public.organization_memberships m
                WHERE m.organization_id = enterprise_connectors.organization_id
                  AND m.user_id::text = (select auth.uid())::text
            )
        )
        OR public.is_platform_admin()
    );

CREATE TABLE IF NOT EXISTS public.enterprise_connector_audit_log (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    connector_id UUID,
    organization_id UUID NOT NULL,
    actor_user_id TEXT NOT NULL,
    connector_type TEXT,
    event_type TEXT NOT NULL CHECK (
        event_type IN (
            'connector_created',
            'connection_attempt',
            'health_check',
            'schema_discovery',
            'query_execution_attempt',
            'authorization_failure',
            'connector_deleted'
        )
    ),
    outcome TEXT NOT NULL CHECK (outcome IN ('success', 'failure', 'denied')),
    error_code TEXT,
    details JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_enterprise_audit_org_created
    ON public.enterprise_connector_audit_log (organization_id, created_at DESC);

ALTER TABLE public.enterprise_connector_audit_log ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS enterprise_audit_select_org ON public.enterprise_connector_audit_log;
CREATE POLICY enterprise_audit_select_org ON public.enterprise_connector_audit_log
    FOR SELECT TO authenticated
    USING (
        EXISTS (
            SELECT 1 FROM public.organization_memberships m
            WHERE m.organization_id = enterprise_connector_audit_log.organization_id
              AND m.user_id::text = (select auth.uid())::text
        )
    );

REVOKE ALL ON public.enterprise_connectors FROM anon, public;
REVOKE ALL ON public.enterprise_connector_audit_log FROM anon, public;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.enterprise_connectors TO authenticated;
GRANT SELECT ON public.enterprise_connector_audit_log TO authenticated;
GRANT ALL ON public.enterprise_connectors TO service_role;
GRANT ALL ON public.enterprise_connector_audit_log TO service_role;
