/* ═══════════════════════════════════════════════════════════════════════════
   Q-Simutron — Customer Data Sharing & Explicit Consent Service
   Enforces explicit, per-category consent stored in Supabase with immutable audit logs.
   Fail-closed: missing or revoked consent ALWAYS denies backend/AI access.
   ═══════════════════════════════════════════════════════════════════════════ */

import { supabaseAdmin } from '../middleware/auth.js';

export const DEFAULT_CONSENT_VERSION = '1.0';
export const DEFAULT_POLICY_VERSION = '1.0';

export type ConsentCategory =
    | 'uploaded_files'
    | 'google_drive'
    | 'google_sheets'
    | 'business_dna'
    | 'competitor_intelligence'
    | 'financial_data'
    | 'enterprise_connectors';

export const CONSENT_CATEGORIES: Array<{
    category: ConsentCategory;
    label: string;
    description: string;
}> = [
    {
        category: 'uploaded_files',
        label: 'Uploaded CSV & Excel Files',
        description: 'Allow Q-Simutron AI agents to read parsed columns and rows from files you upload.',
    },
    {
        category: 'google_drive',
        label: 'Google Drive Files',
        description: 'Allow Q-Simutron to read authorized files you select from Google Drive.',
    },
    {
        category: 'google_sheets',
        label: 'Google Sheets Data',
        description: 'Allow Q-Simutron to read authorized ranges from spreadsheets you select in Google Sheets.',
    },
    {
        category: 'business_dna',
        label: 'Business DNA Profile',
        description: 'Allow AI agents and simulations to use your company profile, industry, and strategic goals.',
    },
    {
        category: 'competitor_intelligence',
        label: 'Competitor Intelligence',
        description: 'Allow AI agents and simulations to use your tracked competitor profiles and signals.',
    },
    {
        category: 'financial_data',
        label: 'Financial & Business Metrics',
        description: 'Allow financial analysis agents to process financial figures and revenue/cost metrics.',
    },
    {
        category: 'enterprise_connectors',
        label: 'Enterprise Data Connectors',
        description: 'Allow AI agents to query connected enterprise warehouses, ERPs, and databases.',
    },
];

export interface ConsentPreference {
    category: ConsentCategory;
    label: string;
    description: string;
    granted: boolean;
    consentVersion: string;
    policyVersion: string;
    grantedAt: string | null;
    revokedAt: string | null;
    updatedAt: string | null;
}

export interface ConsentAuditEvent {
    id: string;
    organizationId: string | null;
    userId: string;
    category: ConsentCategory;
    action: 'granted' | 'revoked';
    consentVersion: string;
    policyVersion: string;
    createdAt: string;
}

export interface ConsentStore {
    listPreferences(organizationId: string, userId: string): Promise<Array<Record<string, any>>>;
    getPreference(organizationId: string, userId: string, category: ConsentCategory): Promise<Record<string, any> | null>;
    upsertPreference(payload: {
        organization_id: string;
        user_id: string;
        category: ConsentCategory;
        granted: boolean;
        consent_version: string;
        policy_version: string;
        granted_at: string | null;
        revoked_at: string | null;
        updated_at: string;
    }): Promise<Record<string, any>>;
    insertAuditEvent(event: {
        organization_id: string;
        user_id: string;
        category: ConsentCategory;
        action: 'granted' | 'revoked';
        consent_version: string;
        policy_version: string;
        created_at: string;
    }): Promise<void>;
    listAuditHistory(organizationId: string, userId: string, limit: number): Promise<Array<Record<string, any>>>;
}

class SupabaseConsentStore implements ConsentStore {
    async listPreferences(organizationId: string, userId: string): Promise<Array<Record<string, any>>> {
        const { data, error } = await supabaseAdmin
            .from('data_consent_preferences')
            .select('category, granted, consent_version, policy_version, granted_at, revoked_at, updated_at')
            .eq('organization_id', organizationId)
            .eq('user_id', userId);

        if (error && (error.code === '42703' || /column .* does not exist/i.test(error.message))) {
            const fallback = await supabaseAdmin
                .from('data_consent_preferences')
                .select('category, granted, granted_at, revoked_at, updated_at')
                .eq('organization_id', organizationId)
                .eq('user_id', userId);
            return Array.isArray(fallback.data) ? fallback.data : [];
        }
        return !error && Array.isArray(data) ? data : [];
    }

