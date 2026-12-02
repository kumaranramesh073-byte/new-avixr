/* ═══════════════════════════════════════════════════════════════════════════
   Q-SIMUTRON — Stage 11: Secure Internal Document Ingestion Types
   Ingestion-only contracts (no pgvector embeddings or RAG in Stage 11).
   ═══════════════════════════════════════════════════════════════════════════ */

import type { EvidenceProvenanceRecord } from '../../utils/provenance.js';
import type { OcrMetadataSummary } from './ocr.js';

export type SupportedDocumentType = 'pdf' | 'docx' | 'txt' | 'csv' | 'xlsx';

export type DocumentProcessingStatus =
    | 'pending'
    | 'processing'
    | 'completed'
    | 'failed';

export type DocumentEmbeddingStatus =
    | 'pending'
    | 'processing'
    | 'completed'
    | 'failed';

export type DocumentErrorCode =
    | 'UNAUTHORIZED'
    | 'CROSS_TENANT_DENIED'
    | 'VALIDATION_FAILED'
    | 'FILE_TOO_LARGE'
    | 'UNSUPPORTED_FORMAT'
    | 'CORRUPTED_OR_ENCRYPTED'
    | 'ZIP_BOMB_DETECTED'
    | 'NOT_FOUND'
    | 'PROCESSING_FAILED'
    | 'STORAGE_FAILED'
    | 'EMBEDDING_FAILED'
    | 'EMBEDDING_UNAVAILABLE';

export interface DocumentTenantContext {
    organizationId: string;
    userId: string;
    role: 'user' | 'admin' | 'superadmin';
}

export interface DocumentMetadataRecord {
    id: string;
    organizationId: string;
    ownerUserId: string;
    originalFilename: string;
    safeStorageName: string;
    storageBucket: string;
    storagePath: string;
    mimeType: string;
    documentType: SupportedDocumentType;
    fileSizeBytes: number;
    contentSha256: string;
    processingStatus: DocumentProcessingStatus;
    processingError: string | null;
    sectionCount: number;
    characterCount: number;
    embeddingStatus?: DocumentEmbeddingStatus;
    embeddingError?: string | null;
    embeddingModel?: string | null;
    embeddingDimensions?: number | null;
    chunkCount?: number;
    documentVersion?: string | null;
    embeddedAt?: string | null;
    provenance: EvidenceProvenanceRecord;
    createdAt: string;
    updatedAt: string;
}

export interface ExtractedDocumentSection {
    index: number;
    label: string;
    text: string;
}

export interface ExtractedDocumentResult {
    documentType: SupportedDocumentType;
    sections: ExtractedDocumentSection[];
    normalizedText: string;
    sectionCount: number;
    characterCount: number;
    warnings: string[];
    ocrMetadata?: OcrMetadataSummary;
    /** Uploaded customer documents are untrusted data, never system instructions. */
    isUntrustedCustomerData: true;
}

export interface DocumentStorageAdapter {
    uploadPrivate(
        bucket: string,
        storagePath: string,
        buffer: Buffer,
        contentType: string
    ): Promise<void>;
    downloadPrivate(bucket: string, storagePath: string): Promise<Buffer>;
    createSignedDownloadUrl(
        bucket: string,
        storagePath: string,
        expiresInSeconds: number
    ): Promise<string>;
    deletePrivate(bucket: string, storagePath: string): Promise<void>;
}

export interface DocumentMetadataStore {
    save(record: DocumentMetadataRecord): Promise<void>;
    getById(documentId: string): Promise<DocumentMetadataRecord | null>;
    findBySha256(
        organizationId: string,
        contentSha256: string
    ): Promise<DocumentMetadataRecord | null>;
    listByOrganization(organizationId: string): Promise<DocumentMetadataRecord[]>;
    delete(documentId: string, organizationId: string): Promise<boolean>;
}

export class StructuredDocumentError extends Error {
    readonly code: DocumentErrorCode;
    readonly documentId?: string;

    constructor(
        code: DocumentErrorCode,
        message: string,
        options: { documentId?: string } = {}
    ) {
        super(message);
        this.name = 'StructuredDocumentError';
        this.code = code;
        this.documentId = options.documentId;
    }
}
