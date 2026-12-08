/* ═══════════════════════════════════════════════════════════════════════════
   Q-Simutron — Auditable Account & Data Deletion Request Service (Feature B)
   - Uses monotonically increasing `retry_count` as the durable fencing
     generation across claim, checkpoints, pre-step lease verification, and
     final status updates (LeaseLostError aborts stale workers cleanly)
   - Retry accounting model: `maxRetries` = retries allowed AFTER the initial
     execution attempt (initial = 0, retry 1 = 1, ..., exhausted at >= maxRetries)
   - Durable per-table checkpoints + storage cleanup BEFORE DB metadata delete
   ═══════════════════════════════════════════════════════════════════════════ */

import crypto from 'node:crypto';
import { supabaseAdmin } from '../middleware/auth.js';

export type DeletionScope = 'user_only' | 'user_and_org';
export type DeletionRequestStatus =
    | 'requested'
    | 'pending_review'
    | 'processing'
    | 'partial_failure'
    | 'failed'
    | 'manual_review_required'
    | 'completed'
    | 'rejected';

export const DELETION_LEASE_TTL_MS = 15 * 60 * 1000; // 15 minutes conservative stale threshold
export const DEFAULT_MAX_DELETION_RETRIES = 3;

export interface RetentionException {
    category: string;
    tables: string[];
    reason: string;
}

export const DOCUMENTED_RETENTION_EXCEPTIONS: RetentionException[] = [
    {
        category: 'billing_and_tax_records',
        tables: ['billing_subscriptions', 'payment_transactions', 'payment_webhook_events'],
        reason: 'Retained per financial/tax accounting obligations; retention period pending legal-owner sign-off.',
    },
    {
        category: 'quota_and_security_integrity',
        tables: ['free_simulation_usage', 'free_simulation_ledger'],
        reason: 'Retained to prevent repeated free-tier quota reset abuse.',
    },
    {
        category: 'compliance_audit_trails',
        tables: ['data_consent_audit_log', 'legal_document_acceptances', 'privacy_deletion_logs', 'privacy_deletion_requests'],
        reason: 'Immutable non-payload audit logs proving consent, legal acceptance, and deletion execution.',
    },
];

export class DeletionServiceError extends Error {
    readonly httpStatus: number;
    readonly code: string;

    constructor(httpStatus: number, code: string, message: string) {
        super(message);
        this.httpStatus = httpStatus;
        this.code = code;
    }
}

export class LeaseLostError extends DeletionServiceError {
    constructor(message = 'Worker lost lease ownership (fenced by newer generation).') {
        super(409, 'LEASE_LOST', message);
    }
}

export class DuplicateActiveDeletionError extends Error {
    readonly constraintName: string;

    constructor(constraintName: string) {
        super(`Duplicate deletion request conflict (${constraintName})`);
        this.constraintName = constraintName;
    }
}

export interface DeletionCheckpointEntry {
    status: 'completed' | 'failed';
    completedAt?: string;
    failedAt?: string;
    errorCode?: string;
    skippedReason?: string;
    details?: Record<string, unknown>;
}

export type DeletionCheckpointMap = Record<string, DeletionCheckpointEntry>;

export interface StorageObjectTarget {
    bucket: 'customer-uploads' | 'privacy-exports';
    storagePath: string;
    ownerUserId: string | null;
    organizationId: string;
    sourceTable: 'uploaded_files' | 'ingested_documents' | 'privacy_export_requests';
}

export interface PrivacyDeletionRequestRecord {
    id: string;
    organizationId: string;
    userId: string;
    idempotencyKey: string | null;
    scope: DeletionScope;
    status: DeletionRequestStatus;
    reason: string | null;
    reviewerUserId: string | null;
    reviewNote: string | null;
    retentionExceptions: RetentionException[];
    executionSummary: Record<string, unknown>;
    checkpoints: DeletionCheckpointMap;
    processingStartedAt: string | null;
    leaseExpiresAt: string | null;
    retryCount: number;
    maxRetries: number;
    requestedAt: string;
    reviewedAt: string | null;
    completedAt: string | null;
    updatedAt: string;
}

export interface StepDeletionOutcome {
    deleted: boolean;
    skipped?: boolean;
    errorCode?: string;
    failedAt?: string;
}

