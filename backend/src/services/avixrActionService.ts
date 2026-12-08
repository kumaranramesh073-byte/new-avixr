/* ═══════════════════════════════════════════════════════════════════════════
   Q-SIMUTRON — Stage 7: Natural-Language Action Understanding & Confirmation
   - Controlled Action Registry (read_only | low_risk | high_impact)
   - Strict schema validation (never executes arbitrary SQL/shell/FS/billing)
   - Mandatory confirmation for mutating/high-impact actions bound to:
     userId + organizationId + actionId + paramsHash + expiresAt
   - Replay & parameter-tampering protection + audit logging
   ═══════════════════════════════════════════════════════════════════════════ */

import { createHash, randomUUID } from 'node:crypto';
import { supabaseAdmin } from '../middleware/auth.js';
import type { AvixrMemoryService, MemoryTenantContext } from './avixrMemoryService.js';

export type ActionRiskLevel = 'read_only' | 'low_risk' | 'high_impact';
export type ConfirmationStatus = 'pending' | 'executing' | 'confirmed' | 'cancelled' | 'expired' | 'executed' | 'failed' | 'recovery_required';

export interface ActionDefinition {
    actionId: string;
    description: string;
    riskLevel: ActionRiskLevel;
    requiresConfirmation: boolean;
    requiredParams: string[];
    optionalParams: string[];
    validateParams(params: Record<string, unknown>): Record<string, unknown>;
    execute(tenant: MemoryTenantContext, params: Record<string, unknown>): Promise<Record<string, unknown>>;
}

export interface ActionConfirmationRecord {
    confirmationId: string;
    userId: string;
    organizationId: string;
    actionId: string;
    paramsHash: string;
    parameters: Record<string, unknown>;
    riskLevel: ActionRiskLevel;
    status: ConfirmationStatus;
    idempotencyKey: string;
    claimOwner?: string;
    claimedAt?: string;
    leaseExpiresAt?: string;
    attemptCount: number;
    lastError?: string;
    executionResult?: Record<string, unknown>;
    expiresAt: string;
    executedAt?: string;
    createdAt: string;
}

export interface ActionAuditEntry {
    auditId: string;
    userId: string;
    organizationId: string;
    actionId: string;
    outcome: 'previewed' | 'executed' | 'cancelled' | 'denied' | 'failed';
    reason?: string;
    timestamp: string;
}

export class ActionServiceError extends Error {
    public readonly statusCode: number;
    public readonly code: string;

    constructor(statusCode: number, code: string, message: string) {
        super(message);
        this.statusCode = statusCode;
        this.code = code;
    }
}

function hashParams(params: Record<string, unknown>): string {
    const canonical = JSON.stringify(params, Object.keys(params).sort());
    return createHash('sha256').update(canonical).digest('hex');
}

export interface ActionConfirmationStore {
    createConfirmation(record: ActionConfirmationRecord): Promise<void>;
    getConfirmation(confirmationId: string): Promise<ActionConfirmationRecord | null>;
    claimConfirmation(params: {
        confirmationId: string;
        userId: string;
        organizationId: string;
        claimOwner: string;
        leaseTtlMs: number;
        expectedActionId?: string;
        expectedParamsHash?: string;
    }): Promise<ActionConfirmationRecord | null>;
    recoverStaleExecution(confirmationId: string, organizationId: string, nowIso: string): Promise<ActionConfirmationRecord | null>;
    updateConfirmationStatus(
        confirmationId: string,
        status: ConfirmationStatus,
        executedAt?: string,
        extra?: { lastError?: string; executionResult?: Record<string, unknown> }
    ): Promise<void>;
    appendAudit(entry: ActionAuditEntry): Promise<void>;
    listAudits(organizationId: string): Promise<ActionAuditEntry[]>;
}

export class InMemoryActionConfirmationStore implements ActionConfirmationStore {
    private readonly confirmations = new Map<string, ActionConfirmationRecord>();
    private readonly audits: ActionAuditEntry[] = [];

    async createConfirmation(record: ActionConfirmationRecord): Promise<void> {
        this.confirmations.set(record.confirmationId, { ...record });
    }