    async getPreference(
        organizationId: string,
        userId: string,
        category: ConsentCategory
    ): Promise<Record<string, any> | null> {
        const { data, error } = await supabaseAdmin
            .from('data_consent_preferences')
            .select('granted')
            .eq('organization_id', organizationId)
            .eq('user_id', userId)
            .eq('category', category)
            .maybeSingle();

        if (error || !data) return null;
        return data;
    }

    async upsertPreference(payload: {
        organization_id: string;
        user_id: string;
        category: ConsentCategory;
        granted: boolean;
        consent_version: string;
        policy_version: string;
        granted_at: string | null;
        revoked_at: string | null;
        updated_at: string;
    }): Promise<Record<string, any>> {
        const { data, error } = await supabaseAdmin
            .from('data_consent_preferences')
            .upsert(payload, { onConflict: 'organization_id,user_id,category' })
            .select('category, granted, consent_version, policy_version, granted_at, revoked_at, updated_at')
            .single();

        if (error && (error.code === '42703' || /column .* does not exist/i.test(error.message))) {
            const { consent_version: _cv, policy_version: _pv, ...basePayload } = payload;
            const fb = await supabaseAdmin
                .from('data_consent_preferences')
                .upsert(basePayload, { onConflict: 'organization_id,user_id,category' })
                .select('category, granted, granted_at, revoked_at, updated_at')
                .single();
            if (fb.error || !fb.data) {
                throw new Error(`Failed to persist consent preference: ${fb.error?.message || 'unknown error'}`);
            }
            return fb.data;
        }

        if (error || !data) {
            throw new Error(`Failed to persist consent preference: ${error?.message || 'unknown error'}`);
        }
        return data;
    }

    async insertAuditEvent(event: {
        organization_id: string;
        user_id: string;
        category: ConsentCategory;
        action: 'granted' | 'revoked';
        consent_version: string;
        policy_version: string;
        created_at: string;
    }): Promise<void> {
        const { error } = await supabaseAdmin.from('data_consent_audit_log').insert(event);
        if (error && (error.code === '42703' || /column .* does not exist/i.test(error.message))) {
            const { consent_version: _cv, policy_version: _pv, ...baseEvent } = event;
            await supabaseAdmin.from('data_consent_audit_log').insert(baseEvent);
        }
    }

    async listAuditHistory(
        organizationId: string,
        userId: string,
        limit: number
    ): Promise<Array<Record<string, any>>> {
        const { data, error } = await supabaseAdmin
            .from('data_consent_audit_log')
            .select('id, organization_id, user_id, category, action, consent_version, policy_version, created_at')
            .eq('organization_id', organizationId)
            .eq('user_id', userId)
            .order('created_at', { ascending: false })
            .limit(limit);

        if (error && (error.code === '42703' || /column .* does not exist/i.test(error.message))) {
            const fb = await supabaseAdmin
                .from('data_consent_audit_log')
                .select('id, organization_id, user_id, category, action, created_at')
                .eq('organization_id', organizationId)
                .eq('user_id', userId)
                .order('created_at', { ascending: false })
                .limit(limit);
            return Array.isArray(fb.data) ? fb.data : [];
        }

        if (error) {
            throw new Error(`Failed to load consent history: ${error.message}`);
        }
        return Array.isArray(data) ? data : [];
    }
}

const defaultConsentStore = new SupabaseConsentStore();

const VALID_CATEGORY_SET = new Set<string>(CONSENT_CATEGORIES.map(c => c.category));

export function isValidConsentCategory(cat: string): cat is ConsentCategory {
    return VALID_CATEGORY_SET.has(cat);
}

