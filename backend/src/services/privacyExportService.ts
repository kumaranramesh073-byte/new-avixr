/* ═══════════════════════════════════════════════════════════════════════════
   Q-Simutron — Auditable Personal Data Export Service (Feature A)
   - Strictly enforces authenticated userId + organizationId + org-role boundaries
   - Fetches in bounded batches (never loads unlimited records into memory)
   - Recursively redacts secrets, hashes, tokens, API keys, and encrypted blobs
   - Stores export bundles in private storage (no public URLs) with SHA-256
     hashed, short-lived download tokens verified via timingSafeEqual
   ═══════════════════════════════════════════════════════════════════════════ */

import crypto from 'node:crypto';
import { supabaseAdmin } from '../middleware/auth.js';

export type ExportScope = 'personal' | 'personal_and_org';
export type ExportStatus = 'requested' | 'processing' | 'completed' | 'failed' | 'expired';

export const EXPORT_PAGE_SIZE = 100;
export const EXPORT_MAX_ROWS_PER_TABLE = 500;
export const EXPORT_TOKEN_TTL_MS = 15 * 60 * 1000; // 15 minutes
export const EXPORT_STORAGE_BUCKET = 'privacy-exports';

const SENSITIVE_KEY_PATTERN =
    /(password|passphrase|hash|secret|token|api_?key|access_?key|encrypted_|credential|service_?role|private_?key|signature|authorization|auth_?code|bearer|jwt|session_?key)/i;

export class ExportServiceError extends Error {
    readonly httpStatus: number;
    readonly code: string;

    constructor(httpStatus: number, code: string, message: string) {
        super(message);
        this.httpStatus = httpStatus;
        this.code = code;
    }
}

export interface PrivacyExportRecord {
    id: string;
    organizationId: string;
    userId: string;
    status: ExportStatus;
    scope: ExportScope;
    tokenHash: string | null;
    storagePath: string | null;
    downloadExpiresAt: string | null;
    downloadedAt: string | null;
    recordCounts: Record<string, number>;
    truncatedTables: string[];
    errorMessage: string | null;
    createdAt: string;
    completedAt: string | null;
}

export interface ExportTableQuery {
    table: string;
    select: string;
    filters: Array<{ column: string; value: string }>;
    orderColumn?: string;
}

export interface PrivacyExportStore {
    getMembershipRole(organizationId: string, userId: string): Promise<string | null>;
    fetchBoundedRows(query: ExportTableQuery, limit: number, offset: number): Promise<Array<Record<string, unknown>>>;
    saveExportArtifact(storagePath: string, payloadJson: string): Promise<void>;
    readExportArtifact(storagePath: string): Promise<string>;
    insertExportRequest(input: {
        id: string;
        organizationId: string;
        userId: string;
        status: ExportStatus;
        scope: ExportScope;
        createdAt: string;
    }): Promise<PrivacyExportRecord>;
    updateExportRequest(
        id: string,
        patch: Partial<{
            status: ExportStatus;
            tokenHash: string | null;
            storagePath: string | null;
            downloadExpiresAt: string | null;
            downloadedAt: string | null;
            recordCounts: Record<string, number>;
            truncatedTables: string[];
            errorMessage: string | null;
            completedAt: string | null;
        }>
    ): Promise<PrivacyExportRecord>;
    findExportById(id: string): Promise<PrivacyExportRecord | null>;
    consumeDownloadToken(exportId: string, tokenHash: string, nowIso: string): Promise<PrivacyExportRecord | null>;
    listExports(organizationId: string, userId: string, limit: number): Promise<PrivacyExportRecord[]>;
}

function hashDownloadToken(rawToken: string): string {
    return crypto.createHash('sha256').update(rawToken).digest('hex');
}

export function redactSensitiveFields<T>(value: T): T {
    if (value === null || value === undefined || typeof value !== 'object') {
        return value;
    }
    if (Array.isArray(value)) {
        return value.map((item) => redactSensitiveFields(item)) as unknown as T;
    }
    const out: Record<string, unknown> = {};
    for (const [key, val] of Object.entries(value as Record<string, unknown>)) {
        if (SENSITIVE_KEY_PATTERN.test(key)) {
            continue;
        }
        out[key] = redactSensitiveFields(val);
    }
    return out as T;
}

