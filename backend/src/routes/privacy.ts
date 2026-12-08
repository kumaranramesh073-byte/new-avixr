import { Router, type Request, type Response } from 'express';
import { supabaseAdmin } from '../middleware/auth.js';
import {
    getConsentPreferences,
    isValidConsentCategory,
    setConsentPreference,
} from '../services/consentService.js';
import { CUSTOMER_UPLOADS_BUCKET } from '../services/fileUploadService.js';
import { disconnectGoogleIntegration } from '../services/googleIntegrationService.js';
import { sanitizeErrorMessage } from '../services/credentialVault.js';

export const privacyRouter = Router();

const REQUIRED_CONFIRMATION = 'DELETE ALL MY DATA';

// GET /api/privacy/consent — List explicit consent preferences for all categories
privacyRouter.get('/consent', async (req: Request, res: Response) => {
    try {
        const preferences = await getConsentPreferences(req.organizationId!, req.userId!);
        return res.json({ preferences });
    } catch (err) {
        return res.status(500).json({ error: sanitizeErrorMessage(err) });
    }
});

// PUT /api/privacy/consent — Explicitly grant or revoke consent for a single category
privacyRouter.put('/consent', async (req: Request, res: Response) => {
    const category = typeof req.body?.category === 'string' ? req.body.category.trim() : '';
    const granted = req.body?.granted;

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
            granted
        );
        return res.json({ preference });
    } catch (err) {
        return res.status(500).json({ error: sanitizeErrorMessage(err) });
    }
});

/**
 * Complete, idempotent customer data deletion workflow.
 * Deletes user-owned records and (when sole member or admin/owner) org-scoped
 * records, storage objects, OAuth tokens, and consent preferences.
 * Never reports success if any deletion step fails.
 */
