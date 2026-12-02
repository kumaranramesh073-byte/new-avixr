/* ═══════════════════════════════════════════════════════════════════════════
   Q-SIMUTRON — Stage 12: Document Embedding Workflow Service
   Integrates deterministic chunking, modular embedding generation, and
   pgvector persistence with Stage 11's document lifecycle.
   - Prevents duplicate concurrent processing via per-document in-flight lock
   - Idempotent for identical documentVersion + embeddingModel
   - Tracks pending / processing / completed / failed states accurately
   - Never logs document contents or API credentials
   ═══════════════════════════════════════════════════════════════════════════ */

import { DocumentAuditLogger } from './auditLogger.js';
import { chunkExtractedDocument, type ChunkingOptions } from './chunker.js';
import {
    OpenAICompatibleEmbeddingProvider,
    type EmbeddingHealthStatus,
    type EmbeddingProvider,
} from './embeddingProvider.js';
import { extractDocumentText } from './extractor.js';
import type { OcrOptions, OcrProvider } from './ocr.js';
import type { TextExtractorFn } from './service.js';
import {
    InMemoryDocumentMetadataStore,
    InMemoryPrivateStorageAdapter,
} from './supabaseDocumentStore.js';
import {
    StructuredDocumentError,
    type DocumentEmbeddingStatus,
    type DocumentMetadataRecord,
    type DocumentMetadataStore,
    type DocumentStorageAdapter,
    type DocumentTenantContext,
    type ExtractedDocumentResult,
} from './types.js';
import {
    InMemoryDocumentVectorStore,
    type DocumentVectorStore,
    type EmbeddedDocumentChunk,
    type StoredDocumentChunk,
} from './vectorStore.js';

export interface EmbedDocumentOptions {
    force?: boolean;
    extracted?: ExtractedDocumentResult;
    chunkingOptions?: ChunkingOptions;
}

export interface EmbedDocumentResult {
    document: DocumentMetadataRecord;
    chunkCount: number;
    embeddingModel: string;
    embeddingDimensions: number;
    deduplicated: boolean;
    truncated: boolean;
}

export interface DocumentEmbeddingStatusSummary {
    documentId: string;
    organizationId: string;
    processingStatus: DocumentMetadataRecord['processingStatus'];
    embeddingStatus: DocumentEmbeddingStatus;
    embeddingError: string | null;
    embeddingModel: string | null;
    embeddingDimensions: number | null;
    chunkCount: number;
    documentVersion: string | null;
    embeddedAt: string | null;
}

export class DocumentEmbeddingService {
    private readonly store: DocumentMetadataStore;
    private readonly storage: DocumentStorageAdapter;
    private readonly vectorStore: DocumentVectorStore;
    private readonly embeddingProvider: EmbeddingProvider;
    private readonly auditLogger: DocumentAuditLogger;
    private readonly extractor: TextExtractorFn;
    private readonly ocrProvider?: OcrProvider;
    private readonly ocrOptions?: OcrOptions;
    private readonly defaultChunkingOptions?: ChunkingOptions;
    private readonly inFlightJobs = new Map<string, Promise<EmbedDocumentResult>>();