export interface PrivacyDeletionStore {
    listMemberships(organizationId: string): Promise<Array<{ userId: string; role: string }>>;
    findByIdempotencyKey(
        organizationId: string,
        userId: string,
        idempotencyKey: string
    ): Promise<PrivacyDeletionRequestRecord | null>;
    findActiveRequest(organizationId: string, userId: string): Promise<PrivacyDeletionRequestRecord | null>;
    findById(requestId: string): Promise<PrivacyDeletionRequestRecord | null>;
    listByUser(organizationId: string, userId: string, limit: number): Promise<PrivacyDeletionRequestRecord[]>;
    createRequest(input: {
        id: string;
        organizationId: string;
        userId: string;
        idempotencyKey: string | null;
        scope: DeletionScope;
        status: DeletionRequestStatus;
        reason: string | null;
        retentionExceptions: RetentionException[];
        maxRetries: number;
        nowIso: string;
    }): Promise<PrivacyDeletionRequestRecord>;
    claimForReview(input: {
        requestId: string;
        nextStatus: 'processing' | 'rejected';
        allowedFromStatuses: DeletionRequestStatus[];
        reviewerUserId: string;
        reviewNote: string;
        nowIso: string;
        leaseExpiresIso: string | null;
    }): Promise<PrivacyDeletionRequestRecord | null>;
    reclaimStaleProcessing(input: {
        requestId: string;
        reviewerUserId: string;
        reviewNote: string;
        nowIso: string;
        leaseExpiresIso: string;
    }): Promise<PrivacyDeletionRequestRecord | null>;
    escalateToManualReview(input: {
        requestId: string;
        reviewerUserId: string;
        reviewNote: string;
        nowIso: string;
    }): Promise<PrivacyDeletionRequestRecord | null>;
    verifyLeaseOwnership(requestId: string, expectedGeneration: number, nowIso: string): Promise<boolean>;
    saveCheckpoints(
        requestId: string,
        expectedGeneration: number,
        checkpoints: DeletionCheckpointMap,
        updatedAt: string
    ): Promise<boolean>;
    updateRequestFenced(
        id: string,
        expectedGeneration: number,
        patch: Partial<{
            status: DeletionRequestStatus;
            reviewerUserId: string | null;
            reviewNote: string | null;
            executionSummary: Record<string, unknown>;
            checkpoints: DeletionCheckpointMap;
            leaseExpiresAt: string | null;
            reviewedAt: string | null;
            completedAt: string | null;
            updatedAt: string;
        }>
    ): Promise<PrivacyDeletionRequestRecord | null>;
    listOwnedStorageObjects(input: {
        organizationId: string;
        userId: string;
        scope: DeletionScope;
    }): Promise<StorageObjectTarget[]>;
    removeStorageObjects(bucket: 'customer-uploads' | 'privacy-exports', paths: string[]): Promise<void>;
    resolveOwnedSessionIds(organizationId: string, userId: string): Promise<string[]>;
    deleteTableRecords(input: {
        table: string;
        organizationId: string;
        userId: string;
        scope: DeletionScope;
        ownedSessionIds?: string[];
    }): Promise<void>;
    insertDeletionAuditLog(input: {
        organizationId: string;
        userId: string;
        status: 'completed' | 'partial_failure' | 'failed';
        summary: Record<string, unknown>;
    }): Promise<void>;
}

const CLAIMABLE_INITIAL_STATUSES: DeletionRequestStatus[] = ['requested', 'pending_review'];
const CLAIMABLE_RETRY_STATUSES: DeletionRequestStatus[] = ['partial_failure', 'failed'];
const CLAIMABLE_FOR_REJECTION: DeletionRequestStatus[] = [
    'requested',
    'pending_review',
    'partial_failure',
    'failed',
];

function isValidScopedStoragePath(storagePath: string, organizationId: string): boolean {
    if (!storagePath || storagePath.includes('..') || storagePath.includes('\\')) {
        return false;
    }
    return storagePath.startsWith(`${organizationId}/`);
}

function mapDeletionRow(row: Record<string, any>): PrivacyDeletionRequestRecord {
    return {
        id: String(row.id),
        organizationId: String(row.organization_id),
        userId: String(row.user_id),
        idempotencyKey: row.idempotency_key ? String(row.idempotency_key) : null,
        scope: (row.scope === 'user_and_org' ? 'user_and_org' : 'user_only') as DeletionScope,
        status: row.status as DeletionRequestStatus,
        reason: row.reason ? String(row.reason) : null,
        reviewerUserId: row.reviewer_user_id ? String(row.reviewer_user_id) : null,
        reviewNote: row.review_note ? String(row.review_note) : null,
        retentionExceptions: Array.isArray(row.retention_exceptions) ? row.retention_exceptions : [],
        executionSummary: (row.execution_summary as Record<string, unknown>) || {},
        checkpoints: (row.checkpoints as DeletionCheckpointMap) || {},
        processingStartedAt: row.processing_started_at ? String(row.processing_started_at) : null,
        leaseExpiresAt: row.lease_expires_at ? String(row.lease_expires_at) : null,
        retryCount: Number(row.retry_count ?? 0),
        maxRetries: Number(row.max_retries ?? DEFAULT_MAX_DELETION_RETRIES),
        requestedAt: String(row.requested_at),
        reviewedAt: row.reviewed_at ? String(row.reviewed_at) : null,
        completedAt: row.completed_at ? String(row.completed_at) : null,
        updatedAt: String(row.updated_at),
    };
}

class SupabasePrivacyDeletionStore implements PrivacyDeletionStore {
    async listMemberships(organizationId: string): Promise<Array<{ userId: string; role: string }>> {
        const { data } = await supabaseAdmin
            .from('organization_memberships')
            .select('user_id, role')
            .eq('organization_id', organizationId);
        return (data || []).map((r: any) => ({ userId: String(r.user_id), role: String(r.role) }));
    }

    async findByIdempotencyKey(
        organizationId: string,
        userId: string,
        idempotencyKey: string
    ): Promise<PrivacyDeletionRequestRecord | null> {
        const { data } = await supabaseAdmin
            .from('privacy_deletion_requests')
            .select('*')
            .eq('organization_id', organizationId)
            .eq('user_id', userId)
            .eq('idempotency_key', idempotencyKey)
            .maybeSingle();
        return data ? mapDeletionRow(data) : null;
    }

    async findActiveRequest(organizationId: string, userId: string): Promise<PrivacyDeletionRequestRecord | null> {
        const { data } = await supabaseAdmin
            .from('privacy_deletion_requests')
            .select('*')
            .eq('organization_id', organizationId)
            .eq('user_id', userId)
            .in('status', ['requested', 'pending_review', 'processing'])
            .order('requested_at', { ascending: false })
            .limit(1)
            .maybeSingle();
        return data ? mapDeletionRow(data) : null;
    }