function mapExportRow(row: Record<string, any>): PrivacyExportRecord {
    return {
        id: String(row.id),
        organizationId: String(row.organization_id),
        userId: String(row.user_id),
        status: row.status as ExportStatus,
        scope: (row.scope === 'personal_and_org' ? 'personal_and_org' : 'personal') as ExportScope,
        tokenHash: row.token_hash ? String(row.token_hash) : null,
        storagePath: row.storage_path ? String(row.storage_path) : null,
        downloadExpiresAt: row.download_expires_at ? String(row.download_expires_at) : null,
        downloadedAt: row.downloaded_at ? String(row.downloaded_at) : null,
        recordCounts: (row.record_counts as Record<string, number>) || {},
        truncatedTables: Array.isArray(row.truncated_tables) ? row.truncated_tables.map(String) : [],
        errorMessage: row.error_message ? String(row.error_message) : null,
        createdAt: String(row.created_at),
        completedAt: row.completed_at ? String(row.completed_at) : null,
    };
}

class SupabasePrivacyExportStore implements PrivacyExportStore {
    async getMembershipRole(organizationId: string, userId: string): Promise<string | null> {
        const { data } = await supabaseAdmin
            .from('organization_memberships')
            .select('role')
            .eq('organization_id', organizationId)
            .eq('user_id', userId)
            .maybeSingle();
        return data?.role ? String(data.role) : null;
    }

    async fetchBoundedRows(
        query: ExportTableQuery,
        limit: number,
        offset: number
    ): Promise<Array<Record<string, unknown>>> {
        let q = supabaseAdmin.from(query.table).select(query.select);
        for (const f of query.filters) {
            q = q.eq(f.column, f.value);
        }
        if (query.orderColumn) {
            q = q.order(query.orderColumn, { ascending: false });
        }
        const { data, error } = await q.range(offset, offset + limit - 1);
        if (error) {
            if (error.code === '42P01' || error.code === 'PGRST205') {
                return [];
            }
            throw new Error(`Export query failed on ${query.table}: ${error.message}`);
        }
        return Array.isArray(data) ? (data as unknown as Array<Record<string, unknown>>) : [];
    }

    async saveExportArtifact(storagePath: string, payloadJson: string): Promise<void> {
        const { error } = await supabaseAdmin.storage
            .from(EXPORT_STORAGE_BUCKET)
            .upload(storagePath, Buffer.from(payloadJson, 'utf8'), {
                contentType: 'application/json',
                upsert: true,
            });
        if (error) {
            throw new Error(`Failed to store export artifact: ${error.message}`);
        }
    }

    async readExportArtifact(storagePath: string): Promise<string> {
        const { data, error } = await supabaseAdmin.storage
            .from(EXPORT_STORAGE_BUCKET)
            .download(storagePath);
        if (error || !data) {
            throw new Error(`Failed to read export artifact: ${error?.message || 'missing file'}`);
        }
        return await data.text();
    }

    async insertExportRequest(input: {
        id: string;
        organizationId: string;
        userId: string;
        status: ExportStatus;
        scope: ExportScope;
        createdAt: string;
    }): Promise<PrivacyExportRecord> {
        const { data, error } = await supabaseAdmin
            .from('privacy_export_requests')
            .insert({
                id: input.id,
                organization_id: input.organizationId,
                user_id: input.userId,
                status: input.status,
                scope: input.scope,
                created_at: input.createdAt,
            })
            .select('*')
            .single();

        if (error || !data) {
            throw new Error(`Failed to create export request: ${error?.message || 'unknown error'}`);
        }
        return mapExportRow(data);
    }

    async updateExportRequest(
        id: string,
        patch: Partial<{
            status: ExportStatus;
            tokenHash: string | null;
            storagePath: string | null;
            downloadExpiresAt: string | null;
            downloadedAt: string | null;
            recordCounts: Record<string, number>;
            truncatedTables: string[];
            errorMessage: string | null;
            completedAt: string | null;
        }>
    ): Promise<PrivacyExportRecord> {
        const dbPatch: Record<string, unknown> = {};
        if (patch.status !== undefined) dbPatch.status = patch.status;
        if (patch.tokenHash !== undefined) dbPatch.token_hash = patch.tokenHash;
        if (patch.storagePath !== undefined) dbPatch.storage_path = patch.storagePath;
        if (patch.downloadExpiresAt !== undefined) dbPatch.download_expires_at = patch.downloadExpiresAt;
        if (patch.downloadedAt !== undefined) dbPatch.downloaded_at = patch.downloadedAt;
        if (patch.recordCounts !== undefined) dbPatch.record_counts = patch.recordCounts;
        if (patch.truncatedTables !== undefined) dbPatch.truncated_tables = patch.truncatedTables;
        if (patch.errorMessage !== undefined) dbPatch.error_message = patch.errorMessage;
        if (patch.completedAt !== undefined) dbPatch.completed_at = patch.completedAt;

        const { data, error } = await supabaseAdmin
            .from('privacy_export_requests')
            .update(dbPatch)
            .eq('id', id)
            .select('*')
            .single();

        if (error || !data) {
            throw new Error(`Failed to update export request: ${error?.message || 'unknown error'}`);
        }
        return mapExportRow(data);
    }

