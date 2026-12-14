/* ═══════════════════════════════════════════════════════════════════════════
   Q-SIMUTRON — Stage 12: pgvector Document Chunk & Embedding Store
   Provides both InMemoryDocumentVectorStore (real cosine math for offline tests)
   and SupabasePgvectorStore (parameterized RPC + tenant-scoped queries).
   ═══════════════════════════════════════════════════════════════════════════ */

import type { SupabaseClient } from '@supabase/supabase-js';
import type { ChunkSourceMetadata, DocumentChunk } from './chunker.js';
import { validateEmbeddingVector } from './embeddingProvider.js';
import { StructuredDocumentError } from './types.js';

export interface EmbeddedDocumentChunk extends DocumentChunk {
    embedding: number[];
    embeddingModel: string;
    embeddingDimensions: number;
}

export interface StoredDocumentChunk {
    chunkId: string;
    documentId: string;
    organizationId: string;
    documentVersion: string;
    chunkIndex: number;
    chunkText: string;
    chunkSha256: string;
    tokenEstimate: number;
    embeddingModel: string;
    embeddingDimensions: number;
    pageNumber: number | null;
    sectionReference: string;
    sourceMetadata: ChunkSourceMetadata;
    createdAt: string;
}

export interface VectorSearchQuery {
    organizationId: string;
    queryEmbedding: number[];
    topK: number;
    similarityThreshold: number;
    documentIds?: string[];
}

export interface VectorSearchMatch {
    chunkId: string;
    documentId: string;
    organizationId: string;
    chunkIndex: number;
    chunkText: string;
    embeddingModel: string;
    embeddingDimensions: number;
    documentVersion: string;
    pageNumber: number | null;
    sectionReference: string;
    sourceMetadata: ChunkSourceMetadata;
    similarity: number;
}

export interface DocumentVectorStore {
    hasCompletedVersion(
        documentId: string,
        organizationId: string,
        documentVersion: string,
        embeddingModel: string
    ): Promise<boolean>;
    replaceDocumentChunks(
        documentId: string,
        organizationId: string,
        documentVersion: string,
        chunks: EmbeddedDocumentChunk[]
    ): Promise<void>;
    getChunksByDocument(
        documentId: string,
        organizationId: string
    ): Promise<StoredDocumentChunk[]>;
    deleteByDocument(documentId: string, organizationId: string): Promise<number>;
    searchSimilar(query: VectorSearchQuery): Promise<VectorSearchMatch[]>;
}

async function getDefaultSupabaseAdmin(): Promise<SupabaseClient> {
    const mod = await import('../../middleware/auth.js');
    return mod.supabaseAdmin;
}

export function cosineSimilarity(a: number[], b: number[]): number {
    if (a.length !== b.length || a.length === 0) return 0;
    let dot = 0;
    let normA = 0;
    let normB = 0;
    for (let i = 0; i < a.length; i += 1) {
        dot += a[i] * b[i];
        normA += a[i] * a[i];
        normB += b[i] * b[i];
    }
    const denom = Math.sqrt(normA) * Math.sqrt(normB);
    if (denom <= 0 || !Number.isFinite(denom)) return 0;
    return dot / denom;
}

function formatPgVector(vector: number[]): string {
    const validated = validateEmbeddingVector(vector, vector.length, 'query');
    return `[${validated.join(',')}]`;
}

export class InMemoryDocumentVectorStore implements DocumentVectorStore {
    private readonly chunks = new Map<string, EmbeddedDocumentChunk & { createdAt: string }>();

    async hasCompletedVersion(
        documentId: string,
        organizationId: string,
        documentVersion: string,
        embeddingModel: string
    ): Promise<boolean> {
        for (const item of this.chunks.values()) {
            if (
                item.documentId === documentId &&
                item.organizationId === organizationId &&
                item.documentVersion === documentVersion &&
                item.embeddingModel === embeddingModel
            ) {
                return true;
            }
        }
        return false;
    }