    async findById(requestId: string): Promise<PrivacyDeletionRequestRecord | null> {
        const { data } = await supabaseAdmin
            .from('privacy_deletion_requests')
            .select('*')
            .eq('id', requestId)
            .maybeSingle();
        return data ? mapDeletionRow(data) : null;
    }

    async listByUser(organizationId: string, userId: string, limit: number): Promise<PrivacyDeletionRequestRecord[]> {
        const { data } = await supabaseAdmin
            .from('privacy_deletion_requests')
            .select('*')
            .eq('organization_id', organizationId)
            .eq('user_id', userId)
            .order('requested_at', { ascending: false })
            .limit(limit);
        return Array.isArray(data) ? data.map(mapDeletionRow) : [];
    }

    async createRequest(input: {
        id: string;
        organizationId: string;
        userId: string;
        idempotencyKey: string | null;
        scope: DeletionScope;
        status: DeletionRequestStatus;
        reason: string | null;
        retentionExceptions: RetentionException[];
        maxRetries: number;
        nowIso: string;
    }): Promise<PrivacyDeletionRequestRecord> {
        const { data, error } = await supabaseAdmin
            .from('privacy_deletion_requests')
            .insert({
                id: input.id,
                organization_id: input.organizationId,
                user_id: input.userId,
                idempotency_key: input.idempotencyKey,
                scope: input.scope,
                status: input.status,
                reason: input.reason,
                retention_exceptions: input.retentionExceptions,
                max_retries: input.maxRetries,
                requested_at: input.nowIso,
                updated_at: input.nowIso,
            })
            .select('*')
            .single();

        if (error) {
            if (error.code === '23505') {
                const detail = `${error.message || ''} ${error.details || ''}`;
                if (detail.includes('uq_privacy_deletion_req_active')) {
                    throw new DuplicateActiveDeletionError('uq_privacy_deletion_req_active');
                }
                if (detail.includes('uq_privacy_deletion_req_idempotency')) {
                    throw new DuplicateActiveDeletionError('uq_privacy_deletion_req_idempotency');
                }
            }
            throw new Error(`Failed to create deletion request: ${error.message}`);
        }
        if (!data) {
            throw new Error('Failed to create deletion request: empty response');
        }
        return mapDeletionRow(data);
    }

    async claimForReview(input: {
        requestId: string;
        nextStatus: 'processing' | 'rejected';
        allowedFromStatuses: DeletionRequestStatus[];
        reviewerUserId: string;
        reviewNote: string;
        nowIso: string;
        leaseExpiresIso: string | null;
    }): Promise<PrivacyDeletionRequestRecord | null> {
        const current = await this.findById(input.requestId);
        if (!current || !input.allowedFromStatuses.includes(current.status)) {
            return null;
        }

        const isRetryClaim =
            input.nextStatus === 'processing' && CLAIMABLE_RETRY_STATUSES.includes(current.status);
        if (isRetryClaim && current.retryCount >= current.maxRetries) {
            return null;
        }

        const nextRetryCount = isRetryClaim ? current.retryCount + 1 : current.retryCount;
        const patch: Record<string, unknown> = {
            status: input.nextStatus,
            reviewer_user_id: input.reviewerUserId,
            review_note: input.reviewNote,
            reviewed_at: input.nowIso,
            updated_at: input.nowIso,
        };
        if (input.nextStatus === 'processing') {
            patch.processing_started_at = input.nowIso;
            patch.lease_expires_at = input.leaseExpiresIso;
            patch.retry_count = nextRetryCount;
        }

        const { data, error } = await supabaseAdmin
            .from('privacy_deletion_requests')
            .update(patch)
            .eq('id', input.requestId)
            .in('status', input.allowedFromStatuses)
            .eq('retry_count', current.retryCount)
            .select('*')
            .maybeSingle();

        if (error) {
            throw new Error(`Atomic claim failed: ${error.message}`);
        }
        return data ? mapDeletionRow(data) : null;
    }

    async reclaimStaleProcessing(input: {
        requestId: string;
        reviewerUserId: string;
        reviewNote: string;
        nowIso: string;
        leaseExpiresIso: string;
    }): Promise<PrivacyDeletionRequestRecord | null> {
        const existing = await this.findById(input.requestId);
        if (!existing || existing.status !== 'processing') return null;
        if (existing.retryCount >= existing.maxRetries) return null;

        const { data, error } = await supabaseAdmin
            .from('privacy_deletion_requests')
            .update({
                status: 'processing',
                processing_started_at: input.nowIso,
                lease_expires_at: input.leaseExpiresIso,
                retry_count: existing.retryCount + 1,
                reviewer_user_id: input.reviewerUserId,
                review_note: input.reviewNote,
                updated_at: input.nowIso,
            })
            .eq('id', input.requestId)
            .eq('status', 'processing')
            .eq('retry_count', existing.retryCount)
            .lte('lease_expires_at', input.nowIso)
            .select('*')
            .maybeSingle();

        if (error) {
            throw new Error(`Stale reclaim failed: ${error.message}`);
        }
        return data ? mapDeletionRow(data) : null;
    }

