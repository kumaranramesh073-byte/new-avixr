/* ═══════════════════════════════════════════════════════════════════════════
   Q-SIMUTRON — Stage 6: Admin Provisioning & Role Management Routes
   Mounted at /api/admin behind `requireAuth` and `requireAdmin`.
   ═══════════════════════════════════════════════════════════════════════════ */

import { Router, type Request, type Response } from 'express';
import { requireSuperAdmin, type PlatformRole } from '../middleware/auth.js';
import {
    AdminProvisioningError,
    AdminProvisioningService,
    type AdminActorContext,
} from '../services/adminProvisioningService.js';

function getActor(req: Request): AdminActorContext {
    if (!req.userId || !req.organizationId || !req.userRole) {
        throw new AdminProvisioningError(401, 'UNAUTHORIZED', 'Authentication required.');
    }
    return {
        userId: req.userId,
        role: req.userRole,
        organizationId: req.organizationId,
    };
}

function handleError(res: Response, err: unknown): void {
    if (err instanceof AdminProvisioningError) {
        res.status(err.statusCode).json({ error: err.message, code: err.code });
        return;
    }
    res.status(500).json({ error: 'Internal admin error', code: 'INTERNAL_ERROR' });
}

export function createAdminRouter(
    service: AdminProvisioningService = new AdminProvisioningService()
): Router {
    const router = Router();

    router.post('/provision', requireSuperAdmin, async (req: Request, res: Response) => {
        try {
            const actor = getActor(req);
            const { email, role, organizationId } = req.body ?? {};
            const validRole: PlatformRole =
                role === 'superadmin' || role === 'admin' || role === 'user' ? role : 'admin';
            const user = await service.provisionAdmin(actor, {
                email: String(email ?? ''),
                role: validRole,
                organizationId: typeof organizationId === 'string' ? organizationId : undefined,
            });
            res.status(201).json({ user });
        } catch (err) {
            handleError(res, err);
        }
    });

    router.patch('/users/:userId/role', async (req: Request, res: Response) => {
        try {
            const actor = getActor(req);
            const { role } = req.body ?? {};
            if (role !== 'user' && role !== 'admin' && role !== 'superadmin') {
                res.status(400).json({ error: 'Invalid role', code: 'INVALID_ROLE' });
                return;
            }
            const user = await service.changeUserRole(actor, req.params.userId, role);
            res.json({ user });
        } catch (err) {
            handleError(res, err);
        }
    });

    router.post('/users/:userId/deactivate', async (req: Request, res: Response) => {
        try {
            const actor = getActor(req);
            const user = await service.deactivateAdmin(actor, req.params.userId);
            res.json({ user });
        } catch (err) {
            handleError(res, err);
        }
    });

    router.get('/audit-logs', async (req: Request, res: Response) => {
        try {
            const actor = getActor(req);
            const logs = await service.listAuditLogs(actor);
            res.json({ logs });
        } catch (err) {
            handleError(res, err);
        }
    });

    return router;
}

export default createAdminRouter();
