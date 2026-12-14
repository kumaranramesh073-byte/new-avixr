/* ═══════════════════════════════════════════════════════════════════════════
   Q-SIMUTRON — Stage 12: Deterministic Document Chunking Service
   Splits Stage 11 ExtractedDocumentResult into bounded, overlapping chunks
   while preserving page numbers, sheet names, and section boundaries.
   ═══════════════════════════════════════════════════════════════════════════ */

import crypto from 'node:crypto';
import {
    StructuredDocumentError,
    type DocumentMetadataRecord,
    type ExtractedDocumentResult,
    type ExtractedDocumentSection,
} from './types.js';

export const DEFAULT_CHUNK_SIZE = 1200;
export const DEFAULT_CHUNK_OVERLAP = 200;
export const DEFAULT_MAX_CHUNKS_PER_DOC = 500;
export const DEFAULT_MIN_CHUNK_CHARS = 20;

export interface ChunkingOptions {
    chunkSize?: number;
    chunkOverlap?: number;
    maxChunksPerDocument?: number;
    minChunkChars?: number;
}

export interface ChunkSourceMetadata {
    originalFilename: string;
    documentType: DocumentMetadataRecord['documentType'];
    sectionIndex: number;
    sectionLabel: string;
    pageNumber: number | null;
    sheetName: string | null;
    charStart: number;
    charEnd: number;
    isUntrustedCustomerData: true;
}

export interface DocumentChunk {
    chunkId: string;
    documentId: string;
    organizationId: string;
    documentVersion: string;
    chunkIndex: number;
    chunkText: string;
    chunkSha256: string;
    tokenEstimate: number;
    pageNumber: number | null;
    sectionReference: string;
    sourceMetadata: ChunkSourceMetadata;
}

export interface ChunkingResult {
    chunks: DocumentChunk[];
    truncated: boolean;
    totalCharacters: number;
}

/**
 * Generates a deterministic RFC 4122-shaped UUID from documentId, version, and chunkIndex
 * so re-chunking the same document version yields identical chunk IDs.
 */
export function deterministicChunkUuid(
    documentId: string,
    documentVersion: string,
    chunkIndex: number
): string {
    const hash = crypto
        .createHash('sha256')
        .update(`${documentId}:${documentVersion}:${chunkIndex}`)
        .digest();
    const bytes = Buffer.from(hash.subarray(0, 16));
    bytes[6] = (bytes[6] & 0x0f) | 0x50; // version 5 style
    bytes[8] = (bytes[8] & 0x3f) | 0x80; // RFC 4122 variant
    const hex = bytes.toString('hex');
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}

function parseSectionReferences(section: ExtractedDocumentSection): {
    pageNumber: number | null;
    sheetName: string | null;
    sectionReference: string;
} {
    const label = (section.label || `Section ${section.index}`).trim();
    const pageMatch = label.match(/\bPage\s+(\d+)\b/i);
    const pageNumber = pageMatch ? Number.parseInt(pageMatch[1], 10) : null;

    const sheetMatch = label.match(/^Sheet\s*:\s*(.+)$/i);
    const sheetName = sheetMatch ? sheetMatch[1].trim() : null;

    return {
        pageNumber: pageNumber && Number.isFinite(pageNumber) ? pageNumber : null,
        sheetName,
        sectionReference: label,
    };
}

function findSplitEnd(text: string, start: number, maxEnd: number): number {
    if (maxEnd >= text.length) return text.length;
    const minBreak = start + Math.floor((maxEnd - start) * 0.5);

    const separators = ['\n\n', '\n', '. ', '? ', '! ', '; ', ', ', ' '];
    for (const sep of separators) {
        const idx = text.lastIndexOf(sep, maxEnd);
        if (idx >= minBreak) {
            return idx + sep.length;
        }
    }
    return maxEnd;
}

function splitSectionText(
    text: string,
    chunkSize: number,
    chunkOverlap: number
): Array<{ text: string; charStart: number; charEnd: number }> {
    const normalized = text.replace(/\r\n/g, '\n').trim();
    if (!normalized) return [];

    if (normalized.length <= chunkSize) {
        return [{ text: normalized, charStart: 0, charEnd: normalized.length }];
    }

    const slices: Array<{ text: string; charStart: number; charEnd: number }> = [];
    let start = 0;

    while (start < normalized.length) {
        const rawEnd = Math.min(normalized.length, start + chunkSize);
        const end = findSplitEnd(normalized, start, rawEnd);
        const sliceText = normalized.slice(start, end).trim();

        if (sliceText.length > 0) {
            slices.push({
                text: sliceText,
                charStart: start,
                charEnd: end,
            });
        }

        if (end >= normalized.length) break;

        // Guarantee forward progress even if overlap >= slice length
        const nextStart = Math.max(start + 1, end - chunkOverlap);
        start = nextStart;
    }

    return slices;
}