    async escalateToManualReview(input: {
        requestId: string;
        reviewerUserId: string;
        reviewNote: string;
        nowIso: string;
    }): Promise<PrivacyDeletionRequestRecord | null> {
        const { data, error } = await supabaseAdmin
            .from('privacy_deletion_requests')
            .update({
                status: 'manual_review_required',
                lease_expires_at: null,
                reviewer_user_id: input.reviewerUserId,
                review_note: input.reviewNote,
                updated_at: input.nowIso,
            })
            .eq('id', input.requestId)
            .in('status', ['processing', 'partial_failure', 'failed'])
            .select('*')
            .maybeSingle();

        if (error) {
            throw new Error(`Manual review escalation failed: ${error.message}`);
        }
        return data ? mapDeletionRow(data) : null;
    }

    async verifyLeaseOwnership(
        requestId: string,
        expectedGeneration: number,
        nowIso: string
    ): Promise<boolean> {
        const { data, error } = await supabaseAdmin
            .from('privacy_deletion_requests')
            .select('id, status, retry_count, lease_expires_at')
            .eq('id', requestId)
            .eq('status', 'processing')
            .eq('retry_count', expectedGeneration)
            .gt('lease_expires_at', nowIso)
            .maybeSingle();

        if (error || !data) return false;
        return true;
    }

    async saveCheckpoints(
        requestId: string,
        expectedGeneration: number,
        checkpoints: DeletionCheckpointMap,
        updatedAt: string
    ): Promise<boolean> {
        const { data, error } = await supabaseAdmin
            .from('privacy_deletion_requests')
            .update({ checkpoints, updated_at: updatedAt })
            .eq('id', requestId)
            .eq('status', 'processing')
            .eq('retry_count', expectedGeneration)
            .select('id')
            .maybeSingle();

        if (error) {
            throw new Error(`Checkpoint update failed: ${error.message}`);
        }
        return Boolean(data);
    }

    async updateRequestFenced(
        id: string,
        expectedGeneration: number,
        patch: Partial<{
            status: DeletionRequestStatus;
            reviewerUserId: string | null;
            reviewNote: string | null;
            executionSummary: Record<string, unknown>;
            checkpoints: DeletionCheckpointMap;
            leaseExpiresAt: string | null;
            reviewedAt: string | null;
            completedAt: string | null;
            updatedAt: string;
        }>
    ): Promise<PrivacyDeletionRequestRecord | null> {
        const dbPatch: Record<string, unknown> = {};
        if (patch.status !== undefined) dbPatch.status = patch.status;
        if (patch.reviewerUserId !== undefined) dbPatch.reviewer_user_id = patch.reviewerUserId;
        if (patch.reviewNote !== undefined) dbPatch.review_note = patch.reviewNote;
        if (patch.executionSummary !== undefined) dbPatch.execution_summary = patch.executionSummary;
        if (patch.checkpoints !== undefined) dbPatch.checkpoints = patch.checkpoints;
        if (patch.leaseExpiresAt !== undefined) dbPatch.lease_expires_at = patch.leaseExpiresAt;
        if (patch.reviewedAt !== undefined) dbPatch.reviewed_at = patch.reviewedAt;
        if (patch.completedAt !== undefined) dbPatch.completed_at = patch.completedAt;
        if (patch.updatedAt !== undefined) dbPatch.updated_at = patch.updatedAt;

        const { data, error } = await supabaseAdmin
            .from('privacy_deletion_requests')
            .update(dbPatch)
            .eq('id', id)
            .eq('status', 'processing')
            .eq('retry_count', expectedGeneration)
            .select('*')
            .maybeSingle();

        if (error) {
            throw new Error(`Fenced request update failed: ${error.message}`);
        }
        return data ? mapDeletionRow(data) : null;
    }

    async listOwnedStorageObjects(input: {
        organizationId: string;
        userId: string;
        scope: DeletionScope;
    }): Promise<StorageObjectTarget[]> {
        const targets: StorageObjectTarget[] = [];
        const isOrgScope = input.scope === 'user_and_org';

        let upQ = supabaseAdmin
            .from('uploaded_files')
            .select('organization_id, user_id, storage_path')
            .eq('organization_id', input.organizationId);
        if (!isOrgScope) upQ = upQ.eq('user_id', input.userId);
        const { data: upRows } = await upQ;
        for (const r of upRows || []) {
            targets.push({
                bucket: 'customer-uploads',
                storagePath: String(r.storage_path || ''),
                ownerUserId: r.user_id ? String(r.user_id) : null,
                organizationId: String(r.organization_id),
                sourceTable: 'uploaded_files',
            });
        }

        let docQ = supabaseAdmin
            .from('ingested_documents')
            .select('organization_id, owner_user_id, storage_bucket, storage_path')
            .eq('organization_id', input.organizationId);
        if (!isOrgScope) docQ = docQ.eq('owner_user_id', input.userId);
        const { data: docRows } = await docQ;
        for (const r of docRows || []) {
            targets.push({
                bucket: 'customer-uploads',
                storagePath: String(r.storage_path || ''),
                ownerUserId: r.owner_user_id ? String(r.owner_user_id) : null,
                organizationId: String(r.organization_id),
                sourceTable: 'ingested_documents',
            });
        }

        const { data: expRows } = await supabaseAdmin
            .from('privacy_export_requests')
            .select('organization_id, user_id, storage_path')
            .eq('organization_id', input.organizationId)
            .eq('user_id', input.userId)
            .not('storage_path', 'is', null);
        for (const r of expRows || []) {
            targets.push({
                bucket: 'privacy-exports',
                storagePath: String(r.storage_path || ''),
                ownerUserId: r.user_id ? String(r.user_id) : null,
                organizationId: String(r.organization_id),
                sourceTable: 'privacy_export_requests',
            });
        }

        return targets;
    }

