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

    router.get('/summary', async (req: Request, res: Response) => {
        if (!req.organizationId) {
            res.status(401).json({ error: 'Authentication required' });
            return;
        }
        res.json({
            plan: 'free',
            status: 'active',
            usage: { used: 0, total: 2 },
            nextBillingDate: null,
            cancelAtPeriodEnd: false,
            capabilities: { changePlan: true, cancel: false, renew: false },
        });
    });

    router.get('/plans', async (_req: Request, res: Response) => {
        res.json([
            {
                id: 'basic',
                name: 'Basic',
                monthlyPriceInr: 1499,
                annualPriceInr: 14990,
                features: ['Unlimited simulations', 'Up to 5 team seats', '25M monthly tokens'],
            },
            {
                id: 'plus',
                name: 'Plus',
                monthlyPriceInr: 1999,
                annualPriceInr: 19990,
                features: ['Unlimited simulations', 'Up to 10 team seats', '50M monthly tokens'],
            },
            {
                id: 'pro',
                name: 'Pro',
                monthlyPriceInr: 3999,
                annualPriceInr: 39990,
                features: ['Unlimited simulations', 'Up to 25 team seats', '150M monthly tokens'],
            },
        ]);
    });

    router.get('/transactions', async (req: Request, res: Response) => {
        try {
            if (!req.organizationId) {
                res.status(401).json({ error: 'Authentication required' });
                return;
            }
            const page = Math.max(1, Number.parseInt(String(req.query.page ?? '1'), 10) || 1);
            const pageSize = Math.min(50, Math.max(1, Number.parseInt(String(req.query.pageSize ?? '10'), 10) || 10));
            const invoices = await service.listInvoices(req.organizationId);
            const items = invoices
                .filter((inv: any) => inv?.type !== 'internal_test')
                .map((inv: any) => ({
                    id: inv.id,
                    date: inv.issuedAt || inv.createdAt,
                    plan: inv.plan || 'pro',
                    amountPaise: Math.round(Number(inv.totalAmountInr || inv.totalAmount || 0) * 100),
                    status: 'success',
                    paymentId: inv.razorpayPaymentId || null,
                    orderId: inv.razorpayOrderId || null,
                    type: 'subscription',
                }));
            const start = (page - 1) * pageSize;
            res.json({
                items: items.slice(start, start + pageSize),
                page,
                pageSize,
                total: items.length,
            });
        } catch (err) {
            handleError(res, err);
        }
    });

    return router;
}

export default createBillingRouter();