    async getConfirmation(confirmationId: string): Promise<ActionConfirmationRecord | null> {
        const rec = this.confirmations.get(confirmationId);
        return rec ? { ...rec } : null;
    }

    async claimConfirmation(params: {
        confirmationId: string;
        userId: string;
        organizationId: string;
        claimOwner: string;
        leaseTtlMs: number;
        expectedActionId?: string;
        expectedParamsHash?: string;
    }): Promise<ActionConfirmationRecord | null> {
        const rec = this.confirmations.get(params.confirmationId);
        if (!rec) return null;
        if (rec.userId !== params.userId || rec.organizationId !== params.organizationId) return null;
        if (rec.status !== 'pending') return null;
        if (new Date(rec.expiresAt).getTime() <= Date.now()) return null;
        if (params.expectedActionId && rec.actionId !== params.expectedActionId) return null;
        if (params.expectedParamsHash && rec.paramsHash !== params.expectedParamsHash) return null;
        const now = Date.now();
        rec.status = 'executing';
        rec.claimOwner = params.claimOwner;
        rec.claimedAt = new Date(now).toISOString();
        rec.leaseExpiresAt = new Date(now + params.leaseTtlMs).toISOString();
        rec.attemptCount = (rec.attemptCount ?? 0) + 1;
        return { ...rec };
    }

    async recoverStaleExecution(confirmationId: string, organizationId: string, nowIso: string): Promise<ActionConfirmationRecord | null> {
        const rec = this.confirmations.get(confirmationId);
        if (!rec || rec.organizationId !== organizationId) return null;
        if (rec.status !== 'executing') return null;
        if (!rec.leaseExpiresAt || new Date(rec.leaseExpiresAt).getTime() > new Date(nowIso).getTime()) return null;
        rec.status = 'recovery_required';
        rec.lastError = 'Execution lease expired before completion; manual reconciliation required.';
        return { ...rec };
    }

    async updateConfirmationStatus(
        confirmationId: string,
        status: ConfirmationStatus,
        executedAt?: string,
        extra?: { lastError?: string; executionResult?: Record<string, unknown> }
    ): Promise<void> {
        const existing = this.confirmations.get(confirmationId);
        if (existing) {
            existing.status = status;
            if (executedAt) existing.executedAt = executedAt;
            if (extra?.lastError !== undefined) existing.lastError = extra.lastError;
            if (extra?.executionResult !== undefined) existing.executionResult = extra.executionResult;
        }
    }

    async appendAudit(entry: ActionAuditEntry): Promise<void> {
        this.audits.push({ ...entry });
    }

    async listAudits(organizationId: string): Promise<ActionAuditEntry[]> {
        return this.audits.filter((a) => a.organizationId === organizationId).map((a) => ({ ...a }));
    }
}

export class SupabaseActionConfirmationStore implements ActionConfirmationStore {
    async createConfirmation(record: ActionConfirmationRecord): Promise<void> {
        if (!supabaseAdmin) throw new ActionServiceError(503, 'DB_UNAVAILABLE', 'Database unavailable.');
        const { error } = await supabaseAdmin.from('avixr_action_confirmations').insert({
            id: record.confirmationId,
            organization_id: record.organizationId,
            user_id: record.userId,
            action_id: record.actionId,
            params_hash: record.paramsHash,
            parameters: record.parameters,
            risk_level: record.riskLevel,
            status: record.status,
            idempotency_key: record.idempotencyKey,
            attempt_count: record.attemptCount,
            expires_at: record.expiresAt,
            created_at: record.createdAt,
        });
        if (error) throw new ActionServiceError(500, 'DB_ERROR', error.message);
    }

