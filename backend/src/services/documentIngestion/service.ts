/* ═══════════════════════════════════════════════════════════════════════════
   Q-SIMUTRON — Stage 11: Secure Document Ingestion Service
   Pipeline: Upload -> Validate -> Store -> Extract Text -> Normalize -> Persist
   - Enforces tenant isolation on every operation
   - Idempotent deduplication by organizationId + contentSha256
   - Private storage only (short-lived signed URLs; never public URLs)
   - Never generates embeddings or executes document contents
   ═══════════════════════════════════════════════════════════════════════════ */

import crypto from 'node:crypto';
import { createProvenanceRecord } from '../../utils/provenance.js';
import { DocumentAuditLogger } from './auditLogger.js';
import { extractDocumentText, type ExtractDocumentOptions } from './extractor.js';
import type { OcrOptions, OcrProvider } from './ocr.js';
import {
    InMemoryDocumentMetadataStore,
    InMemoryPrivateStorageAdapter,
    PRIVATE_DOCUMENTS_BUCKET,
} from './supabaseDocumentStore.js';
import {
    StructuredDocumentError,
    type DocumentMetadataRecord,
    type DocumentMetadataStore,
    type DocumentStorageAdapter,
    type DocumentTenantContext,
    type ExtractedDocumentResult,
    type SupportedDocumentType,
} from './types.js';
import { DEFAULT_MAX_DOCUMENT_BYTES, validateDocumentUpload } from './validator.js';

export interface IngestDocumentInput {
    buffer: Buffer;
    originalFilename: string;
    mimeType: string;
}

export interface IngestDocumentResponse {
    document: DocumentMetadataRecord;
    extracted: ExtractedDocumentResult | null;
    deduplicated: boolean;
}

export type TextExtractorFn = (
    buffer: Buffer,
    documentType: SupportedDocumentType,
    options?: ExtractDocumentOptions
) => Promise<ExtractedDocumentResult>;

export class DocumentIngestionService {
    private readonly store: DocumentMetadataStore;
    private readonly storage: DocumentStorageAdapter;
    private readonly auditLogger: DocumentAuditLogger;
    private readonly extractor: TextExtractorFn;
    private readonly ocrProvider?: OcrProvider;
    private readonly ocrOptions?: OcrOptions;
    private readonly maxBytes: number;

    constructor(options: {
        store?: DocumentMetadataStore;
        storage?: DocumentStorageAdapter;
        auditLogger?: DocumentAuditLogger;
        extractor?: TextExtractorFn;
        ocrProvider?: OcrProvider;
        ocrOptions?: OcrOptions;
        maxBytes?: number;
    } = {}) {
        this.store = options.store ?? new InMemoryDocumentMetadataStore();
        this.storage = options.storage ?? new InMemoryPrivateStorageAdapter();
        this.auditLogger = options.auditLogger ?? new DocumentAuditLogger();
        this.extractor = options.extractor ?? extractDocumentText;
        this.ocrProvider = options.ocrProvider;
        this.ocrOptions = options.ocrOptions;
        this.maxBytes = options.maxBytes ?? DEFAULT_MAX_DOCUMENT_BYTES;
    }

    private assertTenant(tenant: DocumentTenantContext | null | undefined): DocumentTenantContext {
        if (
            !tenant ||
            typeof tenant.organizationId !== 'string' ||
            !tenant.organizationId.trim() ||
            typeof tenant.userId !== 'string' ||
            !tenant.userId.trim()
        ) {
            throw new StructuredDocumentError(
                'UNAUTHORIZED',
                'Authenticated organizationId and userId are required.'
            );
        }
        return tenant;
    }

