import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import http from 'node:http';
import zlib from 'node:zlib';
import ExcelJS from 'exceljs';
import { createCanvas } from '@napi-rs/canvas';

import {
    DocumentAuditLogger,
    DocumentIngestionService,
    InMemoryDocumentAuditSink,
    InMemoryDocumentMetadataStore,
    InMemoryPrivateStorageAdapter,
    PRIVATE_DOCUMENTS_BUCKET,
    StructuredDocumentError,
    TesseractOcrProvider,
    checkOcrHealth,
    extractDocumentText,
    extractPdfPageImages,
    renderPdfPagesForOcr,
    sanitizeDocumentAuditDetails,
    sanitizeStorageFilename,
    validateDocumentUpload,
    type DocumentTenantContext,
    type OcrProvider,
} from '../src/services/documentIngestion/index.js';
import { createDocumentsRouter } from '../src/routes/documents.js';

const TENANT_A: DocumentTenantContext = {
    organizationId: 'org-doc-alpha',
    userId: 'user-doc-alice',
    role: 'admin',
};

const TENANT_B: DocumentTenantContext = {
    organizationId: 'org-doc-beta',
    userId: 'user-doc-bob',
    role: 'admin',
};

/**
 * Builds a minimal valid uncompressed/deflated ZIP archive with local file headers
 * for offline DOCX / ZIP-bomb testing.
 */
function buildTestZip(
    entries: Array<{ name: string; content: Buffer; compressedSizeOverride?: number; uncompressedSizeOverride?: number }>
): Buffer {
    const parts: Buffer[] = [];
    for (const e of entries) {
        const nameBuf = Buffer.from(e.name, 'utf8');
        const compressed = zlib.deflateRawSync(e.content);
        const header = Buffer.alloc(30);
        header.writeUInt32LE(0x04034b50, 0);
        header.writeUInt16LE(20, 4);
        header.writeUInt16LE(0, 6);
        header.writeUInt16LE(8, 8); // deflate
        header.writeUInt32LE(e.compressedSizeOverride ?? compressed.length, 18);
        header.writeUInt32LE(e.uncompressedSizeOverride ?? e.content.length, 22);
        header.writeUInt16LE(nameBuf.length, 26);
        header.writeUInt16LE(0, 28);
        parts.push(header, nameBuf, compressed);
    }
    return Buffer.concat(parts);
}

test('Stage 11 Validator: enforces extension, MIME, magic bytes, encrypted PDF, ZIP bombs, and path traversal', () => {
    const { safeBaseName, storageName } = sanitizeStorageFilename('../../evil/..\\report.txt');
    assert.equal(safeBaseName, 'report.txt');
    assert.ok(!storageName.includes('..'));
    assert.ok(!storageName.includes('/'));

    // Unsupported extension
    assert.throws(
        () => validateDocumentUpload(Buffer.from('alert(1)'), 'script.js', 'application/javascript'),
        (err: unknown) => err instanceof StructuredDocumentError && err.code === 'UNSUPPORTED_FORMAT'
    );

    // MIME spoofing
    assert.throws(
        () => validateDocumentUpload(Buffer.from('hello'), 'notes.txt', 'application/pdf'),
        (err: unknown) => err instanceof StructuredDocumentError && err.code === 'VALIDATION_FAILED'
    );

    // Executable MZ disguised as .txt
    assert.throws(
        () => validateDocumentUpload(Buffer.from('MZ\x90\x00binary'), 'notes.txt', 'text/plain'),
        (err: unknown) => err instanceof StructuredDocumentError && err.code === 'VALIDATION_FAILED'
    );

    // PDF disguised as .csv
    assert.throws(
        () => validateDocumentUpload(Buffer.from('%PDF-1.4\n...'), 'data.csv', 'text/csv'),
        (err: unknown) => err instanceof StructuredDocumentError && err.code === 'VALIDATION_FAILED'
    );

    // Encrypted PDF rejected
    assert.throws(
        () => validateDocumentUpload(Buffer.from('%PDF-1.4\n/Encrypt 1 0 R\n%%EOF'), 'secret.pdf', 'application/pdf'),
        (err: unknown) => err instanceof StructuredDocumentError && err.code === 'CORRUPTED_OR_ENCRYPTED'
    );

    // ZIP bomb rejected
    const bombZip = buildTestZip([
        {
            name: 'word/document.xml',
            content: Buffer.from('<w:document><w:body><w:p><w:t>hi</w:t></w:p></w:body></w:document>'),
            compressedSizeOverride: 10,
            uncompressedSizeOverride: 50 * 1024 * 1024,
        },
    ]);
    assert.throws(
        () =>
            validateDocumentUpload(
                bombZip,
                'bomb.docx',
                'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
            ),
        (err: unknown) => err instanceof StructuredDocumentError && err.code === 'ZIP_BOMB_DETECTED'
    );

    // Size limit rejected
    assert.throws(
        () => validateDocumentUpload(Buffer.alloc(2048, 'a'), 'big.txt', 'text/plain', 1024),
        (err: unknown) => err instanceof StructuredDocumentError && err.code === 'FILE_TOO_LARGE'
    );
});