    async getConfirmation(confirmationId: string): Promise<ActionConfirmationRecord | null> {
        if (!supabaseAdmin) return null;
        const { data } = await supabaseAdmin
            .from('avixr_action_confirmations')
            .select('*')
            .eq('id', confirmationId)
            .maybeSingle();
        if (!data) return null;
        return {
            confirmationId: data.id,
            userId: data.user_id,
            organizationId: data.organization_id,
            actionId: data.action_id,
            paramsHash: data.params_hash,
            parameters: data.parameters ?? {},
            riskLevel: data.risk_level,
            status: data.status,
            idempotencyKey: data.idempotency_key ?? data.id,
            attemptCount: Number(data.attempt_count ?? 0),
            expiresAt: data.expires_at,
            executedAt: data.executed_at ?? undefined,
            createdAt: data.created_at,
        };
    }

    async claimConfirmation(params: {
        confirmationId: string;
        userId: string;
        organizationId: string;
        claimOwner: string;
        leaseTtlMs: number;
        expectedActionId?: string;
        expectedParamsHash?: string;
    }): Promise<ActionConfirmationRecord | null> {
        if (!supabaseAdmin) throw new ActionServiceError(503, 'DB_UNAVAILABLE', 'Database unavailable.');
        const now = Date.now();
        const nowIso = new Date(now).toISOString();
        const leaseExpiresAt = new Date(now + params.leaseTtlMs).toISOString();
        let query = supabaseAdmin
            .from('avixr_action_confirmations')
            .update({
                status: 'executing',
                claim_owner: params.claimOwner,
                claimed_at: nowIso,
                lease_expires_at: leaseExpiresAt,
            })
            .eq('id', params.confirmationId)
            .eq('user_id', params.userId)
            .eq('organization_id', params.organizationId)
            .eq('status', 'pending')
            .gt('expires_at', nowIso);
        if (params.expectedActionId) query = query.eq('action_id', params.expectedActionId);
        if (params.expectedParamsHash) query = query.eq('params_hash', params.expectedParamsHash);

        const { data } = await query.select('*').maybeSingle();
        if (!data) return null;
        return {
            confirmationId: data.id,
            userId: data.user_id,
            organizationId: data.organization_id,
            actionId: data.action_id,
            paramsHash: data.params_hash,
            parameters: data.parameters ?? {},
            riskLevel: data.risk_level,
            status: data.status,
            idempotencyKey: data.idempotency_key ?? data.id,
            claimOwner: data.claim_owner ?? undefined,
            claimedAt: data.claimed_at ?? undefined,
            leaseExpiresAt: data.lease_expires_at ?? undefined,
            attemptCount: Number(data.attempt_count ?? 1),
            lastError: data.last_error ?? undefined,
            executionResult: data.execution_result ?? undefined,
            expiresAt: data.expires_at,
            executedAt: data.executed_at ?? undefined,
            createdAt: data.created_at,
        };
    }

    async recoverStaleExecution(confirmationId: string, organizationId: string, nowIso: string): Promise<ActionConfirmationRecord | null> {
        if (!supabaseAdmin) throw new ActionServiceError(503, 'DB_UNAVAILABLE', 'Database unavailable.');
        const { data } = await supabaseAdmin
            .from('avixr_action_confirmations')
            .update({
                status: 'recovery_required',
                last_error: 'Execution lease expired before completion; manual reconciliation required.',
            })
            .eq('id', confirmationId)
            .eq('organization_id', organizationId)
            .eq('status', 'executing')
            .lte('lease_expires_at', nowIso)
            .select('*')
            .maybeSingle();
        if (!data) return null;
        return {
            confirmationId: data.id,
            userId: data.user_id,
            organizationId: data.organization_id,
            actionId: data.action_id,
            paramsHash: data.params_hash,
            parameters: data.parameters ?? {},
            riskLevel: data.risk_level,
            status: data.status,
            idempotencyKey: data.idempotency_key ?? data.id,
            attemptCount: Number(data.attempt_count ?? 1),
            lastError: data.last_error ?? undefined,
            expiresAt: data.expires_at,
            createdAt: data.created_at,
        };
    }

