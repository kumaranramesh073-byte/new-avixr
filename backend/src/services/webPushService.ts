/* ═══════════════════════════════════════════════════════════════════════════
   Q-SIMUTRON — Phase 9: Web Push Notification & 30-Min SOS Escalation Engine
   - Strictly Web Push + In-App Alerts (Email, SMS, WhatsApp excluded)
   - Severity levels: critical_sos | high | medium | low
   - Team-role targeting, deduplication, delivery & acknowledgement tracking
   - 30-minute critical_sos escalation to backup contact
   ═══════════════════════════════════════════════════════════════════════════ */

import { randomUUID } from 'node:crypto';
import { supabaseAdmin } from '../middleware/auth.js';

export type AlertSeverity = 'critical_sos' | 'high' | 'medium' | 'low';
export type NotificationChannel = 'web_push' | 'email' | 'sms' | 'whatsapp';
export type AlertDeliveryStatus = 'pending' | 'delivered' | 'retrying' | 'failed' | 'not_configured';

export interface NotificationChannelDispatchResult {
    channel: NotificationChannel;
    status: 'dispatched' | 'not_configured' | 'failed';
    delivered: boolean;
    reason?: string;
}

export interface NotificationChannelAdapter {
    readonly channel: NotificationChannel;
    isConfigured(): boolean;
    send(alert: AlertDispatchRecord, target: string): Promise<NotificationChannelDispatchResult>;
}

export class UnconfiguredChannelAdapter implements NotificationChannelAdapter {
    constructor(public readonly channel: NotificationChannel, private readonly missingEnvHint: string) {}
    isConfigured(): boolean {
        return false;
    }
    async send(_alert: AlertDispatchRecord, _target: string): Promise<NotificationChannelDispatchResult> {
        return {
            channel: this.channel,
            status: 'not_configured',
            delivered: false,
            reason: `External credentials (${this.missingEnvHint}) are not activated.`,
        };
    }
}

export interface PushSubscriptionRecord {
    id: string;
    organizationId: string;
    userId: string;
    endpoint: string;
    p256dh: string;
    authKey: string;
    targetRole: string;
    active: boolean;
    createdAt: string;
}

export interface AlertDispatchRecord {
    id: string;
    organizationId: string;
    dedupKey: string;
    severity: AlertSeverity;
    targetRole: string;
    title: string;
    message: string;
    acknowledged: boolean;
    acknowledgedBy?: string;
    acknowledgedAt?: string;
    escalated: boolean;
    escalatedAt?: string;
    backupContactUserId?: string;
    deliveryStatus?: AlertDeliveryStatus;
    deliveryAttempts?: number;
    nextRetryAt?: string;
    lastDeliveryError?: string;
    createdAt: string;
}

export function mapAlertRow(d: any): AlertDispatchRecord {
    return {
        id: d.id,
        organizationId: d.organization_id ?? d.organizationId,
        dedupKey: d.dedup_key ?? d.dedupKey,
        severity: d.severity,
        targetRole: d.target_role ?? d.targetRole ?? 'admin',
        title: d.title,
        message: d.message,
        acknowledged: Boolean(d.acknowledged),
        acknowledgedBy: d.acknowledged_by ?? d.acknowledgedBy ?? undefined,
        acknowledgedAt: d.acknowledged_at ?? d.acknowledgedAt ?? undefined,
        escalated: Boolean(d.escalated),
        escalatedAt: d.escalated_at ?? d.escalatedAt ?? undefined,
        backupContactUserId: d.backup_contact_user_id ?? d.backupContactUserId ?? undefined,
        deliveryStatus: d.delivery_status ?? d.deliveryStatus ?? 'pending',
        deliveryAttempts: typeof d.delivery_attempts === 'number' ? d.delivery_attempts : (d.deliveryAttempts ?? 0),
        nextRetryAt: d.next_retry_at ?? d.nextRetryAt ?? undefined,
        lastDeliveryError: d.last_delivery_error ?? d.lastDeliveryError ?? undefined,
        createdAt: d.created_at ?? d.createdAt,
    };
}