    async removeStorageObjects(bucket: 'customer-uploads' | 'privacy-exports', paths: string[]): Promise<void> {
        if (paths.length === 0) return;
        const { error } = await supabaseAdmin.storage.from(bucket).remove(paths);
        if (error && !/not\s*found|404/i.test(error.message || '')) {
            throw new Error('STORAGE_REMOVE_FAILED');
        }
    }

    async resolveOwnedSessionIds(organizationId: string, userId: string): Promise<string[]> {
        const { data, error } = await supabaseAdmin
            .from('sessions')
            .select('id')
            .eq('organization_id', organizationId)
            .eq('user_id', userId);
        if (error) {
            throw new Error(`Session lookup failed (${error.code || 'DB_ERROR'})`);
        }
        return (data || []).map((r: any) => String(r.id));
    }

    async deleteTableRecords(input: {
        table: string;
        organizationId: string;
        userId: string;
        scope: DeletionScope;
        ownedSessionIds?: string[];
    }): Promise<void> {
        const isOrgScope = input.scope === 'user_and_org';

        if (input.table === 'simulation_steps') {
            if (isOrgScope) {
                const { error } = await supabaseAdmin
                    .from('simulation_steps')
                    .delete()
                    .eq('organization_id', input.organizationId);
                if (error && error.code !== '42P01') throw new Error(error.code || 'STEP_DELETE_ERROR');
                return;
            }
            const sessionIds = input.ownedSessionIds ?? [];
            if (sessionIds.length === 0) return;
            const { error } = await supabaseAdmin
                .from('simulation_steps')
                .delete()
                .eq('organization_id', input.organizationId)
                .in('session_id', sessionIds);
            if (error && error.code !== '42P01') throw new Error(error.code || 'STEP_DELETE_ERROR');
            return;
        }

        if (input.table === 'ingested_documents') {
            let q = supabaseAdmin
                .from('ingested_documents')
                .delete()
                .eq('organization_id', input.organizationId);
            if (!isOrgScope) q = q.eq('owner_user_id', input.userId);
            const { error } = await q;
            if (error && error.code !== '42P01') throw new Error(error.code || 'DOC_DELETE_ERROR');
            return;
        }

        if (input.table === 'privacy_export_requests') {
            const { error } = await supabaseAdmin
                .from('privacy_export_requests')
                .delete()
                .eq('organization_id', input.organizationId)
                .eq('user_id', input.userId);
            if (error && error.code !== '42P01') throw new Error(error.code || 'EXPORT_META_DELETE_ERROR');
            return;
        }

        const orgTables = new Set(['competitor_intelligence', 'enterprise_connectors', 'data_source_configs']);
        let q = supabaseAdmin.from(input.table).delete();

        if (isOrgScope && (orgTables.has(input.table) || input.table === 'uploaded_files')) {
            q = q.eq('organization_id', input.organizationId);
        } else {
            q = q.eq('user_id', input.userId);
            if (input.table !== 'business_dna_profiles') {
                q = q.eq('organization_id', input.organizationId);
            }
        }

        const { error } = await q;
        if (error && error.code !== '42P01') {
            throw new Error(error.code || 'TABLE_DELETE_ERROR');
        }
    }

    async insertDeletionAuditLog(input: {
        organizationId: string;
        userId: string;
        status: 'completed' | 'partial_failure' | 'failed';
        summary: Record<string, unknown>;
    }): Promise<void> {
        await supabaseAdmin.from('privacy_deletion_logs').insert({
            organization_id: input.organizationId,
            user_id: input.userId,
            status: input.status,
            summary: input.summary,
        });
    }
}

export class PrivacyDeletionService {
    private readonly store: PrivacyDeletionStore;
    private readonly leaseTtlMs: number;
    private readonly maxRetries: number;

    constructor(
        store?: PrivacyDeletionStore,
        options: { leaseTtlMs?: number; maxRetries?: number } = {}
    ) {
        this.store = store ?? new SupabasePrivacyDeletionStore();
        this.leaseTtlMs = options.leaseTtlMs ?? DELETION_LEASE_TTL_MS;
        this.maxRetries = options.maxRetries ?? DEFAULT_MAX_DELETION_RETRIES;
    }

    private async assertLeaseOwned(requestId: string, generation: number): Promise<void> {
        const stillOwned = await this.store.verifyLeaseOwnership(
            requestId,
            generation,
            new Date().toISOString()
        );
        if (!stillOwned) {
            throw new LeaseLostError();
        }
    }