    async replaceDocumentChunks(
        documentId: string,
        organizationId: string,
        _documentVersion: string,
        chunks: EmbeddedDocumentChunk[]
    ): Promise<void> {
        for (const [key, item] of this.chunks.entries()) {
            if (item.documentId === documentId && item.organizationId === organizationId) {
                this.chunks.delete(key);
            }
        }
        const now = new Date().toISOString();
        for (const chunk of chunks) {
            if (chunk.documentId !== documentId || chunk.organizationId !== organizationId) {
                throw new StructuredDocumentError(
                    'CROSS_TENANT_DENIED',
                    'Chunk tenant or document mismatch during persistence.'
                );
            }
            this.chunks.set(chunk.chunkId, {
                ...chunk,
                embedding: [...chunk.embedding],
                createdAt: now,
            });
        }
    }

    async getChunksByDocument(
        documentId: string,
        organizationId: string
    ): Promise<StoredDocumentChunk[]> {
        return Array.from(this.chunks.values())
            .filter((c) => c.documentId === documentId && c.organizationId === organizationId)
            .sort((a, b) => a.chunkIndex - b.chunkIndex)
            .map(({ embedding: _emb, ...rest }) => rest);
    }

    async deleteByDocument(documentId: string, organizationId: string): Promise<number> {
        let removed = 0;
        for (const [key, item] of this.chunks.entries()) {
            if (item.documentId === documentId && item.organizationId === organizationId) {
                this.chunks.delete(key);
                removed += 1;
            }
        }
        return removed;
    }

    async searchSimilar(query: VectorSearchQuery): Promise<VectorSearchMatch[]> {
        const docFilter =
            query.documentIds && query.documentIds.length > 0
                ? new Set(query.documentIds)
                : null;

        const matches: VectorSearchMatch[] = [];
        for (const item of this.chunks.values()) {
            // Strict tenant isolation
            if (item.organizationId !== query.organizationId) continue;
            if (docFilter && !docFilter.has(item.documentId)) continue;
            if (item.embedding.length !== query.queryEmbedding.length) continue;

            const similarity = cosineSimilarity(query.queryEmbedding, item.embedding);
            if (similarity >= query.similarityThreshold) {
                matches.push({
                    chunkId: item.chunkId,
                    documentId: item.documentId,
                    organizationId: item.organizationId,
                    chunkIndex: item.chunkIndex,
                    chunkText: item.chunkText,
                    embeddingModel: item.embeddingModel,
                    embeddingDimensions: item.embeddingDimensions,
                    documentVersion: item.documentVersion,
                    pageNumber: item.pageNumber,
                    sectionReference: item.sectionReference,
                    sourceMetadata: item.sourceMetadata,
                    similarity,
                });
            }
        }

        matches.sort((a, b) => b.similarity - a.similarity);
        return matches.slice(0, query.topK);
    }
}

export class SupabasePgvectorStore implements DocumentVectorStore {
    private readonly db?: SupabaseClient;

    constructor(db?: SupabaseClient) {
        this.db = db;
    }

    private async client(): Promise<SupabaseClient> {
        return this.db ?? getDefaultSupabaseAdmin();
    }

    async hasCompletedVersion(
        documentId: string,
        organizationId: string,
        documentVersion: string,
        embeddingModel: string
    ): Promise<boolean> {
        const db = await this.client();
        const { count, error } = await db
            .from('document_chunks')
            .select('id', { count: 'exact', head: true })
            .eq('document_id', documentId)
            .eq('organization_id', organizationId)
            .eq('document_version', documentVersion)
            .eq('embedding_model', embeddingModel);

        if (error) {
            throw new StructuredDocumentError(
                'STORAGE_FAILED',
                `Failed to check existing document chunks: ${error.message}`
            );
        }
        return (count ?? 0) > 0;
    }

