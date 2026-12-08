import { Router, type Request, type Response } from 'express';
import {
    getConsentHistory,
    getConsentPreferences,
    isValidConsentCategory,
    setConsentPreference,
    type ConsentStore,
} from '../services/consentService.js';
import {
    acceptLegalDocument,
    getLegalAcceptanceStatus,
    isValidLegalDocumentType,
    publishLegalDocumentVersion,
    type LegalAcceptanceStore,
} from '../services/legalAcceptanceService.js';
import {
    defaultPrivacyExportService,
    ExportServiceError,
    type ExportScope,
    type PrivacyExportService,
} from '../services/privacyExportService.js';
import {
    defaultPrivacyDeletionService,
    DeletionServiceError,
    type DeletionScope,
    type PrivacyDeletionService,
} from '../services/privacyDeletionService.js';
import { sanitizeErrorMessage } from '../services/credentialVault.js';

export interface PrivacyRouterDeps {
    consentStore?: ConsentStore;
    legalStore?: LegalAcceptanceStore;
    exportService?: Pick<PrivacyExportService, 'requestAndBuildExport' | 'downloadExport' | 'listExports'>;
    deletionService?: Pick<
        PrivacyDeletionService,
        'submitDeletionRequest' | 'listDeletionRequests' | 'reviewDeletionRequest'
    >;
}

const REQUIRED_DELETION_CONFIRMATION = 'DELETE ALL MY DATA';

function handleRouteError(res: Response, err: unknown): Response {
    if (err instanceof ExportServiceError || err instanceof DeletionServiceError) {
        return res.status(err.httpStatus).json({ error: err.message, code: err.code });
    }
    return res.status(500).json({ error: sanitizeErrorMessage(err) });
}

