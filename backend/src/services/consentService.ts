/* ═══════════════════════════════════════════════════════════════════════════
   Q-Simutron — Customer Data Sharing & Explicit Consent Service
   Enforces explicit, per-category consent stored in Supabase with audit logs.
   Fail-closed: missing or revoked consent ALWAYS denies backend/AI access.
   ═══════════════════════════════════════════════════════════════════════════ */

import { supabaseAdmin } from '../middleware/auth.js';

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
    grantedAt: string | null;
    revokedAt: string | null;
    updatedAt: string | null;
}

const VALID_CATEGORY_SET = new Set<string>(CONSENT_CATEGORIES.map(c => c.category));

export function isValidConsentCategory(cat: string): cat is ConsentCategory {
    return VALID_CATEGORY_SET.has(cat);
}

export async function getConsentPreferences(
    organizationId: string,
    userId: string
): Promise<ConsentPreference[]> {
    const { data, error } = await supabaseAdmin
        .from('data_consent_preferences')
        .select('category, granted, granted_at, revoked_at, updated_at')
        .eq('organization_id', organizationId)
        .eq('user_id', userId);

    const byCategory = new Map<string, Record<string, any>>();
    if (!error && Array.isArray(data)) {
        for (const row of data) {
            byCategory.set(String(row.category), row);
        }
    }

    return CONSENT_CATEGORIES.map((meta) => {
        const row = byCategory.get(meta.category);
        return {
            category: meta.category,
            label: meta.label,
            description: meta.description,
            // Explicit opt-in required: never infer consent for unrecorded categories
            granted: row?.granted === true,
            grantedAt: row?.granted_at ?? null,
            revokedAt: row?.revoked_at ?? null,
            updatedAt: row?.updated_at ?? null,
        };
    });
}

export async function isConsentGranted(
    organizationId: string,
    userId: string,
    category: ConsentCategory
): Promise<boolean> {
    if (!organizationId || !userId || !isValidConsentCategory(category)) {
        return false;
    }
    const { data, error } = await supabaseAdmin
        .from('data_consent_preferences')
        .select('granted')
        .eq('organization_id', organizationId)
        .eq('user_id', userId)
        .eq('category', category)
        .maybeSingle();

    if (error || !data) {
        return false;
    }
    return data.granted === true;
}

export async function setConsentPreference(
    organizationId: string,
    userId: string,
    category: ConsentCategory,
    granted: boolean
): Promise<ConsentPreference> {
    const now = new Date().toISOString();
    const payload = {
        organization_id: organizationId,
        user_id: userId,
        category,
        granted,
        granted_at: granted ? now : null,
        revoked_at: granted ? null : now,
        updated_at: now,
    };

    const { data, error } = await supabaseAdmin
        .from('data_consent_preferences')
        .upsert(payload, { onConflict: 'organization_id,user_id,category' })
        .select('category, granted, granted_at, revoked_at, updated_at')
        .single();

    if (error || !data) {
        throw new Error(`Failed to persist consent preference: ${error?.message || 'unknown error'}`);
    }

    // Audit trail (never stores customer payload)
    await supabaseAdmin
        .from('data_consent_audit_log')
        .insert({
            organization_id: organizationId,
            user_id: userId,
            category,
            action: granted ? 'granted' : 'revoked',
        });

    const meta = CONSENT_CATEGORIES.find(c => c.category === category)!;
    return {
        category,
        label: meta.label,
        description: meta.description,
        granted: data.granted === true,
        grantedAt: data.granted_at ?? null,
        revokedAt: data.revoked_at ?? null,
        updatedAt: data.updated_at ?? null,
    };
}