export function chunkExtractedDocument(
    document: Pick<
        DocumentMetadataRecord,
        'id' | 'organizationId' | 'originalFilename' | 'documentType' | 'contentSha256'
    >,
    extracted: ExtractedDocumentResult,
    options: ChunkingOptions = {}
): ChunkingResult {
    const chunkSize = Math.floor(options.chunkSize ?? DEFAULT_CHUNK_SIZE);
    const chunkOverlap = Math.floor(options.chunkOverlap ?? DEFAULT_CHUNK_OVERLAP);
    const maxChunks = Math.floor(options.maxChunksPerDocument ?? DEFAULT_MAX_CHUNKS_PER_DOC);
    const minChunkChars = Math.floor(options.minChunkChars ?? DEFAULT_MIN_CHUNK_CHARS);

    if (!Number.isFinite(chunkSize) || chunkSize < 100 || chunkSize > 8000) {
        throw new StructuredDocumentError(
            'VALIDATION_FAILED',
            'chunkSize must be between 100 and 8000 characters.'
        );
    }
    if (!Number.isFinite(chunkOverlap) || chunkOverlap < 0 || chunkOverlap >= chunkSize) {
        throw new StructuredDocumentError(
            'VALIDATION_FAILED',
            'chunkOverlap must be >= 0 and strictly less than chunkSize.'
        );
    }
    if (!Number.isFinite(maxChunks) || maxChunks < 1 || maxChunks > 5000) {
        throw new StructuredDocumentError(
            'VALIDATION_FAILED',
            'maxChunksPerDocument must be between 1 and 5000.'
        );
    }

    const documentVersion = document.contentSha256;
    const sections: ExtractedDocumentSection[] =
        extracted.sections.length > 0
            ? extracted.sections
            : extracted.normalizedText.trim()
                ? [{ index: 1, label: 'Document', text: extracted.normalizedText }]
                : [];

    const chunks: DocumentChunk[] = [];
    const seenChunkHashes = new Set<string>();
    let truncated = false;
    let totalCharacters = 0;

    for (const section of sections) {
        if (chunks.length >= maxChunks) {
            truncated = true;
            break;
        }
        const rawText = (section.text || '').trim();
        if (!rawText) continue;

        const refs = parseSectionReferences(section);
        const slices = splitSectionText(rawText, chunkSize, chunkOverlap);

        for (const slice of slices) {
            if (chunks.length >= maxChunks) {
                truncated = true;
                break;
            }
            // Skip tiny trailing fragments if we already have chunks from this section,
            // unless it is the only slice for the section and non-empty.
            if (
                slices.length > 1 &&
                slice.text.length < minChunkChars &&
                chunks.length > 0
            ) {
                continue;
            }

            const chunkSha256 = crypto
                .createHash('sha256')
                .update(`${refs.sectionReference}\n${slice.text}`)
                .digest('hex');

            // Avoid exact duplicate chunks in the same document
            if (seenChunkHashes.has(chunkSha256)) {
                continue;
            }
            seenChunkHashes.add(chunkSha256);

            const chunkIndex = chunks.length;
            totalCharacters += slice.text.length;

            chunks.push({
                chunkId: deterministicChunkUuid(document.id, documentVersion, chunkIndex),
                documentId: document.id,
                organizationId: document.organizationId,
                documentVersion,
                chunkIndex,
                chunkText: slice.text,
                chunkSha256,
                tokenEstimate: Math.ceil(slice.text.length / 4),
                pageNumber: refs.pageNumber,
                sectionReference: refs.sectionReference,
                sourceMetadata: {
                    originalFilename: document.originalFilename,
                    documentType: document.documentType,
                    sectionIndex: section.index,
                    sectionLabel: refs.sectionReference,
                    pageNumber: refs.pageNumber,
                    sheetName: refs.sheetName,
                    charStart: slice.charStart,
                    charEnd: slice.charEnd,
                    isUntrustedCustomerData: true,
                },
            });
        }
    }

    return {
        chunks,
        truncated,
        totalCharacters,
    };
}