    async submitDeletionRequest(params: {
        organizationId: string;
        userId: string;
        scope?: DeletionScope;
        reason?: string;
        idempotencyKey?: string;
    }): Promise<{ request: PrivacyDeletionRequestRecord; deduplicated: boolean }> {
        const scope: DeletionScope = params.scope === 'user_and_org' ? 'user_and_org' : 'user_only';
        const idempotencyKey = params.idempotencyKey?.trim().slice(0, 128) || null;

        if (scope === 'user_and_org') {
            const memberships = await this.store.listMemberships(params.organizationId);
            const caller = memberships.find((m) => m.userId === params.userId);
            const isSoleMember = memberships.length <= 1 && caller !== undefined;
            const isOrgAdmin = caller?.role === 'owner' || caller?.role === 'admin';
            if (!isSoleMember && !isOrgAdmin) {
                throw new DeletionServiceError(
                    403,
                    'ORG_DELETION_FORBIDDEN',
                    'Normal organization members cannot request deletion of organization-wide data.'
                );
            }
        }

        if (idempotencyKey) {
            const byKey = await this.store.findByIdempotencyKey(
                params.organizationId,
                params.userId,
                idempotencyKey
            );
            if (byKey) return { request: byKey, deduplicated: true };
        }

        const active = await this.store.findActiveRequest(params.organizationId, params.userId);
        if (active) return { request: active, deduplicated: true };

        const nowIso = new Date().toISOString();
        try {
            const created = await this.store.createRequest({
                id: crypto.randomUUID(),
                organizationId: params.organizationId,
                userId: params.userId,
                idempotencyKey,
                scope,
                status: 'pending_review',
                reason: params.reason?.trim().slice(0, 500) || null,
                retentionExceptions: DOCUMENTED_RETENTION_EXCEPTIONS,
                maxRetries: this.maxRetries,
                nowIso,
            });
            return { request: created, deduplicated: false };
        } catch (err) {
            if (err instanceof DuplicateActiveDeletionError) {
                if (idempotencyKey) {
                    const existingByKey = await this.store.findByIdempotencyKey(
                        params.organizationId,
                        params.userId,
                        idempotencyKey
                    );
                    if (existingByKey) return { request: existingByKey, deduplicated: true };
                }
                const existingActive = await this.store.findActiveRequest(
                    params.organizationId,
                    params.userId
                );
                if (existingActive) return { request: existingActive, deduplicated: true };
            }
            throw err;
        }
    }

    async listDeletionRequests(
        organizationId: string,
        userId: string,
        limit = 20
    ): Promise<PrivacyDeletionRequestRecord[]> {
        return await this.store.listByUser(organizationId, userId, Math.min(50, Math.max(1, limit)));
    }

    private async cleanupOwnedStorage(
        reqRecord: PrivacyDeletionRequestRecord,
        generation: number
    ): Promise<{
        removedCount: number;
        manualReviewExceptions: Array<{ storagePath: string; reason: string }>;
        failedObjects: Array<{ bucket: string; storagePath: string; errorCode: string }>;
    }> {
        await this.assertLeaseOwned(reqRecord.id, generation);
        const objects = await this.store.listOwnedStorageObjects({
            organizationId: reqRecord.organizationId,
            userId: reqRecord.userId,
            scope: reqRecord.scope,
        });

        const manualReviewExceptions: Array<{ storagePath: string; reason: string }> = [];
        const failedObjects: Array<{ bucket: string; storagePath: string; errorCode: string }> = [];
        const byBucket: Record<'customer-uploads' | 'privacy-exports', string[]> = {
            'customer-uploads': [],
            'privacy-exports': [],
        };

        for (const obj of objects) {
            const orgMatches = obj.organizationId === reqRecord.organizationId;
            const ownerVerified =
                reqRecord.scope === 'user_and_org'
                    ? obj.sourceTable !== 'privacy_export_requests' || obj.ownerUserId === reqRecord.userId
                    : obj.ownerUserId === reqRecord.userId;

            if (!orgMatches || !ownerVerified || !isValidScopedStoragePath(obj.storagePath, reqRecord.organizationId)) {
                manualReviewExceptions.push({
                    storagePath: obj.storagePath || '(missing)',
                    reason: 'Ownership or organization-prefix verification failed; preserved for manual review.',
                });
                continue;
            }
            byBucket[obj.bucket].push(obj.storagePath);
        }

        let removedCount = 0;
        for (const bucket of ['customer-uploads', 'privacy-exports'] as const) {
            const paths = byBucket[bucket];
            if (paths.length === 0) continue;
            // Re-verify lease ownership immediately before destructive storage removal
            await this.assertLeaseOwned(reqRecord.id, generation);
            try {
                await this.store.removeStorageObjects(bucket, paths);
                removedCount += paths.length;
            } catch (err: any) {
                const code = typeof err?.message === 'string' ? err.message.slice(0, 32) : 'STORAGE_REMOVE_FAILED';
                for (const p of paths) {
                    failedObjects.push({ bucket, storagePath: p, errorCode: code });
                }
            }
        }

        return { removedCount, manualReviewExceptions, failedObjects };
    }

    private async persistCheckpointFenced(
        requestId: string,
        generation: number,
        checkpoints: DeletionCheckpointMap
    ): Promise<void> {
        const saved = await this.store.saveCheckpoints(
            requestId,
            generation,
            checkpoints,
            new Date().toISOString()
        );
        if (!saved) {
            throw new LeaseLostError();
        }
    }