    async replaceDocumentChunks(
        documentId: string,
        organizationId: string,
        _documentVersion: string,
        chunks: EmbeddedDocumentChunk[]
    ): Promise<void> {
        const db = await this.client();
        const { error: delError } = await db
            .from('document_chunks')
            .delete()
            .eq('document_id', documentId)
            .eq('organization_id', organizationId);

        if (delError) {
            throw new StructuredDocumentError(
                'STORAGE_FAILED',
                `Failed to clear prior document chunks: ${delError.message}`
            );
        }

        if (chunks.length === 0) return;

        const now = new Date().toISOString();
        const rows = chunks.map((chunk) => ({
            id: chunk.chunkId,
            document_id: chunk.documentId,
            organization_id: chunk.organizationId,
            chunk_index: chunk.chunkIndex,
            chunk_text: chunk.chunkText,
            chunk_sha256: chunk.chunkSha256,
            token_estimate: chunk.tokenEstimate,
            embedding: formatPgVector(chunk.embedding),
            embedding_model: chunk.embeddingModel,
            embedding_dimensions: chunk.embeddingDimensions,
            document_version: chunk.documentVersion,
            page_number: chunk.pageNumber,
            section_reference: chunk.sectionReference,
            source_metadata: chunk.sourceMetadata,
            created_at: now,
            updated_at: now,
        }));

        const { error: upsertError } = await db
            .from('document_chunks')
            .upsert(rows, { onConflict: 'document_id,document_version,chunk_index' });

        if (upsertError) {
            throw new StructuredDocumentError(
                'STORAGE_FAILED',
                `Failed to persist document chunks: ${upsertError.message}`
            );
        }
    }

    async getChunksByDocument(
        documentId: string,
        organizationId: string
    ): Promise<StoredDocumentChunk[]> {
        const db = await this.client();
        const { data, error } = await db
            .from('document_chunks')
            .select(
                'id, document_id, organization_id, document_version, chunk_index, chunk_text, chunk_sha256, token_estimate, embedding_model, embedding_dimensions, page_number, section_reference, source_metadata, created_at'
            )
            .eq('document_id', documentId)
            .eq('organization_id', organizationId)
            .order('chunk_index', { ascending: true });

        if (error) {
            throw new StructuredDocumentError(
                'STORAGE_FAILED',
                `Failed to load document chunks: ${error.message}`
            );
        }

        return (data ?? []).map((row: Record<string, unknown>) => ({
            chunkId: String(row.id),
            documentId: String(row.document_id),
            organizationId: String(row.organization_id),
            documentVersion: String(row.document_version),
            chunkIndex: Number(row.chunk_index),
            chunkText: String(row.chunk_text),
            chunkSha256: String(row.chunk_sha256),
            tokenEstimate: Number(row.token_estimate ?? 0),
            embeddingModel: String(row.embedding_model),
            embeddingDimensions: Number(row.embedding_dimensions),
            pageNumber: typeof row.page_number === 'number' ? row.page_number : null,
            sectionReference: String(row.section_reference ?? ''),
            sourceMetadata: (row.source_metadata ?? {}) as ChunkSourceMetadata,
            createdAt: String(row.created_at),
        }));
    }

    async deleteByDocument(documentId: string, organizationId: string): Promise<number> {
        const db = await this.client();
        const { data, error } = await db
            .from('document_chunks')
            .delete()
            .eq('document_id', documentId)
            .eq('organization_id', organizationId)
            .select('id');

        if (error) {
            throw new StructuredDocumentError(
                'STORAGE_FAILED',
                `Failed to delete document chunks: ${error.message}`
            );
        }
        return Array.isArray(data) ? data.length : 0;
    }

    async searchSimilar(query: VectorSearchQuery): Promise<VectorSearchMatch[]> {
        const db = await this.client();
        const { data, error } = await db.rpc('match_document_chunks', {
            p_organization_id: query.organizationId,
            p_query_embedding: formatPgVector(query.queryEmbedding),
            p_match_count: query.topK,
            p_similarity_threshold: query.similarityThreshold,
            p_document_ids:
                query.documentIds && query.documentIds.length > 0 ? query.documentIds : null,
        });

        if (error) {
            throw new StructuredDocumentError(
                'STORAGE_FAILED',
                `Vector similarity search failed: ${error.message}`
            );
        }

        return ((data as Array<Record<string, unknown>>) ?? []).map((row) => ({
            chunkId: String(row.chunk_id),
            documentId: String(row.document_id),
            organizationId: String(row.organization_id),
            chunkIndex: Number(row.chunk_index),
            chunkText: String(row.chunk_text),
            embeddingModel: String(row.embedding_model),
            embeddingDimensions: Number(row.embedding_dimensions),
            documentVersion: String(row.document_version),
            pageNumber: typeof row.page_number === 'number' ? row.page_number : null,
            sectionReference: String(row.section_reference ?? ''),
            sourceMetadata: (row.source_metadata ?? {}) as ChunkSourceMetadata,
            similarity: Number(row.similarity),
        }));
    }
}
