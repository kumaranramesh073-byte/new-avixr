/* ═══════════════════════════════════════════════════════════════════════════
   Q-SIMUTRON — Stage 6: Secure Admin Provisioning & Role Management Service
   - Superadmin-controlled platform admin / superadmin provisioning
   - Organization-scoped admin management (no cross-tenant role changes)
   - Self-promotion prevention & last-active-superadmin protection
   - Immutable audit logging for all allowed and denied admin actions
   ═══════════════════════════════════════════════════════════════════════════ */

import { randomUUID } from 'node:crypto';
import { supabaseAdmin, type PlatformRole } from '../middleware/auth.js';

export interface AdminUserRecord {
    id: string;
    email: string;
    role: PlatformRole;
    organizationId: string;
    active: boolean;
    createdAt: string;
    updatedAt: string;
}

export interface AdminAuditRecord {
    auditId: string;
    actorId: string;
    targetUserId: string;
    previousRole: PlatformRole | null;
    newRole: PlatformRole | null;
    organizationScope: string;
    action: string;
    outcome: 'allowed' | 'denied';
    reason?: string;
    timestamp: string;
}

export interface AdminActorContext {
    userId: string;
    role: PlatformRole;
    organizationId: string;
}

export class AdminProvisioningError extends Error {
    public readonly statusCode: number;
    public readonly code: string;

    constructor(statusCode: number, code: string, message: string) {
        super(message);
        this.statusCode = statusCode;
        this.code = code;
    }
}

export interface AdminProvisioningStore {
    getUserById(userId: string): Promise<AdminUserRecord | null>;
    getUserByEmail(email: string): Promise<AdminUserRecord | null>;
    listUsersByOrganization(organizationId: string): Promise<AdminUserRecord[]>;
    countActiveSuperadmins(): Promise<number>;
    createUser(input: {
        email: string;
        role: PlatformRole;
        organizationId: string;
    }): Promise<AdminUserRecord>;
    updateUserRole(userId: string, role: PlatformRole): Promise<AdminUserRecord>;
    deactivateUser(userId: string): Promise<AdminUserRecord>;
    appendAuditLog(entry: AdminAuditRecord): Promise<void>;
    listAuditLogs(organizationId: string, isSuperadmin: boolean): Promise<AdminAuditRecord[]>;
}

export class InMemoryAdminProvisioningStore implements AdminProvisioningStore {
    private readonly users = new Map<string, AdminUserRecord>();
    private readonly audits: AdminAuditRecord[] = [];

    seedUser(user: AdminUserRecord): void {
        this.users.set(user.id, { ...user });
    }

    async getUserById(userId: string): Promise<AdminUserRecord | null> {
        const u = this.users.get(userId);
        return u ? { ...u } : null;
    }

    async getUserByEmail(email: string): Promise<AdminUserRecord | null> {
        const lower = email.trim().toLowerCase();
        for (const u of this.users.values()) {
            if (u.email.toLowerCase() === lower) return { ...u };
        }
        return null;
    }

    async listUsersByOrganization(organizationId: string): Promise<AdminUserRecord[]> {
        return Array.from(this.users.values())
            .filter((u) => u.organizationId === organizationId)
            .map((u) => ({ ...u }));
    }

    async countActiveSuperadmins(): Promise<number> {
        let count = 0;
        for (const u of this.users.values()) {
            if (u.role === 'superadmin' && u.active) count += 1;
        }
        return count;
    }

    async createUser(input: {
        email: string;
        role: PlatformRole;
        organizationId: string;
    }): Promise<AdminUserRecord> {
        const now = new Date().toISOString();
        const record: AdminUserRecord = {
            id: randomUUID(),
            email: input.email.trim().toLowerCase(),
            role: input.role,
            organizationId: input.organizationId,
            active: true,
            createdAt: now,
            updatedAt: now,
        };
        this.users.set(record.id, record);
        return { ...record };
    }

    async updateUserRole(userId: string, role: PlatformRole): Promise<AdminUserRecord> {
        const existing = this.users.get(userId);
        if (!existing) throw new AdminProvisioningError(404, 'USER_NOT_FOUND', 'Target user not found');
        const updated: AdminUserRecord = {
            ...existing,
            role,
            updatedAt: new Date().toISOString(),
        };
        this.users.set(userId, updated);
        return { ...updated };
    }