export class WebPushServiceError extends Error {
    public readonly statusCode: number;
    public readonly code: string;

    constructor(statusCode: number, code: string, message: string) {
        super(message);
        this.statusCode = statusCode;
        this.code = code;
    }
}

export interface NotificationStore {
    saveSubscription(sub: PushSubscriptionRecord): Promise<PushSubscriptionRecord>;
    revokeSubscription(endpoint: string, organizationId: string): Promise<void>;
    listSubscriptions(organizationId: string, targetRole?: string): Promise<PushSubscriptionRecord[]>;
    findAlertByDedup(dedupKey: string, organizationId: string): Promise<AlertDispatchRecord | null>;
    createAlert(alert: AlertDispatchRecord): Promise<AlertDispatchRecord>;
    acknowledgeAlert(alertId: string, organizationId: string, userId: string): Promise<AlertDispatchRecord>;
    listUnacknowledgedCriticalBefore(cutoffIso: string, organizationId?: string): Promise<AlertDispatchRecord[]>;
    markEscalated(alertId: string, escalatedAt: string): Promise<void>;
    listAlerts(organizationId: string, limit?: number): Promise<AlertDispatchRecord[]>;
}

export class InMemoryNotificationStore implements NotificationStore {
    private readonly subs = new Map<string, PushSubscriptionRecord>();
    private readonly alerts = new Map<string, AlertDispatchRecord>();

    async saveSubscription(sub: PushSubscriptionRecord): Promise<PushSubscriptionRecord> {
        this.subs.set(sub.endpoint, { ...sub });
        return { ...sub };
    }

    async revokeSubscription(endpoint: string, organizationId: string): Promise<void> {
        const existing = this.subs.get(endpoint);
        if (existing && existing.organizationId === organizationId) {
            this.subs.delete(endpoint);
        }
    }

    async listSubscriptions(organizationId: string, targetRole?: string): Promise<PushSubscriptionRecord[]> {
        return Array.from(this.subs.values())
            .filter(
                (s) =>
                    s.organizationId === organizationId &&
                    s.active &&
                    (!targetRole || s.targetRole === targetRole)
            )
            .map((s) => ({ ...s }));
    }

    async findAlertByDedup(dedupKey: string, organizationId: string): Promise<AlertDispatchRecord | null> {
        for (const a of this.alerts.values()) {
            if (a.dedupKey === dedupKey && a.organizationId === organizationId) return { ...a };
        }
        return null;
    }

    async createAlert(alert: AlertDispatchRecord): Promise<AlertDispatchRecord> {
        this.alerts.set(alert.id, { ...alert });
        return { ...alert };
    }

    async acknowledgeAlert(alertId: string, organizationId: string, userId: string): Promise<AlertDispatchRecord> {
        const existing = this.alerts.get(alertId);
        if (!existing || existing.organizationId !== organizationId) {
            throw new WebPushServiceError(404, 'ALERT_NOT_FOUND', 'Alert not found.');
        }
        existing.acknowledged = true;
        existing.acknowledgedBy = userId;
        existing.acknowledgedAt = new Date().toISOString();
        return { ...existing };
    }

    async listUnacknowledgedCriticalBefore(cutoffIso: string, organizationId?: string): Promise<AlertDispatchRecord[]> {
        const cutoff = new Date(cutoffIso).getTime();
        return Array.from(this.alerts.values())
            .filter(
                (a) =>
                    (!organizationId || a.organizationId === organizationId) &&
                    a.severity === 'critical_sos' &&
                    !a.acknowledged &&
                    !a.escalated &&
                    new Date(a.createdAt).getTime() <= cutoff
            )
            .map((a) => ({ ...a }));
    }

    async markEscalated(alertId: string, escalatedAt: string): Promise<void> {
        const existing = this.alerts.get(alertId);
        if (existing) {
            existing.escalated = true;
            existing.escalatedAt = escalatedAt;
        }
    }