    async updateConfirmationStatus(
        confirmationId: string,
        status: ConfirmationStatus,
        executedAt?: string,
        extra?: { lastError?: string; executionResult?: Record<string, unknown> }
    ): Promise<void> {
        if (!supabaseAdmin) throw new ActionServiceError(503, 'DB_UNAVAILABLE', 'Database unavailable.');
        const { error } = await supabaseAdmin
            .from('avixr_action_confirmations')
            .update({
                status,
                ...(executedAt ? { executed_at: executedAt } : {}),
                ...(extra?.lastError !== undefined ? { last_error: extra.lastError } : {}),
                ...(extra?.executionResult !== undefined ? { execution_result: extra.executionResult } : {}),
            })
            .eq('id', confirmationId);
        if (error) throw new ActionServiceError(500, 'DB_ERROR', error.message);
    }

    async appendAudit(entry: ActionAuditEntry): Promise<void> {
        if (!supabaseAdmin) return;
        await supabaseAdmin.from('avixr_intelligence_audit').insert({
            id: entry.auditId,
            organization_id: entry.organizationId,
            user_id: entry.userId,
            event_type: 'nl_action',
            action_id: entry.actionId,
            outcome: entry.outcome,
            metadata: { reason: entry.reason ?? null },
            created_at: entry.timestamp,
        });
    }

    async listAudits(organizationId: string): Promise<ActionAuditEntry[]> {
        if (!supabaseAdmin) return [];
        const { data } = await supabaseAdmin
            .from('avixr_intelligence_audit')
            .select('*')
            .eq('organization_id', organizationId)
            .order('created_at', { ascending: false })
            .limit(100);
        return (data ?? []).map((row: any) => ({
            auditId: row.id,
            userId: row.user_id,
            organizationId: row.organization_id,
            actionId: row.action_id ?? '',
            outcome: row.outcome,
            reason: row.metadata?.reason ?? undefined,
            timestamp: row.created_at,
        }));
    }
}

export class AvixrActionService {
    private readonly registry = new Map<string, ActionDefinition>();
    private readonly store: ActionConfirmationStore;
    private readonly inFlightConfirmations = new Set<string>();
    private readonly memoryService?: AvixrMemoryService;

    constructor(
        memoryService?: AvixrMemoryService,
        store: ActionConfirmationStore = new SupabaseActionConfirmationStore()
    ) {
        this.memoryService = memoryService;
        this.store = store;
        this.registerDefaultActions();
    }

    private registerDefaultActions(): void {
        this.registerAction({
            actionId: 'simulation.preview_impact',
            description: 'Preview estimated impact of a cost, demand, or delay perturbation (read-only).',
            riskLevel: 'read_only',
            requiresConfirmation: false,
            requiredParams: ['metric', 'deltaPercent'],
            optionalParams: ['horizonDays'],
            validateParams(params) {
                const metric = String(params.metric ?? '').trim();
                const deltaPercent = Number(params.deltaPercent);
                if (!metric || !Number.isFinite(deltaPercent) || Math.abs(deltaPercent) > 500) {
                    throw new ActionServiceError(400, 'INVALID_PARAMS', 'metric and bounded deltaPercent (-500..500) are required.');
                }
                const horizonDays = params.horizonDays !== undefined ? Number(params.horizonDays) : 30;
                return { metric, deltaPercent, horizonDays };
            },
            async execute(_tenant, params) {
                return {
                    mode: 'read_only_preview',
                    metric: params.metric,
                    deltaPercent: params.deltaPercent,
                    horizonDays: params.horizonDays,
                    summary: `Projected ${params.deltaPercent}% shift in ${params.metric} over ${params.horizonDays} days.`,
                };
            },
        });

        this.registerAction({
            actionId: 'simulation.create_scenario',
            description: 'Create a new simulation scenario with specified parameters.',
            riskLevel: 'low_risk',
            requiresConfirmation: true,
            requiredParams: ['title', 'driver'],
            optionalParams: ['deltaPercent'],
            validateParams(params) {
                const title = String(params.title ?? '').trim();
                const driver = String(params.driver ?? '').trim();
                if (!title || !driver) {
                    throw new ActionServiceError(400, 'INVALID_PARAMS', 'title and driver are required.');
                }
                const deltaPercent = params.deltaPercent !== undefined ? Number(params.deltaPercent) : 10;
                return { title, driver, deltaPercent };
            },
            async execute(tenant, params) {
                return {
                    scenarioId: randomUUID(),
                    organizationId: tenant.organizationId,
                    createdBy: tenant.userId,
                    title: params.title,
                    driver: params.driver,
                    deltaPercent: params.deltaPercent,
                    status: 'created',
                };
            },
        });

        this.registerAction({
            actionId: 'memory.save_context',
            description: 'Save an explicit working context fact into persistent memory.',
            riskLevel: 'low_risk',
            requiresConfirmation: true,
            requiredParams: ['content'],
            optionalParams: ['category'],
            validateParams(params) {
                const content = String(params.content ?? '').trim();
                const category = params.category === 'organization' ? 'organization' : 'user';
                if (!content) {
                    throw new ActionServiceError(400, 'INVALID_PARAMS', 'content is required.');
                }
                return { content, category };
            },
            execute: async (tenant, params) => {
                if (!this.memoryService) {
                    throw new ActionServiceError(503, 'MEMORY_UNAVAILABLE', 'Memory service unavailable.');
                }
                const res = await this.memoryService.createMemory(tenant, {
                    category: params.category as 'user' | 'organization',
                    content: String(params.content),
                    sourceType: 'nl_action',
                    verificationStatus: 'user_confirmed',
                });
                return { saved: true, memoryId: res.memory.id, deduplicated: res.deduplicated };
            },
        });
    }

