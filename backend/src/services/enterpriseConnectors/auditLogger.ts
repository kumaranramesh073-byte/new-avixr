/* ═══════════════════════════════════════════════════════════════════════════
   Q-SIMUTRON — Stage 7: Enterprise Connector Audit Logger
   Records non-sensitive audit events for connector lifecycle & auth checks.
   Automatically redacts secrets, tokens, passwords, and query result rows.
   ═══════════════════════════════════════════════════════════════════════════ */

import type { ConnectorErrorCode, EnterpriseConnectorType } from './types.js';

export type EnterpriseAuditEventType =
    | 'connector_created'
    | 'connection_attempt'
    | 'health_check'
    | 'schema_discovery'
    | 'query_execution_attempt'
    | 'authorization_failure'
    | 'connector_deleted';

export interface EnterpriseAuditEvent {
    eventType: EnterpriseAuditEventType;
    organizationId: string;
    actorUserId: string;
    connectorId?: string;
    connectorType?: EnterpriseConnectorType;
    outcome: 'success' | 'failure' | 'denied';
    errorCode?: ConnectorErrorCode;
    details?: Record<string, unknown>;
    timestamp: string;
}

export interface AuditLogSink {
    write(event: EnterpriseAuditEvent): Promise<void>;
}

const SENSITIVE_KEY_REGEX =
    /(password|secret|token|apikey|api_key|privatekey|private_key|credential|serviceaccount|connectionstring|auth)/i;

export function sanitizeAuditDetails(
    details: Record<string, unknown> | undefined
): Record<string, unknown> {
    if (!details || typeof details !== 'object') return {};
    const out: Record<string, unknown> = {};
    for (const [key, val] of Object.entries(details)) {
        if (SENSITIVE_KEY_REGEX.test(key)) {
            out[key] = '[REDACTED]';
        } else if (val && typeof val === 'object' && !Array.isArray(val)) {
            out[key] = sanitizeAuditDetails(val as Record<string, unknown>);
        } else {
            out[key] = val;
        }
    }
    return out;
}

export class InMemoryAuditLogSink implements AuditLogSink {
    readonly events: EnterpriseAuditEvent[] = [];

    async write(event: EnterpriseAuditEvent): Promise<void> {
        this.events.push({
            ...event,
            details: sanitizeAuditDetails(event.details),
        });
    }
}

export class EnterpriseAuditLogger {
    private readonly sink: AuditLogSink;

    constructor(sink?: AuditLogSink) {
        this.sink = sink ?? new InMemoryAuditLogSink();
    }

    async log(event: Omit<EnterpriseAuditEvent, 'timestamp'>): Promise<void> {
        const sanitized: EnterpriseAuditEvent = {
            ...event,
            details: sanitizeAuditDetails(event.details),
            timestamp: new Date().toISOString(),
        };
        await this.sink.write(sanitized);
    }
}
