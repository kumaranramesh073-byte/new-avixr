/* ═══════════════════════════════════════════════════════════════════════════
   Q-SIMUTRON — Stage 11: Document Text Extraction & Normalization
   Extracts genuine text from PDF, DOCX, TXT, CSV, and XLSX without inventing
   content, preserving page/sheet/section boundaries, and enforcing bounded
   memory/decompression limits.
   ═══════════════════════════════════════════════════════════════════════════ */

import zlib from 'node:zlib';
import { parse as parseCsvSync } from 'csv-parse/sync';
import ExcelJS from 'exceljs';
import {
    StructuredDocumentError,
    type ExtractedDocumentResult,
    type ExtractedDocumentSection,
    type SupportedDocumentType,
} from './types.js';
import {
    DEFAULT_OCR_LANGUAGES,
    MAX_OCR_PAGES,
    TesseractOcrProvider,
    renderPdfPagesForOcr,
    type OcrMetadataSummary,
    type OcrOptions,
    type OcrPageResult,
    type OcrProvider,
} from './ocr.js';
import { MAX_ZIP_UNCOMPRESSED_BYTES } from './validator.js';

const MIN_EMBEDDED_PDF_CHARS = 20;

const MAX_EXTRACTED_CHARS = 500_000;
const MAX_SECTION_CHARS = 8_000;
const MAX_TABULAR_ROWS = 5_000;
const MAX_SHEETS = 20;

function normalizeTextContent(raw: string): string {
    return raw
        .replace(/^\uFEFF/, '')
        .replace(/\r\n?/g, '\n')
        .replace(/[ \t]+/g, ' ')
        .replace(/\n{3,}/g, '\n\n')
        .trim();
}

function splitIntoSections(
    text: string,
    labelPrefix = 'Section'
): ExtractedDocumentSection[] {
    const clean = normalizeTextContent(text);
    if (!clean) return [];
    const sections: ExtractedDocumentSection[] = [];
    for (let i = 0; i < clean.length; i += MAX_SECTION_CHARS) {
        sections.push({
            index: sections.length + 1,
            label: `${labelPrefix} ${sections.length + 1}`,
            text: clean.slice(i, i + MAX_SECTION_CHARS),
        });
    }
    return sections;
}

function decodeXmlEntities(xml: string): string {
    return xml
        .replace(/&amp;/g, '&')
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .replace(/&quot;/g, '"')
        .replace(/&apos;/g, "'");
}

function extractZipEntryBuffer(zipBuf: Buffer, targetName: string): Buffer | null {
    let offset = 0;
    while (offset + 30 <= zipBuf.length) {
        const sig = zipBuf.readUInt32LE(offset);
        if (sig !== 0x04034b50) break;

        const compressionMethod = zipBuf.readUInt16LE(offset + 8);
        const compressedSize = zipBuf.readUInt32LE(offset + 18);
        const uncompressedSize = zipBuf.readUInt32LE(offset + 22);
        const fileNameLen = zipBuf.readUInt16LE(offset + 26);
        const extraLen = zipBuf.readUInt16LE(offset + 28);

        const nameStart = offset + 30;
        const nameEnd = nameStart + fileNameLen;
        if (nameEnd > zipBuf.length) break;

        const entryName = zipBuf.subarray(nameStart, nameEnd).toString('utf8');
        if (entryName.includes('..') || entryName.startsWith('/') || entryName.startsWith('\\') || entryName.includes('\0')) {
            throw new StructuredDocumentError(
                'CORRUPTED_OR_ENCRYPTED',
                'Unsafe archive entry path detected (path traversal blocked).'
            );
        }
        const dataStart = nameEnd + extraLen;
        const dataEnd = dataStart + compressedSize;
        if (dataEnd > zipBuf.length) break;

        if (entryName === targetName) {
            if (uncompressedSize > MAX_ZIP_UNCOMPRESSED_BYTES) {
                throw new StructuredDocumentError(
                    'ZIP_BOMB_DETECTED',
                    'Target XML entry exceeds safe uncompressed limit.'
                );
            }
            const compressedSlice = zipBuf.subarray(dataStart, dataEnd);
            if (compressionMethod === 0) {
                return compressedSlice;
            }
            if (compressionMethod === 8) {
                return zlib.inflateRawSync(compressedSlice, {
                    maxOutputLength: MAX_ZIP_UNCOMPRESSED_BYTES,
                });
            }
            throw new StructuredDocumentError(
                'CORRUPTED_OR_ENCRYPTED',
                `Unsupported ZIP compression method (${compressionMethod}).`
            );
        }

        offset = dataEnd;
    }
    return null;
}