    registerAction(def: ActionDefinition): void {
        this.registry.set(def.actionId, def);
    }

    async listAudits(organizationId: string): Promise<ActionAuditEntry[]> {
        return this.store.listAudits(organizationId);
    }

    classifyNaturalLanguage(text: string): {
        actionId: string;
        parameters: Record<string, unknown>;
        confidence: number;
    } {
        const lower = (text ?? '').trim().toLowerCase();
        if (!lower) {
            throw new ActionServiceError(400, 'EMPTY_INPUT', 'Natural-language input cannot be empty.');
        }

        const pctMatch = lower.match(/(-?\d+(?:\.\d+)?)\s*%/);
        const deltaPercent = pctMatch ? Number(pctMatch[1]) : 10;

        if (lower.includes('create') && lower.includes('scenario')) {
            return {
                actionId: 'simulation.create_scenario',
                parameters: {
                    title: text.trim().slice(0, 80),
                    driver: lower.includes('cost') ? 'operating_cost' : 'demand',
                    deltaPercent,
                },
                confidence: 0.88,
            };
        }

        if (lower.includes('remember') || lower.includes('save')) {
            return {
                actionId: 'memory.save_context',
                parameters: { content: text.trim(), category: 'user' },
                confidence: 0.85,
            };
        }

        if (lower.includes('simulate') || lower.includes('impact') || lower.includes('delay') || lower.includes('compare')) {
            return {
                actionId: 'simulation.preview_impact',
                parameters: {
                    metric: lower.includes('cost') ? 'raw_material_cost' : lower.includes('delay') ? 'supply_chain_lead_time' : 'revenue',
                    deltaPercent,
                    horizonDays: 30,
                },
                confidence: 0.85,
            };
        }

        throw new ActionServiceError(400, 'UNSUPPORTED_INTENT', 'Could not map request to a supported safe action.');
    }