export async function getConsentPreferences(
    organizationId: string,
    userId: string,
    store: ConsentStore = defaultConsentStore
): Promise<ConsentPreference[]> {
    const data = await store.listPreferences(organizationId, userId);

    const byCategory = new Map<string, Record<string, any>>();
    for (const row of data) {
        byCategory.set(String(row.category), row);
    }

    return CONSENT_CATEGORIES.map((meta) => {
        const row = byCategory.get(meta.category);
        return {
            category: meta.category,
            label: meta.label,
            description: meta.description,
            // Explicit opt-in required: never infer consent for unrecorded categories
            granted: row?.granted === true,
            consentVersion: typeof row?.consent_version === 'string' ? row.consent_version : DEFAULT_CONSENT_VERSION,
            policyVersion: typeof row?.policy_version === 'string' ? row.policy_version : DEFAULT_POLICY_VERSION,
            grantedAt: row?.granted_at ?? null,
            revokedAt: row?.revoked_at ?? null,
            updatedAt: row?.updated_at ?? null,
        };
    });
}

export async function isConsentGranted(
    organizationId: string,
    userId: string,
    category: ConsentCategory,
    store: ConsentStore = defaultConsentStore
): Promise<boolean> {
    if (!organizationId || !userId || !isValidConsentCategory(category)) {
        return false;
    }
    const data = await store.getPreference(organizationId, userId, category);
    if (!data) {
        return false;
    }
    return data.granted === true;
}

export async function setConsentPreference(
    organizationId: string,
    userId: string,
    category: ConsentCategory,
    granted: boolean,
    options: {
        consentVersion?: string;
        policyVersion?: string;
        store?: ConsentStore;
    } = {}
): Promise<ConsentPreference> {
    const store = options.store ?? defaultConsentStore;
    const consentVersion = (options.consentVersion || DEFAULT_CONSENT_VERSION).trim().slice(0, 32) || DEFAULT_CONSENT_VERSION;
    const policyVersion = (options.policyVersion || DEFAULT_POLICY_VERSION).trim().slice(0, 32) || DEFAULT_POLICY_VERSION;
    const now = new Date().toISOString();

    const data = await store.upsertPreference({
        organization_id: organizationId,
        user_id: userId,
        category,
        granted,
        consent_version: consentVersion,
        policy_version: policyVersion,
        granted_at: granted ? now : null,
        revoked_at: granted ? null : now,
        updated_at: now,
    });

    // Immutable append-only audit trail (preserves full grant & revocation history)
    await store.insertAuditEvent({
        organization_id: organizationId,
        user_id: userId,
        category,
        action: granted ? 'granted' : 'revoked',
        consent_version: consentVersion,
        policy_version: policyVersion,
        created_at: now,
    });

    const meta = CONSENT_CATEGORIES.find(c => c.category === category)!;
    return {
        category,
        label: meta.label,
        description: meta.description,
        granted: data.granted === true,
        consentVersion: typeof data.consent_version === 'string' ? data.consent_version : consentVersion,
        policyVersion: typeof data.policy_version === 'string' ? data.policy_version : policyVersion,
        grantedAt: data.granted_at ?? null,
        revokedAt: data.revoked_at ?? null,
        updatedAt: data.updated_at ?? null,
    };
}

export async function getConsentHistory(
    organizationId: string,
    userId: string,
    limit = 50,
    store: ConsentStore = defaultConsentStore
): Promise<ConsentAuditEvent[]> {
    const boundedLimit = Math.min(200, Math.max(1, Math.floor(limit)));
    const rows = await store.listAuditHistory(organizationId, userId, boundedLimit);
    return rows.map((row) => ({
        id: String(row.id),
        organizationId: row.organization_id ? String(row.organization_id) : null,
        userId: String(row.user_id),
        category: row.category as ConsentCategory,
        action: row.action === 'granted' ? 'granted' : 'revoked',
        consentVersion: typeof row.consent_version === 'string' ? row.consent_version : DEFAULT_CONSENT_VERSION,
        policyVersion: typeof row.policy_version === 'string' ? row.policy_version : DEFAULT_POLICY_VERSION,
        createdAt: String(row.created_at),
    }));
}