    private async executeScopedCleanupWithCheckpoints(
        reqRecord: PrivacyDeletionRequestRecord
    ): Promise<{
        details: Record<string, StepDeletionOutcome>;
        failedTables: string[];
        checkpoints: DeletionCheckpointMap;
    }> {
        const generation = reqRecord.retryCount;
        const checkpoints: DeletionCheckpointMap = { ...(reqRecord.checkpoints || {}) };
        const details: Record<string, StepDeletionOutcome> = {};
        const failedTables: string[] = [];

        // Step 1: Clean up storage objects BEFORE deleting DB metadata rows
        if (checkpoints.storage_objects?.status === 'completed') {
            details.storage_objects = { deleted: true, skipped: true };
        } else {
            try {
                const storageResult = await this.cleanupOwnedStorage(reqRecord, generation);
                if (storageResult.failedObjects.length > 0) {
                    const failedAt = new Date().toISOString();
                    checkpoints.storage_objects = {
                        status: 'failed',
                        failedAt,
                        errorCode: 'STORAGE_REMOVE_FAILED',
                        details: {
                            failedCount: storageResult.failedObjects.length,
                            manualReviewExceptions: storageResult.manualReviewExceptions,
                        },
                    };
                    details.storage_objects = {
                        deleted: false,
                        errorCode: 'STORAGE_REMOVE_FAILED',
                        failedAt,
                    };
                    failedTables.push('storage_objects');
                } else {
                    checkpoints.storage_objects = {
                        status: 'completed',
                        completedAt: new Date().toISOString(),
                        details: {
                            removedCount: storageResult.removedCount,
                            manualReviewExceptions: storageResult.manualReviewExceptions,
                        },
                    };
                    details.storage_objects = { deleted: true };
                }
            } catch (err) {
                if (err instanceof LeaseLostError) throw err;
                const failedAt = new Date().toISOString();
                checkpoints.storage_objects = {
                    status: 'failed',
                    failedAt,
                    errorCode: 'STORAGE_CLEANUP_FAILED',
                };
                details.storage_objects = {
                    deleted: false,
                    errorCode: 'STORAGE_CLEANUP_FAILED',
                    failedAt,
                };
                failedTables.push('storage_objects');
            }
            await this.persistCheckpointFenced(reqRecord.id, generation, checkpoints);
        }

        let ownedSessionIds: string[] = [];
        const needsSessionLookup =
            reqRecord.scope === 'user_only' &&
            checkpoints.simulation_steps?.status !== 'completed';
        if (needsSessionLookup) {
            await this.assertLeaseOwned(reqRecord.id, generation);
            ownedSessionIds = await this.store.resolveOwnedSessionIds(
                reqRecord.organizationId,
                reqRecord.userId
            );
        }

        // Step 2: FK-safe database cleanup preserving retention tables
        const tables: string[] = [
            'oauth_integrations',
            'uploaded_files',
            'ingested_documents',
            'business_dna_profiles',
            'simulation_steps',
            'simulations',
            'sessions',
            'data_consent_preferences',
            'privacy_export_requests',
            ...(reqRecord.scope === 'user_and_org'
                ? ['competitor_intelligence', 'enterprise_connectors', 'data_source_configs']
                : []),
        ];

        for (const table of tables) {
            if (checkpoints[table]?.status === 'completed') {
                details[table] = { deleted: true, skipped: true };
                continue;
            }

            // Re-verify lease ownership immediately before each destructive delete
            await this.assertLeaseOwned(reqRecord.id, generation);

            try {
                await this.store.deleteTableRecords({
                    table,
                    organizationId: reqRecord.organizationId,
                    userId: reqRecord.userId,
                    scope: reqRecord.scope,
                    ownedSessionIds,
                });
                checkpoints[table] = {
                    status: 'completed',
                    completedAt: new Date().toISOString(),
                };
                details[table] = { deleted: true };
            } catch (err: any) {
                if (err instanceof LeaseLostError) throw err;
                const rawCode =
                    typeof err?.message === 'string' && /^[A-Z0-9_]{2,32}$/.test(err.message)
                        ? err.message
                        : 'DELETE_STEP_FAILED';
                const failedAt = new Date().toISOString();
                checkpoints[table] = {
                    status: 'failed',
                    failedAt,
                    errorCode: rawCode,
                };
                details[table] = {
                    deleted: false,
                    errorCode: rawCode,
                    failedAt,
                };
                failedTables.push(table);
            }

            await this.persistCheckpointFenced(reqRecord.id, generation, checkpoints);
        }

        return { details, failedTables, checkpoints };
    }