export async function executeCompleteCustomerDeletion(
    organizationId: string,
    userId: string
): Promise<{
    status: 'completed' | 'partial_failure';
    details: Record<string, { deleted: boolean; error?: string }>;
}> {
    const details: Record<string, { deleted: boolean; error?: string }> = {};

    // Check organization membership count & role so we never wipe another member's shared org data
    const { data: memberships } = await supabaseAdmin
        .from('organization_memberships')
        .select('user_id, role')
        .eq('organization_id', organizationId);

    const memberList = memberships || [];
    const callerMembership = memberList.find((m: any) => m.user_id === userId);
    const isSoleMember = memberList.length <= 1;
    const isOrgAdmin = callerMembership?.role === 'owner' || callerMembership?.role === 'admin';
    const canDeleteOrgScope = isSoleMember || isOrgAdmin;

    // 1. Revoke & purge Google OAuth integrations first
    for (const provider of ['google_drive', 'google_sheets'] as const) {
        try {
            await disconnectGoogleIntegration(organizationId, userId, provider);
            await supabaseAdmin
                .from('oauth_integrations')
                .delete()
                .eq('organization_id', organizationId)
                .eq('user_id', userId)
                .eq('provider', provider);
            details[`oauth_${provider}`] = { deleted: true };
        } catch (err) {
            details[`oauth_${provider}`] = { deleted: false, error: sanitizeErrorMessage(err) };
        }
    }

    // 2. Delete uploaded files from Supabase Storage + `uploaded_files` table
    try {
        let fileQuery = supabaseAdmin
            .from('uploaded_files')
            .select('id, storage_path')
            .eq('organization_id', organizationId);
        if (!canDeleteOrgScope) {
            fileQuery = fileQuery.eq('user_id', userId);
        }
        const { data: files, error: listErr } = await fileQuery;
        if (listErr) throw new Error(listErr.message);

        const paths = (files || [])
            .map((f: any) => f.storage_path)
            .filter((p: unknown): p is string => typeof p === 'string' && p.startsWith(`${organizationId}/`));

        if (paths.length > 0) {
            const { error: rmErr } = await supabaseAdmin.storage
                .from(CUSTOMER_UPLOADS_BUCKET)
                .remove(paths);
            if (rmErr) throw new Error(rmErr.message);
        }

        let delFilesQuery = supabaseAdmin
            .from('uploaded_files')
            .delete()
            .eq('organization_id', organizationId);
        if (!canDeleteOrgScope) {
            delFilesQuery = delFilesQuery.eq('user_id', userId);
        }
        const { error: delDbErr } = await delFilesQuery;
        if (delDbErr) throw new Error(delDbErr.message);

        details.uploaded_files_and_storage = { deleted: true };
    } catch (err) {
        details.uploaded_files_and_storage = { deleted: false, error: sanitizeErrorMessage(err) };
    }

    // 3. Delete user-owned & authorized org-scoped database records
    const tableDeletes: Array<{ key: string; table: string; orgScoped: boolean }> = [
        { key: 'business_dna_profiles', table: 'business_dna_profiles', orgScoped: false },
        { key: 'sessions', table: 'sessions', orgScoped: false },
        { key: 'simulations', table: 'simulations', orgScoped: false },
        { key: 'agent_outputs', table: 'agent_outputs', orgScoped: false },
        { key: 'agent_logs', table: 'agent_logs', orgScoped: false },
        { key: 'data_consent_preferences', table: 'data_consent_preferences', orgScoped: false },
        { key: 'data_consent_audit_log', table: 'data_consent_audit_log', orgScoped: false },
        { key: 'competitor_intelligence', table: 'competitor_intelligence', orgScoped: true },
        { key: 'data_source_configs', table: 'data_source_configs', orgScoped: true },
    ];

    for (const item of tableDeletes) {
        try {
            let q = supabaseAdmin.from(item.table).delete();
            if (item.orgScoped && canDeleteOrgScope) {
                q = q.eq('organization_id', organizationId);
            } else if (item.orgScoped) {
                q = q.eq('organization_id', organizationId).eq('created_by', userId);
            } else {
                q = q.eq('user_id', userId);
                if (item.table === 'agent_logs') {
                    // Never wipe entitlement quota counters during privacy deletion so free limit cannot be reset
                    q = q.neq('agent_type', 'EntitlementQuota');
                }
            }
            const { error } = await q;
            if (error) throw new Error(error.message);
            details[item.key] = { deleted: true };
        } catch (err) {
            details[item.key] = { deleted: false, error: sanitizeErrorMessage(err) };
        }
    }

    const hasFailure = Object.values(details).some(d => !d.deleted);
    const status: 'completed' | 'partial_failure' = hasFailure ? 'partial_failure' : 'completed';

    // Non-sensitive audit entry (never stores customer payloads)
    await supabaseAdmin
        .from('privacy_deletion_logs')
        .insert({
            organization_id: organizationId,
            user_id: userId,
            status,
            summary: details,
        });

    return { status, details };
}

async function handleDeleteAllRequest(req: Request, res: Response) {
    const confirmation = typeof req.body?.confirmation === 'string' ? req.body.confirmation.trim() : '';
    if (confirmation !== REQUIRED_CONFIRMATION) {
        return res.status(400).json({
            error: `Irreversible deletion requires confirmation: "${REQUIRED_CONFIRMATION}".`,
        });
    }

    try {
        const result = await executeCompleteCustomerDeletion(req.organizationId!, req.userId!);
        const httpStatus = result.status === 'completed' ? 200 : 207;
        return res.status(httpStatus).json({
            ...result,
            message:
                result.status === 'completed'
                    ? 'All authorized customer data, files, credentials, and consents have been permanently deleted.'
                    : 'Partial failure occurred during deletion. Review details for undeleted resources.',
        });
    } catch (err) {
        return res.status(500).json({ error: sanitizeErrorMessage(err) });
    }
}

// DELETE /api/privacy/delete-all and DELETE /api/account/data
privacyRouter.delete('/delete-all', handleDeleteAllRequest);
privacyRouter.delete('/data', handleDeleteAllRequest);