function extractDocxSections(buf: Buffer): ExtractedDocumentSection[] {
    const docXmlBuf = extractZipEntryBuffer(buf, 'word/document.xml');
    if (!docXmlBuf) {
        throw new StructuredDocumentError(
            'CORRUPTED_OR_ENCRYPTED',
            'Unable to extract word/document.xml from DOCX.'
        );
    }
    const xml = docXmlBuf.toString('utf8');
    const paragraphs: string[] = [];
    const pMatches = xml.matchAll(/<w:p\b[^>]*>([\s\S]*?)<\/w:p>/g);
    for (const pm of pMatches) {
        const textRuns: string[] = [];
        const tMatches = pm[1].matchAll(/<w:t\b[^>]*>([\s\S]*?)<\/w:t>/g);
        for (const tm of tMatches) {
            textRuns.push(decodeXmlEntities(tm[1]));
        }
        const line = textRuns.join('').trim();
        if (line) paragraphs.push(line);
    }
    return splitIntoSections(paragraphs.join('\n'), 'Section');
}

function extractPdfTextFromOperatorBlock(content: string): string[] {
    const lines: string[] = [];
    const btMatches = content.matchAll(/BT([\s\S]*?)ET/g);
    for (const bt of btMatches) {
        const block = bt[1];
        const parts: string[] = [];
        // Extract (text) Tj and [(text)] TJ literals
        const literalMatches = block.matchAll(/\((?:\\.|[^\\)])*\)/g);
        for (const lm of literalMatches) {
            const inner = lm[0]
                .slice(1, -1)
                .replace(/\\n/g, '\n')
                .replace(/\\r/g, '')
                .replace(/\\t/g, ' ')
                .replace(/\\\(/g, '(')
                .replace(/\\\)/g, ')')
                .replace(/\\\\/g, '\\');
            if (inner) parts.push(inner);
        }
        const joined = parts.join(' ').trim();
        if (joined) lines.push(joined);
    }
    return lines;
}

function extractPdfSections(buf: Buffer): ExtractedDocumentSection[] {
    const rawLatin = buf.toString('latin1');
    const chunks: string[] = [];

    // 1. Direct uncompressed text blocks
    chunks.push(...extractPdfTextFromOperatorBlock(rawLatin));

    // 2. FlateDecode compressed streams (bounded decompression)
    const streamMatches = rawLatin.matchAll(/stream\r?\n([\s\S]*?)\r?\nendstream/g);
    for (const sm of streamMatches) {
        const streamStart = (sm.index ?? 0) + sm[0].indexOf(sm[1]);
        const streamBytes = buf.subarray(streamStart, streamStart + sm[1].length);
        try {
            const inflated = zlib.inflateSync(streamBytes, {
                maxOutputLength: MAX_ZIP_UNCOMPRESSED_BYTES,
            });
            const text = inflated.toString('latin1');
            chunks.push(...extractPdfTextFromOperatorBlock(text));
        } catch {
            // Non-Flate or non-text stream (e.g. font/image stream) — skip safely
        }
    }

    return splitIntoSections(chunks.join('\n'), 'Page');
}

function extractCsvSections(buf: Buffer): ExtractedDocumentSection[] {
    const text = buf.toString('utf8');
    const records = parseCsvSync(text, {
        columns: false,
        skip_empty_lines: true,
        relax_column_count: true,
        to_line: MAX_TABULAR_ROWS,
    }) as string[][];

    if (!records || records.length === 0) {
        return [];
    }
    const lines = records.map((row) => row.map((c) => String(c ?? '').trim()).join(' | '));
    return splitIntoSections(lines.join('\n'), 'CSV Section');
}

async function extractXlsxSections(buf: Buffer): Promise<ExtractedDocumentSection[]> {
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(buf as unknown as ArrayBuffer);

    const sections: ExtractedDocumentSection[] = [];
    const sheets = workbook.worksheets.slice(0, MAX_SHEETS);

    for (const sheet of sheets) {
        const lines: string[] = [];
        let rowCount = 0;
        sheet.eachRow({ includeEmpty: false }, (row) => {
            if (rowCount >= MAX_TABULAR_ROWS) return;
            rowCount++;
            const vals = Array.isArray(row.values)
                ? row.values.slice(1).map((v) => String(v ?? '').trim())
                : [];
            const line = vals.filter(Boolean).join(' | ');
            if (line) lines.push(line);
        });
        const text = normalizeTextContent(lines.join('\n'));
        if (text) {
            sections.push({
                index: sections.length + 1,
                label: `Sheet: ${sheet.name}`,
                text: text.slice(0, MAX_SECTION_CHARS),
            });
        }
    }
    return sections;
}

