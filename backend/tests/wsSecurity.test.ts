import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { WebSocket } from 'ws';

process.env.SUPABASE_URL ||= 'https://unit-test-placeholder.supabase.co';
process.env.SUPABASE_SERVICE_ROLE_KEY ||= 'unit-test-service-key-placeholder-000000000000';

const { createWebSocketServer } = await import('../src/ws.js');
const { supabaseAdmin } = await import('../src/middleware/auth.js');

function startTestServer() {
    const server = http.createServer();
    const wss = createWebSocketServer(server);
    return new Promise<{ server: http.Server; wss: ReturnType<typeof createWebSocketServer>; port: number }>((resolve) => {
        server.listen(0, '127.0.0.1', () => {
            const addr = server.address() as { port: number };
            resolve({ server, wss, port: addr.port });
        });
    });
}

function connectWs(url: string): Promise<{ code?: number; reason?: string; firstMessage?: any }> {
    return new Promise((resolve) => {
        const ws = new WebSocket(url);
        let settled = false;
        ws.on('message', (data) => {
            if (!settled) {
                settled = true;
                const parsed = JSON.parse(data.toString());
                ws.close();
                resolve({ firstMessage: parsed });
            }
        });
        ws.on('close', (code, reason) => {
            if (!settled) {
                settled = true;
                resolve({ code, reason: reason.toString() });
            }
        });
        ws.on('error', () => {
            if (!settled) {
                settled = true;
                resolve({ code: 1006 });
            }
        });
    });
}

test('WebSocket rejects unauthenticated connection with 4401', async () => {
    const { server, wss, port } = await startTestServer();
    try {
        const res = await connectWs(`ws://127.0.0.1:${port}/ws?sessionId=sess-1`);
        assert.equal(res.code, 4401);
    } finally {
        wss.close();
        server.close();
    }
});

test('WebSocket rejects non-admin global stream with 4403', async () => {
    const origGetUser = supabaseAdmin.auth.getUser;
    const origFrom = supabaseAdmin.from;

    (supabaseAdmin.auth as any).getUser = async () => ({
        data: { user: { id: 'user-1', email: 'u1@example.com' } },
        error: null,
    });
    (supabaseAdmin as any).from = (table: string) => ({
        select: () => ({
            eq: () => ({
                maybeSingle: async () =>
                    table === 'user_profiles'
                        ? { data: { id: 'user-1', email: 'u1@example.com', full_name: 'U1', role: 'user', default_organization_id: 'org-1' }, error: null }
                        : { data: null, error: null },
            }),
        }),
    });

    const { server, wss, port } = await startTestServer();
    try {
        const res = await connectWs(`ws://127.0.0.1:${port}/ws?token=eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ1c2VyLTEifQ.sig`);
        assert.equal(res.code, 4403);
    } finally {
        (supabaseAdmin.auth as any).getUser = origGetUser;
        (supabaseAdmin as any).from = origFrom;
        wss.close();
        server.close();
    }
});

test('WebSocket enforces organization/user isolation on sessionId (4403 for other tenant, 200/plan_ready for owner)', async () => {
    const origGetUser = supabaseAdmin.auth.getUser;
    const origFrom = supabaseAdmin.from;

    (supabaseAdmin.auth as any).getUser = async () => ({
        data: { user: { id: 'user-1', email: 'u1@example.com' } },
        error: null,
    });
    (supabaseAdmin as any).from = (table: string) => ({
        select: () => ({
            eq: (_col: string, val: string) => ({
                maybeSingle: async () => {
                    if (table === 'user_profiles') {
                        return { data: { id: 'user-1', email: 'u1@example.com', full_name: 'U1', role: 'user', default_organization_id: 'org-1' }, error: null };
                    }
                    if (table === 'sessions' && val === 'other-org-sess') {
                        return { data: { user_id: 'user-2', organization_id: 'org-2' }, error: null };
                    }
                    if (table === 'sessions' && val === 'own-sess') {
                        return { data: { user_id: 'user-1', organization_id: 'org-1' }, error: null };
                    }
                    return { data: null, error: null };
                },
            }),
        }),
    });

    const { server, wss, port } = await startTestServer();
    try {
        const denied = await connectWs(`ws://127.0.0.1:${port}/ws?sessionId=other-org-sess&token=eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ1c2VyLTEifQ.sig`);
        assert.equal(denied.code, 4403);

        const allowed = await connectWs(`ws://127.0.0.1:${port}/ws?sessionId=own-sess&token=eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ1c2VyLTEifQ.sig`);
        assert.equal(allowed.firstMessage?.type, 'plan_ready');
        assert.equal(allowed.firstMessage?.sessionId, 'own-sess');

        // Fail-closed: non-existent sessionId must be rejected for non-admins
        const missing = await connectWs(`ws://127.0.0.1:${port}/ws?sessionId=non-existent-sess&token=eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ1c2VyLTEifQ.sig`);
        assert.equal(missing.code, 4403);
    } finally {
        (supabaseAdmin.auth as any).getUser = origGetUser;
        (supabaseAdmin as any).from = origFrom;
        wss.close();
        server.close();
    }
});

test('WebSocket rejects unauthorized Origin header with 4403', async () => {
    const { server, wss, port } = await startTestServer();
    try {
        const res = await new Promise<{ code?: number }>((resolve) => {
            const ws = new WebSocket(`ws://127.0.0.1:${port}/ws?sessionId=own-sess&token=eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ1c2VyLTEifQ.sig`, {
                origin: 'https://evil-attacker.vercel.app',
            });
            ws.on('close', (code) => resolve({ code }));
            ws.on('error', () => resolve({ code: 1006 }));
        });
        assert.equal(res.code, 4403);
    } finally {
        wss.close();
        server.close();
    }
});