test('Stage 11 Extractor: extracts TXT, CSV, XLSX, DOCX, and PDF without inventing content', async () => {
    const txtRes = await extractDocumentText(Buffer.from('Line 1\r\nLine 2'), 'txt');
    assert.equal(txtRes.isUntrustedCustomerData, true);
    assert.ok(txtRes.normalizedText.includes('Line 1'));

    const csvRes = await extractDocumentText(Buffer.from('metric,value\nARR,1200000'), 'csv');
    assert.ok(csvRes.normalizedText.includes('ARR | 1200000'));

    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet('Q1_Metrics');
    ws.addRow(['Region', 'Revenue']);
    ws.addRow(['NA', 500000]);
    const xlsxBuf = Buffer.from(await wb.xlsx.writeBuffer());
    const xlsxRes = await extractDocumentText(xlsxBuf, 'xlsx');
    assert.equal(xlsxRes.sections[0].label, 'Sheet: Q1_Metrics');
    assert.ok(xlsxRes.normalizedText.includes('NA | 500000'));

    const docxBuf = buildTestZip([
        {
            name: 'word/document.xml',
            content: Buffer.from(
                '<w:document><w:body><w:p><w:t>Board Memo Q4</w:t></w:p></w:body></w:document>'
            ),
        },
    ]);
    const docxRes = await extractDocumentText(docxBuf, 'docx');
    assert.ok(docxRes.normalizedText.includes('Board Memo Q4'));

    const pdfBuf = Buffer.from('%PDF-1.4\n1 0 obj\n<<>>\nstream\nBT\n(Revenue grew 18%) Tj\nET\nendstream\n%%EOF');
    const pdfRes = await extractDocumentText(pdfBuf, 'pdf');
    assert.ok(pdfRes.normalizedText.includes('Revenue grew 18%'));
});

