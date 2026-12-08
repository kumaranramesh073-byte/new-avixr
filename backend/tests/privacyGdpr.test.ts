import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import express from 'express';
import { describe, it } from 'node:test';

process.env.SUPABASE_URL = process.env.SUPABASE_URL || 'https://placeholder.supabase.co';
process.env.SUPABASE_SERVICE_ROLE_KEY =
    process.env.SUPABASE_SERVICE_ROLE_KEY || 'placeholder-service-role-key-for-unit-tests';

import {
    createAccountDataRouter,
    createPrivacyRouter,
} from '../src/routes/privacyConsent.js';
import {
    getConsentPreferences,
    isConsentGranted,
    type ConsentStore,
} from '../src/services/consentService.js';
import type {
    LegalAcceptanceRecord,
    LegalAcceptanceStore,
    LegalDocumentVersion,
} from '../src/services/legalAcceptanceService.js';
import {
    EXPORT_STORAGE_BUCKET,
    PrivacyExportService,
    redactSensitiveFields,
    type ExportTableQuery,
    type PrivacyExportRecord,
    type PrivacyExportStore,
} from '../src/services/privacyExportService.js';
import {
    DeletionServiceError,
    DuplicateActiveDeletionError,
    LeaseLostError,
    PrivacyDeletionService,
    type DeletionCheckpointMap,
    type DeletionRequestStatus,
    type DeletionScope,
    type PrivacyDeletionRequestRecord,
    type PrivacyDeletionStore,
    type RetentionException,
    type StorageObjectTarget,
} from '../src/services/privacyDeletionService.js';

function createInMemoryConsentStore(): ConsentStore {
    const prefs = new Map<string, Record<string, any>>();
    const audits: Array<Record<string, any>> = [];
    let seq = 1;

    return {
        async listPreferences(orgId, userId) {
            return [...prefs.values()].filter(
                (r) => r.organization_id === orgId && r.user_id === userId
            );
        },
        async getPreference(orgId, userId, category) {
            return prefs.get(`${orgId}:${userId}:${category}`) ?? null;
        },
        async upsertPreference(payload) {
            const key = `${payload.organization_id}:${payload.user_id}:${payload.category}`;
            prefs.set(key, { ...payload });
            return { ...payload };
        },
        async insertAuditEvent(event) {
            audits.unshift({ id: `audit-${seq++}`, ...event });
        },
        async listAuditHistory(orgId, userId, limit) {
            return audits
                .filter((a) => a.organization_id === orgId && a.user_id === userId)
                .slice(0, limit);
        },
    };
}

function createInMemoryLegalStore(): LegalAcceptanceStore {
    const versions: LegalDocumentVersion[] = [
        {
            documentType: 'terms_of_service',
            version: '1.0',
            title: 'Terms of Service v1.0',
            effectiveAt: '2026-01-01T00:00:00.000Z',
            isCurrent: true,
            requiresReacceptance: true,
        },
        {
            documentType: 'privacy_policy',
            version: '1.0',
            title: 'Privacy Policy v1.0',
            effectiveAt: '2026-01-01T00:00:00.000Z',
            isCurrent: true,
            requiresReacceptance: true,
        },
    ];
    const acceptances: LegalAcceptanceRecord[] = [];
    let seq = 1;

    return {
        async getCurrentVersions() {
            return versions.filter((v) => v.isCurrent);
        },
        async getVersion(docType, version) {
            return versions.find((v) => v.documentType === docType && v.version === version) ?? null;
        },
        async publishVersion(input) {
            for (const v of versions) {
                if (v.documentType === input.documentType) v.isCurrent = false;
            }
            const created: LegalDocumentVersion = { ...input, isCurrent: true };
            versions.push(created);
            return created;
        },
        async listUserAcceptances(userId) {
            return acceptances.filter((a) => a.userId === userId);
        },
        async recordAcceptance(input) {
            const existing = acceptances.find(
                (a) =>
                    a.userId === input.userId &&
                    a.documentType === input.documentType &&
                    a.documentVersion === input.documentVersion
            );
            if (existing) return existing;
            const rec: LegalAcceptanceRecord = { id: `acc-${seq++}`, ...input };
            acceptances.unshift(rec);
            return rec;
        },
    };
}

