import { Router, type Request, type Response } from 'express';
import { WebPushService, WebPushServiceError, type AlertSeverity } from '../services/webPushService.js';

function handleError(res: Response, err: unknown): void {
    if (err instanceof WebPushServiceError) {
        res.status(err.statusCode).json({ error: err.message, code: err.code });
        return;
    }
    res.status(500).json({ error: 'Notification service error', code: 'INTERNAL_ERROR' });
}

export function createNotificationsRouter(service: WebPushService = new WebPushService()): Router {
    const router = Router();

    router.post('/push/subscribe', async (req: Request, res: Response) => {
        try {
            if (!req.organizationId || !req.userId) {
                res.status(401).json({ error: 'Authentication required' });
                return;
            }
            const subscription = await service.subscribe(
                req.organizationId,
                req.userId,
                req.userRole ?? 'user',
                req.body ?? {}
            );
            res.status(201).json({ subscription });
        } catch (err) {
            handleError(res, err);
        }
    });

    router.delete('/push/subscribe', async (req: Request, res: Response) => {
        try {
            if (!req.organizationId) {
                res.status(401).json({ error: 'Authentication required' });
                return;
            }
            await service.unsubscribe(req.organizationId, String(req.body?.endpoint ?? ''));
            res.json({ unsubscribed: true });
        } catch (err) {
            handleError(res, err);
        }
    });

    router.get('/alerts', async (req: Request, res: Response) => {
        try {
            if (!req.organizationId) {
                res.status(401).json({ error: 'Authentication required' });
                return;
            }
            const alerts = await service.listAlerts(req.organizationId);
            res.json({ alerts, count: alerts.length });
        } catch (err) {
            handleError(res, err);
        }
    });

    router.get('/channels', (_req: Request, res: Response) => {
        const channels = service.getChannelAdapters().map((a) => ({
            channel: a.channel,
            configured: a.isConfigured(),
        }));
        res.json({ channels });
    });

    router.post('/alerts', async (req: Request, res: Response) => {
        try {
            if (!req.organizationId) {
                res.status(401).json({ error: 'Authentication required' });
                return;
            }
            const { dedupKey, severity, targetRole, title, message, backupContactUserId } = req.body ?? {};
            const result = await service.dispatchAlert(req.organizationId, {
                dedupKey: String(dedupKey ?? ''),
                severity: (severity as AlertSeverity) || 'medium',
                targetRole: String(targetRole ?? 'admin'),
                title: String(title ?? ''),
                message: String(message ?? ''),
                backupContactUserId: typeof backupContactUserId === 'string' ? backupContactUserId : undefined,
            });
            res.status(result.deduplicated ? 200 : 201).json(result);
        } catch (err) {
            handleError(res, err);
        }
    });

    router.post('/alerts/:id/acknowledge', async (req: Request, res: Response) => {
        try {
            if (!req.organizationId || !req.userId) {
                res.status(401).json({ error: 'Authentication required' });
                return;
            }
            const alert = await service.acknowledgeAlert(req.organizationId, req.userId, req.params.id);
            res.json({ alert });
        } catch (err) {
            handleError(res, err);
        }
    });

    router.post('/alerts/escalate', async (req: Request, res: Response) => {
        try {
            if (!req.organizationId) {
                res.status(401).json({ error: 'Authentication required' });
                return;
            }
            const result = await service.runEscalationSweep(req.organizationId);
            res.json(result);
        } catch (err) {
            handleError(res, err);
        }
    });

    return router;
}

export default createNotificationsRouter();