test('Stage 11 Service: lifecycle, idempotency, parser failure retry, tenant isolation, and audit redaction', async () => {
    const store = new InMemoryDocumentMetadataStore();
    const storage = new InMemoryPrivateStorageAdapter();
    const sink = new InMemoryDocumentAuditSink();
    let shouldFail = true;

    const service = new DocumentIngestionService({
        store,
        storage,
        auditLogger: new DocumentAuditLogger(sink),
        extractor: async (buf, type) => {
            if (shouldFail) {
                throw new StructuredDocumentError('PROCESSING_FAILED', 'Simulated parser hiccup');
            }
            return extractDocumentText(buf, type);
        },
    });

    const content = Buffer.from('Confidential internal strategy notes');

    // 1. Initial upload where parser fails -> metadata persisted as 'failed'
    const failedRes = await service.ingestDocument(
        { buffer: content, originalFilename: 'strategy.txt', mimeType: 'text/plain' },
        TENANT_A
    );
    assert.equal(failedRes.document.processingStatus, 'failed');
    assert.equal(failedRes.extracted, null);
    assert.ok(storage.hasObject(PRIVATE_DOCUMENTS_BUCKET, failedRes.document.storagePath));

    // 2. Retry succeeds when parser recovers
    shouldFail = false;
    const retryRes = await service.retryProcessing(failedRes.document.id, TENANT_A);
    assert.equal(retryRes.document.processingStatus, 'completed');
    assert.ok(retryRes.extracted?.normalizedText.includes('Confidential internal strategy notes'));

    // 3. Duplicate upload with same SHA-256 is idempotent
    const dupRes = await service.ingestDocument(
        { buffer: content, originalFilename: 'strategy-copy.txt', mimeType: 'text/plain' },
        TENANT_A
    );
    assert.equal(dupRes.deduplicated, true);
    assert.equal(dupRes.document.id, failedRes.document.id);

    // 4. Signed private download URL
    const signedUrl = await service.createSignedDownloadUrl(failedRes.document.id, TENANT_A, 60);
    assert.ok(signedUrl.includes('expires=60'));

    // 5. Cross-tenant access denied & audited
    await assert.rejects(
        () => service.getDocument(failedRes.document.id, TENANT_B),
        (err: unknown) => err instanceof StructuredDocumentError && err.code === 'CROSS_TENANT_DENIED'
    );
    await assert.rejects(
        () => service.createSignedDownloadUrl(failedRes.document.id, TENANT_B),
        (err: unknown) => err instanceof StructuredDocumentError && err.code === 'CROSS_TENANT_DENIED'
    );
    await assert.rejects(
        () => service.deleteDocument(failedRes.document.id, TENANT_B),
        (err: unknown) => err instanceof StructuredDocumentError && err.code === 'CROSS_TENANT_DENIED'
    );

    // 6. Audit logs must never contain document text or signed URLs
    const auditJson = JSON.stringify(sink.events);
    assert.ok(!auditJson.includes('Confidential internal strategy notes'));
    assert.ok(sink.events.some((e) => e.eventType === 'authorization_failure'));
    assert.equal(
        sanitizeDocumentAuditDetails({ extractedText: 'secret', signedUrl: 'https://x', ok: 1 }).extractedText,
        '[REDACTED]'
    );

    // 7. Deletion cleans up both storage object and metadata
    const deleted = await service.deleteDocument(failedRes.document.id, TENANT_A);
    assert.equal(deleted, true);
    assert.equal(storage.hasObject(PRIVATE_DOCUMENTS_BUCKET, failedRes.document.storagePath), false);
    assert.equal((await service.listDocuments(TENANT_A)).length, 0);
});