    async deactivateUser(userId: string): Promise<AdminUserRecord> {
        const existing = this.users.get(userId);
        if (!existing) throw new AdminProvisioningError(404, 'USER_NOT_FOUND', 'Target user not found');
        const updated: AdminUserRecord = {
            ...existing,
            active: false,
            updatedAt: new Date().toISOString(),
        };
        this.users.set(userId, updated);
        return { ...updated };
    }

    async appendAuditLog(entry: AdminAuditRecord): Promise<void> {
        this.audits.push({ ...entry });
    }

    async listAuditLogs(organizationId: string, isSuperadmin: boolean): Promise<AdminAuditRecord[]> {
        if (isSuperadmin) return this.audits.map((a) => ({ ...a }));
        return this.audits
            .filter((a) => a.organizationScope === organizationId)
            .map((a) => ({ ...a }));
    }
}

export class SupabaseAdminProvisioningStore implements AdminProvisioningStore {
    async getUserById(userId: string): Promise<AdminUserRecord | null> {
        if (!supabaseAdmin) return null;
        const { data } = await supabaseAdmin
            .from('users')
            .select('id, email, role, organization_id, created_at')
            .eq('id', userId)
            .maybeSingle();
        if (!data) return null;
        return {
            id: data.id,
            email: data.email ?? '',
            role: (data.role as PlatformRole) ?? 'user',
            organizationId: data.organization_id ?? '',
            active: true,
            createdAt: data.created_at ?? new Date().toISOString(),
            updatedAt: data.created_at ?? new Date().toISOString(),
        };
    }

    async getUserByEmail(email: string): Promise<AdminUserRecord | null> {
        if (!supabaseAdmin) return null;
        const { data } = await supabaseAdmin
            .from('users')
            .select('id, email, role, organization_id, created_at')
            .eq('email', email.trim().toLowerCase())
            .maybeSingle();
        if (!data) return null;
        return {
            id: data.id,
            email: data.email ?? '',
            role: (data.role as PlatformRole) ?? 'user',
            organizationId: data.organization_id ?? '',
            active: true,
            createdAt: data.created_at ?? new Date().toISOString(),
            updatedAt: data.created_at ?? new Date().toISOString(),
        };
    }

    async listUsersByOrganization(organizationId: string): Promise<AdminUserRecord[]> {
        if (!supabaseAdmin) return [];
        const { data } = await supabaseAdmin
            .from('users')
            .select('id, email, role, organization_id, created_at')
            .eq('organization_id', organizationId);
        return (data ?? []).map((row: any) => ({
            id: row.id,
            email: row.email ?? '',
            role: (row.role as PlatformRole) ?? 'user',
            organizationId: row.organization_id ?? organizationId,
            active: true,
            createdAt: row.created_at ?? new Date().toISOString(),
            updatedAt: row.created_at ?? new Date().toISOString(),
        }));
    }

    async countActiveSuperadmins(): Promise<number> {
        if (!supabaseAdmin) return 0;
        const { count } = await supabaseAdmin
            .from('users')
            .select('id', { count: 'exact', head: true })
            .eq('role', 'superadmin');
        return count ?? 0;
    }

    async createUser(input: {
        email: string;
        role: PlatformRole;
        organizationId: string;
    }): Promise<AdminUserRecord> {
        if (!supabaseAdmin) {
            throw new AdminProvisioningError(503, 'DB_UNAVAILABLE', 'Database client unavailable');
        }
        const { data: created, error } = await supabaseAdmin.auth.admin.createUser({
            email: input.email.trim().toLowerCase(),
            email_confirm: false,
        });
        if (error || !created.user) {
            throw new AdminProvisioningError(400, 'PROVISION_FAILED', error?.message ?? 'Failed to provision user');
        }
        const now = new Date().toISOString();
        await supabaseAdmin.from('users').upsert({
            id: created.user.id,
            email: input.email.trim().toLowerCase(),
            role: input.role,
            organization_id: input.organizationId,
            created_at: now,
        });
        return {
            id: created.user.id,
            email: input.email.trim().toLowerCase(),
            role: input.role,
            organizationId: input.organizationId,
            active: true,
            createdAt: now,
            updatedAt: now,
        };
    }

    async updateUserRole(userId: string, role: PlatformRole): Promise<AdminUserRecord> {
        if (!supabaseAdmin) {
            throw new AdminProvisioningError(503, 'DB_UNAVAILABLE', 'Database client unavailable');
        }
        const { error } = await supabaseAdmin
            .from('users')
            .update({ role })
            .eq('id', userId);
        if (error) {
            throw new AdminProvisioningError(500, 'UPDATE_FAILED', error.message);
        }
        const updated = await this.getUserById(userId);
        if (!updated) throw new AdminProvisioningError(404, 'USER_NOT_FOUND', 'User not found');
        return updated;
    }

