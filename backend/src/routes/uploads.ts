import { Router, type Request, type Response } from 'express';
import multer from 'multer';
import {
    deleteUploadedFile,
    getUploadedFile,
    getUploadedFileSignedUrl,
    listUploadedFiles,
    MAX_UPLOAD_BYTES,
    uploadCustomerFile,
} from '../services/fileUploadService.js';
import { isConsentGranted } from '../services/consentService.js';
import { sanitizeErrorMessage } from '../services/credentialVault.js';

export const uploadsRouter = Router();

const uploadMiddleware = multer({
    storage: multer.memoryStorage(),
    limits: {
        fileSize: MAX_UPLOAD_BYTES,
        files: 1,
    },
});

// GET /api/uploads — List uploaded files for current organization
uploadsRouter.get('/', async (req: Request, res: Response) => {
    try {
        const files = await listUploadedFiles(req.organizationId!);
        return res.json({ files, count: files.length });
    } catch (err) {
        return res.status(500).json({ error: sanitizeErrorMessage(err) });
    }
});

// POST /api/uploads — Upload, validate, parse, and store CSV or XLSX in private org storage
uploadsRouter.post('/', (req: Request, res: Response) => {
    uploadMiddleware.single('file')(req, res, async (multerErr: any) => {
        if (multerErr) {
            const msg = multerErr.code === 'LIMIT_FILE_SIZE'
                ? `File exceeds maximum allowed size of ${MAX_UPLOAD_BYTES / (1024 * 1024)} MB.`
                : sanitizeErrorMessage(multerErr);
            return res.status(400).json({ error: msg });
        }

        if (!req.file) {
            return res.status(400).json({ error: 'No file provided. Attach a CSV or XLSX file under field "file".' });
        }

        try {
            const record = await uploadCustomerFile({
                organizationId: req.organizationId!,
                userId: req.userId!,
                buffer: req.file.buffer,
                originalName: req.file.originalname,
                mimeType: req.file.mimetype,
            });
            return res.status(201).json({ file: record });
        } catch (err) {
            const msg = sanitizeErrorMessage(err);
            const isValidation =
                msg.includes('Unsupported') ||
                msg.includes('Invalid') ||
                msg.includes('Malformed') ||
                msg.includes('empty') ||
                msg.includes('exceeds') ||
                msg.includes('no header') ||
                msg.includes('no readable') ||
                msg.includes('no worksheets');
            return res.status(isValidation ? 400 : 500).json({ error: msg });
        }
    });
});

// GET /api/uploads/:id — Get metadata & parsed preview (enforces consent when ?purpose=ai)
uploadsRouter.get('/:id', async (req: Request, res: Response) => {
    try {
        if (req.query.purpose === 'ai') {
            const allowed = await isConsentGranted(req.organizationId!, req.userId!, 'uploaded_files');
            if (!allowed) {
                return res.status(403).json({
                    error: 'Consent denied: uploaded_files sharing is disabled for AI processing.',
                });
            }
        }

        const file = await getUploadedFile(req.organizationId!, req.params.id);
        if (!file) {
            return res.status(404).json({ error: 'Uploaded file not found.' });
        }
        return res.json({ file });
    } catch (err) {
        return res.status(500).json({ error: sanitizeErrorMessage(err) });
    }
});

// GET /api/uploads/:id/download — Generate short-lived signed URL (60s)
uploadsRouter.get('/:id/download', async (req: Request, res: Response) => {
    try {
        const result = await getUploadedFileSignedUrl(req.organizationId!, req.params.id, 60);
        return res.json(result);
    } catch (err) {
        const msg = sanitizeErrorMessage(err);
        return res.status(msg.includes('not found') ? 404 : 500).json({ error: msg });
    }
});

// DELETE /api/uploads/:id — Delete storage object + DB metadata
uploadsRouter.delete('/:id', async (req: Request, res: Response) => {
    try {
        const deleted = await deleteUploadedFile(req.organizationId!, req.params.id);
        if (!deleted) {
            return res.status(404).json({ error: 'Uploaded file not found.' });
        }
        return res.json({ deleted: true, id: req.params.id });
    } catch (err) {
        return res.status(500).json({ error: sanitizeErrorMessage(err) });
    }
});