test('Stage 11 Routes: enforces auth, multipart upload, size limits, tenant isolation, download, retry, and delete', async () => {
    const service = new DocumentIngestionService({
        store: new InMemoryDocumentMetadataStore(),
        storage: new InMemoryPrivateStorageAdapter(),
        auditLogger: new DocumentAuditLogger(new InMemoryDocumentAuditSink()),
        maxBytes: 4096,
    });

    const app = express();
    app.use((req, _res, next) => {
        const uid = req.header('x-test-user');
        const oid = req.header('x-test-org');
        if (uid) req.userId = uid;
        if (oid) req.organizationId = oid;
        next();
    });
    app.use('/api/documents', createDocumentsRouter(service, 4096));

    const server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const port = (server.address() as { port: number }).port;
    const base = `http://127.0.0.1:${port}/api/documents`;

    try {
        // 1. Unauthenticated -> 401
        const unauth = await fetch(base);
        assert.equal(unauth.status, 401);

        // 2. Upload TXT document
        const form = new FormData();
        form.append('file', new Blob(['Q4 internal forecast memo'], { type: 'text/plain' }), 'memo.txt');
        const upRes = await fetch(`${base}/upload`, {
            method: 'POST',
            headers: { 'x-test-user': TENANT_A.userId, 'x-test-org': TENANT_A.organizationId },
            body: form,
        });
        assert.equal(upRes.status, 201);
        const upJson = (await upRes.json()) as { document: { id: string; processingStatus: string } };
        assert.equal(upJson.document.processingStatus, 'completed');
        const docId = upJson.document.id;

        // 3. List & Get metadata
        const listRes = await fetch(base, {
            headers: { 'x-test-user': TENANT_A.userId, 'x-test-org': TENANT_A.organizationId },
        });
        assert.equal(listRes.status, 200);
        const listJson = (await listRes.json()) as { count: number };
        assert.equal(listJson.count, 1);

        const getRes = await fetch(`${base}/${docId}`, {
            headers: { 'x-test-user': TENANT_A.userId, 'x-test-org': TENANT_A.organizationId },
        });
        assert.equal(getRes.status, 200);

        // 4. Signed Download URL & OCR Health Endpoint
        const ocrHealthRes = await fetch(`${base}/health/ocr`, {
            headers: { 'x-test-user': TENANT_A.userId, 'x-test-org': TENANT_A.organizationId },
        });
        assert.equal(ocrHealthRes.status, 200);
        const ocrHealthJson = (await ocrHealthRes.json()) as { ocr: { available: boolean; languages: Record<string, boolean> } };
        assert.equal(ocrHealthJson.ocr.available, true);
        assert.equal(ocrHealthJson.ocr.languages.eng, true);
        assert.equal(ocrHealthJson.ocr.languages.tam, true);

        const dlRes = await fetch(`${base}/${docId}/download`, {
            headers: { 'x-test-user': TENANT_A.userId, 'x-test-org': TENANT_A.organizationId },
        });
        assert.equal(dlRes.status, 200);
        const dlJson = (await dlRes.json()) as { signedUrl: string };
        assert.ok(dlJson.signedUrl.includes('expires=60'));

        // 5. Cross-tenant -> 403
        const crossRes = await fetch(`${base}/${docId}`, {
            headers: { 'x-test-user': TENANT_B.userId, 'x-test-org': TENANT_B.organizationId },
        });
        assert.equal(crossRes.status, 403);

        // 6. Oversized upload -> 413
        const bigForm = new FormData();
        bigForm.append('file', new Blob([Buffer.alloc(5000, 'a')], { type: 'text/plain' }), 'big.txt');
        const bigRes = await fetch(`${base}/upload`, {
            method: 'POST',
            headers: { 'x-test-user': TENANT_A.userId, 'x-test-org': TENANT_A.organizationId },
            body: bigForm,
        });
        assert.equal(bigRes.status, 413);

        // 7. Delete
        const delRes = await fetch(`${base}/${docId}`, {
            method: 'DELETE',
            headers: { 'x-test-user': TENANT_A.userId, 'x-test-org': TENANT_A.organizationId },
        });
        assert.equal(delRes.status, 200);
    } finally {
        await new Promise<void>((resolve) => server.close(() => resolve()));
    }
});

function buildScannedPdfFixture(pages: Array<{ rotate?: number; jpegPayload: string }>): Buffer {
    const objs = pages.map((p, idx) => {
        const pageObjNum = idx * 2 + 1;
        const imgObjNum = idx * 2 + 2;
        const rot = p.rotate !== undefined ? ` /Rotate ${p.rotate}` : '';
        return (
            `${pageObjNum} 0 obj\n<< /Type /Page${rot} >>\nendobj\n` +
            `${imgObjNum} 0 obj\n<< /Type /XObject /Subtype /Image /Filter /DCTDecode /Width 800 /Height 600 >>\nstream\n` +
            `\xFF\xD8\xFF${p.jpegPayload}\nendstream\nendobj\n`
        );
    });
    return Buffer.from(`%PDF-1.4\n${objs.join('')}%%EOF`, 'latin1');
}