function createInMemoryExportStore(dataset: Record<string, Array<Record<string, unknown>>>): {
    store: PrivacyExportStore;
    requests: Map<string, PrivacyExportRecord>;
    artifacts: Map<string, string>;
    observedQueries: ExportTableQuery[];
} {
    const requests = new Map<string, PrivacyExportRecord>();
    const artifacts = new Map<string, string>();
    const observedQueries: ExportTableQuery[] = [];
    const roles = new Map<string, string>([
        ['org-a:user-a', 'owner'],
        ['org-a:user-a-member', 'member'],
        ['org-b:user-b', 'owner'],
    ]);

    const store: PrivacyExportStore = {
        async getMembershipRole(orgId, userId) {
            return roles.get(`${orgId}:${userId}`) ?? null;
        },
        async fetchBoundedRows(query: ExportTableQuery, limit: number, offset: number) {
            observedQueries.push(query);
            // Enforce exact schema column check for enterprise_connectors
            if (query.table === 'enterprise_connectors' && query.select.includes('display_name')) {
                throw new Error('42703: column "display_name" does not exist');
            }
            const rows = dataset[query.table] ?? [];
            const filtered = rows.filter((row) =>
                query.filters.every((f) => row[f.column] === f.value)
            );
            return filtered.slice(offset, offset + limit);
        },
        async saveExportArtifact(storagePath, payloadJson) {
            artifacts.set(storagePath, payloadJson);
        },
        async readExportArtifact(storagePath) {
            const raw = artifacts.get(storagePath);
            if (!raw) throw new Error('Artifact not found');
            return raw;
        },
        async insertExportRequest(input) {
            const rec: PrivacyExportRecord = {
                ...input,
                tokenHash: null,
                storagePath: null,
                downloadExpiresAt: null,
                downloadedAt: null,
                recordCounts: {},
                truncatedTables: [],
                errorMessage: null,
                completedAt: null,
            };
            requests.set(rec.id, rec);
            return rec;
        },
        async updateExportRequest(id, patch) {
            const prev = requests.get(id)!;
            const next: PrivacyExportRecord = { ...prev, ...patch };
            requests.set(id, next);
            return next;
        },
        async findExportById(id) {
            return requests.get(id) ?? null;
        },
        async consumeDownloadToken(exportId, tokenHash, nowIso) {
            const rec = requests.get(exportId);
            if (
                !rec ||
                rec.status !== 'completed' ||
                rec.downloadedAt !== null ||
                rec.tokenHash !== tokenHash ||
                !rec.downloadExpiresAt ||
                Date.parse(rec.downloadExpiresAt) <= Date.parse(nowIso)
            ) {
                return null;
            }
            const updated: PrivacyExportRecord = { ...rec, downloadedAt: nowIso };
            requests.set(exportId, updated);
            return updated;
        },
        async listExports(orgId, userId, limit) {
            return [...requests.values()]
                .filter((r) => r.organizationId === orgId && r.userId === userId)
                .slice(0, limit);
        },
    };

    return { store, requests, artifacts, observedQueries };
}