    private async requireAuthorizedDocument(
        documentId: string,
        tenant: DocumentTenantContext,
        operation: string
    ): Promise<DocumentMetadataRecord> {
        const validTenant = this.assertTenant(tenant);
        const doc = await this.store.getById(documentId);
        if (!doc) {
            throw new StructuredDocumentError('NOT_FOUND', 'Document not found.', { documentId });
        }
        if (doc.organizationId !== validTenant.organizationId) {
            await this.auditLogger.log({
                eventType: 'authorization_failure',
                organizationId: validTenant.organizationId,
                actorUserId: validTenant.userId,
                documentId,
                outcome: 'denied',
                errorCode: 'CROSS_TENANT_DENIED',
                details: { operation },
            });
            throw new StructuredDocumentError(
                'CROSS_TENANT_DENIED',
                'Cross-tenant document access denied.',
                { documentId }
            );
        }
        return doc;
    }

    async ingestDocument(
        input: IngestDocumentInput,
        tenant: DocumentTenantContext
    ): Promise<IngestDocumentResponse> {
        const validTenant = this.assertTenant(tenant);

        await this.auditLogger.log({
            eventType: 'upload_started',
            organizationId: validTenant.organizationId,
            actorUserId: validTenant.userId,
            outcome: 'success',
            details: { fileSizeBytes: input.buffer?.length ?? 0 },
        });

        let validated;
        try {
            validated = validateDocumentUpload(
                input.buffer,
                input.originalFilename,
                input.mimeType,
                this.maxBytes
            );
        } catch (err: any) {
            const code =
                err instanceof StructuredDocumentError ? err.code : 'VALIDATION_FAILED';
            await this.auditLogger.log({
                eventType: 'validation_failed',
                organizationId: validTenant.organizationId,
                actorUserId: validTenant.userId,
                outcome: 'failure',
                errorCode: code,
            });
            throw err;
        }

        // Idempotent check: return existing completed document if identical SHA-256 already ingested for this org
        const existing = await this.store.findBySha256(
            validTenant.organizationId,
            validated.contentSha256
        );
        if (existing) {
            return {
                document: existing,
                extracted: null,
                deduplicated: true,
            };
        }

        const documentId = crypto.randomUUID();
        const storagePath = `${validTenant.organizationId}/${documentId}/${validated.storageName}`;
        const now = new Date().toISOString();

        await this.storage.uploadPrivate(
            PRIVATE_DOCUMENTS_BUCKET,
            storagePath,
            input.buffer,
            validated.normalizedMimeType
        );

        const record: DocumentMetadataRecord = {
            id: documentId,
            organizationId: validTenant.organizationId,
            ownerUserId: validTenant.userId,
            originalFilename: validated.safeBaseName,
            safeStorageName: validated.storageName,
            storageBucket: PRIVATE_DOCUMENTS_BUCKET,
            storagePath,
            mimeType: validated.normalizedMimeType,
            documentType: validated.documentType,
            fileSizeBytes: validated.fileSizeBytes,
            contentSha256: validated.contentSha256,
            processingStatus: 'processing',
            processingError: null,
            sectionCount: 0,
            characterCount: 0,
            provenance: createProvenanceRecord({
                evidenceId: `doc_${documentId}`,
                providerName: 'internal_upload',
                title: validated.safeBaseName,
                retrievalTimestamp: now,
                evidenceType: 'user_document',
                retrievalStatus: 'retrieved',
                verificationOrigin: 'provider_metadata',
            }),
            createdAt: now,
            updatedAt: now,
        };

        await this.store.save(record);
        await this.auditLogger.log({
            eventType: 'upload_completed',
            organizationId: validTenant.organizationId,
            actorUserId: validTenant.userId,
            documentId,
            outcome: 'success',
            details: { documentType: validated.documentType, fileSizeBytes: validated.fileSizeBytes },
        });

        return this.runProcessing(record, input.buffer, validTenant);
    }