    async findExportById(id: string): Promise<PrivacyExportRecord | null> {
        const { data, error } = await supabaseAdmin
            .from('privacy_export_requests')
            .select('*')
            .eq('id', id)
            .maybeSingle();

        if (error || !data) return null;
        return mapExportRow(data);
    }

    async consumeDownloadToken(
        exportId: string,
        tokenHash: string,
        nowIso: string
    ): Promise<PrivacyExportRecord | null> {
        const { data, error } = await supabaseAdmin
            .from('privacy_export_requests')
            .update({ downloaded_at: nowIso })
            .eq('id', exportId)
            .eq('status', 'completed')
            .is('downloaded_at', null)
            .eq('token_hash', tokenHash)
            .gt('download_expires_at', nowIso)
            .select('*')
            .maybeSingle();

        if (error || !data) return null;
        return mapExportRow(data);
    }

    async listExports(organizationId: string, userId: string, limit: number): Promise<PrivacyExportRecord[]> {
        const { data, error } = await supabaseAdmin
            .from('privacy_export_requests')
            .select('*')
            .eq('organization_id', organizationId)
            .eq('user_id', userId)
            .order('created_at', { ascending: false })
            .limit(limit);

        if (error || !Array.isArray(data)) return [];
        return data.map(mapExportRow);
    }
}

export class PrivacyExportService {
    private readonly store: PrivacyExportStore;
    private readonly pageSize: number;
    private readonly maxRowsPerTable: number;
    private readonly tokenTtlMs: number;

    constructor(
        options: {
            store?: PrivacyExportStore;
            pageSize?: number;
            maxRowsPerTable?: number;
            tokenTtlMs?: number;
        } = {}
    ) {
        this.store = options.store ?? new SupabasePrivacyExportStore();
        this.pageSize = options.pageSize ?? EXPORT_PAGE_SIZE;
        this.maxRowsPerTable = options.maxRowsPerTable ?? EXPORT_MAX_ROWS_PER_TABLE;
        this.tokenTtlMs = options.tokenTtlMs ?? EXPORT_TOKEN_TTL_MS;
    }

