/* ═══════════════════════════════════════════════════════════════════════════
   Q-Simutron — Legal Document Version & Acceptance Tracking Service
   Tracks authenticated user acceptances of Terms of Service and Privacy Policy
   by explicit document version. Never invents legal prose, never silently
   backfills acceptance on version bumps, and never treats Terms acceptance as
   blanket consent for unrelated data processing.
   ═══════════════════════════════════════════════════════════════════════════ */

import { supabaseAdmin } from '../middleware/auth.js';

export type LegalDocumentType = 'terms_of_service' | 'privacy_policy';

export interface LegalDocumentVersion {
    documentType: LegalDocumentType;
    version: string;
    title: string;
    effectiveAt: string;
    isCurrent: boolean;
    requiresReacceptance: boolean;
}

export interface LegalAcceptanceRecord {
    id: string;
    userId: string;
    organizationId: string | null;
    documentType: LegalDocumentType;
    documentVersion: string;
    acceptanceSource: string;
    acceptedAt: string;
}

export interface LegalDocumentStatusItem {
    documentType: LegalDocumentType;
    currentVersion: string;
    title: string;
    effectiveAt: string;
    acceptedVersion: string | null;
    acceptedAt: string | null;
    accepted: boolean;
    reacceptanceRequired: boolean;
}

export interface LegalAcceptanceStatus {
    documents: LegalDocumentStatusItem[];
    allCurrentAccepted: boolean;
    reacceptanceRequired: boolean;
    note: string;
}

export interface LegalAcceptanceStore {
    getCurrentVersions(): Promise<LegalDocumentVersion[]>;
    getVersion(documentType: LegalDocumentType, version: string): Promise<LegalDocumentVersion | null>;
    publishVersion(input: {
        documentType: LegalDocumentType;
        version: string;
        title: string;
        effectiveAt: string;
        requiresReacceptance: boolean;
    }): Promise<LegalDocumentVersion>;
    listUserAcceptances(userId: string): Promise<LegalAcceptanceRecord[]>;
    recordAcceptance(input: {
        userId: string;
        organizationId: string | null;
        documentType: LegalDocumentType;
        documentVersion: string;
        acceptanceSource: string;
        acceptedAt: string;
    }): Promise<LegalAcceptanceRecord>;
}

const DEFAULT_DOCUMENT_VERSIONS: Record<LegalDocumentType, LegalDocumentVersion> = {
    terms_of_service: {
        documentType: 'terms_of_service',
        version: '1.0',
        title: 'Terms of Service (Pending Legal Counsel Final Text)',
        effectiveAt: '2026-01-01T00:00:00.000Z',
        isCurrent: true,
        requiresReacceptance: true,
    },
    privacy_policy: {
        documentType: 'privacy_policy',
        version: '1.0',
        title: 'Privacy Policy (Pending Legal Counsel Final Text)',
        effectiveAt: '2026-01-01T00:00:00.000Z',
        isCurrent: true,
        requiresReacceptance: true,
    },
};

export function isValidLegalDocumentType(value: unknown): value is LegalDocumentType {
    return value === 'terms_of_service' || value === 'privacy_policy';
}

function mapVersionRow(row: Record<string, any>): LegalDocumentVersion {
    return {
        documentType: row.document_type as LegalDocumentType,
        version: String(row.version),
        title: String(row.title),
        effectiveAt: String(row.effective_at),
        isCurrent: row.is_current === true,
        requiresReacceptance: row.requires_reacceptance !== false,
    };
}

function mapAcceptanceRow(row: Record<string, any>): LegalAcceptanceRecord {
    return {
        id: String(row.id),
        userId: String(row.user_id),
        organizationId: row.organization_id ? String(row.organization_id) : null,
        documentType: row.document_type as LegalDocumentType,
        documentVersion: String(row.document_version),
        acceptanceSource: String(row.acceptance_source || 'web_ui'),
        acceptedAt: String(row.accepted_at),
    };
}

