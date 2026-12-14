import { Router, type Request, type Response } from 'express';
import { BillingService, BillingServiceError } from '../services/billingService.js';

function handleError(res: Response, err: unknown): void {
    if (err instanceof BillingServiceError) {
        res.status(err.statusCode).json({ error: err.message, code: err.code });
        return;
    }
    res.status(500).json({ error: 'Billing service error', code: 'INTERNAL_ERROR' });
}

export function createBillingRouter(service: BillingService = new BillingService()): Router {
    const router = Router();

    router.get('/addresses', async (req: Request, res: Response) => {
        try {
            if (!req.organizationId) {
                res.status(401).json({ error: 'Authentication required' });
                return;
            }
            const addresses = await service.listBillingAddresses(req.organizationId);
            res.json({ addresses });
        } catch (err) {
            handleError(res, err);
        }
    });

    router.post('/addresses', async (req: Request, res: Response) => {
        try {
            if (!req.organizationId || !req.userId) {
                res.status(401).json({ error: 'Authentication required' });
                return;
            }
            const address = await service.saveBillingAddress(req.organizationId, req.userId, req.body ?? {});
            res.status(201).json({ address });
        } catch (err) {
            handleError(res, err);
        }
    });

    router.post('/invoices', async (req: Request, res: Response) => {
        try {
            if (!req.organizationId || !req.userId) {
                res.status(401).json({ error: 'Authentication required' });
                return;
            }
            const { transactionId, planCode, totalPaise, currency, addressId } = req.body ?? {};
            const invoice = await service.generateGstInvoice(req.organizationId, req.userId, {
                transactionId: String(transactionId ?? ''),
                planCode: String(planCode ?? ''),
                totalPaise: Number(totalPaise ?? 0),
                currency: typeof currency === 'string' ? currency : 'INR',
                addressId: typeof addressId === 'string' ? addressId : undefined,
            });
            res.status(201).json({ invoice });
        } catch (err) {
            handleError(res, err);
        }
    });

    router.get('/invoices', async (req: Request, res: Response) => {
        try {
            if (!req.organizationId) {
                res.status(401).json({ error: 'Authentication required' });
                return;
            }
            const invoices = await service.listInvoices(req.organizationId);
            res.json({ invoices });
        } catch (err) {
            handleError(res, err);
        }
    });

    router.get('/invoices/:id/download', async (req: Request, res: Response) => {
        try {
            if (!req.organizationId) {
                res.status(401).json({ error: 'Authentication required' });
                return;
            }
            const invoice = await service.getInvoice(req.params.id, req.organizationId);
            res.setHeader('Content-Disposition', `attachment; filename="${invoice.invoiceNumber}.json"`);
            res.json(invoice);
        } catch (err) {
            handleError(res, err);
        }
    });

    return router;
}

export default createBillingRouter();