    private buildExportQueries(
        organizationId: string,
        userId: string,
        scope: ExportScope
    ): ExportTableQuery[] {
        const queries: ExportTableQuery[] = [
            {
                table: 'user_profiles',
                select: 'id, email, full_name, role, default_organization_id, created_at, updated_at',
                filters: [{ column: 'id', value: userId }],
            },
            {
                table: 'organization_memberships',
                select: 'organization_id, user_id, role, created_at',
                filters: [
                    { column: 'organization_id', value: organizationId },
                    { column: 'user_id', value: userId },
                ],
            },
            {
                table: 'business_dna_profiles',
                select: 'id, company_name, company_website, company_description, industry, team_size, goals, is_active, created_at, updated_at',
                filters: [{ column: 'user_id', value: userId }],
                orderColumn: 'updated_at',
            },
            {
                table: 'sessions',
                select: 'id, organization_id, user_id, query, agent_mode, status, progress, created_at, updated_at',
                filters: [
                    { column: 'organization_id', value: organizationId },
                    { column: 'user_id', value: userId },
                ],
                orderColumn: 'created_at',
            },
            {
                table: 'simulations',
                select: 'id, organization_id, user_id, simulation_type, title, market_score, competitor_threat, volatility_index, composite_score, decision_rank, summary, created_at',
                filters: [
                    { column: 'organization_id', value: organizationId },
                    { column: 'user_id', value: userId },
                ],
                orderColumn: 'created_at',
            },
            {
                table: 'query_history',
                select: 'id, organization_id, user_id, session_id, query, intent, decision_rank, composite_score, created_at',
                filters: [
                    { column: 'organization_id', value: organizationId },
                    { column: 'user_id', value: userId },
                ],
                orderColumn: 'created_at',
            },
            {
                table: 'data_consent_preferences',
                select: 'category, granted, consent_version, policy_version, granted_at, revoked_at, updated_at',
                filters: [
                    { column: 'organization_id', value: organizationId },
                    { column: 'user_id', value: userId },
                ],
            },
            {
                table: 'data_consent_audit_log',
                select: 'id, category, action, consent_version, policy_version, created_at',
                filters: [
                    { column: 'organization_id', value: organizationId },
                    { column: 'user_id', value: userId },
                ],
                orderColumn: 'created_at',
            },
            {
                table: 'legal_document_acceptances',
                select: 'id, document_type, document_version, acceptance_source, accepted_at',
                filters: [{ column: 'user_id', value: userId }],
                orderColumn: 'accepted_at',
            },
            {
                table: 'uploaded_files',
                select: 'id, organization_id, user_id, original_filename, mime_type, size_bytes, status, created_at',
                filters: [
                    { column: 'organization_id', value: organizationId },
                    { column: 'user_id', value: userId },
                ],
                orderColumn: 'created_at',
            },
            {
                table: 'ingested_documents',
                // Safe metadata ONLY — never storage_path or raw extracted content
                select: 'id, organization_id, owner_user_id, original_filename, mime_type, document_type, file_size_bytes, processing_status, section_count, character_count, created_at, updated_at',
                filters: [
                    { column: 'organization_id', value: organizationId },
                    { column: 'owner_user_id', value: userId },
                ],
                orderColumn: 'created_at',
            },
            {
                table: 'oauth_integrations',
                // Safe metadata ONLY — never select encrypted_tokens
                select: 'provider, status, scopes, account_email, revoked_at, updated_at',
                filters: [
                    { column: 'organization_id', value: organizationId },
                    { column: 'user_id', value: userId },
                ],
            },
        ];

        if (scope === 'personal_and_org') {
            queries.push(
                {
                    table: 'competitor_intelligence',
                    select: 'id, organization_id, competitor_name, website_url, industry, competitor_type, threat_score, created_at, updated_at',
                    filters: [{ column: 'organization_id', value: organizationId }],
                    orderColumn: 'updated_at',
                },
                {
                    table: 'enterprise_connectors',
                    // Safe metadata ONLY — matches schema column `name` (never encrypted_credentials)
                    select: 'id, organization_id, connector_type, name, status, created_at, updated_at',
                    filters: [{ column: 'organization_id', value: organizationId }],
                    orderColumn: 'updated_at',
                }
            );
        }

        return queries;
    }

    async requestAndBuildExport(params: {
        organizationId: string;
        userId: string;
        scope?: ExportScope;
    }): Promise<{
        exportRequest: Omit<PrivacyExportRecord, 'tokenHash' | 'storagePath'>;
        downloadToken: string;
    }> {
        const scope: ExportScope = params.scope === 'personal_and_org' ? 'personal_and_org' : 'personal';

        if (scope === 'personal_and_org') {
            const role = await this.store.getMembershipRole(params.organizationId, params.userId);
            if (role !== 'owner' && role !== 'admin') {
                throw new ExportServiceError(
                    403,
                    'ORG_ADMIN_REQUIRED',
                    'Organization-wide export requires owner or admin membership.'
                );
            }
        }

        const exportId = crypto.randomUUID();
        const createdAt = new Date().toISOString();
        await this.store.insertExportRequest({
            id: exportId,
            organizationId: params.organizationId,
            userId: params.userId,
            status: 'processing',
            scope,
            createdAt,
        });

        try {
            const queries = this.buildExportQueries(params.organizationId, params.userId, scope);
            const sections: Record<string, Array<Record<string, unknown>>> = {};
            const recordCounts: Record<string, number> = {};
            const truncatedTables: string[] = [];

            for (const q of queries) {
                const collected: Array<Record<string, unknown>> = [];
                let offset = 0;

                while (collected.length < this.maxRowsPerTable) {
                    const remaining = this.maxRowsPerTable - collected.length;
                    const batchLimit = remaining <= this.pageSize ? remaining + 1 : this.pageSize;
                    const batch = await this.store.fetchBoundedRows(q, batchLimit, offset);

                    if (batch.length === 0) break;

                    const hasMoreBeyondCap = batch.length > remaining;
                    const take = hasMoreBeyondCap ? batch.slice(0, remaining) : batch;
                    for (const row of take) {
                        collected.push(redactSensitiveFields(row));
                    }

                    if (hasMoreBeyondCap) {
                        truncatedTables.push(q.table);
                        break;
                    }
                    if (batch.length < batchLimit) {
                        break;
                    }
                    offset += batch.length;
                }

                sections[q.table] = collected;
                recordCounts[q.table] = collected.length;
            }

            const exportBundle = {
                exportId,
                generatedAt: new Date().toISOString(),
                userId: params.userId,
                organizationId: params.organizationId,
                scope,
                maxRowsPerTable: this.maxRowsPerTable,
                truncatedTables,
                recordCounts,
                data: sections,
            };

            const storagePath = `${params.organizationId}/exports/${exportId}.json`;
            await this.store.saveExportArtifact(storagePath, JSON.stringify(exportBundle, null, 2));

            const rawToken = crypto.randomBytes(32).toString('base64url');
            const tokenHash = hashDownloadToken(rawToken);
            const expiresAt = new Date(Date.now() + this.tokenTtlMs).toISOString();
            const completedAt = new Date().toISOString();

            const completed = await this.store.updateExportRequest(exportId, {
                status: 'completed',
                tokenHash,
                storagePath,
                downloadExpiresAt: expiresAt,
                recordCounts,
                truncatedTables,
                completedAt,
            });

            const { tokenHash: _th, storagePath: _sp, ...safeRecord } = completed;
            return { exportRequest: safeRecord, downloadToken: rawToken };
        } catch (err: any) {
            await this.store
                .updateExportRequest(exportId, {
                    status: 'failed',
                    errorMessage: err?.message || 'Export failed',
                })
                .catch(() => {});
            throw err;
        }
    }