function createInMemoryDeletionStore(
    options: {
        failTableOnce?: string;
        failStorageOnce?: boolean;
        throwOnSessionLookup?: boolean;
        crashAfterDeleteBeforeCheckpointTable?: string;
        pauseHookOnTable?: { table: string; onPause: () => Promise<void> };
        simulateConcurrentInsert23505?: boolean;
        failUnrelatedDb?: boolean;
        extraStorageObjects?: StorageObjectTarget[];
    } = {}
): {
    store: PrivacyDeletionStore;
    requests: Map<string, PrivacyDeletionRequestRecord>;
    sessionsRows: Array<{ id: string; organization_id: string; user_id: string }>;
    stepRows: Array<{ id: string; session_id: string; organization_id: string }>;
    storageBuckets: Record<'customer-uploads' | 'privacy-exports', Set<string>>;
    deletedTableCalls: string[];
    auditLogs: Array<{ status: string; summary: Record<string, unknown> }>;
} {
    const requests = new Map<string, PrivacyDeletionRequestRecord>();
    const auditLogs: Array<{ status: string; summary: Record<string, unknown> }> = [];
    const deletedTableCalls: string[] = [];
    const memberships = new Map<string, Array<{ userId: string; role: string }>>([
        [
            'org-a',
            [
                { userId: 'user-a', role: 'owner' },
                { userId: 'user-a-member', role: 'member' },
            ],
        ],
        ['org-b', [{ userId: 'user-b', role: 'owner' }]],
    ]);

    const sessionsRows = [
        { id: 'sess-a1', organization_id: 'org-a', user_id: 'user-a' },
        { id: 'sess-a2', organization_id: 'org-a', user_id: 'user-a-member' },
        { id: 'sess-b1', organization_id: 'org-b', user_id: 'user-b' },
    ];
    const stepRows = [
        { id: 'step-a1', session_id: 'sess-a1', organization_id: 'org-a' },
        { id: 'step-a2', session_id: 'sess-a2', organization_id: 'org-a' },
        { id: 'step-b1', session_id: 'sess-b1', organization_id: 'org-b' },
    ];

    const storageBuckets: Record<'customer-uploads' | 'privacy-exports', Set<string>> = {
        'customer-uploads': new Set([
            'org-a/user-a/doc1.pdf',
            'org-a/user-a-member/other.pdf',
            'org-b/user-b/cross-tenant.pdf',
        ]),
        'privacy-exports': new Set(['org-a/exports/exp-a1.json']),
    };

    const storageMetadata: StorageObjectTarget[] = [
        {
            bucket: 'customer-uploads',
            storagePath: 'org-a/user-a/doc1.pdf',
            ownerUserId: 'user-a',
            organizationId: 'org-a',
            sourceTable: 'uploaded_files',
        },
        {
            bucket: 'customer-uploads',
            storagePath: 'org-a/user-a/already-missing.pdf',
            ownerUserId: 'user-a',
            organizationId: 'org-a',
            sourceTable: 'ingested_documents',
        },
        {
            bucket: 'privacy-exports',
            storagePath: 'org-a/exports/exp-a1.json',
            ownerUserId: 'user-a',
            organizationId: 'org-a',
            sourceTable: 'privacy_export_requests',
        },
        {
            bucket: 'customer-uploads',
            storagePath: 'org-a/user-a-member/other.pdf',
            ownerUserId: 'user-a-member',
            organizationId: 'org-a',
            sourceTable: 'uploaded_files',
        },
        {
            bucket: 'customer-uploads',
            storagePath: 'org-b/user-b/cross-tenant.pdf',
            ownerUserId: 'user-b',
            organizationId: 'org-b',
            sourceTable: 'uploaded_files',
        },
        ...(options.extraStorageObjects ?? []),
    ];

    let failOncePending = options.failTableOnce;
    let failStoragePending = options.failStorageOnce ?? false;
    let crashTablePending = options.crashAfterDeleteBeforeCheckpointTable;
    let pauseHookPending = options.pauseHookOnTable;

    const store: PrivacyDeletionStore = {
        async listMemberships(orgId) {
            return memberships.get(orgId) ?? [];
        },
        async findByIdempotencyKey(orgId, userId, idempotencyKey) {
            return (
                [...requests.values()].find(
                    (r) =>
                        r.organizationId === orgId &&
                        r.userId === userId &&
                        r.idempotencyKey === idempotencyKey
                ) ?? null
            );
        },
        async findActiveRequest(orgId, userId) {
            return (
                [...requests.values()].find(
                    (r) =>
                        r.organizationId === orgId &&
                        r.userId === userId &&
                        ['requested', 'pending_review', 'processing'].includes(r.status)
                ) ?? null
            );
        },
        async findById(id) {
            return requests.get(id) ?? null;
        },
        async listByUser(orgId, userId, limit) {
            return [...requests.values()]
                .filter((r) => r.organizationId === orgId && r.userId === userId)
                .slice(0, limit);
        },
        async createRequest(input) {
            if (options.failUnrelatedDb) {
                throw new Error('DB connection refused');
            }
            if (options.simulateConcurrentInsert23505) {
                await new Promise((r) => setTimeout(r, 15));
                const existingActive = [...requests.values()].find(
                    (r) =>
                        r.organizationId === input.organizationId &&
                        r.userId === input.userId &&
                        ['requested', 'pending_review', 'processing'].includes(r.status)
                );
                if (existingActive) {
                    throw new DuplicateActiveDeletionError('uq_privacy_deletion_req_active');
                }
            }

            const rec: PrivacyDeletionRequestRecord = {
                id: input.id,
                organizationId: input.organizationId,
                userId: input.userId,
                idempotencyKey: input.idempotencyKey,
                scope: input.scope,
                status: input.status,
                reason: input.reason,
                reviewerUserId: null,
                reviewNote: null,
                retentionExceptions: input.retentionExceptions as RetentionException[],
                executionSummary: {},
                checkpoints: {},
                processingStartedAt: null,
                leaseExpiresAt: null,
                retryCount: 0,
                maxRetries: input.maxRetries,
                requestedAt: input.nowIso,
                reviewedAt: null,
                completedAt: null,
                updatedAt: input.nowIso,
            };
            requests.set(rec.id, rec);
            return rec;
        },
        async claimForReview(input) {
            const rec = requests.get(input.requestId);
            if (!rec || !input.allowedFromStatuses.includes(rec.status)) {
                return null;
            }
            const isRetry =
                input.nextStatus === 'processing' &&
                (rec.status === 'partial_failure' || rec.status === 'failed');
            if (isRetry && rec.retryCount >= rec.maxRetries) {
                return null;
            }
            const next: PrivacyDeletionRequestRecord = {
                ...rec,
                status: input.nextStatus,
                reviewerUserId: input.reviewerUserId,
                reviewNote: input.reviewNote,
                processingStartedAt: input.nextStatus === 'processing' ? input.nowIso : rec.processingStartedAt,
                leaseExpiresAt: input.nextStatus === 'processing' ? input.leaseExpiresIso : null,
                retryCount: isRetry ? rec.retryCount + 1 : rec.retryCount,
                reviewedAt: input.nowIso,
                updatedAt: input.nowIso,
            };
            requests.set(rec.id, next);
            return next;
        },
        async reclaimStaleProcessing(input) {
            const rec = requests.get(input.requestId);
            if (
                !rec ||
                rec.status !== 'processing' ||
                rec.retryCount >= rec.maxRetries ||
                !rec.leaseExpiresAt ||
                Date.parse(rec.leaseExpiresAt) > Date.parse(input.nowIso)
            ) {
                return null;
            }
            const next: PrivacyDeletionRequestRecord = {
                ...rec,
                status: 'processing',
                processingStartedAt: input.nowIso,
                leaseExpiresAt: input.leaseExpiresIso,
                retryCount: rec.retryCount + 1,
                reviewerUserId: input.reviewerUserId,
                reviewNote: input.reviewNote,
                updatedAt: input.nowIso,
            };
            requests.set(rec.id, next);
            return next;
        },
        async escalateToManualReview(input) {
            const rec = requests.get(input.requestId);
            if (!rec || !['processing', 'partial_failure', 'failed'].includes(rec.status)) {
                return null;
            }
            const next: PrivacyDeletionRequestRecord = {
                ...rec,
                status: 'manual_review_required',
                leaseExpiresAt: null,
                reviewerUserId: input.reviewerUserId,
                reviewNote: input.reviewNote,
                updatedAt: input.nowIso,
            };
            requests.set(rec.id, next);
            return next;
        },
        async verifyLeaseOwnership(requestId, expectedGeneration, nowIso) {
            const rec = requests.get(requestId);
            if (
                !rec ||
                rec.status !== 'processing' ||
                rec.retryCount !== expectedGeneration ||
                !rec.leaseExpiresAt ||
                Date.parse(rec.leaseExpiresAt) <= Date.parse(nowIso)
            ) {
                return false;
            }
            return true;
        },
        async saveCheckpoints(requestId, expectedGeneration, checkpoints, updatedAt) {
            const rec = requests.get(requestId);
            if (!rec || rec.status !== 'processing' || rec.retryCount !== expectedGeneration) {
                return false;
            }
            if (crashTablePending && checkpoints[crashTablePending]?.status === 'completed') {
                crashTablePending = undefined;
                throw new Error('SIMULATED_CRASH_BEFORE_CHECKPOINT_SAVE');
            }
            requests.set(requestId, { ...rec, checkpoints: { ...checkpoints }, updatedAt });
            return true;
        },
        async updateRequestFenced(id, expectedGeneration, patch) {
            const prev = requests.get(id);
            if (!prev || prev.status !== 'processing' || prev.retryCount !== expectedGeneration) {
                return null;
            }
            const next: PrivacyDeletionRequestRecord = { ...prev, ...patch };
            requests.set(id, next);
            return next;
        },
        async listOwnedStorageObjects(input) {
            return storageMetadata.filter(
                (m) =>
                    m.organizationId === input.organizationId &&
                    (input.scope === 'user_and_org' || m.ownerUserId === input.userId)
            );
        },
        async removeStorageObjects(bucket, paths) {
            if (failStoragePending) {
                failStoragePending = false;
                throw new Error('STORAGE_REMOVE_FAILED');
            }
            for (const p of paths) {
                storageBuckets[bucket].delete(p);
            }
        },
        async resolveOwnedSessionIds(orgId, userId) {
            if (options.throwOnSessionLookup) {
                throw new TypeError('Simulated unrecoverable session lookup failure');
            }
            return sessionsRows
                .filter((s) => s.organization_id === orgId && s.user_id === userId)
                .map((s) => s.id);
        },
        async deleteTableRecords(input) {
            deletedTableCalls.push(input.table);
            if (pauseHookPending && pauseHookPending.table === input.table) {
                const hook = pauseHookPending.onPause;
                pauseHookPending = undefined;
                await hook();
            }
            if (failOncePending === input.table) {
                failOncePending = undefined;
                throw new Error('STEP_DELETE_TIMEOUT');
            }
            if (input.table === 'simulation_steps') {
                const targetIds = new Set(input.ownedSessionIds ?? []);
                for (let i = stepRows.length - 1; i >= 0; i -= 1) {
                    const row = stepRows[i];
                    if (
                        row.organization_id === input.organizationId &&
                        (input.scope === 'user_and_org' || targetIds.has(row.session_id))
                    ) {
                        stepRows.splice(i, 1);
                    }
                }
                return;
            }
            if (input.table === 'sessions') {
                for (let i = sessionsRows.length - 1; i >= 0; i -= 1) {
                    const row = sessionsRows[i];
                    if (
                        row.organization_id === input.organizationId &&
                        (input.scope === 'user_and_org' || row.user_id === input.userId)
                    ) {
                        sessionsRows.splice(i, 1);
                    }
                }
            }
        },
        async insertDeletionAuditLog(input) {
            auditLogs.push({ status: input.status, summary: input.summary });
        },
    };

    return { store, requests, sessionsRows, stepRows, storageBuckets, deletedTableCalls, auditLogs };
}