test('Stage 11 Scanned PDF OCR: extracts English + Tamil text, preserves page numbers/rotations, and marks unreadable pages honestly', async () => {
    const scannedPdf = buildScannedPdfFixture([
        { rotate: 90, jpegPayload: 'PAGE1_BYTES' },
        { rotate: 0, jpegPayload: 'PAGE2_TAMIL_BYTES' },
        { rotate: 180, jpegPayload: 'PAGE3_UNREADABLE' },
    ]);

    const extractedImages = extractPdfPageImages(scannedPdf);
    assert.equal(extractedImages.length, 3);
    assert.equal(extractedImages[0].rotationDegrees, 90);
    assert.equal(extractedImages[0].mimeType, 'image/jpeg');

    const seenRotations: Array<number | undefined> = [];
    const seenLanguages: string[][] = [];

    const mockOcr: OcrProvider = {
        name: 'mock-tesseract',
        async recognizePage(page, options) {
            seenRotations.push(page.rotationDegrees);
            seenLanguages.push([...(options?.languages ?? [])]);

            if (page.pageNumber === 1) {
                return {
                    pageNumber: 1,
                    status: 'ocr_completed',
                    text: 'Invoice Total: USD 45,000',
                    confidence: 92.5,
                };
            }
            if (page.pageNumber === 2) {
                return {
                    pageNumber: 2,
                    status: 'ocr_completed',
                    text: 'வருவாய் அறிக்கை (Revenue Report) - Q4',
                    confidence: 88.0,
                };
            }
            return {
                pageNumber: 3,
                status: 'unreadable',
                text: '',
                confidence: 12.0,
                error: 'Low contrast / illegible scan',
            };
        },
    };

    const sink = new InMemoryDocumentAuditSink();
    const service = new DocumentIngestionService({
        store: new InMemoryDocumentMetadataStore(),
        storage: new InMemoryPrivateStorageAdapter(),
        auditLogger: new DocumentAuditLogger(sink),
        ocrProvider: mockOcr,
    });

    const res = await service.ingestDocument(
        {
            buffer: scannedPdf,
            originalFilename: 'mobile_scan_tamil_eng.pdf',
            mimeType: 'application/pdf',
        },
        TENANT_A
    );

    assert.equal(res.document.processingStatus, 'completed');
    assert.ok(res.extracted);
    assert.equal(res.extracted.isUntrustedCustomerData, true);
    assert.equal(res.extracted.sectionCount, 2);
    assert.equal(res.extracted.sections[0].label, 'Page 1 (OCR)');
    assert.equal(res.extracted.sections[1].label, 'Page 2 (OCR)');
    assert.ok(res.extracted.normalizedText.includes('Invoice Total: USD 45,000'));
    assert.ok(res.extracted.normalizedText.includes('வருவாய் அறிக்கை'));
    assert.equal(res.extracted.ocrMetadata?.ocrApplied, true);
    assert.equal(res.extracted.ocrMetadata?.ocrProvider, 'mock-tesseract');
    assert.deepEqual(res.extracted.ocrMetadata?.ocrLanguages, ['eng', 'tam']);
    assert.equal(res.extracted.ocrMetadata?.ocrPageCount, 2);
    assert.equal(res.extracted.ocrMetadata?.unreadablePageCount, 1);
    assert.equal(res.extracted.ocrMetadata?.pages[2].status, 'unreadable');
    assert.ok(res.extracted.warnings.some((w) => w.includes('Page 3 unreadable')));
    assert.deepEqual(seenRotations, [90, 0, 180]);
    assert.deepEqual(seenLanguages[0], ['eng', 'tam']);

    // Audit log records OCR stats without leaking extracted document text
    const auditJson = JSON.stringify(sink.events);
    assert.ok(!auditJson.includes('Invoice Total: USD 45,000'));
    assert.ok(!auditJson.includes('வருவாய் அறிக்கை'));
});

test('Stage 11 Scanned PDF OCR: all-unreadable scan fails cleanly and supports retry; text PDF skips OCR', async () => {
    const textPdf = Buffer.from(
        '%PDF-1.4\n1 0 obj\n<<>>\nstream\nBT\n(Selectable embedded text exceeding twenty characters) Tj\nET\nendstream\n%%EOF'
    );
    let ocrCalled = false;
    const textRes = await extractDocumentText(textPdf, 'pdf', {
        ocrProvider: {
            name: 'spy-ocr',
            async recognizePage(p) {
                ocrCalled = true;
                return { pageNumber: p.pageNumber, status: 'ocr_completed', text: 'unused', confidence: 99 };
            },
        },
    });
    assert.equal(ocrCalled, false);
    assert.equal(textRes.ocrMetadata, undefined);
    assert.ok(textRes.normalizedText.includes('Selectable embedded text'));

    const unreadablePdf = buildScannedPdfFixture([{ jpegPayload: 'BLURRY' }]);
    let allowOcrSuccess = false;
    const service = new DocumentIngestionService({
        store: new InMemoryDocumentMetadataStore(),
        storage: new InMemoryPrivateStorageAdapter(),
        auditLogger: new DocumentAuditLogger(new InMemoryDocumentAuditSink()),
        ocrProvider: {
            name: 'retry-ocr',
            async recognizePage(p) {
                if (!allowOcrSuccess) {
                    return { pageNumber: p.pageNumber, status: 'unreadable', text: '', confidence: 5, error: 'Blank scan' };
                }
                return { pageNumber: p.pageNumber, status: 'ocr_completed', text: 'Recovered scanned total: 900', confidence: 91 };
            },
        },
    });

    const first = await service.ingestDocument(
        { buffer: unreadablePdf, originalFilename: 'blurry.pdf', mimeType: 'application/pdf' },
        TENANT_A
    );
    assert.equal(first.document.processingStatus, 'failed');
    assert.equal(first.extracted, null);

    allowOcrSuccess = true;
    const retried = await service.retryProcessing(first.document.id, TENANT_A);
    assert.equal(retried.document.processingStatus, 'completed');
    assert.ok(retried.extracted?.normalizedText.includes('Recovered scanned total: 900'));
});

