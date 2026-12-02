/* ═══════════════════════════════════════════════════════════════════════════
   Q-SIMUTRON — Stage 8: Supabase-Backed ConnectorStore & AuditLogSink
   Persists Stage 7 enterprise connector metadata, AES-256-GCM credential
   envelopes, and non-sensitive audit events in Supabase PostgreSQL.
   ═══════════════════════════════════════════════════════════════════════════ */

import type { SupabaseClient } from '@supabase/supabase-js';
import type { EncryptedEnvelope } from '../credentialVault.js';
import type { AuditLogSink, EnterpriseAuditEvent } from './auditLogger.js';
import type { ConnectorStore, StoredConnectorRecord } from './manager.js';
import type { EnterpriseConnectionConfig } from './types.js';

type SupabaseClientLike = SupabaseClient;

async function getDefaultSupabaseAdmin(): Promise<SupabaseClientLike> {
    const mod = await import('../../middleware/auth.js');
    return mod.supabaseAdmin;
}

function rowToConfig(row: Record<string, unknown>): EnterpriseConnectionConfig {
    return {
        connectorId: String(row.id),
        organizationId: String(row.organization_id),
        ownerUserId: String(row.owner_user_id),
        type: row.connector_type as EnterpriseConnectionConfig['type'],
        name: String(row.name),
        host: typeof row.host === 'string' ? row.host : undefined,
        port: typeof row.port === 'number' ? row.port : undefined,
        databaseName: typeof row.database_name === 'string' ? row.database_name : undefined,
        schemaName: typeof row.schema_name === 'string' ? row.schema_name : undefined,
        warehouse: typeof row.warehouse === 'string' ? row.warehouse : undefined,
        credentialRefId: String(row.credential_ref_id),
        readOnly: true,
        timeoutMs: typeof row.timeout_ms === 'number' ? row.timeout_ms : 10_000,
        maxRows: typeof row.max_rows === 'number' ? row.max_rows : 200,
        status: (row.status as EnterpriseConnectionConfig['status']) ?? 'configured',
        metadata:
            row.metadata && typeof row.metadata === 'object'
                ? (row.metadata as Record<string, unknown>)
                : {},
        createdAt: String(row.created_at),
        updatedAt: String(row.updated_at),
    };
}

export class SupabaseConnectorStore implements ConnectorStore {
    private readonly db?: SupabaseClientLike;

    constructor(db?: SupabaseClientLike) {
        this.db = db;
    }

    private async client(): Promise<SupabaseClientLike> {
        return this.db ?? getDefaultSupabaseAdmin();
    }

    async save(record: StoredConnectorRecord): Promise<void> {
        const c = record.config;
        const db = await this.client();
        const { error } = await db.from('enterprise_connectors').upsert({
            id: c.connectorId,
            organization_id: c.organizationId,
            owner_user_id: c.ownerUserId,
            connector_type: c.type,
            name: c.name,
            host: c.host ?? null,
            port: c.port ?? null,
            database_name: c.databaseName ?? null,
            schema_name: c.schemaName ?? null,
            warehouse: c.warehouse ?? null,
            credential_ref_id: c.credentialRefId,
            encrypted_credentials: record.encryptedCredentials,
            status: c.status,
            read_only: true,
            timeout_ms: c.timeoutMs,
            max_rows: c.maxRows,
            metadata: c.metadata,
            created_at: c.createdAt,
            updated_at: c.updatedAt,
        });
        if (error) {
            throw new Error(`Failed to persist enterprise connector: ${error.message}`);
        }
    }

    async getById(connectorId: string): Promise<StoredConnectorRecord | null> {
        const db = await this.client();
        const { data, error } = await db
            .from('enterprise_connectors')
            .select('*')
            .eq('id', connectorId)
            .maybeSingle();

        if (error) {
            throw new Error(`Failed to load enterprise connector: ${error.message}`);
        }
        if (!data) return null;

        return {
            config: rowToConfig(data as Record<string, unknown>),
            encryptedCredentials: data.encrypted_credentials as EncryptedEnvelope,
        };
    }

    async listByOrganization(organizationId: string): Promise<EnterpriseConnectionConfig[]> {
        const db = await this.client();
        const { data, error } = await db
            .from('enterprise_connectors')
            .select(
                'id, organization_id, owner_user_id, connector_type, name, host, port, database_name, schema_name, warehouse, credential_ref_id, status, read_only, timeout_ms, max_rows, metadata, created_at, updated_at'
            )
            .eq('organization_id', organizationId)
            .order('created_at', { ascending: false });

        if (error) {
            throw new Error(`Failed to list enterprise connectors: ${error.message}`);
        }
        return (data ?? []).map((row) => rowToConfig(row as Record<string, unknown>));
    }

    async delete(connectorId: string, organizationId: string): Promise<boolean> {
        const db = await this.client();
        const { data, error } = await db
            .from('enterprise_connectors')
            .delete()
            .eq('id', connectorId)
            .eq('organization_id', organizationId)
            .select('id');

        if (error) {
            throw new Error(`Failed to delete enterprise connector: ${error.message}`);
        }
        return Array.isArray(data) && data.length > 0;
    }
}

export class SupabaseAuditLogSink implements AuditLogSink {
    private readonly db?: SupabaseClientLike;

    constructor(db?: SupabaseClientLike) {
        this.db = db;
    }

    async write(event: EnterpriseAuditEvent): Promise<void> {
        const db = this.db ?? (await getDefaultSupabaseAdmin());
        const { error } = await db.from('enterprise_connector_audit_log').insert({
            connector_id: event.connectorId ?? null,
            organization_id: event.organizationId,
            actor_user_id: event.actorUserId,
            connector_type: event.connectorType ?? null,
            event_type: event.eventType,
            outcome: event.outcome,
            error_code: event.errorCode ?? null,
            details: event.details ?? {},
            created_at: event.timestamp,
        });
        if (error) {
            console.warn('[EnterpriseConnectorAudit] Insert failed:', error.message);
        }
    }
}