class SupabaseLegalAcceptanceStore implements LegalAcceptanceStore {
    async getCurrentVersions(): Promise<LegalDocumentVersion[]> {
        const { data, error } = await supabaseAdmin
            .from('legal_document_versions')
            .select('document_type, version, title, effective_at, is_current, requires_reacceptance')
            .eq('is_current', true);

        if (error || !Array.isArray(data) || data.length === 0) {
            return [
                DEFAULT_DOCUMENT_VERSIONS.terms_of_service,
                DEFAULT_DOCUMENT_VERSIONS.privacy_policy,
            ];
        }

        const byType = new Map<LegalDocumentType, LegalDocumentVersion>();
        for (const row of data) {
            if (isValidLegalDocumentType(row.document_type)) {
                byType.set(row.document_type, mapVersionRow(row));
            }
        }

        return (['terms_of_service', 'privacy_policy'] as const).map(
            (docType) => byType.get(docType) ?? DEFAULT_DOCUMENT_VERSIONS[docType]
        );
    }

    async getVersion(documentType: LegalDocumentType, version: string): Promise<LegalDocumentVersion | null> {
        const { data, error } = await supabaseAdmin
            .from('legal_document_versions')
            .select('document_type, version, title, effective_at, is_current, requires_reacceptance')
            .eq('document_type', documentType)
            .eq('version', version)
            .maybeSingle();

        if (!error && data) {
            return mapVersionRow(data);
        }

        const def = DEFAULT_DOCUMENT_VERSIONS[documentType];
        if (def.version === version) {
            return def;
        }
        return null;
    }

    async publishVersion(input: {
        documentType: LegalDocumentType;
        version: string;
        title: string;
        effectiveAt: string;
        requiresReacceptance: boolean;
    }): Promise<LegalDocumentVersion> {
        const rpcRes = await supabaseAdmin.rpc('publish_legal_document_version', {
            p_document_type: input.documentType,
            p_version: input.version,
            p_title: input.title,
            p_effective_at: input.effectiveAt,
            p_requires_reacceptance: input.requiresReacceptance,
        });

        if (!rpcRes.error && rpcRes.data) {
            return mapVersionRow(rpcRes.data as Record<string, any>);
        }

        const isRpcMissing =
            rpcRes.error?.code === 'PGRST202' ||
            /could not find the function/i.test(rpcRes.error?.message || '');
        if (rpcRes.error && !isRpcMissing) {
            throw new Error(`Failed to publish legal document version: ${rpcRes.error.message}`);
        }

        // Fallback when migration 015 RPC is not yet applied
        await supabaseAdmin
            .from('legal_document_versions')
            .update({ is_current: false })
            .eq('document_type', input.documentType)
            .eq('is_current', true);

        const { data, error } = await supabaseAdmin
            .from('legal_document_versions')
            .upsert(
                {
                    document_type: input.documentType,
                    version: input.version,
                    title: input.title,
                    effective_at: input.effectiveAt,
                    is_current: true,
                    requires_reacceptance: input.requiresReacceptance,
                },
                { onConflict: 'document_type,version' }
            )
            .select('document_type, version, title, effective_at, is_current, requires_reacceptance')
            .single();

        if (error || !data) {
            throw new Error(`Failed to publish legal document version: ${error?.message || 'unknown error'}`);
        }
        return mapVersionRow(data);
    }

    async listUserAcceptances(userId: string): Promise<LegalAcceptanceRecord[]> {
        const { data, error } = await supabaseAdmin
            .from('legal_document_acceptances')
            .select('id, user_id, organization_id, document_type, document_version, acceptance_source, accepted_at')
            .eq('user_id', userId)
            .order('accepted_at', { ascending: false });

        if (error || !Array.isArray(data)) {
            return [];
        }
        return data.map(mapAcceptanceRow);
    }

