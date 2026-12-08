/* ═══════════════════════════════════════════════════════════════════════════
   Q-Simutron — Secure CSV & Excel Upload Service
   Validates file extension, MIME type, size, magic bytes, and parses genuine
   CSV / XLSX contents. Stores files in private Supabase Storage bucket
   `customer-uploads` under `{organizationId}/{fileId}/{safeName}` and records
   metadata in `public.uploaded_files`. Never fabricates rows on failure.
   ═══════════════════════════════════════════════════════════════════════════ */

import crypto from 'node:crypto';
import path from 'node:path';
import { parse as parseCsvSync } from 'csv-parse/sync';
import ExcelJS from 'exceljs';
import { supabaseAdmin } from '../middleware/auth.js';

export const CUSTOMER_UPLOADS_BUCKET = 'customer-uploads';
export const MAX_UPLOAD_BYTES = 10 * 1024 * 1024; // 10 MB

const ALLOWED_EXTENSIONS = new Set(['.csv', '.xlsx']);
const ALLOWED_MIME_TYPES = new Set([
    'text/csv',
    'application/csv',
    'text/plain',
    'application/vnd.ms-excel',
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
]);

export interface ParsedFileSummary {
    columns: string[];
    rowCount: number;
    sheetNames: string[];
    previewRows: Record<string, unknown>[];
    validationWarnings: string[];
}

export interface UploadedFileRecord {
    id: string;
    organizationId: string;
    userId: string;
    fileName: string;
    fileSizeBytes: number;
    mimeType: string;
    storagePath: string;
    parsedStatus: string;
    columns: string[];
    rowCount: number;
    sheetNames: string[];
    previewRows: Record<string, unknown>[];
    validationWarnings: string[];
    createdAt: string;
}

export function sanitizeFilename(rawName: string): string {
    const base = path.basename(String(rawName || 'upload')).replace(/[\x00-\x1f\x7f]/g, '');
    const cleaned = base.replace(/[^a-zA-Z0-9._-]/g, '_').replace(/^\.+/, '');
    return cleaned || `upload_${Date.now()}.csv`;
}

function hasBinaryExecutableOrArchiveMagic(buf: Buffer): boolean {
    if (buf.length >= 2 && buf[0] === 0x4d && buf[1] === 0x5a) return true; // PE/MZ exe
    if (buf.length >= 4 && buf[0] === 0x7f && buf[1] === 0x45 && buf[2] === 0x4c && buf[3] === 0x46) return true; // ELF
    if (buf.length >= 4 && buf.subarray(0, 4).toString('ascii') === '%PDF') return true; // PDF disguised as CSV
    return false;
}

function isZipXlsxMagic(buf: Buffer): boolean {
    return buf.length >= 4 && buf[0] === 0x50 && buf[1] === 0x4b && buf[2] === 0x03 && buf[3] === 0x04;
}