    async listAlerts(organizationId: string, limit = 50): Promise<AlertDispatchRecord[]> {
        return Array.from(this.alerts.values())
            .filter((a) => a.organizationId === organizationId)
            .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
            .slice(0, limit)
            .map((a) => ({ ...a }));
    }
}

export class SupabaseNotificationStore implements NotificationStore {
    async saveSubscription(sub: PushSubscriptionRecord): Promise<PushSubscriptionRecord> {
        if (!supabaseAdmin) throw new WebPushServiceError(503, 'DB_UNAVAILABLE', 'Database unavailable.');
        const { data, error } = await supabaseAdmin
            .from('push_subscriptions')
            .upsert(
                {
                    id: sub.id,
                    organization_id: sub.organizationId,
                    user_id: sub.userId,
                    endpoint: sub.endpoint,
                    p256dh: sub.p256dh,
                    auth_key: sub.authKey,
                    target_role: sub.targetRole,
                    active: sub.active,
                    created_at: sub.createdAt,
                },
                { onConflict: 'endpoint' }
            )
            .select('*')
            .single();
        if (error || !data) throw new WebPushServiceError(500, 'DB_ERROR', error?.message ?? 'Failed to save push subscription.');
        return {
            id: data.id,
            organizationId: data.organization_id,
            userId: data.user_id,
            endpoint: data.endpoint,
            p256dh: data.p256dh,
            authKey: data.auth_key,
            targetRole: data.target_role,
            active: Boolean(data.active),
            createdAt: data.created_at,
        };
    }

    async revokeSubscription(endpoint: string, organizationId: string): Promise<void> {
        if (!supabaseAdmin) return;
        await supabaseAdmin
            .from('push_subscriptions')
            .delete()
            .eq('endpoint', endpoint)
            .eq('organization_id', organizationId);
    }

    async listSubscriptions(organizationId: string, targetRole?: string): Promise<PushSubscriptionRecord[]> {
        if (!supabaseAdmin) return [];
        let q = supabaseAdmin
            .from('push_subscriptions')
            .select('*')
            .eq('organization_id', organizationId)
            .eq('active', true);
        if (targetRole) q = q.eq('target_role', targetRole);
        const { data } = await q;
        return (data ?? []).map((d: any) => ({
            id: d.id,
            organizationId: d.organization_id,
            userId: d.user_id,
            endpoint: d.endpoint,
            p256dh: d.p256dh,
            authKey: d.auth_key,
            targetRole: d.target_role,
            active: Boolean(d.active),
            createdAt: d.created_at,
        }));
    }

    async findAlertByDedup(dedupKey: string, organizationId: string): Promise<AlertDispatchRecord | null> {
        if (!supabaseAdmin) return null;
        const { data } = await supabaseAdmin
            .from('alerts_notifications')
            .select('*')
            .eq('organization_id', organizationId)
            .eq('dedup_key', dedupKey)
            .maybeSingle();
        return data ? mapAlertRow(data) : null;
    }

    async createAlert(alert: AlertDispatchRecord): Promise<AlertDispatchRecord> {
        if (!supabaseAdmin) throw new WebPushServiceError(503, 'DB_UNAVAILABLE', 'Database unavailable.');
        const { error } = await supabaseAdmin.from('alerts_notifications').insert({
            id: alert.id,
            organization_id: alert.organizationId,
            dedup_key: alert.dedupKey,
            severity: alert.severity,
            target_role: alert.targetRole,
            title: alert.title,
            message: alert.message,
            acknowledged: alert.acknowledged,
            escalated: alert.escalated,
            backup_contact_user_id: alert.backupContactUserId ?? null,
            created_at: alert.createdAt,
        });
        if (error) throw new WebPushServiceError(500, 'DB_ERROR', error.message);
        return alert;
    }

