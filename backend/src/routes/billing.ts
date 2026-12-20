import { Router, type Request, type Response } from 'express';
import { BillingService, BillingServiceError } from '../services/billingService.js';
import { supabaseAdmin } from '../middleware/auth.js';
import { defaultEntitlementService } from '../services/simulationEntitlementService.js';
import { defaultPlanUsageService } from '../services/planUsageService.js';
import { PLAN_LIMITS } from '../config/planLimits.js';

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
            const { transactionId, addressId } = req.body ?? {};
            const cleanTxId = String(transactionId ?? '').trim();
            if (!cleanTxId) {
                res.status(400).json({ error: 'transactionId is required', code: 'MISSING_TRANSACTION_ID' });
                return;
            }

            // Strictly verify transaction exists, belongs to caller's org, and is captured.
            // Never trust client-supplied totalPaise, planCode, or currency, and never interpolate
            // untrusted input into PostgREST .or() filters.
            let txQuery = supabaseAdmin
                .from('payment_transactions')
                .select('id, order_id, payment_id, organization_id, status, amount, currency, plan_code, tier, metadata')
                .eq('organization_id', req.organizationId);

            if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(cleanTxId)) {
                txQuery = txQuery.eq('id', cleanTxId);
            } else if (/^pay_[A-Za-z0-9_]{6,40}$/.test(cleanTxId)) {
                txQuery = txQuery.eq('payment_id', cleanTxId);
            } else if (/^order_[A-Za-z0-9_]{6,40}$/.test(cleanTxId)) {
                txQuery = txQuery.eq('order_id', cleanTxId);
            } else {
                res.status(400).json({ error: 'Invalid transactionId format', code: 'INVALID_TRANSACTION_ID' });
                return;
            }

            const { data: tx, error: txErr } = await txQuery.maybeSingle();

            if (txErr || !tx) {
                res.status(404).json({ error: 'Verified payment transaction not found for this organization', code: 'TRANSACTION_NOT_FOUND' });
                return;
            }
            if (tx.status !== 'captured') {
                res.status(409).json({ error: `Cannot issue invoice for transaction in '${tx.status}' status`, code: 'TRANSACTION_NOT_CAPTURED' });
                return;
            }

            const meta = (tx.metadata as Record<string, unknown> | null) ?? {};
            const metaPaise = Number(meta.amountPaise);
            const verifiedTotalPaise = Number.isInteger(metaPaise) && metaPaise > 0
                ? metaPaise
                : Math.round(Number(tx.amount) * 100);
            const verifiedPlanCode = String(tx.plan_code || meta.planCode || tx.tier || 'basic_monthly');
            const verifiedCurrency = String(tx.currency || 'INR');

            const invoice = await service.generateGstInvoice(req.organizationId, req.userId, {
                transactionId: String(tx.payment_id || tx.order_id || tx.id),
                planCode: verifiedPlanCode,
                totalPaise: verifiedTotalPaise,
                currency: verifiedCurrency,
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
        try {
            if (!req.organizationId || !req.userId) {
                res.status(401).json({ error: 'Authentication required' });
                return;
            }
            const entitlement = await defaultEntitlementService.getEntitlement(req.organizationId, req.userId);
            const usageSnapshot = await defaultPlanUsageService.getUsageSnapshotPersistent(req.organizationId, entitlement.plan);
            res.json({
                plan: entitlement.plan.toLowerCase(),
                status: entitlement.status,
                isPaidPlan: entitlement.isPaidPlan,
                usage: entitlement.isPaidPlan
                    ? {
                        used: usageSnapshot.octSimulations.usedToday,
                        total: usageSnapshot.octSimulations.dailyLimit,
                    }
                    : {
                        used: entitlement.freeCompletedCount,
                        total: entitlement.freeLimit,
                    },
                nextBillingDate: entitlement.currentPeriodEnd,
                cancelAtPeriodEnd: false,
                capabilities: {
                    changePlan: true,
                    cancel: entitlement.isPaidPlan,
                    renew: entitlement.isPaidPlan,
                },
            });
        } catch (err) {
            handleError(res, err);
        }
    });

    router.get('/plans', async (_req: Request, res: Response) => {
        res.json([
            {
                id: 'basic',
                name: 'Basic',
                monthlyPriceInr: PLAN_LIMITS.Basic.monthlyPriceInr,
                annualPriceInr: PLAN_LIMITS.Basic.annualPriceInr,
                features: [
                    `${PLAN_LIMITS.Basic.octSimulationsPerDay} OCT simulations/day`,
                    `${PLAN_LIMITS.Basic.reportsPerMonth} reports/month`,
                    `${PLAN_LIMITS.Basic.historyRetentionDays}-day history retention`,
                    'Up to 5 team seats',
                    '25M monthly tokens',
                ],
            },
            {
                id: 'plus',
                name: 'Plus',
                monthlyPriceInr: PLAN_LIMITS.Plus.monthlyPriceInr,
                annualPriceInr: PLAN_LIMITS.Plus.annualPriceInr,
                features: [
                    `${PLAN_LIMITS.Plus.octSimulationsPerDay} OCT simulations/day`,
                    `${PLAN_LIMITS.Plus.reportsPerMonth} reports/month`,
                    `${PLAN_LIMITS.Plus.historyRetentionDays}-day history retention`,
                    'Standard Digital Twin access',
                    'Up to 10 team seats',
                    '50M monthly tokens',
                ],
            },
            {
                id: 'pro',
                name: 'Pro',
                monthlyPriceInr: PLAN_LIMITS.Pro.monthlyPriceInr,
                annualPriceInr: PLAN_LIMITS.Pro.annualPriceInr,
                features: [
                    `${PLAN_LIMITS.Pro.octSimulationsPerDay} OCT simulations/day`,
                    `${PLAN_LIMITS.Pro.reportsPerMonth} reports/month`,
                    `${PLAN_LIMITS.Pro.historyRetentionDays}-day history retention`,
                    'Advanced Digital Twin access',
                    'Up to 25 team seats',
                    '150M monthly tokens',
                ],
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
                .filter((inv) => inv.planCode !== 'test_1_inr')
                .map((inv) => ({
                    id: inv.id,
                    invoiceNumber: inv.invoiceNumber,
                    date: inv.issuedAt || inv.createdAt,
                    plan: inv.planCode,
                    amountPaise: inv.totalPaise,
                    currency: inv.currency,
                    status: inv.status,
                    paymentId: inv.transactionId.startsWith('pay_') ? inv.transactionId : null,
                    orderId: inv.transactionId.startsWith('order_') ? inv.transactionId : null,
                    transactionId: inv.transactionId,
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