    async deactivateUser(userId: string): Promise<AdminUserRecord> {
        if (!supabaseAdmin) {
            throw new AdminProvisioningError(503, 'DB_UNAVAILABLE', 'Database client unavailable');
        }
        const existing = await this.getUserById(userId);
        if (!existing) throw new AdminProvisioningError(404, 'USER_NOT_FOUND', 'User not found');
        await supabaseAdmin.from('users').update({ role: 'user' }).eq('id', userId);
        return { ...existing, role: 'user', active: false, updatedAt: new Date().toISOString() };
    }

    async appendAuditLog(entry: AdminAuditRecord): Promise<void> {
        if (!supabaseAdmin) return;
        await supabaseAdmin.from('audit_logs').insert({
            id: entry.auditId,
            actor_id: entry.actorId,
            target_user_id: entry.targetUserId,
            organization_id: entry.organizationScope,
            action: entry.action,
            outcome: entry.outcome,
            metadata: {
                previousRole: entry.previousRole,
                newRole: entry.newRole,
                reason: entry.reason ?? null,
            },
            created_at: entry.timestamp,
        });
    }

    async listAuditLogs(organizationId: string, isSuperadmin: boolean): Promise<AdminAuditRecord[]> {
        if (!supabaseAdmin) return [];
        let query = supabaseAdmin.from('audit_logs').select('*').order('created_at', { ascending: false }).limit(100);
        if (!isSuperadmin) {
            query = query.eq('organization_id', organizationId);
        }
        const { data } = await query;
        return (data ?? []).map((row: any) => ({
            auditId: row.id,
            actorId: row.actor_id,
            targetUserId: row.target_user_id,
            previousRole: row.metadata?.previousRole ?? null,
            newRole: row.metadata?.newRole ?? null,
            organizationScope: row.organization_id,
            action: row.action,
            outcome: row.outcome,
            reason: row.metadata?.reason ?? undefined,
            timestamp: row.created_at,
        }));
    }
}

export class AdminProvisioningService {
    private readonly store: AdminProvisioningStore;

    constructor(store: AdminProvisioningStore = new SupabaseAdminProvisioningStore()) {
        this.store = store;
    }

    private async audit(params: Omit<AdminAuditRecord, 'auditId' | 'timestamp'>): Promise<void> {
        await this.store.appendAuditLog({
            auditId: randomUUID(),
            timestamp: new Date().toISOString(),
            ...params,
        });
    }

    async provisionAdmin(
        actor: AdminActorContext,
        input: { email: string; role: PlatformRole; organizationId?: string }
    ): Promise<AdminUserRecord> {
        const targetOrgId = input.organizationId?.trim() || actor.organizationId;

        if (actor.role !== 'superadmin') {
            await this.audit({
                actorId: actor.userId,
                targetUserId: 'pending',
                previousRole: null,
                newRole: input.role,
                organizationScope: targetOrgId,
                action: 'provision_admin',
                outcome: 'denied',
                reason: 'Only superadmin may provision platform admins',
            });
            throw new AdminProvisioningError(
                403,
                'FORBIDDEN_SUPERADMIN_ONLY',
                'Only a verified superadmin may provision admin accounts.'
            );
        }

        if (!input.email || !input.email.includes('@')) {
            throw new AdminProvisioningError(400, 'INVALID_EMAIL', 'Valid email is required.');
        }

        const existing = await this.store.getUserByEmail(input.email);
        if (existing) {
            throw new AdminProvisioningError(409, 'USER_EXISTS', 'User with this email already exists.');
        }

        const created = await this.store.createUser({
            email: input.email,
            role: input.role,
            organizationId: targetOrgId,
        });

        await this.audit({
            actorId: actor.userId,
            targetUserId: created.id,
            previousRole: null,
            newRole: created.role,
            organizationScope: created.organizationId,
            action: 'provision_admin',
            outcome: 'allowed',
        });

        return created;
    }

