/* ═══════════════════════════════════════════════════════════════════════════
   Q-SIMUTRON — Stage 11: Document Upload Validator & Security Guards
   - Validates extension, MIME type, size, and actual binary magic bytes.
   - Prevents path traversal, MIME spoofing, executable uploads, encrypted
     PDFs/Office documents, and ZIP bombs.
   ═══════════════════════════════════════════════════════════════════════════ */

import crypto from 'node:crypto';
import path from 'node:path';
import { StructuredDocumentError, type SupportedDocumentType } from './types.js';

export const DEFAULT_MAX_DOCUMENT_BYTES = 10 * 1024 * 1024; // 10 MB
export const MAX_ZIP_ENTRIES = 200;
export const MAX_ZIP_UNCOMPRESSED_BYTES = 20 * 1024 * 1024; // 20 MB
export const MAX_ZIP_COMPRESSION_RATIO = 100;

const EXT_TO_DOC_TYPE: Record<string, SupportedDocumentType> = {
    '.pdf': 'pdf',
    '.docx': 'docx',
    '.txt': 'txt',
    '.csv': 'csv',
    '.xlsx': 'xlsx',
};

const ALLOWED_MIMES_BY_TYPE: Record<SupportedDocumentType, ReadonlySet<string>> = {
    pdf: new Set(['application/pdf']),
    docx: new Set([
        'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        'application/zip',
    ]),
    txt: new Set(['text/plain']),
    csv: new Set(['text/csv', 'application/csv', 'text/plain', 'application/vnd.ms-excel']),
    xlsx: new Set([
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        'application/zip',
    ]),
};

export function sanitizeStorageFilename(rawName: string): {
    safeBaseName: string;
    storageName: string;
    ext: string;
} {
    const normalized = String(rawName || 'document')
        .replace(/\\/g, '/')
        .split('/')
        .pop() ?? 'document';
    const base = path
        .basename(normalized)
        .replace(/[\x00-\x1f\x7f]/g, '')
        .replace(/[^a-zA-Z0-9._-]/g, '_')
        .replace(/^\.+/, '');
    const safeBaseName = base || `document_${Date.now()}.txt`;
    const ext = path.extname(safeBaseName).toLowerCase();
    const storageName = `${crypto.randomUUID()}_${safeBaseName}`;
    return { safeBaseName, storageName, ext };
}

function hasExecutableMagic(buf: Buffer): boolean {
    if (buf.length >= 2 && buf[0] === 0x4d && buf[1] === 0x5a) return true; // MZ PE
    if (buf.length >= 4 && buf[0] === 0x7f && buf[1] === 0x45 && buf[2] === 0x4c && buf[3] === 0x46) return true; // ELF
    if (buf.length >= 4 && buf.readUInt32BE(0) === 0xfeedface) return true; // Mach-O
    return false;
}

function hasPdfMagic(buf: Buffer): boolean {
    return buf.length >= 5 && buf.subarray(0, 5).toString('ascii') === '%PDF-';
}

function hasZipMagic(buf: Buffer): boolean {
    return buf.length >= 4 && buf[0] === 0x50 && buf[1] === 0x4b && buf[2] === 0x03 && buf[3] === 0x04;
}

function hasOleEncryptedMagic(buf: Buffer): boolean {
    // Compound File Binary Format (used by encrypted Office files)
    return (
        buf.length >= 8 &&
        buf[0] === 0xd0 &&
        buf[1] === 0xcf &&
        buf[2] === 0x11 &&
        buf[3] === 0xe0 &&
        buf[4] === 0xa1 &&
        buf[5] === 0xb1 &&
        buf[6] === 0x1a &&
        buf[7] === 0xe1
    );
}

/**
 * Inspects ZIP local file headers to enforce entry count, uncompressed size,
 * and compression ratio limits without decompressing untrusted payloads.
 */
export function inspectZipArchiveSafety(buf: Buffer): { entryNames: string[] } {
    if (!hasZipMagic(buf)) {
        throw new StructuredDocumentError(
            'CORRUPTED_OR_ENCRYPTED',
            'File does not have a valid ZIP/OOXML signature.'
        );
    }

    const entryNames: string[] = [];
    let offset = 0;
    let totalUncompressed = 0;

    while (offset + 30 <= buf.length) {
        const sig = buf.readUInt32LE(offset);
        if (sig !== 0x04034b50) {
            break; // Reached central directory or end of local headers
        }

        const flags = buf.readUInt16LE(offset + 6);
        const compressedSize = buf.readUInt32LE(offset + 18);
        const uncompressedSize = buf.readUInt32LE(offset + 22);
        const fileNameLen = buf.readUInt16LE(offset + 26);
        const extraLen = buf.readUInt16LE(offset + 28);

        if ((flags & 0x0001) !== 0) {
            throw new StructuredDocumentError(
                'CORRUPTED_OR_ENCRYPTED',
                'Encrypted ZIP/OOXML archives are not supported.'
            );
        }

        const nameStart = offset + 30;
        const nameEnd = nameStart + fileNameLen;
        if (nameEnd > buf.length) {
            throw new StructuredDocumentError(
                'CORRUPTED_OR_ENCRYPTED',
                'Malformed ZIP header detected.'
            );
        }

        const entryName = buf.subarray(nameStart, nameEnd).toString('utf8');
        if (entryName.includes('..') || entryName.startsWith('/')) {
            throw new StructuredDocumentError(
                'VALIDATION_FAILED',
                'Archive contains unsafe path traversal entry.'
            );
        }
        if (entryName.toLowerCase().includes('encryptedpackage')) {
            throw new StructuredDocumentError(
                'CORRUPTED_OR_ENCRYPTED',
                'Encrypted Office document is not supported.'
            );
        }

        entryNames.push(entryName);
        if (entryNames.length > MAX_ZIP_ENTRIES) {
            throw new StructuredDocumentError(
                'ZIP_BOMB_DETECTED',
                `Archive exceeds maximum entry count (${MAX_ZIP_ENTRIES}).`
            );
        }

        totalUncompressed += uncompressedSize;
        if (totalUncompressed > MAX_ZIP_UNCOMPRESSED_BYTES) {
            throw new StructuredDocumentError(
                'ZIP_BOMB_DETECTED',
                `Archive uncompressed size exceeds limit (${MAX_ZIP_UNCOMPRESSED_BYTES} bytes).`
            );
        }

        if (compressedSize > 0 && uncompressedSize / compressedSize > MAX_ZIP_COMPRESSION_RATIO) {
            throw new StructuredDocumentError(
                'ZIP_BOMB_DETECTED',
                'Archive compression ratio exceeds safe threshold (potential ZIP bomb).'
            );
        }

        const dataStart = nameEnd + extraLen;
        const nextOffset = dataStart + compressedSize;
        if (nextOffset <= offset || nextOffset > buf.length) {
            // Data descriptor (flag bit 3) or truncated archive: stop local-header scan safely
            if ((flags & 0x0008) !== 0) break;
            throw new StructuredDocumentError(
                'CORRUPTED_OR_ENCRYPTED',
                'Truncated or corrupted ZIP archive.'
            );
        }
        offset = nextOffset;
    }

    if (entryNames.length === 0) {
        throw new StructuredDocumentError(
            'CORRUPTED_OR_ENCRYPTED',
            'Archive contains no readable entries.'
        );
    }

    return { entryNames };
}

