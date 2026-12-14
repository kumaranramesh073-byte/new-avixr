/* ═══════════════════════════════════════════════════════════════════════════
   Q-SIMUTRON — Stage 11: Document Metadata, Private Storage & Audit Stores
   Uses lazy `supabaseAdmin` import so offline/CI tests run without `.env`.
   Never exposes public storage URLs.
   ═══════════════════════════════════════════════════════════════════════════ */

import type { SupabaseClient } from '@supabase/supabase-js';
import type { DocumentAuditEvent, DocumentAuditSink } from './auditLogger.js';
import {
    StructuredDocumentError,
    type DocumentMetadataRecord,
    type DocumentMetadataStore,
    type DocumentStorageAdapter,
} from './types.js';

export const PRIVATE_DOCUMENTS_BUCKET = 'customer-uploads';

async function getDefaultSupabaseAdmin(): Promise<SupabaseClient> {
    const mod = await import('../../middleware/auth.js');
    return mod.supabaseAdmin;
}

function rowToDocRecord(row: Record<string, unknown>): DocumentMetadataRecord {
    return {
        id: String(row.id),
        organizationId: String(row.organization_id),
        ownerUserId: String(row.owner_user_id),
        originalFilename: String(row.original_filename),
        safeStorageName: String(row.safe_storage_name),
        storageBucket: String(row.storage_bucket ?? PRIVATE_DOCUMENTS_BUCKET),
        storagePath: String(row.storage_path),
        mimeType: String(row.mime_type),
        documentType: row.document_type as DocumentMetadataRecord['documentType'],
        fileSizeBytes: Number(row.file_size_bytes),
        contentSha256: String(row.content_sha256),
        processingStatus: row.processing_status as DocumentMetadataRecord['processingStatus'],
        processingError:
            typeof row.processing_error === 'string' ? row.processing_error : null,
        sectionCount: Number(row.section_count ?? 0),
        characterCount: Number(row.character_count ?? 0),
        embeddingStatus: (row.embedding_status as DocumentMetadataRecord['embeddingStatus']) ?? 'pending',
        embeddingError:
            typeof row.embedding_error === 'string' ? row.embedding_error : null,
        embeddingModel:
            typeof row.embedding_model === 'string' ? row.embedding_model : null,
        embeddingDimensions:
            typeof row.embedding_dimensions === 'number' ? row.embedding_dimensions : null,
        chunkCount: typeof row.chunk_count === 'number' ? row.chunk_count : 0,
        documentVersion:
            typeof row.document_version === 'string' ? row.document_version : null,
        embeddedAt:
            typeof row.embedded_at === 'string' ? row.embedded_at : null,
        provenance: row.provenance as DocumentMetadataRecord['provenance'],
        createdAt: String(row.created_at),
        updatedAt: String(row.updated_at),
    };
}

export class InMemoryDocumentMetadataStore implements DocumentMetadataStore {
    private readonly records = new Map<string, DocumentMetadataRecord>();

    async save(record: DocumentMetadataRecord): Promise<void> {
        this.records.set(record.id, { ...record });
    }

    async getById(documentId: string): Promise<DocumentMetadataRecord | null> {
        const found = this.records.get(documentId);
        return found ? { ...found } : null;
    }

    async findBySha256(
        organizationId: string,
        contentSha256: string
    ): Promise<DocumentMetadataRecord | null> {
        for (const rec of this.records.values()) {
            if (
                rec.organizationId === organizationId &&
                rec.contentSha256 === contentSha256 &&
                rec.processingStatus === 'completed'
            ) {
                return { ...rec };
            }
        }
        return null;
    }

    async listByOrganization(organizationId: string): Promise<DocumentMetadataRecord[]> {
        return Array.from(this.records.values()).filter(
            (r) => r.organizationId === organizationId
        );
    }

    async delete(documentId: string, organizationId: string): Promise<boolean> {
        const existing = this.records.get(documentId);
        if (!existing || existing.organizationId !== organizationId) return false;
        return this.records.delete(documentId);
    }
}

