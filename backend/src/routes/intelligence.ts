import { Router, type Request, type Response } from 'express';
import { AvixrActionService, ActionServiceError } from '../services/avixrActionService.js';
import { AvixrMemoryService, type MemoryTenantContext } from '../services/avixrMemoryService.js';

function getTenant(req: Request): MemoryTenantContext {
    if (!req.userId || !req.organizationId) {
        throw new ActionServiceError(401, 'UNAUTHORIZED', 'Authentication required.');
    }
    return {
        userId: req.userId,
        organizationId: req.organizationId,
        role: req.userRole ?? 'user',
    };
}

function handleError(res: Response, err: unknown): void {
    if (err instanceof ActionServiceError) {
        res.status(err.statusCode).json({ error: err.message, code: err.code });
        return;
    }
    res.status(500).json({ error: 'Intelligence action error', code: 'INTERNAL_ERROR' });
}

export function createIntelligenceRouter(
    actionService: AvixrActionService = new AvixrActionService(new AvixrMemoryService())
): Router {
    const router = Router();

    router.post('/interpret', async (req: Request, res: Response) => {
        try {
            const tenant = getTenant(req);
            const { text, ttlSeconds } = req.body ?? {};
            const preview = await actionService.interpretAndPrepare(tenant, {
                text: String(text ?? ''),
                ttlSeconds: typeof ttlSeconds === 'number' ? ttlSeconds : undefined,
            });
            res.json(preview);
        } catch (err) {
            handleError(res, err);
        }
    });

    router.post('/confirm', async (req: Request, res: Response) => {
        try {
            const tenant = getTenant(req);
            const { confirmationId, expectedActionId, expectedParameters } = req.body ?? {};
            const result = await actionService.confirmAndExecute(tenant, {
                confirmationId: String(confirmationId ?? ''),
                expectedActionId: typeof expectedActionId === 'string' ? expectedActionId : undefined,
                expectedParameters:
                    expectedParameters && typeof expectedParameters === 'object'
                        ? (expectedParameters as Record<string, unknown>)
                        : undefined,
            });
            res.json(result);
        } catch (err) {
            handleError(res, err);
        }
    });

    router.post('/cancel', async (req: Request, res: Response) => {
        try {
            const tenant = getTenant(req);
            const { confirmationId } = req.body ?? {};
            const result = await actionService.cancelConfirmation(tenant, String(confirmationId ?? ''));
            res.json(result);
        } catch (err) {
            handleError(res, err);
        }
    });

    router.post('/recover', async (req: Request, res: Response) => {
        try {
            const tenant = getTenant(req);
            const { confirmationId } = req.body ?? {};
            const record = await actionService.recoverStaleExecution(tenant, String(confirmationId ?? ''));
            res.json({ record });
        } catch (err) {
            handleError(res, err);
        }
    });

    router.get('/audits', async (req: Request, res: Response) => {
        try {
            const tenant = getTenant(req);
            const audits = await actionService.listAudits(tenant.organizationId);
            res.json({ audits });
        } catch (err) {
            handleError(res, err);
        }
    });

    return router;
}

export default createIntelligenceRouter();
