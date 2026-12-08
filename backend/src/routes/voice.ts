import { Router, type Request, type Response } from 'express';
import multer from 'multer';
import { AvixrVoiceService, VoiceServiceError } from '../services/avixrVoiceService.js';

const upload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: 10 * 1024 * 1024 },
});

function handleError(res: Response, err: unknown): void {
    if (err instanceof VoiceServiceError) {
        res.status(err.statusCode).json({ error: err.message, code: err.code });
        return;
    }
    res.status(500).json({ error: 'Voice service error', code: 'INTERNAL_ERROR' });
}

export function createVoiceRouter(service: AvixrVoiceService = new AvixrVoiceService()): Router {
    const router = Router();

    router.get('/health', (_req: Request, res: Response) => {
        res.json(service.getHealth());
    });

    router.post('/stt', upload.single('audio'), async (req: Request, res: Response) => {
        try {
            if (!req.userId || !req.organizationId) {
                res.status(401).json({ error: 'Authentication required', code: 'UNAUTHORIZED' });
                return;
            }
            const file = req.file;
            if (!file) {
                res.status(400).json({ error: 'Audio file is required', code: 'MISSING_AUDIO' });
                return;
            }
            const durationSeconds = req.body?.durationSeconds ? Number(req.body.durationSeconds) : undefined;
            const language = typeof req.body?.language === 'string' ? req.body.language : 'en';
            const result = await service.transcribeAudio(`${req.organizationId}:${req.userId}`, {
                buffer: file.buffer,
                mimeType: file.mimetype,
                language,
                durationSeconds,
            });
            res.json(result);
        } catch (err) {
            handleError(res, err);
        }
    });

    router.post('/tts', async (req: Request, res: Response) => {
        try {
            if (!req.userId || !req.organizationId) {
                res.status(401).json({ error: 'Authentication required', code: 'UNAUTHORIZED' });
                return;
            }
            const { text, voice } = req.body ?? {};
            const result = await service.synthesizeSpeech(`${req.organizationId}:${req.userId}`, {
                text: String(text ?? ''),
                voice: typeof voice === 'string' ? voice : undefined,
            });
            res.json(result);
        } catch (err) {
            handleError(res, err);
        }
    });

    return router;
}

export default createVoiceRouter();