    async reviewDeletionRequest(params: {
        requestId: string;
        reviewerUserId: string;
        reviewerRole: 'admin' | 'superadmin' | 'user';
        decision: 'approve_and_execute' | 'reject';
        reviewNote?: string;
        reclaimStale?: boolean;
    }): Promise<PrivacyDeletionRequestRecord> {
        if (params.reviewerRole !== 'admin' && params.reviewerRole !== 'superadmin') {
            throw new DeletionServiceError(
                403,
                'ADMIN_REVIEW_REQUIRED',
                'Only verified platform administrators can review and execute deletion requests.'
            );
        }

        const nowIso = new Date().toISOString();
        const leaseExpiresIso = new Date(Date.now() + this.leaseTtlMs).toISOString();

        if (params.decision === 'reject') {
            const claimed = await this.store.claimForReview({
                requestId: params.requestId,
                nextStatus: 'rejected',
                allowedFromStatuses: CLAIMABLE_FOR_REJECTION,
                reviewerUserId: params.reviewerUserId,
                reviewNote: params.reviewNote?.trim().slice(0, 500) || 'Rejected by reviewer',
                nowIso,
                leaseExpiresIso: null,
            });
            if (claimed) return claimed;

            const existing = await this.store.findById(params.requestId);
            if (!existing) {
                throw new DeletionServiceError(404, 'DELETION_REQUEST_NOT_FOUND', 'Deletion request not found.');
            }
            throw new DeletionServiceError(
                409,
                'INVALID_STATUS_TRANSITION',
                `Cannot reject deletion request from status '${existing.status}'.`
            );
        }

        const preCheck = await this.store.findById(params.requestId);
        if (!preCheck) {
            throw new DeletionServiceError(404, 'DELETION_REQUEST_NOT_FOUND', 'Deletion request not found.');
        }

        let claimed: PrivacyDeletionRequestRecord | null = null;
        let recoveredFromStale = false;

        if (params.reclaimStale && preCheck.status === 'processing') {
            if (preCheck.retryCount >= preCheck.maxRetries) {
                const escalated = await this.store.escalateToManualReview({
                    requestId: params.requestId,
                    reviewerUserId: params.reviewerUserId,
                    reviewNote: 'Retry limit reached during stale recovery; manual review required.',
                    nowIso,
                });
                await this.store.insertDeletionAuditLog({
                    organizationId: preCheck.organizationId,
                    userId: preCheck.userId,
                    status: 'failed',
                    summary: {
                        requestId: preCheck.id,
                        event: 'manual_review_required',
                        retryCount: preCheck.retryCount,
                    },
                });
                if (escalated) return escalated;
            }

            claimed = await this.store.reclaimStaleProcessing({
                requestId: params.requestId,
                reviewerUserId: params.reviewerUserId,
                reviewNote: params.reviewNote?.trim().slice(0, 500) || 'Reclaimed stale processing lease',
                nowIso,
                leaseExpiresIso,
            });
            recoveredFromStale = Boolean(claimed);
        } else {
            if (
                CLAIMABLE_RETRY_STATUSES.includes(preCheck.status) &&
                preCheck.retryCount >= preCheck.maxRetries
            ) {
                const escalated = await this.store.escalateToManualReview({
                    requestId: params.requestId,
                    reviewerUserId: params.reviewerUserId,
                    reviewNote: 'Retry limit reached; manual review required.',
                    nowIso,
                });
                await this.store.insertDeletionAuditLog({
                    organizationId: preCheck.organizationId,
                    userId: preCheck.userId,
                    status: 'failed',
                    summary: {
                        requestId: preCheck.id,
                        event: 'manual_review_required',
                        retryCount: preCheck.retryCount,
                    },
                });
                if (escalated) return escalated;
            }

            const allowedFrom = CLAIMABLE_INITIAL_STATUSES.includes(preCheck.status)
                ? CLAIMABLE_INITIAL_STATUSES
                : CLAIMABLE_RETRY_STATUSES;

            claimed = await this.store.claimForReview({
                requestId: params.requestId,
                nextStatus: 'processing',
                allowedFromStatuses: allowedFrom,
                reviewerUserId: params.reviewerUserId,
                reviewNote: params.reviewNote?.trim().slice(0, 500) || 'Approved for execution',
                nowIso,
                leaseExpiresIso,
            });
        }

        if (!claimed) {
            const latest = await this.store.findById(params.requestId);
            throw new DeletionServiceError(
                409,
                'DELETION_ALREADY_CLAIMED',
                `Deletion request cannot be claimed for processing from status '${latest?.status ?? preCheck.status}'.`
            );
        }

        const generation = claimed.retryCount;

        if (recoveredFromStale) {
            await this.store.insertDeletionAuditLog({
                organizationId: claimed.organizationId,
                userId: claimed.userId,
                status: 'partial_failure',
                summary: {
                    requestId: claimed.id,
                    event: 'stale_lease_reclaimed',
                    retryCount: claimed.retryCount,
                    reclaimedAt: nowIso,
                },
            });
        }

        try {
            const { details, failedTables, checkpoints } = await this.executeScopedCleanupWithCheckpoints(claimed);
            const hasPartialFailure = failedTables.length > 0;
            const finalStatus: DeletionRequestStatus = hasPartialFailure ? 'partial_failure' : 'completed';
            const auditStatus = hasPartialFailure ? 'partial_failure' : 'completed';
            const doneIso = new Date().toISOString();

            const executionSummary = {
                failedTables,
                failedAt: hasPartialFailure ? doneIso : null,
                generation,
                recoveredFromStale,
                details,
            };

            // Fenced final status write BEFORE/WITH audit so stale workers cannot overwrite newer workers
            const finalized = await this.store.updateRequestFenced(claimed.id, generation, {
                status: finalStatus,
                executionSummary,
                checkpoints,
                leaseExpiresAt: null,
                completedAt: hasPartialFailure ? null : doneIso,
                updatedAt: doneIso,
            });

            if (!finalized) {
                throw new LeaseLostError();
            }

            await this.store.insertDeletionAuditLog({
                organizationId: claimed.organizationId,
                userId: claimed.userId,
                status: auditStatus,
                summary: { requestId: claimed.id, scope: claimed.scope, ...executionSummary },
            });

            return finalized;
        } catch (err) {
            // A worker that lost its lease MUST abort without overwriting the newer worker's state
            if (err instanceof LeaseLostError) {
                throw err;
            }

            const failedIso = new Date().toISOString();
            const safeSummary = {
                errorCode: 'CLEANUP_UNRECOVERABLE_ERROR',
                failedAt: failedIso,
                generation,
                recoveredFromStale,
            };

            const markedFailed = await this.store
                .updateRequestFenced(claimed.id, generation, {
                    status: 'failed',
                    executionSummary: safeSummary,
                    leaseExpiresAt: null,
                    updatedAt: failedIso,
                })
                .catch(() => null);

            if (markedFailed) {
                await this.store
                    .insertDeletionAuditLog({
                        organizationId: claimed.organizationId,
                        userId: claimed.userId,
                        status: 'failed',
                        summary: { requestId: claimed.id, scope: claimed.scope, ...safeSummary },
                    })
                    .catch(() => {});
            }

            throw new DeletionServiceError(
                500,
                'DELETION_EXECUTION_FAILED',
                'Deletion cleanup failed safely and was recorded with status failed.'
            );
        }
    }
}

export const defaultPrivacyDeletionService = new PrivacyDeletionService();