export function createPrivacyRouter(deps: PrivacyRouterDeps = {}): Router {
    const router = Router();
    const exportService = deps.exportService ?? defaultPrivacyExportService;
    const deletionService = deps.deletionService ?? defaultPrivacyDeletionService;

    // ── Consent Management ────────────────────────────────────────────────────

    router.get('/consent', async (req: Request, res: Response) => {
        try {
            const preferences = await getConsentPreferences(
                req.organizationId!,
                req.userId!,
                deps.consentStore
            );
            return res.json({ preferences });
        } catch (err) {
            return handleRouteError(res, err);
        }
    });

    router.put('/consent', async (req: Request, res: Response) => {
        const category = typeof req.body?.category === 'string' ? req.body.category.trim() : '';
        const granted = req.body?.granted;
        const consentVersion =
            typeof req.body?.consentVersion === 'string' ? req.body.consentVersion.trim() : undefined;
        const policyVersion =
            typeof req.body?.policyVersion === 'string' ? req.body.policyVersion.trim() : undefined;

        if (!isValidConsentCategory(category)) {
            return res.status(400).json({ error: `Invalid consent category '${category}'.` });
        }
        if (typeof granted !== 'boolean') {
            return res.status(400).json({ error: 'granted must be a boolean (true or false).' });
        }

        try {
            const preference = await setConsentPreference(
                req.organizationId!,
                req.userId!,
                category,
                granted,
                { consentVersion, policyVersion, store: deps.consentStore }
            );
            return res.json({ preference });
        } catch (err) {
            return handleRouteError(res, err);
        }
    });

    router.get('/consent/history', async (req: Request, res: Response) => {
        try {
            const limit = Number(req.query.limit ?? 50) || 50;
            const history = await getConsentHistory(
                req.organizationId!,
                req.userId!,
                limit,
                deps.consentStore
            );
            return res.json({ history, count: history.length });
        } catch (err) {
            return handleRouteError(res, err);
        }
    });

    // ── Terms of Service & Privacy Policy Acceptance ──────────────────────────

    router.get('/legal/status', async (req: Request, res: Response) => {
        try {
            const status = await getLegalAcceptanceStatus(req.userId!, deps.legalStore);
            return res.json(status);
        } catch (err) {
            return handleRouteError(res, err);
        }
    });

    router.post('/legal/accept', async (req: Request, res: Response) => {
        const documentType = req.body?.documentType;
        const documentVersion =
            typeof req.body?.documentVersion === 'string' ? req.body.documentVersion.trim() : '';
        const acceptanceSource =
            typeof req.body?.acceptanceSource === 'string' ? req.body.acceptanceSource.trim() : 'web_ui';

        if (!isValidLegalDocumentType(documentType)) {
            return res.status(400).json({
                error: "documentType must be 'terms_of_service' or 'privacy_policy'.",
            });
        }
        if (!documentVersion) {
            return res.status(400).json({ error: 'documentVersion is required.' });
        }

        try {
            const acceptance = await acceptLegalDocument(
                {
                    userId: req.userId!,
                    organizationId: req.organizationId ?? null,
                    documentType,
                    documentVersion,
                    acceptanceSource,
                },
                deps.legalStore
            );
            const status = await getLegalAcceptanceStatus(req.userId!, deps.legalStore);
            return res.status(201).json({ acceptance, status });
        } catch (err: any) {
            if (/Unknown version|Invalid documentVersion/i.test(err?.message || '')) {
                return res.status(400).json({ error: err.message });
            }
            return handleRouteError(res, err);
        }
    });

    router.post('/legal/versions', async (req: Request, res: Response) => {
        if (req.userRole !== 'admin' && req.userRole !== 'superadmin') {
            return res.status(403).json({
                error: 'Access restricted to verified administrators for legal version updates.',
            });
        }
        const documentType = req.body?.documentType;
        const version = typeof req.body?.version === 'string' ? req.body.version.trim() : '';
        const title = typeof req.body?.title === 'string' ? req.body.title.trim() : '';

        if (!isValidLegalDocumentType(documentType)) {
            return res.status(400).json({
                error: "documentType must be 'terms_of_service' or 'privacy_policy'.",
            });
        }
        if (!version || !title) {
            return res.status(400).json({ error: 'version and title are required.' });
        }

        try {
            const published = await publishLegalDocumentVersion(
                {
                    documentType,
                    version,
                    title,
                    requiresReacceptance: req.body?.requiresReacceptance !== false,
                },
                deps.legalStore
            );
            return res.status(201).json({ version: published });
        } catch (err) {
            return handleRouteError(res, err);
        }
    });

    // ── Personal Data Export ──────────────────────────────────────────────────

    router.post('/exports', async (req: Request, res: Response) => {
        const rawScope = req.body?.scope;
        const scope: ExportScope = rawScope === 'personal_and_org' ? 'personal_and_org' : 'personal';

        try {
            const { exportRequest, downloadToken } = await exportService.requestAndBuildExport({
                organizationId: req.organizationId!,
                userId: req.userId!,
                scope,
            });
            return res.status(201).json({
                exportRequest,
                downloadToken,
                downloadEndpoint: `/api/privacy/exports/${exportRequest.id}/download`,
            });
        } catch (err) {
            return handleRouteError(res, err);
        }
    });

    router.get('/exports', async (req: Request, res: Response) => {
        try {
            const exports = await exportService.listExports(req.organizationId!, req.userId!);
            return res.json({ exports, count: exports.length });
        } catch (err) {
            return handleRouteError(res, err);
        }
    });

    router.get('/exports/:id/download', async (req: Request, res: Response) => {
        // Accept download token strictly from x-export-token header (never query strings)
        const rawToken = (req.header('x-export-token') || '').trim();

        try {
            const { filename, payloadJson } = await exportService.downloadExport({
                exportId: req.params.id,
                organizationId: req.organizationId!,
                userId: req.userId!,
                rawToken,
            });
            res.setHeader('Content-Type', 'application/json; charset=utf-8');
            res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
            res.setHeader('Cache-Control', 'no-store');
            return res.status(200).send(payloadJson);
        } catch (err) {
            return handleRouteError(res, err);
        }
    });

    // ── Account & Data Deletion Requests ──────────────────────────────────────

    router.post('/deletion-requests', async (req: Request, res: Response) => {
        const rawScope = req.body?.scope;
        const scope: DeletionScope = rawScope === 'user_and_org' ? 'user_and_org' : 'user_only';
        const reason = typeof req.body?.reason === 'string' ? req.body.reason : undefined;
        const idempotencyKey = req.header('idempotency-key') || undefined;

        try {
            const result = await deletionService.submitDeletionRequest({
                organizationId: req.organizationId!,
                userId: req.userId!,
                scope,
                reason,
                idempotencyKey,
            });
            return res.status(result.deduplicated ? 200 : 202).json({
                ...result,
                message:
                    'Deletion request recorded for review. Retained audit/billing/quota exceptions remain intact.',
            });
        } catch (err) {
            return handleRouteError(res, err);
        }
    });

    router.get('/deletion-requests', async (req: Request, res: Response) => {
        try {
            const requests = await deletionService.listDeletionRequests(
                req.organizationId!,
                req.userId!
            );
            return res.json({ requests, count: requests.length });
        } catch (err) {
            return handleRouteError(res, err);
        }
    });

    router.post('/deletion-requests/:id/review', async (req: Request, res: Response) => {
        const decision = req.body?.decision;
        if (decision !== 'approve_and_execute' && decision !== 'reject') {
            return res.status(400).json({
                error: "decision must be 'approve_and_execute' or 'reject'.",
            });
        }
        const reviewNote = typeof req.body?.reviewNote === 'string' ? req.body.reviewNote : undefined;

        try {
            const updated = await deletionService.reviewDeletionRequest({
                requestId: req.params.id,
                reviewerUserId: req.userId!,
                reviewerRole: req.userRole || 'user',
                decision,
                reviewNote,
                reclaimStale: req.body?.reclaimStale === true,
            });
            return res.json({ request: updated });
        } catch (err) {
            return handleRouteError(res, err);
        }
    });

    return router;
}

export function createAccountDataRouter(deps: PrivacyRouterDeps = {}): Router {
    const router = Router();
    const deletionService = deps.deletionService ?? defaultPrivacyDeletionService;

    // DELETE /api/account/data — submits an auditable deletion request rather than immediate hard-delete
    router.delete('/data', async (req: Request, res: Response) => {
        const confirmation =
            typeof req.body?.confirmation === 'string' ? req.body.confirmation.trim() : '';
        if (confirmation !== REQUIRED_DELETION_CONFIRMATION) {
            return res.status(400).json({
                error: `Deletion request requires exact confirmation: "${REQUIRED_DELETION_CONFIRMATION}".`,
            });
        }

        const scope: DeletionScope =
            req.body?.scope === 'user_and_org' ? 'user_and_org' : 'user_only';
        try {
            const { request, deduplicated } = await deletionService.submitDeletionRequest({
                organizationId: req.organizationId!,
                userId: req.userId!,
                scope,
                reason: typeof req.body?.reason === 'string' ? req.body.reason : 'User initiated from Settings',
                idempotencyKey: req.header('idempotency-key') || undefined,
            });
            return res.status(deduplicated ? 200 : 202).json({
                status: request.status,
                request,
                message:
                    'Your deletion request has been logged for review. No immediate hard-deletion was performed.',
            });
        } catch (err) {
            return handleRouteError(res, err);
        }
    });

    return router;
}

export const privacyConsentRouter = createPrivacyRouter();
export const accountDataRouter = createAccountDataRouter();