    async recordAcceptance(input: {
        userId: string;
        organizationId: string | null;
        documentType: LegalDocumentType;
        documentVersion: string;
        acceptanceSource: string;
        acceptedAt: string;
    }): Promise<LegalAcceptanceRecord> {
        const { data, error } = await supabaseAdmin
            .from('legal_document_acceptances')
            .upsert(
                {
                    user_id: input.userId,
                    organization_id: input.organizationId,
                    document_type: input.documentType,
                    document_version: input.documentVersion,
                    acceptance_source: input.acceptanceSource,
                    accepted_at: input.acceptedAt,
                },
                { onConflict: 'user_id,document_type,document_version' }
            )
            .select('id, user_id, organization_id, document_type, document_version, acceptance_source, accepted_at')
            .single();

        if (error || !data) {
            throw new Error(`Failed to record legal acceptance: ${error?.message || 'unknown error'}`);
        }
        return mapAcceptanceRow(data);
    }
}

export const defaultLegalAcceptanceStore = new SupabaseLegalAcceptanceStore();

export async function getLegalAcceptanceStatus(
    userId: string,
    store: LegalAcceptanceStore = defaultLegalAcceptanceStore
): Promise<LegalAcceptanceStatus> {
    const [versions, acceptances] = await Promise.all([
        store.getCurrentVersions(),
        store.listUserAcceptances(userId),
    ]);

    const documents: LegalDocumentStatusItem[] = versions.map((ver) => {
        const matchingCurrent = acceptances.find(
            (a) => a.documentType === ver.documentType && a.documentVersion === ver.version
        );
        const latestAny = acceptances.find((a) => a.documentType === ver.documentType) ?? null;

        const acceptedCurrent = Boolean(matchingCurrent);
        const reacceptanceRequired = !acceptedCurrent;

        return {
            documentType: ver.documentType,
            currentVersion: ver.version,
            title: ver.title,
            effectiveAt: ver.effectiveAt,
            acceptedVersion: matchingCurrent?.documentVersion ?? latestAny?.documentVersion ?? null,
            acceptedAt: matchingCurrent?.acceptedAt ?? latestAny?.acceptedAt ?? null,
            accepted: acceptedCurrent,
            reacceptanceRequired,
        };
    });

    const reacceptanceRequired = documents.some((d) => d.reacceptanceRequired);
    return {
        documents,
        allCurrentAccepted: !reacceptanceRequired,
        reacceptanceRequired,
        note: 'Document acceptance tracks Terms/Privacy versions separately and does not grant AI data-sharing consent.',
    };
}

export async function acceptLegalDocument(
    params: {
        userId: string;
        organizationId: string | null;
        documentType: LegalDocumentType;
        documentVersion: string;
        acceptanceSource?: string;
    },
    store: LegalAcceptanceStore = defaultLegalAcceptanceStore
): Promise<LegalAcceptanceRecord> {
    const cleanVersion = params.documentVersion.trim();
    if (!cleanVersion || cleanVersion.length > 32) {
        throw new Error('Invalid documentVersion.');
    }

    const versionRecord = await store.getVersion(params.documentType, cleanVersion);
    if (!versionRecord) {
        throw new Error(`Unknown version '${cleanVersion}' for ${params.documentType}.`);
    }

    return await store.recordAcceptance({
        userId: params.userId,
        organizationId: params.organizationId,
        documentType: params.documentType,
        documentVersion: cleanVersion,
        acceptanceSource: (params.acceptanceSource || 'web_ui').trim().slice(0, 64) || 'web_ui',
        acceptedAt: new Date().toISOString(),
    });
}

export async function publishLegalDocumentVersion(
    params: {
        documentType: LegalDocumentType;
        version: string;
        title: string;
        effectiveAt?: string;
        requiresReacceptance?: boolean;
    },
    store: LegalAcceptanceStore = defaultLegalAcceptanceStore
): Promise<LegalDocumentVersion> {
    const version = params.version.trim();
    const title = params.title.trim();
    if (!version || version.length > 32) {
        throw new Error('version must be 1-32 characters.');
    }
    if (!title || title.length > 200) {
        throw new Error('title must be 1-200 characters.');
    }

    return await store.publishVersion({
        documentType: params.documentType,
        version,
        title,
        effectiveAt: params.effectiveAt || new Date().toISOString(),
        requiresReacceptance: params.requiresReacceptance !== false,
    });
}