    constructor(options: {
        store?: DocumentMetadataStore;
        storage?: DocumentStorageAdapter;
        vectorStore?: DocumentVectorStore;
        embeddingProvider?: EmbeddingProvider;
        auditLogger?: DocumentAuditLogger;
        extractor?: TextExtractorFn;
        ocrProvider?: OcrProvider;
        ocrOptions?: OcrOptions;
        chunkingOptions?: ChunkingOptions;
    } = {}) {
        this.store = options.store ?? new InMemoryDocumentMetadataStore();
        this.storage = options.storage ?? new InMemoryPrivateStorageAdapter();
        this.vectorStore = options.vectorStore ?? new InMemoryDocumentVectorStore();
        this.embeddingProvider =
            options.embeddingProvider ?? new OpenAICompatibleEmbeddingProvider();
        this.auditLogger = options.auditLogger ?? new DocumentAuditLogger();
        this.extractor = options.extractor ?? extractDocumentText;
        this.ocrProvider = options.ocrProvider;
        this.ocrOptions = options.ocrOptions;
        this.defaultChunkingOptions = options.chunkingOptions;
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

    async checkHealth(): Promise<EmbeddingHealthStatus> {
        return this.embeddingProvider.healthCheck();
    }

    async getEmbeddingStatus(
        documentId: string,
        tenant: DocumentTenantContext
    ): Promise<DocumentEmbeddingStatusSummary> {
        const doc = await this.requireAuthorizedDocument(
            documentId,
            tenant,
            'get_embedding_status'
        );
        return {
            documentId: doc.id,
            organizationId: doc.organizationId,
            processingStatus: doc.processingStatus,
            embeddingStatus: doc.embeddingStatus ?? 'pending',
            embeddingError: doc.embeddingError ?? null,
            embeddingModel: doc.embeddingModel ?? null,
            embeddingDimensions: doc.embeddingDimensions ?? null,
            chunkCount: doc.chunkCount ?? 0,
            documentVersion: doc.documentVersion ?? doc.contentSha256,
            embeddedAt: doc.embeddedAt ?? null,
        };
    }

    async getDocumentChunks(
        documentId: string,
        tenant: DocumentTenantContext
    ): Promise<StoredDocumentChunk[]> {
        const doc = await this.requireAuthorizedDocument(
            documentId,
            tenant,
            'get_document_chunks'
        );
        return this.vectorStore.getChunksByDocument(doc.id, doc.organizationId);
    }

    async embedDocument(
        documentId: string,
        tenant: DocumentTenantContext,
        options: EmbedDocumentOptions = {}
    ): Promise<EmbedDocumentResult> {
        const validTenant = this.assertTenant(tenant);
        const doc = await this.requireAuthorizedDocument(
            documentId,
            validTenant,
            'embed_document'
        );

        if (doc.processingStatus !== 'completed') {
            throw new StructuredDocumentError(
                'VALIDATION_FAILED',
                `Document must complete text extraction before embedding (current status: ${doc.processingStatus}).`,
                { documentId }
            );
        }

        const lockKey = `${validTenant.organizationId}:${documentId}`;
        const existingJob = this.inFlightJobs.get(lockKey);
        if (existingJob) {
            return existingJob;
        }

        const jobPromise = this.runEmbeddingWorkflow(doc, validTenant, options).finally(() => {
            this.inFlightJobs.delete(lockKey);
        });
        this.inFlightJobs.set(lockKey, jobPromise);
        return jobPromise;
    }

    private async runEmbeddingWorkflow(
        doc: DocumentMetadataRecord,
        tenant: DocumentTenantContext,
        options: EmbedDocumentOptions
    ): Promise<EmbedDocumentResult> {
        const documentVersion = doc.contentSha256;

        if (
            !options.force &&
            doc.embeddingStatus === 'completed' &&
            doc.documentVersion === documentVersion &&
            doc.embeddingModel === this.embeddingProvider.model
        ) {
            const alreadyPersisted = await this.vectorStore.hasCompletedVersion(
                doc.id,
                doc.organizationId,
                documentVersion,
                this.embeddingProvider.model
            );
            if (alreadyPersisted) {
                return {
                    document: { ...doc },
                    chunkCount: doc.chunkCount ?? 0,
                    embeddingModel: this.embeddingProvider.model,
                    embeddingDimensions:
                        doc.embeddingDimensions ?? this.embeddingProvider.dimensions,
                    deduplicated: true,
                    truncated: false,
                };
            }
        }

        doc.embeddingStatus = 'processing';
        doc.embeddingError = null;
        doc.documentVersion = documentVersion;
        doc.updatedAt = new Date().toISOString();
        await this.store.save(doc);

        await this.auditLogger.log({
            eventType: 'embedding_started',
            organizationId: tenant.organizationId,
            actorUserId: tenant.userId,
            documentId: doc.id,
            outcome: 'success',
            details: {
                embeddingModel: this.embeddingProvider.model,
                documentVersion,
            },
        });

        try {
            let extracted = options.extracted;
            if (!extracted) {
                const buffer = await this.storage.downloadPrivate(
                    doc.storageBucket,
                    doc.storagePath
                );
                extracted = await this.extractor(buffer, doc.documentType, {
                    ocrProvider: this.ocrProvider,
                    ocrOptions: this.ocrOptions,
                });
            }

            const chunkResult = chunkExtractedDocument(
                doc,
                extracted,
                options.chunkingOptions ?? this.defaultChunkingOptions
            );

            if (chunkResult.chunks.length === 0) {
                throw new StructuredDocumentError(
                    'VALIDATION_FAILED',
                    'Document contains no readable text chunks to embed.',
                    { documentId: doc.id }
                );
            }

            const batchResult = await this.embeddingProvider.embedTexts(
                chunkResult.chunks.map((c) => c.chunkText)
            );

            if (batchResult.vectors.length !== chunkResult.chunks.length) {
                throw new StructuredDocumentError(
                    'EMBEDDING_FAILED',
                    `Embedding count mismatch: expected ${chunkResult.chunks.length}, received ${batchResult.vectors.length}.`,
                    { documentId: doc.id }
                );
            }

            const embeddedChunks: EmbeddedDocumentChunk[] = chunkResult.chunks.map(
                (chunk, idx) => ({
                    ...chunk,
                    embedding: batchResult.vectors[idx],
                    embeddingModel: batchResult.model,
                    embeddingDimensions: batchResult.dimensions,
                })
            );

            await this.vectorStore.replaceDocumentChunks(
                doc.id,
                doc.organizationId,
                documentVersion,
                embeddedChunks
            );

            const completedAt = new Date().toISOString();
            doc.embeddingStatus = 'completed';
            doc.embeddingError = null;
            doc.embeddingModel = batchResult.model;
            doc.embeddingDimensions = batchResult.dimensions;
            doc.chunkCount = embeddedChunks.length;
            doc.documentVersion = documentVersion;
            doc.embeddedAt = completedAt;
            doc.updatedAt = completedAt;
            await this.store.save(doc);

            await this.auditLogger.log({
                eventType: 'embedding_completed',
                organizationId: tenant.organizationId,
                actorUserId: tenant.userId,
                documentId: doc.id,
                outcome: 'success',
                details: {
                    chunkCount: embeddedChunks.length,
                    embeddingModel: batchResult.model,
                    embeddingDimensions: batchResult.dimensions,
                    truncated: chunkResult.truncated,
                },
            });

            return {
                document: { ...doc },
                chunkCount: embeddedChunks.length,
                embeddingModel: batchResult.model,
                embeddingDimensions: batchResult.dimensions,
                deduplicated: false,
                truncated: chunkResult.truncated,
            };
        } catch (err: any) {
            const code =
                err instanceof StructuredDocumentError ? err.code : 'EMBEDDING_FAILED';
            doc.embeddingStatus = 'failed';
            doc.embeddingError = err?.message || 'Document embedding failed.';
            doc.updatedAt = new Date().toISOString();
            await this.store.save(doc);

            await this.auditLogger.log({
                eventType: 'embedding_failed',
                organizationId: tenant.organizationId,
                actorUserId: tenant.userId,
                documentId: doc.id,
                outcome: 'failure',
                errorCode: code,
                details: {
                    embeddingModel: this.embeddingProvider.model,
                },
            });

            if (err instanceof StructuredDocumentError) {
                throw err;
            }
            throw new StructuredDocumentError('EMBEDDING_FAILED', doc.embeddingError || 'Document embedding failed.', {
                documentId: doc.id,
            });
        }
    }

    async deleteDocumentEmbeddings(
        documentId: string,
        tenant: DocumentTenantContext
    ): Promise<number> {
        const doc = await this.requireAuthorizedDocument(
            documentId,
            tenant,
            'delete_document_embeddings'
        );
        return this.vectorStore.deleteByDocument(doc.id, doc.organizationId);
    }
}
