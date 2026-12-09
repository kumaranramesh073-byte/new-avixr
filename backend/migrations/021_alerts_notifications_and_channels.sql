-- ═══════════════════════════════════════════════════════════════════════════
-- Q-SIMUTRON — Migration 021: Alerts Notifications Table & Channel Schema
-- Forward-only, idempotent, RLS-isolated. Completes schema expected by
-- WebPushService (`SupabaseNotificationStore`) and notifications router.
-- ═══════════════════════════════════════════════════════════════════════════

CREATE TABLE IF NOT EXISTS public.alerts_notifications (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    organization_id TEXT NOT NULL,
    dedup_key TEXT NOT NULL,
    severity TEXT NOT NULL DEFAULT 'medium' CHECK (
        severity IN ('critical_sos', 'high', 'medium', 'low')
    ),
    target_role TEXT NOT NULL DEFAULT 'admin',
    title TEXT NOT NULL,
    message TEXT NOT NULL,
    acknowledged BOOLEAN NOT NULL DEFAULT false,
    acknowledged_by TEXT,
    acknowledged_at TIMESTAMPTZ,
    escalated BOOLEAN NOT NULL DEFAULT false,
    escalated_at TIMESTAMPTZ,
    backup_contact_user_id TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_alerts_notifications_org_dedup
    ON public.alerts_notifications (organization_id, dedup_key);

CREATE INDEX IF NOT EXISTS idx_alerts_notifications_escalation
    ON public.alerts_notifications (organization_id, severity, acknowledged, escalated, created_at);

ALTER TABLE public.alerts_notifications ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS alerts_notifications_tenant_isolation ON public.alerts_notifications;
CREATE POLICY alerts_notifications_tenant_isolation ON public.alerts_notifications
    USING (organization_id = current_setting('app.organization_id', true))
    WITH CHECK (organization_id = current_setting('app.organization_id', true));
