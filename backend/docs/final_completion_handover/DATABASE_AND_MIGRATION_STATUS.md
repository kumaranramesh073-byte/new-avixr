# DATABASE AND MIGRATION STATUS (`001`–`021`)
- Canonical forward-only SQL sequence: `001`–`021` (not applied to staging or production).
- New migration: [021_alerts_notifications_and_channels.sql](file:///D:/new-avixr-release-integration/backend/migrations/021_alerts_notifications_and_channels.sql) creates `public.alerts_notifications` with `dedup_key` unique constraint `(organization_id, dedup_key)`, escalation index, and tenant RLS policy matching `WebPushService` (`SupabaseNotificationStore`).
- Live execution: **BLOCKED — EXTERNAL CREDENTIAL REQUIRED** (`STAGING_DATABASE_URL` password).