export async function validateAndParseTabularBuffer(
    buffer: Buffer,
    originalName: string,
    mimeType: string
): Promise<{ safeName: string; ext: '.csv' | '.xlsx'; parsed: ParsedFileSummary }> {
    if (!buffer || buffer.length === 0) {
        throw new Error('Uploaded file is empty.');
    }
    if (buffer.length > MAX_UPLOAD_BYTES) {
        throw new Error(`File exceeds maximum allowed size of ${MAX_UPLOAD_BYTES / (1024 * 1024)} MB.`);
    }

    const safeName = sanitizeFilename(originalName);
    const ext = path.extname(safeName).toLowerCase();
    if (!ALLOWED_EXTENSIONS.has(ext)) {
        throw new Error('Unsupported file extension. Only .csv and .xlsx files are allowed.');
    }

    const normalizedMime = String(mimeType || '').toLowerCase().split(';')[0].trim();
    if (normalizedMime && !ALLOWED_MIME_TYPES.has(normalizedMime)) {
        throw new Error(`Unsupported MIME type '${normalizedMime}'. Only CSV and Excel (.xlsx) files are allowed.`);
    }

    if (ext === '.xlsx') {
        if (!isZipXlsxMagic(buffer)) {
            throw new Error('Invalid Excel (.xlsx) file: missing OOXML ZIP signature.');
        }
        const workbook = new ExcelJS.Workbook();
        await workbook.xlsx.load(buffer as unknown as ArrayBuffer);
        const sheetNames = workbook.worksheets.map(ws => ws.name);
        if (workbook.worksheets.length === 0) {
            throw new Error('Excel workbook contains no worksheets.');
        }

        const sheet = workbook.worksheets[0];
        const headerRow = sheet.getRow(1);
        const columns: string[] = [];
        headerRow.eachCell({ includeEmpty: false }, (cell, colNumber) => {
            const text = String(cell.text ?? cell.value ?? '').trim();
            columns[colNumber - 1] = text || `Column_${colNumber}`;
        });
        const cleanColumns = columns.filter(Boolean);
        if (cleanColumns.length === 0) {
            throw new Error('First worksheet contains no header columns.');
        }

        const allRows: Record<string, unknown>[] = [];
        sheet.eachRow({ includeEmpty: false }, (row, rowNumber) => {
            if (rowNumber === 1) return;
            const obj: Record<string, unknown> = {};
            let hasValue = false;
            cleanColumns.forEach((col, idx) => {
                const cellVal = row.getCell(idx + 1).value;
                const normalizedVal =
                    cellVal && typeof cellVal === 'object' && 'result' in cellVal
                        ? (cellVal as { result: unknown }).result
                        : cellVal;
                if (normalizedVal !== null && normalizedVal !== undefined && String(normalizedVal).trim() !== '') {
                    hasValue = true;
                }
                obj[col] = normalizedVal ?? null;
            });
            if (hasValue) allRows.push(obj);
        });

        return {
            safeName,
            ext: '.xlsx',
            parsed: {
                columns: cleanColumns,
                rowCount: allRows.length,
                sheetNames,
                previewRows: allRows.slice(0, 25),
                validationWarnings: allRows.length === 0 ? ['Workbook header detected, but 0 data rows found.'] : [],
            },
        };
    }

    // CSV validation & parsing
    if (buffer.includes(0x00) || hasBinaryExecutableOrArchiveMagic(buffer) || isZipXlsxMagic(buffer)) {
        throw new Error('Invalid CSV file: binary or non-text content detected.');
    }

    const csvText = buffer.toString('utf8');
    if (!csvText.trim()) {
        throw new Error('CSV file contains no readable content.');
    }

    let records: Record<string, unknown>[];
    try {
        records = parseCsvSync(csvText, {
            columns: true,
            skip_empty_lines: true,
            trim: true,
            relax_column_count: true,
        }) as Record<string, unknown>[];
    } catch (err) {
        throw new Error(`Malformed CSV content: ${err instanceof Error ? err.message : 'parse error'}`);
    }

    const columns = records.length > 0
        ? Object.keys(records[0]).filter(Boolean)
        : csvText.split(/\r?\n/)[0].split(',').map(s => s.trim()).filter(Boolean);

    if (columns.length === 0) {
        throw new Error('CSV file contains no valid header columns.');
    }

    return {
        safeName,
        ext: '.csv',
        parsed: {
            columns,
            rowCount: records.length,
            sheetNames: [],
            previewRows: records.slice(0, 25),
            validationWarnings: records.length === 0 ? ['CSV header detected, but 0 data rows found.'] : [],
        },
    };
}

function mapUploadRow(row: Record<string, any>): UploadedFileRecord {
    const meta = (row.metadata && typeof row.metadata === 'object' ? row.metadata : {}) as Record<string, any>;
    return {
        id: row.id,
        organizationId: row.organization_id,
        userId: row.user_id,
        fileName: row.file_name,
        fileSizeBytes: Number(row.file_size_bytes || 0),
        mimeType: row.mime_type,
        storagePath: row.storage_path,
        parsedStatus: row.parsed_status,
        columns: Array.isArray(meta.columns) ? meta.columns : [],
        rowCount: Number(meta.rowCount || 0),
        sheetNames: Array.isArray(meta.sheetNames) ? meta.sheetNames : [],
        previewRows: Array.isArray(meta.previewRows) ? meta.previewRows : [],
        validationWarnings: Array.isArray(meta.validationWarnings) ? meta.validationWarnings : [],
        createdAt: row.created_at,
    };
}

