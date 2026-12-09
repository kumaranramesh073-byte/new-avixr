-- ═══════════════════════════════════════════════════════════════════════════
-- Q-SIMUTRON — Migration 022: Notification Delivery Status & Retry Tracking
-- Forward-only, idempotent. Extends alerts_notifications with delivery state,
-- attempt counter, next_retry_at, and last_delivery_error.
-- ═══════════════════════════════════════════════════════════════════════════

ALTER TABLE public.alerts_notifications
    ADD COLUMN IF NOT EXISTS delivery_status TEXT NOT NULL DEFAULT 'pending'
        CHECK (delivery_status IN ('pending', 'delivered', 'retrying', 'failed', 'not_configured')),
    ADD COLUMN IF NOT EXISTS delivery_attempts INTEGER NOT NULL DEFAULT 0 CHECK (delivery_attempts >= 0),
    ADD COLUMN IF NOT EXISTS next_retry_at TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS last_delivery_error TEXT;

CREATE INDEX IF NOT EXISTS idx_alerts_notifications_delivery_retry
    ON public.alerts_notifications (organization_id, delivery_status, next_retry_at)
    WHERE delivery_status IN ('pending', 'retrying');