    async downloadExport(params: {
        exportId: string;
        organizationId: string;
        userId: string;
        rawToken: string;
    }): Promise<{ filename: string; payloadJson: string }> {
        const record = await this.store.findExportById(params.exportId);
        if (!record) {
            throw new ExportServiceError(404, 'EXPORT_NOT_FOUND', 'Export request not found.');
        }

        // Strict user & organization boundary enforcement
        if (record.userId !== params.userId || record.organizationId !== params.organizationId) {
            throw new ExportServiceError(403, 'EXPORT_FORBIDDEN', 'You are not authorized to access this export.');
        }

        if (!params.rawToken) {
            throw new ExportServiceError(401, 'TOKEN_REQUIRED', 'Download token is required.');
        }

        if (record.status !== 'completed' || !record.tokenHash || !record.storagePath) {
            throw new ExportServiceError(409, 'EXPORT_NOT_READY', 'Export is not available for download.');
        }

        if (record.downloadedAt) {
            throw new ExportServiceError(409, 'EXPORT_TOKEN_ALREADY_USED', 'Export download token has already been used.');
        }

        const nowIso = new Date().toISOString();
        if (!record.downloadExpiresAt || Date.parse(record.downloadExpiresAt) <= Date.now()) {
            await this.store.updateExportRequest(record.id, { status: 'expired' }).catch(() => {});
            throw new ExportServiceError(410, 'EXPORT_EXPIRED', 'Download token has expired. Request a new export.');
        }

        const presentedHash = Buffer.from(hashDownloadToken(params.rawToken), 'hex');
        const storedHash = Buffer.from(record.tokenHash, 'hex');
        if (presentedHash.length !== storedHash.length || !crypto.timingSafeEqual(presentedHash, storedHash)) {
            throw new ExportServiceError(403, 'INVALID_DOWNLOAD_TOKEN', 'Invalid export download token.');
        }

        // Single-use atomic consumption prevents concurrent replay within the TTL window
        const consumed = await this.store.consumeDownloadToken(record.id, record.tokenHash, nowIso);
        if (!consumed) {
            throw new ExportServiceError(409, 'EXPORT_TOKEN_ALREADY_USED', 'Export download token has already been used or expired.');
        }

        const payloadJson = await this.store.readExportArtifact(record.storagePath);

        return {
            filename: `qsimutron-export-${record.id}.json`,
            payloadJson,
        };
    }

    async listExports(
        organizationId: string,
        userId: string,
        limit = 20
    ): Promise<Array<Omit<PrivacyExportRecord, 'tokenHash' | 'storagePath'>>> {
        const rows = await this.store.listExports(organizationId, userId, Math.min(50, Math.max(1, limit)));
        return rows.map(({ tokenHash: _th, storagePath: _sp, ...safe }) => safe);
    }
}

export const defaultPrivacyExportService = new PrivacyExportService();