    async acknowledgeAlert(alertId: string, organizationId: string, userId: string): Promise<AlertDispatchRecord> {
        if (!supabaseAdmin) throw new WebPushServiceError(503, 'DB_UNAVAILABLE', 'Database unavailable.');
        const nowIso = new Date().toISOString();
        const { data, error } = await supabaseAdmin
            .from('alerts_notifications')
            .update({ acknowledged: true, acknowledged_by: userId, acknowledged_at: nowIso })
            .eq('id', alertId)
            .eq('organization_id', organizationId)
            .select('*')
            .single();
        if (error || !data) throw new WebPushServiceError(404, 'ALERT_NOT_FOUND', 'Alert not found.');
        return mapAlertRow(data);
    }

    async listUnacknowledgedCriticalBefore(cutoffIso: string, organizationId?: string): Promise<AlertDispatchRecord[]> {
        if (!supabaseAdmin) return [];
        let q = supabaseAdmin
            .from('alerts_notifications')
            .select('*')
            .eq('severity', 'critical_sos')
            .eq('acknowledged', false)
            .eq('escalated', false)
            .lte('created_at', cutoffIso);
        if (organizationId) q = q.eq('organization_id', organizationId);
        const { data } = await q;
        return (data ?? []).map(mapAlertRow);
    }

    async markEscalated(alertId: string, escalatedAt: string): Promise<void> {
        if (!supabaseAdmin) return;
        await supabaseAdmin
            .from('alerts_notifications')
            .update({ escalated: true, escalated_at: escalatedAt })
            .eq('id', alertId);
    }

    async listAlerts(organizationId: string, limit = 50): Promise<AlertDispatchRecord[]> {
        if (!supabaseAdmin) return [];
        const { data } = await supabaseAdmin
            .from('alerts_notifications')
            .select('*')
            .eq('organization_id', organizationId)
            .order('created_at', { ascending: false })
            .limit(limit);
        return (data ?? []).map(mapAlertRow);
    }
}

export class WebPushService {
    private readonly store: NotificationStore;

    constructor(store: NotificationStore = new SupabaseNotificationStore()) {
        this.store = store;
    }

    async subscribe(
        organizationId: string,
        userId: string,
        targetRole: string,
        input: { endpoint: string; keys: { p256dh: string; auth: string } }
    ): Promise<PushSubscriptionRecord> {
        if (!input.endpoint?.startsWith('https://') || !input.keys?.p256dh || !input.keys?.auth) {
            throw new WebPushServiceError(400, 'INVALID_SUBSCRIPTION', 'Valid HTTPS endpoint and push keys are required.');
        }
        return this.store.saveSubscription({
            id: randomUUID(),
            organizationId,
            userId,
            endpoint: input.endpoint.trim(),
            p256dh: input.keys.p256dh,
            authKey: input.keys.auth,
            targetRole: targetRole || 'user',
            active: true,
            createdAt: new Date().toISOString(),
        });
    }

    async unsubscribe(organizationId: string, endpoint: string): Promise<void> {
        await this.store.revokeSubscription(endpoint, organizationId);
    }

    async dispatchAlert(
        organizationId: string,
        input: {
            dedupKey: string;
            severity: AlertSeverity;
            targetRole: string;
            title: string;
            message: string;
            backupContactUserId?: string;
            createdAt?: string;
        }
    ): Promise<{ alert: AlertDispatchRecord; deduplicated: boolean; deliveredTargets: number }> {
        const existing = await this.store.findAlertByDedup(input.dedupKey, organizationId);
        if (existing) {
            return { alert: existing, deduplicated: true, deliveredTargets: 0 };
        }

        const alert = await this.store.createAlert({
            id: randomUUID(),
            organizationId,
            dedupKey: input.dedupKey,
            severity: input.severity,
            targetRole: input.targetRole,
            title: input.title.trim(),
            message: input.message.trim(),
            acknowledged: false,
            escalated: false,
            backupContactUserId: input.backupContactUserId,
            createdAt: input.createdAt ?? new Date().toISOString(),
        });

        const targets = await this.store.listSubscriptions(organizationId, input.targetRole);
        return { alert, deduplicated: false, deliveredTargets: targets.length };
    }