export async function uploadCustomerFile(params: {
    organizationId: string;
    userId: string;
    buffer: Buffer;
    originalName: string;
    mimeType: string;
}): Promise<UploadedFileRecord> {
    const { organizationId, userId, buffer, originalName, mimeType } = params;
    const { safeName, ext, parsed } = await validateAndParseTabularBuffer(buffer, originalName, mimeType);

    const fileId = crypto.randomUUID();
    const storagePath = `${organizationId}/${fileId}/${safeName}`;
    const canonicalMime = ext === '.xlsx'
        ? 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
        : 'text/csv';

    const { error: uploadErr } = await supabaseAdmin.storage
        .from(CUSTOMER_UPLOADS_BUCKET)
        .upload(storagePath, buffer, {
            contentType: canonicalMime,
            upsert: false,
        });

    if (uploadErr) {
        throw new Error(`Failed to store file in private storage: ${uploadErr.message}`);
    }

    const { data, error: dbErr } = await supabaseAdmin
        .from('uploaded_files')
        .insert({
            id: fileId,
            organization_id: organizationId,
            user_id: userId,
            file_name: safeName,
            file_size_bytes: buffer.length,
            mime_type: canonicalMime,
            storage_path: storagePath,
            parsed_status: 'completed',
            metadata: parsed,
        })
        .select('*')
        .single();

    if (dbErr || !data) {
        // Roll back storage object if DB insert fails
        await supabaseAdmin.storage.from(CUSTOMER_UPLOADS_BUCKET).remove([storagePath]);
        throw new Error(`Failed to record uploaded file metadata: ${dbErr?.message || 'unknown error'}`);
    }

    return mapUploadRow(data);
}

export async function listUploadedFiles(organizationId: string): Promise<UploadedFileRecord[]> {
    const { data, error } = await supabaseAdmin
        .from('uploaded_files')
        .select('*')
        .eq('organization_id', organizationId)
        .order('created_at', { ascending: false });

    if (error) {
        throw new Error(`Failed to list uploaded files: ${error.message}`);
    }
    return (data || []).map(mapUploadRow);
}

export async function getUploadedFile(
    organizationId: string,
    fileId: string
): Promise<UploadedFileRecord | null> {
    const { data, error } = await supabaseAdmin
        .from('uploaded_files')
        .select('*')
        .eq('id', fileId)
        .eq('organization_id', organizationId)
        .maybeSingle();

    if (error) {
        throw new Error(`Failed to load uploaded file: ${error.message}`);
    }
    return data ? mapUploadRow(data) : null;
}

export async function getUploadedFileSignedUrl(
    organizationId: string,
    fileId: string,
    expiresInSeconds = 60
): Promise<{ signedUrl: string; expiresInSeconds: number }> {
    const file = await getUploadedFile(organizationId, fileId);
    if (!file) {
        throw new Error('Uploaded file not found');
    }
    if (!file.storagePath.startsWith(`${organizationId}/`)) {
        throw new Error('Tenant isolation violation: storage path mismatch');
    }

    const { data, error } = await supabaseAdmin.storage
        .from(CUSTOMER_UPLOADS_BUCKET)
        .createSignedUrl(file.storagePath, expiresInSeconds);

    if (error || !data?.signedUrl) {
        throw new Error(`Failed to generate signed URL: ${error?.message || 'unknown error'}`);
    }
    return { signedUrl: data.signedUrl, expiresInSeconds };
}

export async function deleteUploadedFile(
    organizationId: string,
    fileId: string
): Promise<boolean> {
    const file = await getUploadedFile(organizationId, fileId);
    if (!file) return false;

    if (!file.storagePath.startsWith(`${organizationId}/`)) {
        throw new Error('Tenant isolation violation: storage path mismatch');
    }

    const { error: rmErr } = await supabaseAdmin.storage
        .from(CUSTOMER_UPLOADS_BUCKET)
        .remove([file.storagePath]);

    if (rmErr) {
        throw new Error(`Failed to remove storage object: ${rmErr.message}`);
    }

    const { error: dbErr } = await supabaseAdmin
        .from('uploaded_files')
        .delete()
        .eq('id', fileId)
        .eq('organization_id', organizationId);

    if (dbErr) {
        throw new Error(`Failed to delete uploaded file metadata: ${dbErr.message}`);
    }
    return true;
}