export interface ExtractDocumentOptions {
    ocrProvider?: OcrProvider;
    ocrOptions?: OcrOptions;
}

export async function extractDocumentText(
    buffer: Buffer,
    documentType: SupportedDocumentType,
    options: ExtractDocumentOptions = {}
): Promise<ExtractedDocumentResult> {
    const warnings: string[] = [];
    let sections: ExtractedDocumentSection[] = [];
    let ocrMetadata: OcrMetadataSummary | undefined;

    try {
        if (documentType === 'txt') {
            sections = splitIntoSections(buffer.toString('utf8'), 'Section');
        } else if (documentType === 'csv') {
            sections = extractCsvSections(buffer);
        } else if (documentType === 'xlsx') {
            sections = await extractXlsxSections(buffer);
        } else if (documentType === 'docx') {
            sections = extractDocxSections(buffer);
        } else if (documentType === 'pdf') {
            sections = extractPdfSections(buffer);
            const embeddedChars = sections.reduce((sum, s) => sum + s.text.length, 0);

            if (embeddedChars < MIN_EMBEDDED_PDF_CHARS) {
                const maxPages = options.ocrOptions?.maxPages ?? MAX_OCR_PAGES;
                const languages = [...(options.ocrOptions?.languages ?? DEFAULT_OCR_LANGUAGES)];
                const pageImages = await renderPdfPagesForOcr(buffer, maxPages);

                if (pageImages.length > 0) {
                    const provider = options.ocrProvider ?? new TesseractOcrProvider();
                    const pageResults: OcrPageResult[] = [];
                    const ocrSections: ExtractedDocumentSection[] = [];

                    for (const img of pageImages) {
                        const res = await provider.recognizePage(img, {
                            ...options.ocrOptions,
                            languages,
                        });
                        pageResults.push(res);
                        if (res.status === 'ocr_completed' && res.text.trim()) {
                            ocrSections.push({
                                index: img.pageNumber,
                                label: `Page ${img.pageNumber} (OCR)`,
                                text: normalizeTextContent(res.text).slice(0, MAX_SECTION_CHARS),
                            });
                        } else if (res.status === 'unreadable') {
                            warnings.push(
                                `Page ${img.pageNumber} unreadable via OCR${res.error ? `: ${res.error}` : '.'}`
                            );
                        }
                    }

                    const ocrPageCount = pageResults.filter((p) => p.status === 'ocr_completed').length;
                    const unreadablePageCount = pageResults.filter((p) => p.status === 'unreadable').length;
                    ocrMetadata = {
                        ocrApplied: true,
                        ocrProvider: provider.name,
                        ocrLanguages: languages,
                        ocrPageCount,
                        unreadablePageCount,
                        pages: pageResults,
                    };

                    if (ocrSections.length > 0) {
                        sections = ocrSections;
                    }
                }
            }
        }
    } catch (err) {
        if (err instanceof StructuredDocumentError) throw err;
        throw new StructuredDocumentError(
            'PROCESSING_FAILED',
            `Failed to parse ${documentType.toUpperCase()} document: ${
                err instanceof Error ? err.message : 'unknown parser error'
            }`
        );
    }

    if (sections.length === 0) {
        throw new StructuredDocumentError(
            'VALIDATION_FAILED',
            ocrMetadata?.ocrApplied
                ? 'Scanned PDF contains no readable text via OCR.'
                : 'Document contains no extractable text.'
        );
    }

    let normalizedText = sections
        .map((s) => `[${s.label}]\n${s.text}`)
        .join('\n\n');

    if (normalizedText.length > MAX_EXTRACTED_CHARS) {
        normalizedText = normalizedText.slice(0, MAX_EXTRACTED_CHARS);
        warnings.push(`Extracted text truncated to ${MAX_EXTRACTED_CHARS} characters.`);
    }

    return {
        documentType,
        sections,
        normalizedText,
        sectionCount: sections.length,
        characterCount: normalizedText.length,
        warnings,
        ...(ocrMetadata ? { ocrMetadata } : {}),
        isUntrustedCustomerData: true,
    };
}