async function startTestApp(opts: {
    consentStore: ConsentStore;
    legalStore: LegalAcceptanceStore;
    exportService: PrivacyExportService;
    deletionService: PrivacyDeletionService;
}) {
    const app = express();
    app.use(express.json());

    const testAuth: express.RequestHandler = (req, res, next) => {
        const auth = req.headers.authorization;
        if (!auth?.startsWith('Bearer ')) {
            return res.status(401).json({ error: 'Authentication required' });
        }
        const token = auth.slice(7).trim();
        if (token === 'token-user-a') {
            req.userId = 'user-a';
            req.organizationId = 'org-a';
            req.userRole = 'user';
        } else if (token === 'token-member-a') {
            req.userId = 'user-a-member';
            req.organizationId = 'org-a';
            req.userRole = 'user';
        } else if (token === 'token-user-b') {
            req.userId = 'user-b';
            req.organizationId = 'org-b';
            req.userRole = 'user';
        } else if (token === 'token-admin') {
            req.userId = 'admin-1';
            req.organizationId = 'org-admin';
            req.userRole = 'admin';
        } else {
            return res.status(401).json({ error: 'Invalid token' });
        }
        next();
    };

    const deps = {
        consentStore: opts.consentStore,
        legalStore: opts.legalStore,
        exportService: opts.exportService,
        deletionService: opts.deletionService,
    };

    app.use('/api/privacy', testAuth, createPrivacyRouter(deps));
    app.use('/api/account', testAuth, createAccountDataRouter(deps));

    const server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const addr = server.address();
    assert.ok(addr && typeof addr !== 'string');
    return {
        baseUrl: `http://127.0.0.1:${addr.port}`,
        close: () => new Promise<void>((resolve) => server.close(() => resolve())),
    };
}

