/* ═══════════════════════════════════════════════════════════════════════════
   Q-SIMUTRON — Stage 11: Document Ingestion Audit Logger
   Records lifecycle & security events without logging extracted text or secrets.
   ═══════════════════════════════════════════════════════════════════════════ */

import type { DocumentErrorCode } from './types.js';

export type DocumentAuditEventType =
    | 'upload_started'
    | 'upload_completed'
    | 'validation_failed'
    | 'processing_started'
    | 'processing_completed'
    | 'processing_failed'
    | 'document_downloaded'
    | 'document_deleted'
    | 'authorization_failure'
    | 'embedding_started'
    | 'embedding_completed'
    | 'embedding_failed'
    | 'semantic_search_executed';

export interface DocumentAuditEvent {
    eventType: DocumentAuditEventType;
    organizationId: string;
    actorUserId: string;
    documentId?: string;
    outcome: 'success' | 'failure' | 'denied';
    errorCode?: DocumentErrorCode;
    details?: Record<string, unknown>;
    timestamp: string;
}

export interface DocumentAuditSink {
    write(event: DocumentAuditEvent): Promise<void>;
}

const REDACTED_KEYS = /(secret|token|password|key|content|extracted|text|body|signedurl|url)/i;

export function sanitizeDocumentAuditDetails(
    details: Record<string, unknown> | undefined
): Record<string, unknown> {
    if (!details || typeof details !== 'object') return {};
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(details)) {
        out[k] = REDACTED_KEYS.test(k) ? '[REDACTED]' : v;
    }
    return out;
}

export class InMemoryDocumentAuditSink implements DocumentAuditSink {
    readonly events: DocumentAuditEvent[] = [];

    async write(event: DocumentAuditEvent): Promise<void> {
        this.events.push({
            ...event,
            details: sanitizeDocumentAuditDetails(event.details),
        });
    }
}

export class DocumentAuditLogger {
    private readonly sink: DocumentAuditSink;

    constructor(sink?: DocumentAuditSink) {
        this.sink = sink ?? new InMemoryDocumentAuditSink();
    }

    async log(event: Omit<DocumentAuditEvent, 'timestamp'>): Promise<void> {
        await this.sink.write({
            ...event,
            details: sanitizeDocumentAuditDetails(event.details),
            timestamp: new Date().toISOString(),
        });
    }
}
