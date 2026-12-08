import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import {
    AdminProvisioningError,
    AdminProvisioningService,
    InMemoryAdminProvisioningStore,
} from '../src/services/adminProvisioningService.js';
import { createAdminRouter } from '../src/routes/admin.js';
import { requireAdmin, requireSuperAdmin } from '../src/middleware/auth.js';

function makeStore() {
    const store = new InMemoryAdminProvisioningStore();
    const now = new Date().toISOString();
    store.seedUser({
        id: 'super-1',
        email: 'super@qsimutron.local',
        role: 'superadmin',
        organizationId: 'org-1',
        active: true,
        createdAt: now,
        updatedAt: now,
    });
    store.seedUser({
        id: 'admin-1',
        email: 'admin1@qsimutron.local',
        role: 'admin',
        organizationId: 'org-1',
        active: true,
        createdAt: now,
        updatedAt: now,
    });
    store.seedUser({
        id: 'user-1',
        email: 'user1@qsimutron.local',
        role: 'user',
        organizationId: 'org-1',
        active: true,
        createdAt: now,
        updatedAt: now,
    });
    store.seedUser({
        id: 'user-org2',
        email: 'user2@other.local',
        role: 'user',
        organizationId: 'org-2',
        active: true,
        createdAt: now,
        updatedAt: now,
    });
    return store;
}

test('Stage 6 AdminProvisioning: superadmin can provision admin, org-admin and user cannot', async () => {
    const store = makeStore();
    const service = new AdminProvisioningService(store);

    const created = await service.provisionAdmin(
        { userId: 'super-1', role: 'superadmin', organizationId: 'org-1' },
        { email: 'newadmin@qsimutron.local', role: 'admin', organizationId: 'org-1' }
    );
    assert.equal(created.role, 'admin');
    assert.equal(created.organizationId, 'org-1');

    await assert.rejects(
        () =>
            service.provisionAdmin(
                { userId: 'admin-1', role: 'admin', organizationId: 'org-1' },
                { email: 'illegal@qsimutron.local', role: 'admin' }
            ),
        (err: unknown) => err instanceof AdminProvisioningError && err.code === 'FORBIDDEN_SUPERADMIN_ONLY'
    );

    await assert.rejects(
        () =>
            service.provisionAdmin(
                { userId: 'user-1', role: 'user', organizationId: 'org-1' },
                { email: 'illegal2@qsimutron.local', role: 'user' }
            ),
        (err: unknown) => err instanceof AdminProvisioningError && err.code === 'FORBIDDEN_SUPERADMIN_ONLY'
    );
});

test('Stage 6 Privilege Escalation & Tenant Isolation: blocks self-promotion, cross-tenant changes, and last-superadmin demotion', async () => {
    const store = makeStore();
    const service = new AdminProvisioningService(store);

    // Self-promotion blocked
    await assert.rejects(
        () => service.changeUserRole({ userId: 'admin-1', role: 'admin', organizationId: 'org-1' }, 'admin-1', 'superadmin'),
        (err: unknown) => err instanceof AdminProvisioningError && err.code === 'SELF_PROMOTION_DENIED'
    );

    // Org admin cannot grant superadmin
    await assert.rejects(
        () => service.changeUserRole({ userId: 'admin-1', role: 'admin', organizationId: 'org-1' }, 'user-1', 'superadmin'),
        (err: unknown) => err instanceof AdminProvisioningError && err.code === 'FORBIDDEN_SUPERADMIN_ONLY'
    );

    // Cross-tenant role change blocked
    await assert.rejects(
        () => service.changeUserRole({ userId: 'admin-1', role: 'admin', organizationId: 'org-1' }, 'user-org2', 'admin'),
        (err: unknown) => err instanceof AdminProvisioningError && err.code === 'CROSS_TENANT_DENIED'
    );

    // Last active superadmin protected
    await assert.rejects(
        () => service.changeUserRole({ userId: 'super-2', role: 'superadmin', organizationId: 'org-1' }, 'super-1', 'admin'),
        (err: unknown) => err instanceof AdminProvisioningError && err.code === 'LAST_SUPERADMIN_PROTECTED'
    );

    // Audit log records both allowed and denied attempts
    const updated = await service.changeUserRole(
        { userId: 'admin-1', role: 'admin', organizationId: 'org-1' },
        'user-1',
        'admin'
    );
    assert.equal(updated.role, 'admin');

    const orgLogs = await service.listAuditLogs({ userId: 'admin-1', role: 'admin', organizationId: 'org-1' });
    assert.ok(orgLogs.some((l) => l.outcome === 'allowed' && l.targetUserId === 'user-1' && l.newRole === 'admin'));

    const allLogs = await service.listAuditLogs({ userId: 'super-1', role: 'superadmin', organizationId: 'org-1' });
    assert.ok(allLogs.some((l) => l.outcome === 'denied' && l.targetUserId === 'user-org2'));
});

test('Stage 6 Admin HTTP Router: enforces requireAdmin, requireSuperAdmin, and 403 on ordinary users', async () => {
    const store = makeStore();
    const service = new AdminProvisioningService(store);
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => {
        const role = req.headers['x-test-role'] as 'user' | 'admin' | 'superadmin' | undefined;
        if (role) {
            req.userId = 'actor-1';
            req.organizationId = 'org-1';
            req.userRole = role;
        }
        next();
    });
    app.use('/api/admin', requireAdmin, createAdminRouter(service));

    const server = app.listen(0);
    const port = (server.address() as { port: number }).port;
    try {
        const userRes = await fetch(`http://127.0.0.1:${port}/api/admin/audit-logs`, {
            headers: { 'x-test-role': 'user' },
        });
        assert.equal(userRes.status, 403);

        const orgAdminProv = await fetch(`http://127.0.0.1:${port}/api/admin/provision`, {
            method: 'POST',
            headers: { 'content-type': 'application/json', 'x-test-role': 'admin' },
            body: JSON.stringify({ email: 'x@y.com', role: 'admin' }),
        });
        assert.equal(orgAdminProv.status, 403);

        const superProv = await fetch(`http://127.0.0.1:${port}/api/admin/provision`, {
            method: 'POST',
            headers: { 'content-type': 'application/json', 'x-test-role': 'superadmin' },
            body: JSON.stringify({ email: 'new@y.com', role: 'admin' }),
        });
        assert.equal(superProv.status, 201);
    } finally {
        server.closeAllConnections?.();
        server.close();
    }
});