export class InMemoryPrivateStorageAdapter implements DocumentStorageAdapter {
    private readonly objects = new Map<string, Buffer>();

    private key(bucket: string, storagePath: string): string {
        return `${bucket}:${storagePath}`;
    }

    async uploadPrivate(
        bucket: string,
        storagePath: string,
        buffer: Buffer
    ): Promise<void> {
        this.objects.set(this.key(bucket, storagePath), Buffer.from(buffer));
    }

    async downloadPrivate(bucket: string, storagePath: string): Promise<Buffer> {
        const buf = this.objects.get(this.key(bucket, storagePath));
        if (!buf) {
            throw new StructuredDocumentError('NOT_FOUND', 'Storage object not found.');
        }
        return Buffer.from(buf);
    }

    async createSignedDownloadUrl(
        bucket: string,
        storagePath: string,
        expiresInSeconds: number
    ): Promise<string> {
        if (!this.objects.has(this.key(bucket, storagePath))) {
            throw new StructuredDocumentError('NOT_FOUND', 'Storage object not found.');
        }
        return `https://private-storage.local/sign/${encodeURIComponent(bucket)}/${encodeURIComponent(storagePath)}?expires=${expiresInSeconds}&token=signed-private`;
    }

    async deletePrivate(bucket: string, storagePath: string): Promise<void> {
        this.objects.delete(this.key(bucket, storagePath));
    }

    hasObject(bucket: string, storagePath: string): boolean {
        return this.objects.has(this.key(bucket, storagePath));
    }
}

export class SupabaseDocumentMetadataStore implements DocumentMetadataStore {
    private readonly db?: SupabaseClient;

    constructor(db?: SupabaseClient) {
        this.db = db;
    }

    private async client(): Promise<SupabaseClient> {
        return this.db ?? getDefaultSupabaseAdmin();
    }

    async save(record: DocumentMetadataRecord): Promise<void> {
        const db = await this.client();
        const { error } = await db.from('ingested_documents').upsert({
            id: record.id,
            organization_id: record.organizationId,
            owner_user_id: record.ownerUserId,
            original_filename: record.originalFilename,
            safe_storage_name: record.safeStorageName,
            storage_bucket: record.storageBucket,
            storage_path: record.storagePath,
            mime_type: record.mimeType,
            document_type: record.documentType,
            file_size_bytes: record.fileSizeBytes,
            content_sha256: record.contentSha256,
            processing_status: record.processingStatus,
            processing_error: record.processingError,
            section_count: record.sectionCount,
            character_count: record.characterCount,
            embedding_status: record.embeddingStatus ?? 'pending',
            embedding_error: record.embeddingError ?? null,
            embedding_model: record.embeddingModel ?? null,
            embedding_dimensions: record.embeddingDimensions ?? null,
            chunk_count: record.chunkCount ?? 0,
            document_version: record.documentVersion ?? record.contentSha256,
            embedded_at: record.embeddedAt ?? null,
            provenance: record.provenance,
            created_at: record.createdAt,
            updated_at: record.updatedAt,
        });
        if (error) {
            throw new StructuredDocumentError(
                'STORAGE_FAILED',
                `Failed to persist document metadata: ${error.message}`
            );
        }
    }

    async getById(documentId: string): Promise<DocumentMetadataRecord | null> {
        const db = await this.client();
        const { data, error } = await db
            .from('ingested_documents')
            .select('*')
            .eq('id', documentId)
            .maybeSingle();
        if (error) {
            throw new StructuredDocumentError(
                'STORAGE_FAILED',
                `Failed to fetch document metadata: ${error.message}`
            );
        }
        return data ? rowToDocRecord(data as Record<string, unknown>) : null;
    }

    async findBySha256(
        organizationId: string,
        contentSha256: string
    ): Promise<DocumentMetadataRecord | null> {
        const db = await this.client();
        const { data, error } = await db
            .from('ingested_documents')
            .select('*')
            .eq('organization_id', organizationId)
            .eq('content_sha256', contentSha256)
            .eq('processing_status', 'completed')
            .limit(1)
            .maybeSingle();
        if (error || !data) return null;
        return rowToDocRecord(data as Record<string, unknown>);
    }