function renderTextPng(text: string, width = 900, height = 220): Buffer {
    const canvas = createCanvas(width, height);
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, width, height);
    ctx.fillStyle = '#000000';
    ctx.font = 'bold 48px sans-serif';
    ctx.fillText(text, 40, 125);
    return canvas.toBuffer('image/png');
}

function renderTextJpeg(text: string, width = 900, height = 220): Buffer {
    const canvas = createCanvas(width, height);
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, width, height);
    ctx.fillStyle = '#000000';
    ctx.font = 'bold 48px sans-serif';
    ctx.fillText(text, 40, 125);
    return canvas.toBuffer('image/jpeg', 95);
}

/**
 * Builds a standards-compliant multi-page PDF with real `xref` table where each
 * page contains an embedded JPEG image (zero selectable text operators).
 */
function buildRealImageOnlyPdf(pages: Array<{ jpeg: Buffer; width: number; height: number; rotate?: number }>): Buffer {
    const chunks: Buffer[] = [Buffer.from('%PDF-1.4\n', 'ascii')];
    const offsets: number[] = [0];
    let currentOffset = chunks[0].length;

    const pushObj = (objNum: number, body: Buffer | string) => {
        offsets[objNum] = currentOffset;
        const header = Buffer.from(`${objNum} 0 obj\n`, 'ascii');
        const bodyBuf = Buffer.isBuffer(body) ? body : Buffer.from(body, 'ascii');
        const footer = Buffer.from('\nendobj\n', 'ascii');
        chunks.push(header, bodyBuf, footer);
        currentOffset += header.length + bodyBuf.length + footer.length;
    };

    const pageObjIds: number[] = [];
    let nextId = 3; // 1 = Catalog, 2 = Pages

    const pageEntries: Array<{ pageId: number; contentId: number; imgId: number; p: (typeof pages)[number] }> = [];
    for (const p of pages) {
        const pageId = nextId++;
        const contentId = nextId++;
        const imgId = nextId++;
        pageObjIds.push(pageId);
        pageEntries.push({ pageId, contentId, imgId, p });
    }

    pushObj(1, '<< /Type /Catalog /Pages 2 0 R >>');
    pushObj(2, `<< /Type /Pages /Kids [${pageObjIds.map((id) => `${id} 0 R`).join(' ')}] /Count ${pageObjIds.length} >>`);

    for (const { pageId, contentId, imgId, p } of pageEntries) {
        const rot = p.rotate !== undefined ? ` /Rotate ${p.rotate}` : '';
        pushObj(
            pageId,
            `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${p.width} ${p.height}]${rot} /Resources << /XObject << /Im0 ${imgId} 0 R >> >> /Contents ${contentId} 0 R >>`
        );
        const contentStream = `q ${p.width} 0 0 ${p.height} 0 0 cm /Im0 Do Q`;
        pushObj(contentId, `<< /Length ${contentStream.length} >>\nstream\n${contentStream}\nendstream`);
        const imgHeader = Buffer.from(
            `<< /Type /XObject /Subtype /Image /Width ${p.width} /Height ${p.height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${p.jpeg.length} >>\nstream\n`,
            'ascii'
        );
        const imgFooter = Buffer.from('\nendstream', 'ascii');
        pushObj(imgId, Buffer.concat([imgHeader, p.jpeg, imgFooter]));
    }

    const xrefOffset = currentOffset;
    const totalObjs = nextId;
    const xrefLines = [`xref\n0 ${totalObjs}\n0000000000 65535 f \n`];
    for (let i = 1; i < totalObjs; i++) {
        xrefLines.push(`${String(offsets[i]).padStart(10, '0')} 00000 n \n`);
    }
    xrefLines.push(`trailer\n<< /Size ${totalObjs} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF`);
    chunks.push(Buffer.from(xrefLines.join(''), 'ascii'));

    return Buffer.concat(chunks);
}