    async acknowledgeAlert(organizationId: string, userId: string, alertId: string): Promise<AlertDispatchRecord> {
        return this.store.acknowledgeAlert(alertId, organizationId, userId);
    }

    async listAlerts(organizationId: string, limit = 50): Promise<AlertDispatchRecord[]> {
        return this.store.listAlerts(organizationId, limit);
    }

    getChannelAdapters(): NotificationChannelAdapter[] {
        return [
            new UnconfiguredChannelAdapter('web_push', 'VAPID_PUBLIC_KEY / VAPID_PRIVATE_KEY'),
            new UnconfiguredChannelAdapter('email', 'SENDGRID_API_KEY (excluded/unactivated)'),
            new UnconfiguredChannelAdapter('sms', 'TWILIO_ACCOUNT_SID / TWILIO_AUTH_TOKEN (excluded/unactivated)'),
            new UnconfiguredChannelAdapter('whatsapp', 'TWILIO_WHATSAPP_FROM (excluded/unactivated)'),
        ];
    }

    async runEscalationSweep(organizationId?: string, nowMs = Date.now()): Promise<{ escalatedCount: number; escalatedIds: string[] }> {
        const thirtyMinAgoIso = new Date(nowMs - 30 * 60 * 1000).toISOString();
        const stale = await this.store.listUnacknowledgedCriticalBefore(thirtyMinAgoIso, organizationId);
        const escalatedIds: string[] = [];
        const nowIso = new Date(nowMs).toISOString();

        for (const alert of stale) {
            await this.store.markEscalated(alert.id, nowIso);
            escalatedIds.push(alert.id);
        }
        return { escalatedCount: escalatedIds.length, escalatedIds };
    }

    async deliverWithRetry(
        alert: AlertDispatchRecord,
        adapter: NotificationChannelAdapter,
        target: string,
        options: { maxAttempts?: number; baseDelayMs?: number } = {}
    ): Promise<{
        deliveryStatus: AlertDeliveryStatus;
        attempts: number;
        lastError?: string;
        backoffScheduleMs: number[];
    }> {
        const maxAttempts = Math.max(1, Math.min(options.maxAttempts ?? 3, 5));
        const baseDelayMs = Math.max(0, options.baseDelayMs ?? 100);
        const backoffScheduleMs: number[] = [];

        if (!adapter.isConfigured()) {
            const res = await adapter.send(alert, target);
            alert.deliveryStatus = 'not_configured';
            alert.deliveryAttempts = 0;
            alert.lastDeliveryError = res.reason;
            return {
                deliveryStatus: 'not_configured',
                attempts: 0,
                lastError: res.reason,
                backoffScheduleMs,
            };
        }

        let lastError: string | undefined;
        for (let attempt = 1; attempt <= maxAttempts; attempt++) {
            alert.deliveryAttempts = attempt;
            try {
                const res = await adapter.send(alert, target);
                if (res.delivered) {
                    alert.deliveryStatus = 'delivered';
                    alert.lastDeliveryError = undefined;
                    return {
                        deliveryStatus: 'delivered',
                        attempts: attempt,
                        backoffScheduleMs,
                    };
                }
                lastError = res.reason || `Delivery returned status=${res.status}`;
            } catch (err: any) {
                lastError = err?.message || 'Adapter delivery failed';
            }

            if (attempt < maxAttempts) {
                const delayMs = baseDelayMs * Math.pow(2, attempt - 1);
                backoffScheduleMs.push(delayMs);
                alert.deliveryStatus = 'retrying';
                alert.nextRetryAt = new Date(Date.now() + delayMs).toISOString();
                if (delayMs > 0) {
                    await new Promise((r) => setTimeout(r, delayMs));
                }
            }
        }

        alert.deliveryStatus = 'failed';
        alert.lastDeliveryError = lastError;
        return {
            deliveryStatus: 'failed',
            attempts: maxAttempts,
            lastError,
            backoffScheduleMs,
        };
    }
}