    async listByOrganization(organizationId: string): Promise<DocumentMetadataRecord[]> {
        const db = await this.client();
        const { data, error } = await db
            .from('ingested_documents')
            .select('*')
            .eq('organization_id', organizationId)
            .order('created_at', { ascending: false });
        if (error) {
            throw new StructuredDocumentError(
                'STORAGE_FAILED',
                `Failed to list documents: ${error.message}`
            );
        }
        return (data ?? []).map((r) => rowToDocRecord(r as Record<string, unknown>));
    }

    async delete(documentId: string, organizationId: string): Promise<boolean> {
        const db = await this.client();
        const { data, error } = await db
            .from('ingested_documents')
            .delete()
            .eq('id', documentId)
            .eq('organization_id', organizationId)
            .select('id');
        if (error) {
            throw new StructuredDocumentError(
                'STORAGE_FAILED',
                `Failed to delete document metadata: ${error.message}`
            );
        }
        return Array.isArray(data) && data.length > 0;
    }
}

export class SupabasePrivateStorageAdapter implements DocumentStorageAdapter {
    private readonly db?: SupabaseClient;

    constructor(db?: SupabaseClient) {
        this.db = db;
    }

    private async client(): Promise<SupabaseClient> {
        return this.db ?? getDefaultSupabaseAdmin();
    }

    async uploadPrivate(
        bucket: string,
        storagePath: string,
        buffer: Buffer,
        contentType: string
    ): Promise<void> {
        const db = await this.client();
        const { error } = await db.storage.from(bucket).upload(storagePath, buffer, {
            contentType,
            upsert: false,
        });
        if (error) {
            throw new StructuredDocumentError(
                'STORAGE_FAILED',
                `Private storage upload failed: ${error.message}`
            );
        }
    }

    async downloadPrivate(bucket: string, storagePath: string): Promise<Buffer> {
        const db = await this.client();
        const { data, error } = await db.storage.from(bucket).download(storagePath);
        if (error || !data) {
            throw new StructuredDocumentError(
                'STORAGE_FAILED',
                `Private storage download failed: ${error?.message || 'missing object'}`
            );
        }
        const ab = await data.arrayBuffer();
        return Buffer.from(ab);
    }

    async createSignedDownloadUrl(
        bucket: string,
        storagePath: string,
        expiresInSeconds: number
    ): Promise<string> {
        const db = await this.client();
        const { data, error } = await db.storage
            .from(bucket)
            .createSignedUrl(storagePath, expiresInSeconds);
        if (error || !data?.signedUrl) {
            throw new StructuredDocumentError(
                'STORAGE_FAILED',
                `Signed download URL creation failed: ${error?.message || 'unavailable'}`
            );
        }
        return data.signedUrl;
    }

    async deletePrivate(bucket: string, storagePath: string): Promise<void> {
        const db = await this.client();
        const { error } = await db.storage.from(bucket).remove([storagePath]);
        if (error) {
            throw new StructuredDocumentError(
                'STORAGE_FAILED',
                `Private storage delete failed: ${error.message}`
            );
        }
    }
}

export class SupabaseDocumentAuditSink implements DocumentAuditSink {
    private readonly db?: SupabaseClient;

    constructor(db?: SupabaseClient) {
        this.db = db;
    }

    async write(event: DocumentAuditEvent): Promise<void> {
        const db = this.db ?? (await getDefaultSupabaseAdmin());
        const { error } = await db.from('document_ingestion_audit_log').insert({
            document_id: event.documentId ?? null,
            organization_id: event.organizationId,
            actor_user_id: event.actorUserId,
            event_type: event.eventType,
            outcome: event.outcome,
            error_code: event.errorCode ?? null,
            details: event.details ?? {},
            created_at: event.timestamp,
        });
        if (error) {
            console.warn('[DocumentIngestionAudit] Insert failed:', error.message);
        }
    }
}