test('Stage 11 Operational OCR: checkOcrHealth, real Tesseract English + Tamil execution, and multi-page PDF rasterization', async () => {
    const health = await checkOcrHealth();
    assert.equal(health.available, true);
    assert.equal(health.engine, 'tesseract.js');
    assert.equal(health.languages.eng, true);
    assert.equal(health.languages.tam, true);
    assert.equal(health.missingLanguages.length, 0);

    // 1. Actual Tesseract OCR on English PNG image
    const provider = new TesseractOcrProvider();
    const engPng = renderTextPng('QSIMUTRON REVENUE 2026');
    const engRes = await provider.recognizePage(
        { pageNumber: 1, mimeType: 'image/png', imageBuffer: engPng },
        { languages: ['eng'] }
    );
    assert.equal(engRes.status, 'ocr_completed');
    assert.ok(engRes.text.toUpperCase().includes('REVENUE'), `Expected REVENUE in OCR output, got: ${engRes.text}`);
    assert.ok(engRes.text.includes('2026'), `Expected 2026 in OCR output, got: ${engRes.text}`);

    // 2. Actual Tesseract OCR with Tamil + English language data loaded locally
    const tamRes = await provider.recognizePage(
        { pageNumber: 1, mimeType: 'image/png', imageBuffer: renderTextPng('AVIXR 2026') },
        { languages: ['eng', 'tam'] }
    );
    assert.equal(tamRes.status, 'ocr_completed');
    assert.ok(tamRes.text.includes('2026'));

    // 3. Multi-page image-only PDF rasterized via pdfjs-dist + @napi-rs/canvas -> real Tesseract OCR
    const page1Jpeg = renderTextJpeg('PAGE ONE METRIC 100');
    const page2Jpeg = renderTextJpeg('PAGE TWO GROWTH 250');
    const realPdf = buildRealImageOnlyPdf([
        { jpeg: page1Jpeg, width: 900, height: 220 },
        { jpeg: page2Jpeg, width: 900, height: 220, rotate: 0 },
    ]);

    const rendered = await renderPdfPagesForOcr(realPdf);
    assert.equal(rendered.length, 2);
    assert.equal(rendered[0].mimeType, 'image/png');

    const service = new DocumentIngestionService({
        store: new InMemoryDocumentMetadataStore(),
        storage: new InMemoryPrivateStorageAdapter(),
        auditLogger: new DocumentAuditLogger(new InMemoryDocumentAuditSink()),
        ocrOptions: { languages: ['eng', 'tam'] },
    });

    const ingested = await service.ingestDocument(
        { buffer: realPdf, originalFilename: 'real_scanned_2pages.pdf', mimeType: 'application/pdf' },
        TENANT_A
    );
    assert.equal(ingested.document.processingStatus, 'completed');
    assert.ok(ingested.extracted);
    assert.equal(ingested.extracted.ocrMetadata?.ocrApplied, true);
    assert.equal(ingested.extracted.ocrMetadata?.ocrProvider, 'tesseract.js');
    assert.equal(ingested.extracted.ocrMetadata?.ocrPageCount, 2);
    assert.ok(ingested.extracted.normalizedText.includes('Page 1 (OCR)'));
    assert.ok(ingested.extracted.normalizedText.includes('Page 2 (OCR)'));
    assert.ok(ingested.extracted.normalizedText.includes('PAGE ONE'));
    assert.ok(ingested.extracted.normalizedText.includes('PAGE TWO'));
});