    async interpretAndPrepare(
        tenant: MemoryTenantContext,
        input: { text: string; ttlSeconds?: number }
    ): Promise<{
        actionId: string;
        description: string;
        riskLevel: ActionRiskLevel;
        requiresConfirmation: boolean;
        parameters: Record<string, unknown>;
        confirmationId?: string;
        expiresAt?: string;
        executionResult?: Record<string, unknown>;
        memoryContextCount: number;
    }> {
        let memoryContextCount = 0;
        if (this.memoryService) {
            const mem = await this.memoryService.retrieveRelevantContext(tenant, input.text, 5, 1000);
            memoryContextCount = mem.memories.length;
        }

        const classified = this.classifyNaturalLanguage(input.text);
        const def = this.registry.get(classified.actionId);
        if (!def) {
            throw new ActionServiceError(400, 'UNKNOWN_ACTION', `Unsupported action: ${classified.actionId}`);
        }

        const validatedParams = def.validateParams(classified.parameters);

        if (!def.requiresConfirmation) {
            const executionResult = await def.execute(tenant, validatedParams);
            await this.store.appendAudit({
                auditId: randomUUID(),
                userId: tenant.userId,
                organizationId: tenant.organizationId,
                actionId: def.actionId,
                outcome: 'executed',
                timestamp: new Date().toISOString(),
            });
            return {
                actionId: def.actionId,
                description: def.description,
                riskLevel: def.riskLevel,
                requiresConfirmation: false,
                parameters: validatedParams,
                executionResult,
                memoryContextCount,
            };
        }

        const now = new Date();
        const expiresAt = new Date(now.getTime() + (input.ttlSeconds ?? 300) * 1000).toISOString();
        const confirmationId = randomUUID();
        const record: ActionConfirmationRecord = {
            confirmationId,
            userId: tenant.userId,
            organizationId: tenant.organizationId,
            actionId: def.actionId,
            paramsHash: hashParams(validatedParams),
            parameters: validatedParams,
            riskLevel: def.riskLevel,
            status: 'pending',
            idempotencyKey: `idem_${confirmationId}`,
            attemptCount: 0,
            expiresAt,
            createdAt: now.toISOString(),
        };
        await this.store.createConfirmation(record);

        await this.store.appendAudit({
            auditId: randomUUID(),
            userId: tenant.userId,
            organizationId: tenant.organizationId,
            actionId: def.actionId,
            outcome: 'previewed',
            timestamp: now.toISOString(),
        });

        return {
            actionId: def.actionId,
            description: def.description,
            riskLevel: def.riskLevel,
            requiresConfirmation: true,
            parameters: validatedParams,
            confirmationId,
            expiresAt,
            memoryContextCount,
        };
    }