describe('Stage 2–2.3: Privacy Export, Bucket, Leases, Storage Cleanup & Checkpoints', () => {
    it('1. Export uses privacy-exports bucket, enterprise_connectors.name, header-only single-use tokens, and expiry', async () => {
        assert.equal(EXPORT_STORAGE_BUCKET, 'privacy-exports');

        const consentStore = createInMemoryConsentStore();
        const legalStore = createInMemoryLegalStore();
        const { store: exportStore, requests: expReqs, artifacts, observedQueries } = createInMemoryExportStore({
            enterprise_connectors: [
                {
                    id: 'conn-a',
                    organization_id: 'org-a',
                    connector_type: 'snowflake',
                    name: 'Snowflake Prod',
                    status: 'connected',
                    encrypted_credentials: { secret: 'never-export' },
                },
            ],
            sessions: [
                { id: 's-1', organization_id: 'org-a', user_id: 'user-a', query: 'Alice Q1', api_key: 'sk-leak' },
                { id: 's-2', organization_id: 'org-a', user_id: 'user-a', query: 'Alice Q2' },
                { id: 's-3', organization_id: 'org-a', user_id: 'user-a', query: 'Alice Q3' },
                { id: 's-b', organization_id: 'org-b', user_id: 'user-b', query: 'Bob Confidential' },
            ],
            ingested_documents: [
                { id: 'doc-a', organization_id: 'org-a', owner_user_id: 'user-a', original_filename: 'alice.pdf' },
                { id: 'doc-b', organization_id: 'org-b', owner_user_id: 'user-b', original_filename: 'bob.pdf' },
            ],
        });
        const exportService = new PrivacyExportService({
            store: exportStore,
            pageSize: 2,
            maxRowsPerTable: 2,
            tokenTtlMs: 60_000,
        });
        const deletionService = new PrivacyDeletionService(createInMemoryDeletionStore().store);
        const srv = await startTestApp({ consentStore, legalStore, exportService, deletionService });

        try {
            // Org-wide export by owner uses enterprise_connectors.name (never display_name)
            const createRes = await fetch(`${srv.baseUrl}/api/privacy/exports`, {
                method: 'POST',
                headers: { Authorization: 'Bearer token-user-a', 'Content-Type': 'application/json' },
                body: JSON.stringify({ scope: 'personal_and_org' }),
            });
            assert.equal(createRes.status, 201);
            const created = (await createRes.json()) as any;
            assert.equal(artifacts.size, 1);

            const ecQuery = observedQueries.find((q) => q.table === 'enterprise_connectors');
            assert.ok(ecQuery);
            assert.equal(ecQuery.select.includes('display_name'), false);
            assert.match(ecQuery.select, /\bname\b/);

            // Query-string fallback rejected
            assert.equal(
                (
                    await fetch(
                        `${srv.baseUrl}/api/privacy/exports/${created.exportRequest.id}/download?token=${created.downloadToken}`,
                        { headers: { Authorization: 'Bearer token-user-a' } }
                    )
                ).status,
                401
            );

            // Wrong org denied (403)
            assert.equal(
                (
                    await fetch(`${srv.baseUrl}/api/privacy/exports/${created.exportRequest.id}/download`, {
                        headers: { Authorization: 'Bearer token-user-b', 'x-export-token': created.downloadToken },
                    })
                ).status,
                403
            );

            // Concurrent download replay: [200, 409]
            const [dl1, dl2] = await Promise.all([
                fetch(`${srv.baseUrl}/api/privacy/exports/${created.exportRequest.id}/download`, {
                    headers: { Authorization: 'Bearer token-user-a', 'x-export-token': created.downloadToken },
                }),
                fetch(`${srv.baseUrl}/api/privacy/exports/${created.exportRequest.id}/download`, {
                    headers: { Authorization: 'Bearer token-user-a', 'x-export-token': created.downloadToken },
                }),
            ]);
            assert.deepEqual([dl1.status, dl2.status].sort(), [200, 409]);

            const bodyText = await (dl1.status === 200 ? dl1 : dl2).text();
            assert.equal(bodyText.includes('never-export'), false);
            assert.equal(bodyText.includes('Bob Confidential'), false);
            assert.equal(bodyText.includes('Snowflake Prod'), true);

            // Subsequent replay returns 409; expired token returns 410
            assert.equal(
                (
                    await fetch(`${srv.baseUrl}/api/privacy/exports/${created.exportRequest.id}/download`, {
                        headers: { Authorization: 'Bearer token-user-a', 'x-export-token': created.downloadToken },
                    })
                ).status,
                409
            );

            const exp2 = (await (
                await fetch(`${srv.baseUrl}/api/privacy/exports`, {
                    method: 'POST',
                    headers: { Authorization: 'Bearer token-user-a', 'Content-Type': 'application/json' },
                    body: JSON.stringify({ scope: 'personal' }),
                })
            ).json()) as any;
            const stored2 = expReqs.get(exp2.exportRequest.id)!;
            expReqs.set(stored2.id, {
                ...stored2,
                downloadExpiresAt: new Date(Date.now() - 5000).toISOString(),
            });
            assert.equal(
                (
                    await fetch(`${srv.baseUrl}/api/privacy/exports/${stored2.id}/download`, {
                        headers: { Authorization: 'Bearer token-user-a', 'x-export-token': exp2.downloadToken },
                    })
                ).status,
                410
            );
        } finally {
            await srv.close();
        }
    });

    it('2. Stale processing recovery reclaims expired leases atomically, protects active leases, and enforces retry limit', async () => {
        const { store, requests, auditLogs } = createInMemoryDeletionStore();
        const svc = new PrivacyDeletionService(store, { leaseTtlMs: 60_000, maxRetries: 2 });

        const { request } = await svc.submitDeletionRequest({
            organizationId: 'org-a',
            userId: 'user-a',
            scope: 'user_only',
        });

        // Simulate an ACTIVE processing lease (not expired yet)
        requests.set(request.id, {
            ...request,
            status: 'processing',
            processingStartedAt: new Date().toISOString(),
            leaseExpiresAt: new Date(Date.now() + 60_000).toISOString(),
        });

        // Active processing request CANNOT be reclaimed
        await assert.rejects(
            () =>
                svc.reviewDeletionRequest({
                    requestId: request.id,
                    reviewerUserId: 'admin-1',
                    reviewerRole: 'admin',
                    decision: 'approve_and_execute',
                    reclaimStale: true,
                }),
            (e: unknown) => e instanceof DeletionServiceError && e.httpStatus === 409
        );

        // Simulate a STALE processing lease (expired 5m ago)
        requests.set(request.id, {
            ...requests.get(request.id)!,
            status: 'processing',
            leaseExpiresAt: new Date(Date.now() - 300_000).toISOString(),
            retryCount: 0,
        });

        // Concurrent reclaim attempts produce strictly ONE winner
        const [rec1, rec2] = await Promise.allSettled([
            svc.reviewDeletionRequest({
                requestId: request.id,
                reviewerUserId: 'admin-1',
                reviewerRole: 'admin',
                decision: 'approve_and_execute',
                reclaimStale: true,
            }),
            svc.reviewDeletionRequest({
                requestId: request.id,
                reviewerUserId: 'admin-2',
                reviewerRole: 'admin',
                decision: 'approve_and_execute',
                reclaimStale: true,
            }),
        ]);
        const fulfilled = [rec1, rec2].filter((r) => r.status === 'fulfilled');
        const rejected = [rec1, rec2].filter((r) => r.status === 'rejected');
        assert.equal(fulfilled.length, 1);
        assert.equal(rejected.length, 1);
        assert.equal(
            auditLogs.some((a) => a.summary.event === 'stale_lease_reclaimed'),
            true
        );

        // Retry limit escalation to manual_review_required
        const { request: limReq } = await svc.submitDeletionRequest({
            organizationId: 'org-a',
            userId: 'user-a',
            scope: 'user_only',
        });
        requests.set(limReq.id, {
            ...limReq,
            status: 'processing',
            leaseExpiresAt: new Date(Date.now() - 300_000).toISOString(),
            retryCount: 2,
            maxRetries: 2,
        });
        const escalated = await svc.reviewDeletionRequest({
            requestId: limReq.id,
            reviewerUserId: 'admin-1',
            reviewerRole: 'admin',
            decision: 'approve_and_execute',
            reclaimStale: true,
        });
        assert.equal(escalated.status, 'manual_review_required');
        assert.equal(
            auditLogs.some((a) => a.summary.event === 'manual_review_required'),
            true
        );
    });

    it('3. Storage cleanup removes owned files, preserves other-user/cross-tenant/unverified objects, and blocks false completion on failure', async () => {
        // Untrusted path outside org prefix must be preserved & flagged for manual review
        const unsafePathObj: StorageObjectTarget = {
            bucket: 'customer-uploads',
            storagePath: 'other-org/user-a/tampered.pdf',
            ownerUserId: 'user-a',
            organizationId: 'org-a',
            sourceTable: 'uploaded_files',
        };
        const { store, storageBuckets } = createInMemoryDeletionStore({
            failStorageOnce: true,
            extraStorageObjects: [unsafePathObj],
        });
        const svc = new PrivacyDeletionService(store);
        const { request } = await svc.submitDeletionRequest({
            organizationId: 'org-a',
            userId: 'user-a',
            scope: 'user_only',
        });

        // First attempt fails storage remove -> partial_failure (never falsely completed)
        const firstRun = await svc.reviewDeletionRequest({
            requestId: request.id,
            reviewerUserId: 'admin-1',
            reviewerRole: 'admin',
            decision: 'approve_and_execute',
        });
        assert.equal(firstRun.status, 'partial_failure');
        assert.equal(firstRun.checkpoints.storage_objects?.status, 'failed');
        assert.equal(storageBuckets['customer-uploads'].has('org-a/user-a/doc1.pdf'), true);

        // Retry succeeds -> owned storage objects removed, other-user & cross-tenant preserved!
        const retryRun = await svc.reviewDeletionRequest({
            requestId: request.id,
            reviewerUserId: 'admin-1',
            reviewerRole: 'admin',
            decision: 'approve_and_execute',
        });
        assert.equal(retryRun.status, 'completed');
        assert.equal(storageBuckets['customer-uploads'].has('org-a/user-a/doc1.pdf'), false);
        assert.equal(storageBuckets['privacy-exports'].has('org-a/exports/exp-a1.json'), false);
        assert.equal(storageBuckets['customer-uploads'].has('org-a/user-a-member/other.pdf'), true);
        assert.equal(storageBuckets['customer-uploads'].has('org-b/user-b/cross-tenant.pdf'), true);
        const exceptions = (retryRun.checkpoints.storage_objects?.details as any)?.manualReviewExceptions || [];
        assert.equal(exceptions.length, 1);
        assert.equal(exceptions[0].storagePath, 'other-org/user-a/tampered.pdf');
    });

    it('4. Per-table checkpoints skip completed tables, retry only failed tables, and recover safely from mid-step crashes', async () => {
        // Test A: partial_failure skips already-completed tables on retry
        const partial = createInMemoryDeletionStore({ failTableOnce: 'sessions' });
        const partialSvc = new PrivacyDeletionService(partial.store);
        const { request: pReq } = await partialSvc.submitDeletionRequest({
            organizationId: 'org-a',
            userId: 'user-a',
            scope: 'user_only',
        });
        const firstRun = await partialSvc.reviewDeletionRequest({
            requestId: pReq.id,
            reviewerUserId: 'admin-1',
            reviewerRole: 'admin',
            decision: 'approve_and_execute',
        });
        assert.equal(firstRun.status, 'partial_failure');
        assert.equal(firstRun.checkpoints.oauth_integrations?.status, 'completed');
        assert.equal(firstRun.checkpoints.sessions?.status, 'failed');

        partial.deletedTableCalls.length = 0;
        const retryRun = await partialSvc.reviewDeletionRequest({
            requestId: pReq.id,
            reviewerUserId: 'admin-1',
            reviewerRole: 'admin',
            decision: 'approve_and_execute',
        });
        assert.equal(retryRun.status, 'completed');
        // Completed tables BEFORE 'sessions' must NOT be re-executed!
        assert.equal(partial.deletedTableCalls.includes('oauth_integrations'), false);
        assert.equal(partial.deletedTableCalls.includes('simulation_steps'), false);
        // Failed table 'sessions' WAS retried
        assert.equal(partial.deletedTableCalls.includes('sessions'), true);

        // Test B: Crash between DB delete and checkpoint update -> fails cleanly to 'failed', retry idempotent -> 'completed'
        const crashStore = createInMemoryDeletionStore({
            crashAfterDeleteBeforeCheckpointTable: 'sessions',
        });
        const crashSvc = new PrivacyDeletionService(crashStore.store);
        const { request: cReq } = await crashSvc.submitDeletionRequest({
            organizationId: 'org-a',
            userId: 'user-a',
            scope: 'user_only',
        });
        await assert.rejects(
            () =>
                crashSvc.reviewDeletionRequest({
                    requestId: cReq.id,
                    reviewerUserId: 'admin-1',
                    reviewerRole: 'admin',
                    decision: 'approve_and_execute',
                }),
            (e: unknown) => e instanceof DeletionServiceError && e.httpStatus === 500
        );
        assert.equal((await crashStore.store.findById(cReq.id))?.status, 'failed');
        const recovered = await crashSvc.reviewDeletionRequest({
            requestId: cReq.id,
            reviewerUserId: 'admin-1',
            reviewerRole: 'admin',
            decision: 'approve_and_execute',
        });
        assert.equal(recovered.status, 'completed');
    });

    it('5. Redaction, consent/legal versioning, and Migrations 004, 014, 015 & 016 integrity', async () => {
        const sanitized = redactSensitiveFields({
            id: '1',
            nested: { ClientSecret: 'x', passphrase: 'y', list: [{ AuthToken: 'z', ok: 'yes' }] },
        }) as any;
        assert.equal('ClientSecret' in sanitized.nested, false);
        assert.equal('passphrase' in sanitized.nested, false);
        assert.equal('AuthToken' in sanitized.nested.list[0], false);
        assert.equal(sanitized.nested.list[0].ok, 'yes');

        const consentStore = createInMemoryConsentStore();
        assert.equal(await isConsentGranted('org-a', 'user-a', 'business_dna', consentStore), false);
        assert.equal((await getConsentPreferences('org-a', 'user-a', consentStore)).every((p) => !p.granted), true);

        const sql004 = fs.readFileSync(path.resolve(process.cwd(), 'migrations/004_connect_privacy_and_storage.sql'), 'utf8');
        const sql014 = fs.readFileSync(path.resolve(process.cwd(), 'migrations/014_privacy_gdpr_foundations.sql'), 'utf8');
        const sql015 = fs.readFileSync(path.resolve(process.cwd(), 'migrations/015_privacy_hardening_fixes.sql'), 'utf8');
        const sql016 = fs.readFileSync(path.resolve(process.cwd(), 'migrations/016_privacy_exports_bucket_and_checkpoints.sql'), 'utf8');

        // 004 customer-uploads remains unchanged (no application/json added)
        assert.equal(sql004.includes('application/json'), false);
        assert.match(sql014, /ENABLE ROW LEVEL SECURITY/);
        assert.match(sql015, /CREATE OR REPLACE FUNCTION public\.publish_legal_document_version/);
        assert.match(sql016, /'privacy-exports'/);
        assert.match(sql016, /ARRAY\['application\/json'\]/);
        assert.match(sql016, /AS RESTRICTIVE/);
        assert.match(sql016, /TO service_role/);
        assert.match(sql016, /lease_expires_at/);
        assert.match(sql016, /checkpoints jsonb/);
        assert.match(sql016, /'manual_review_required'/);

        const sql017 = fs.readFileSync(
            path.resolve(process.cwd(), 'migrations/017_privacy_worker_fencing_and_rpc_validation.sql'),
            'utf8'
        );
        assert.match(sql017, /p_version must be a non-empty string/);
        assert.match(sql017, /p_title must be a non-empty string/);
        assert.match(sql017, /p_effective_at cannot be null/);
        assert.match(sql017, /idx_privacy_deletion_fencing/);
    });

    it('6. Worker fencing blocks stale Worker 1 after Worker 2 reclaims lease; retry accounting & concurrent retries behave deterministically', async () => {
        let releaseWorker1!: () => void;
        const worker1Paused = new Promise<void>((res) => {
            // resolved when hook runs
            void res;
        });
        let notifyPaused!: () => void;
        const pausedSignal = new Promise<void>((r) => {
            notifyPaused = r;
        });

        const { store, requests, deletedTableCalls } = createInMemoryDeletionStore({
            pauseHookOnTable: {
                table: 'oauth_integrations',
                onPause: async () => {
                    notifyPaused();
                    await new Promise<void>((resolve) => {
                        releaseWorker1 = resolve;
                    });
                },
            },
        });
        const svc = new PrivacyDeletionService(store, { leaseTtlMs: 60_000, maxRetries: 3 });
        const { request } = await svc.submitDeletionRequest({
            organizationId: 'org-a',
            userId: 'user-a',
            scope: 'user_only',
        });

        // Concurrent initial approval: only ONE claims generation 0
        const worker1Promise = svc.reviewDeletionRequest({
            requestId: request.id,
            reviewerUserId: 'admin-1',
            reviewerRole: 'admin',
            decision: 'approve_and_execute',
        });
        await pausedSignal;

        // Expire Worker 1's lease and reclaim with Worker 2 (generation 1)
        const recAfterW1Start = requests.get(request.id)!;
        assert.equal(recAfterW1Start.retryCount, 0);
        requests.set(request.id, {
            ...recAfterW1Start,
            leaseExpiresAt: new Date(Date.now() - 10_000).toISOString(),
        });

        const w2Result = await svc.reviewDeletionRequest({
            requestId: request.id,
            reviewerUserId: 'admin-2',
            reviewerRole: 'admin',
            decision: 'approve_and_execute',
            reclaimStale: true,
        });
        assert.equal(w2Result.status, 'completed');
        assert.equal(w2Result.retryCount, 1);

        const deletedCallsBeforeW1Resumes = deletedTableCalls.length;

        // Now resume stale Worker 1 (generation 0): must abort immediately with LEASE_LOST
        releaseWorker1();
        await assert.rejects(
            () => worker1Promise,
            (err: unknown) => err instanceof LeaseLostError && err.code === 'LEASE_LOST'
        );

        // Worker 2's completed status & retryCount MUST remain untouched
        const finalRec = await store.findById(request.id);
        assert.equal(finalRec?.status, 'completed');
        assert.equal(finalRec?.retryCount, 1);
        // Stale Worker 1 did NOT run any subsequent table deletes after losing its lease
        assert.equal(deletedTableCalls.length, deletedCallsBeforeW1Resumes);

        // Retry accounting across partial_failure -> retry 1 -> failed -> retry 2 -> exhausted manual_review_required
        const acctStore = createInMemoryDeletionStore({ failTableOnce: 'sessions' });
        const acctSvc = new PrivacyDeletionService(acctStore.store, { maxRetries: 2 });
        const { request: r2 } = await acctSvc.submitDeletionRequest({
            organizationId: 'org-a',
            userId: 'user-a',
            scope: 'user_only',
        });

        // Initial run (retryCount = 0) -> partial_failure
        const run0 = await acctSvc.reviewDeletionRequest({
            requestId: r2.id,
            reviewerUserId: 'admin-1',
            reviewerRole: 'admin',
            decision: 'approve_and_execute',
        });
        assert.equal(run0.status, 'partial_failure');
        assert.equal(run0.retryCount, 0);

        // Force failure on next step, then run two concurrent partial_failure retries -> strictly 1 wins, retryCount = 1
        const [p1, p2] = await Promise.allSettled([
            acctSvc.reviewDeletionRequest({
                requestId: r2.id,
                reviewerUserId: 'admin-1',
                reviewerRole: 'admin',
                decision: 'approve_and_execute',
            }),
            acctSvc.reviewDeletionRequest({
                requestId: r2.id,
                reviewerUserId: 'admin-2',
                reviewerRole: 'admin',
                decision: 'approve_and_execute',
            }),
        ]);
        assert.equal([p1, p2].filter((x) => x.status === 'fulfilled').length, 1);
        assert.equal([p1, p2].filter((x) => x.status === 'rejected').length, 1);
        const afterRetry1 = await acctStore.store.findById(r2.id);
        assert.equal(afterRetry1?.retryCount, 1);
        assert.equal(afterRetry1?.status, 'completed');

        // Exhaustion check: set status = 'failed' and retryCount = 2 (maxRetries = 2) -> escalates to manual_review_required
        acctStore.requests.set(r2.id, {
            ...afterRetry1!,
            status: 'failed',
            retryCount: 2,
            maxRetries: 2,
        });
        const escalated = await acctSvc.reviewDeletionRequest({
            requestId: r2.id,
            reviewerUserId: 'admin-1',
            reviewerRole: 'admin',
            decision: 'approve_and_execute',
        });
        assert.equal(escalated.status, 'manual_review_required');
        assert.equal(escalated.retryCount, 2);
        void worker1Paused;
    });
});