export interface ValidatedUpload {
    documentType: SupportedDocumentType;
    safeBaseName: string;
    storageName: string;
    normalizedMimeType: string;
    fileSizeBytes: number;
    contentSha256: string;
}

export function validateDocumentUpload(
    buffer: Buffer,
    originalName: string,
    mimeType: string,
    maxBytes = DEFAULT_MAX_DOCUMENT_BYTES
): ValidatedUpload {
    if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
        throw new StructuredDocumentError('VALIDATION_FAILED', 'Uploaded document is empty.');
    }
    if (buffer.length > maxBytes) {
        throw new StructuredDocumentError(
            'FILE_TOO_LARGE',
            `Document exceeds maximum allowed size of ${maxBytes} bytes.`
        );
    }

    const { safeBaseName, storageName, ext } = sanitizeStorageFilename(originalName);
    const documentType = EXT_TO_DOC_TYPE[ext];
    if (!documentType) {
        throw new StructuredDocumentError(
            'UNSUPPORTED_FORMAT',
            `Unsupported file extension '${ext || '(none)'}'. Supported formats: .pdf, .docx, .txt, .csv, .xlsx.`
        );
    }

    const normalizedMime = String(mimeType || '').toLowerCase().split(';')[0].trim();
    if (normalizedMime && !ALLOWED_MIMES_BY_TYPE[documentType].has(normalizedMime)) {
        throw new StructuredDocumentError(
            'VALIDATION_FAILED',
            `MIME type '${normalizedMime}' does not match expected format '${documentType}'.`
        );
    }

    if (hasExecutableMagic(buffer)) {
        throw new StructuredDocumentError(
            'VALIDATION_FAILED',
            'Executable binary files are prohibited.'
        );
    }

    if (hasOleEncryptedMagic(buffer)) {
        throw new StructuredDocumentError(
            'CORRUPTED_OR_ENCRYPTED',
            'Legacy or encrypted Office binary format is not supported.'
        );
    }

    if (documentType === 'pdf') {
        if (!hasPdfMagic(buffer)) {
            throw new StructuredDocumentError(
                'CORRUPTED_OR_ENCRYPTED',
                'File does not have a valid %PDF- header.'
            );
        }
        const headerScan = buffer.subarray(0, Math.min(buffer.length, 65536)).toString('latin1');
        if (/\/Encrypt\b/.test(headerScan)) {
            throw new StructuredDocumentError(
                'CORRUPTED_OR_ENCRYPTED',
                'Password-protected or encrypted PDF documents are not supported.'
            );
        }
    } else if (documentType === 'docx' || documentType === 'xlsx') {
        const { entryNames } = inspectZipArchiveSafety(buffer);
        if (documentType === 'docx' && !entryNames.some((n) => n === 'word/document.xml')) {
            throw new StructuredDocumentError(
                'CORRUPTED_OR_ENCRYPTED',
                'Invalid DOCX archive: missing word/document.xml.'
            );
        }
        if (documentType === 'xlsx' && !entryNames.some((n) => n === 'xl/workbook.xml')) {
            throw new StructuredDocumentError(
                'CORRUPTED_OR_ENCRYPTED',
                'Invalid XLSX archive: missing xl/workbook.xml.'
            );
        }
    } else {
        // TXT / CSV must not disguise PDF/ZIP or contain NUL bytes
        if (hasPdfMagic(buffer) || hasZipMagic(buffer)) {
            throw new StructuredDocumentError(
                'VALIDATION_FAILED',
                `Binary archive/PDF signature rejected for '${documentType}' upload.`
            );
        }
        if (buffer.includes(0x00)) {
            throw new StructuredDocumentError(
                'VALIDATION_FAILED',
                `Binary NUL bytes detected in '${documentType}' upload.`
            );
        }
    }

    const contentSha256 = crypto.createHash('sha256').update(buffer).digest('hex');

    return {
        documentType,
        safeBaseName,
        storageName,
        normalizedMimeType:
            normalizedMime ||
            Array.from(ALLOWED_MIMES_BY_TYPE[documentType])[0],
        fileSizeBytes: buffer.length,
        contentSha256,
    };
}