    async confirmAndExecute(
        tenant: MemoryTenantContext,
        input: { confirmationId: string; expectedActionId?: string; expectedParameters?: Record<string, unknown> }
    ): Promise<{ confirmationId: string; actionId: string; result: Record<string, unknown> }> {
        const expectedParamsHash = input.expectedParameters
            ? hashParams(input.expectedParameters)
            : undefined;

        const claimOwner = `worker_${randomUUID()}`;
        const claimed = await this.store.claimConfirmation({
            confirmationId: input.confirmationId,
            userId: tenant.userId,
            organizationId: tenant.organizationId,
            claimOwner,
            leaseTtlMs: 60_000,
            expectedActionId: input.expectedActionId,
            expectedParamsHash,
        });

        if (!claimed) {
            const record = await this.store.getConfirmation(input.confirmationId);
            if (!record) {
                throw new ActionServiceError(404, 'CONFIRMATION_NOT_FOUND', 'Confirmation not found.');
            }
            if (record.organizationId !== tenant.organizationId || record.userId !== tenant.userId) {
                await this.store.appendAudit({
                    auditId: randomUUID(),
                    userId: tenant.userId,
                    organizationId: tenant.organizationId,
                    actionId: record.actionId,
                    outcome: 'denied',
                    reason: 'Cross-user or cross-tenant confirmation attempt',
                    timestamp: new Date().toISOString(),
                });
                throw new ActionServiceError(403, 'FORBIDDEN', 'Confirmation belongs to another user or organization.');
            }
            if (record.status === 'executed') {
                throw new ActionServiceError(409, 'ALREADY_EXECUTED', 'Confirmation has already been executed.');
            }
            if (record.status === 'recovery_required') {
                throw new ActionServiceError(409, 'RECOVERY_REQUIRED', 'Previous execution lease expired; manual reconciliation required.');
            }
            if ((record.status as string) === 'executing') {
                throw new ActionServiceError(409, 'CONCURRENT_EXECUTION', 'Confirmation execution already in progress.');
            }
            if (record.status === 'cancelled') {
                throw new ActionServiceError(409, 'CANCELLED', 'Confirmation was cancelled.');
            }
            if (new Date(record.expiresAt).getTime() <= Date.now()) {
                await this.store.updateConfirmationStatus(record.confirmationId, 'expired');
                throw new ActionServiceError(410, 'CONFIRMATION_EXPIRED', 'Confirmation has expired.');
            }
            if (input.expectedActionId && input.expectedActionId !== record.actionId) {
                throw new ActionServiceError(400, 'PARAMETER_TAMPERED', 'Action ID does not match confirmed preview.');
            }
            if (expectedParamsHash && expectedParamsHash !== record.paramsHash) {
                throw new ActionServiceError(400, 'PARAMETER_TAMPERED', 'Parameters do not match confirmed preview.');
            }
            throw new ActionServiceError(409, 'CLAIM_FAILED', `Confirmation cannot be claimed in status ${record.status}.`);
        }

        const def = this.registry.get(claimed.actionId);
        if (!def) {
            await this.store.updateConfirmationStatus(claimed.confirmationId, 'failed');
            throw new ActionServiceError(400, 'UNKNOWN_ACTION', 'Action no longer registered.');
        }

        try {
            const result = await def.execute(tenant, claimed.parameters);
            const executedAt = new Date().toISOString();
            await this.store.updateConfirmationStatus(claimed.confirmationId, 'executed', executedAt, {
                executionResult: result,
            });
            await this.store.appendAudit({
                auditId: randomUUID(),
                userId: tenant.userId,
                organizationId: tenant.organizationId,
                actionId: claimed.actionId,
                outcome: 'executed',
                timestamp: executedAt,
            });
            return { confirmationId: claimed.confirmationId, actionId: claimed.actionId, result };
        } catch (err) {
            const errMsg = err instanceof Error ? err.message : 'Execution failed';
            await this.store.updateConfirmationStatus(claimed.confirmationId, 'failed', undefined, {
                lastError: errMsg,
            }).catch(() => undefined);
            await this.store.appendAudit({
                auditId: randomUUID(),
                userId: tenant.userId,
                organizationId: tenant.organizationId,
                actionId: claimed.actionId,
                outcome: 'failed',
                reason: errMsg,
                timestamp: new Date().toISOString(),
            });
            throw err;
        }
    }

    async recoverStaleExecution(
        tenant: MemoryTenantContext,
        confirmationId: string
    ): Promise<ActionConfirmationRecord> {
        const recovered = await this.store.recoverStaleExecution(
            confirmationId,
            tenant.organizationId,
            new Date().toISOString()
        );
        if (!recovered) {
            throw new ActionServiceError(409, 'RECOVERY_NOT_APPLICABLE', 'No stale executing confirmation found to recover.');
        }
        await this.store.appendAudit({
            auditId: randomUUID(),
            userId: tenant.userId,
            organizationId: tenant.organizationId,
            actionId: recovered.actionId,
            outcome: 'failed',
            reason: 'Stale execution lease expired; transitioned to recovery_required',
            timestamp: new Date().toISOString(),
        });
        return recovered;
    }

    async cancelConfirmation(tenant: MemoryTenantContext, confirmationId: string): Promise<{ status: 'cancelled' }> {
        const record = await this.store.getConfirmation(confirmationId);
        if (!record) throw new ActionServiceError(404, 'CONFIRMATION_NOT_FOUND', 'Confirmation not found.');
        if (record.organizationId !== tenant.organizationId || record.userId !== tenant.userId) {
            throw new ActionServiceError(403, 'FORBIDDEN', 'Access denied.');
        }
        if (record.status === 'executed') {
            throw new ActionServiceError(409, 'ALREADY_EXECUTED', 'Cannot cancel an already executed action.');
        }
        await this.store.updateConfirmationStatus(confirmationId, 'cancelled');
        await this.store.appendAudit({
            auditId: randomUUID(),
            userId: tenant.userId,
            organizationId: tenant.organizationId,
            actionId: record.actionId,
            outcome: 'cancelled',
            timestamp: new Date().toISOString(),
        });
        return { status: 'cancelled' };
    }
}