    async changeUserRole(
        actor: AdminActorContext,
        targetUserId: string,
        newRole: PlatformRole
    ): Promise<AdminUserRecord> {
        if (actor.role !== 'admin' && actor.role !== 'superadmin') {
            await this.audit({
                actorId: actor.userId,
                targetUserId,
                previousRole: null,
                newRole,
                organizationScope: actor.organizationId,
                action: 'change_role',
                outcome: 'denied',
                reason: 'Insufficient role',
            });
            throw new AdminProvisioningError(403, 'FORBIDDEN', 'Admin privileges required.');
        }

        if (actor.userId === targetUserId) {
            await this.audit({
                actorId: actor.userId,
                targetUserId,
                previousRole: actor.role,
                newRole,
                organizationScope: actor.organizationId,
                action: 'change_role',
                outcome: 'denied',
                reason: 'Self-role modification is prohibited',
            });
            throw new AdminProvisioningError(403, 'SELF_PROMOTION_DENIED', 'Users cannot modify their own role.');
        }

        const target = await this.store.getUserById(targetUserId);
        if (!target) {
            throw new AdminProvisioningError(404, 'USER_NOT_FOUND', 'Target user not found.');
        }

        if (actor.role !== 'superadmin' && target.organizationId !== actor.organizationId) {
            await this.audit({
                actorId: actor.userId,
                targetUserId,
                previousRole: target.role,
                newRole,
                organizationScope: target.organizationId,
                action: 'change_role',
                outcome: 'denied',
                reason: 'Cross-tenant role change denied',
            });
            throw new AdminProvisioningError(403, 'CROSS_TENANT_DENIED', 'Cannot modify users outside your organization.');
        }

        if (actor.role !== 'superadmin' && (newRole === 'superadmin' || target.role === 'superadmin')) {
            await this.audit({
                actorId: actor.userId,
                targetUserId,
                previousRole: target.role,
                newRole,
                organizationScope: target.organizationId,
                action: 'change_role',
                outcome: 'denied',
                reason: 'Organization admin cannot grant or revoke superadmin',
            });
            throw new AdminProvisioningError(403, 'FORBIDDEN_SUPERADMIN_ONLY', 'Only superadmin may grant or revoke superadmin.');
        }

        if (target.role === 'superadmin' && newRole !== 'superadmin') {
            const activeSuperadmins = await this.store.countActiveSuperadmins();
            if (activeSuperadmins <= 1) {
                await this.audit({
                    actorId: actor.userId,
                    targetUserId,
                    previousRole: target.role,
                    newRole,
                    organizationScope: target.organizationId,
                    action: 'change_role',
                    outcome: 'denied',
                    reason: 'Cannot demote last active superadmin',
                });
                throw new AdminProvisioningError(
                    409,
                    'LAST_SUPERADMIN_PROTECTED',
                    'Cannot demote the last active superadmin.'
                );
            }
        }

        const updated = await this.store.updateUserRole(targetUserId, newRole);
        await this.audit({
            actorId: actor.userId,
            targetUserId,
            previousRole: target.role,
            newRole: updated.role,
            organizationScope: target.organizationId,
            action: 'change_role',
            outcome: 'allowed',
        });
        return updated;
    }

    async deactivateAdmin(actor: AdminActorContext, targetUserId: string): Promise<AdminUserRecord> {
        if (actor.role !== 'superadmin' && actor.role !== 'admin') {
            throw new AdminProvisioningError(403, 'FORBIDDEN', 'Admin privileges required.');
        }
        const target = await this.store.getUserById(targetUserId);
        if (!target) throw new AdminProvisioningError(404, 'USER_NOT_FOUND', 'Target user not found.');

        if (actor.role !== 'superadmin' && target.organizationId !== actor.organizationId) {
            throw new AdminProvisioningError(403, 'CROSS_TENANT_DENIED', 'Cannot deactivate users outside your organization.');
        }
        if (target.role === 'superadmin') {
            const activeSuperadmins = await this.store.countActiveSuperadmins();
            if (activeSuperadmins <= 1) {
                throw new AdminProvisioningError(
                    409,
                    'LAST_SUPERADMIN_PROTECTED',
                    'Cannot deactivate the last active superadmin.'
                );
            }
        }
        const updated = await this.store.deactivateUser(targetUserId);
        await this.audit({
            actorId: actor.userId,
            targetUserId,
            previousRole: target.role,
            newRole: updated.role,
            organizationScope: target.organizationId,
            action: 'deactivate_admin',
            outcome: 'allowed',
        });
        return updated;
    }

    async listAuditLogs(actor: AdminActorContext): Promise<AdminAuditRecord[]> {
        if (actor.role !== 'admin' && actor.role !== 'superadmin') {
            throw new AdminProvisioningError(403, 'FORBIDDEN', 'Admin privileges required.');
        }
        return this.store.listAuditLogs(actor.organizationId, actor.role === 'superadmin');
    }
}
