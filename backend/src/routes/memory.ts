import { Router, type Request, type Response } from 'express';
import {
    AvixrMemoryService,
    MemoryServiceError,
    type MemoryCategory,
    type MemoryTenantContext,
    type MemoryVerificationStatus,
} from '../services/avixrMemoryService.js';

function getTenant(req: Request): MemoryTenantContext {
    if (!req.userId || !req.organizationId) {
        throw new MemoryServiceError(401, 'UNAUTHORIZED', 'Authentication required.');
    }
    return {
        userId: req.userId,
        organizationId: req.organizationId,
        role: req.userRole ?? 'user',
    };
}

function handleError(res: Response, err: unknown): void {
    if (err instanceof MemoryServiceError) {
        res.status(err.statusCode).json({ error: err.message, code: err.code });
        return;
    }
    res.status(500).json({ error: 'Memory service error', code: 'INTERNAL_ERROR' });
}

export function createMemoryRouter(service: AvixrMemoryService = new AvixrMemoryService()): Router {
    const router = Router();

    router.post('/', async (req: Request, res: Response) => {
        try {
            const tenant = getTenant(req);
            const { category, content, sourceType, sourceId, verificationStatus, ttlMinutes } = req.body ?? {};
            const validCat: MemoryCategory =
                category === 'organization' || category === 'decision' || category === 'session'
                    ? category
                    : 'user';
            const result = await service.createMemory(tenant, {
                category: validCat,
                content: String(content ?? ''),
                sourceType: typeof sourceType === 'string' ? sourceType : undefined,
                sourceId: typeof sourceId === 'string' ? sourceId : undefined,
                verificationStatus: verificationStatus as MemoryVerificationStatus | undefined,
                ttlMinutes: typeof ttlMinutes === 'number' ? ttlMinutes : undefined,
            });
            res.status(result.deduplicated ? 200 : 201).json(result);
        } catch (err) {
            handleError(res, err);
        }
    });

    router.get('/', async (req: Request, res: Response) => {
        try {
            const tenant = getTenant(req);
            const category = typeof req.query.category === 'string' ? (req.query.category as MemoryCategory) : undefined;
            const limit = req.query.limit ? Number(req.query.limit) : 50;
            const offset = req.query.offset ? Number(req.query.offset) : 0;
            const memories = await service.listMemories(tenant, { category, limit, offset });
            res.json({ memories });
        } catch (err) {
            handleError(res, err);
        }
    });

    router.get('/search', async (req: Request, res: Response) => {
        try {
            const tenant = getTenant(req);
            const q = String(req.query.q ?? '');
            const result = await service.retrieveRelevantContext(tenant, q, 10, 2000);
            res.json(result);
        } catch (err) {
            handleError(res, err);
        }
    });

    router.get('/:id', async (req: Request, res: Response) => {
        try {
            const tenant = getTenant(req);
            const memory = await service.getMemory(tenant, req.params.id);
            res.json({ memory });
        } catch (err) {
            handleError(res, err);
        }
    });

    router.patch('/:id', async (req: Request, res: Response) => {
        try {
            const tenant = getTenant(req);
            const { content, verificationStatus } = req.body ?? {};
            const memory = await service.updateMemory(tenant, req.params.id, {
                content: typeof content === 'string' ? content : undefined,
                verificationStatus: verificationStatus as MemoryVerificationStatus | undefined,
            });
            res.json({ memory });
        } catch (err) {
            handleError(res, err);
        }
    });

    router.post('/:id/confirm', async (req: Request, res: Response) => {
        try {
            const tenant = getTenant(req);
            const memory = await service.updateMemory(tenant, req.params.id, {
                verificationStatus: 'user_confirmed',
            });
            res.json({ memory });
        } catch (err) {
            handleError(res, err);
        }
    });

    router.post('/:id/reject', async (req: Request, res: Response) => {
        try {
            const tenant = getTenant(req);
            await service.deleteMemory(tenant, req.params.id);
            res.json({ deleted: true });
        } catch (err) {
            handleError(res, err);
        }
    });

    router.delete('/:id', async (req: Request, res: Response) => {
        try {
            const tenant = getTenant(req);
            await service.deleteMemory(tenant, req.params.id);
            res.json({ deleted: true });
        } catch (err) {
            handleError(res, err);
        }
    });

    return router;
}

export default createMemoryRouter();