    private async runProcessing(
        record: DocumentMetadataRecord,
        buffer: Buffer,
        tenant: DocumentTenantContext
    ): Promise<IngestDocumentResponse> {
        await this.auditLogger.log({
            eventType: 'processing_started',
            organizationId: tenant.organizationId,
            actorUserId: tenant.userId,
            documentId: record.id,
            outcome: 'success',
        });

        try {
            const extracted = await this.extractor(buffer, record.documentType, {
                ocrProvider: this.ocrProvider,
                ocrOptions: this.ocrOptions,
            });
            record.processingStatus = 'completed';
            record.processingError = null;
            record.sectionCount = extracted.sectionCount;
            record.characterCount = extracted.characterCount;
            record.updatedAt = new Date().toISOString();
            await this.store.save(record);

            await this.auditLogger.log({
                eventType: 'processing_completed',
                organizationId: tenant.organizationId,
                actorUserId: tenant.userId,
                documentId: record.id,
                outcome: 'success',
                details: {
                    sectionCount: extracted.sectionCount,
                    characterCount: extracted.characterCount,
                    ocrApplied: extracted.ocrMetadata?.ocrApplied ?? false,
                    ocrPageCount: extracted.ocrMetadata?.ocrPageCount ?? 0,
                    unreadablePageCount: extracted.ocrMetadata?.unreadablePageCount ?? 0,
                },
            });

            return {
                document: { ...record },
                extracted,
                deduplicated: false,
            };
        } catch (err: any) {
            const code =
                err instanceof StructuredDocumentError ? err.code : 'PROCESSING_FAILED';
            record.processingStatus = 'failed';
            record.processingError = err?.message || 'Document processing failed.';
            record.updatedAt = new Date().toISOString();
            await this.store.save(record);

            await this.auditLogger.log({
                eventType: 'processing_failed',
                organizationId: tenant.organizationId,
                actorUserId: tenant.userId,
                documentId: record.id,
                outcome: 'failure',
                errorCode: code,
            });

            return {
                document: { ...record },
                extracted: null,
                deduplicated: false,
            };
        }
    }

    async listDocuments(tenant: DocumentTenantContext): Promise<DocumentMetadataRecord[]> {
        const validTenant = this.assertTenant(tenant);
        return this.store.listByOrganization(validTenant.organizationId);
    }

    async getDocument(
        documentId: string,
        tenant: DocumentTenantContext
    ): Promise<DocumentMetadataRecord> {
        return this.requireAuthorizedDocument(documentId, tenant, 'get_metadata');
    }

    async createSignedDownloadUrl(
        documentId: string,
        tenant: DocumentTenantContext,
        expiresInSeconds = 60
    ): Promise<string> {
        const doc = await this.requireAuthorizedDocument(documentId, tenant, 'download');
        const boundedExpiry = Math.min(Math.max(15, Math.floor(expiresInSeconds)), 300);
        const signedUrl = await this.storage.createSignedDownloadUrl(
            doc.storageBucket,
            doc.storagePath,
            boundedExpiry
        );

        await this.auditLogger.log({
            eventType: 'document_downloaded',
            organizationId: tenant.organizationId,
            actorUserId: tenant.userId,
            documentId,
            outcome: 'success',
        });
        return signedUrl;
    }

    async retryProcessing(
        documentId: string,
        tenant: DocumentTenantContext
    ): Promise<IngestDocumentResponse> {
        const doc = await this.requireAuthorizedDocument(documentId, tenant, 'retry_processing');
        if (doc.processingStatus === 'completed') {
            return {
                document: doc,
                extracted: null,
                deduplicated: true,
            };
        }

        const buffer = await this.storage.downloadPrivate(doc.storageBucket, doc.storagePath);
        doc.processingStatus = 'processing';
        doc.processingError = null;
        doc.updatedAt = new Date().toISOString();
        await this.store.save(doc);

        return this.runProcessing(doc, buffer, tenant);
    }

    async deleteDocument(
        documentId: string,
        tenant: DocumentTenantContext
    ): Promise<boolean> {
        const doc = await this.requireAuthorizedDocument(documentId, tenant, 'delete');
        await this.storage.deletePrivate(doc.storageBucket, doc.storagePath);
        const deleted = await this.store.delete(doc.id, tenant.organizationId);

        await this.auditLogger.log({
            eventType: 'document_deleted',
            organizationId: tenant.organizationId,
            actorUserId: tenant.userId,
            documentId,
            outcome: deleted ? 'success' : 'failure',
        });
        return deleted;
    }
}
