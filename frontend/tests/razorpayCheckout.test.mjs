import test from 'node:test';
import assert from 'node:assert/strict';
import {
    assertRazorpayKeyId,
    executeRazorpayCheckoutFlow,
} from '../.tmp-test-dist/lib/razorpayCheckout.js';

function makeOrder(keyId = 'rzp_test_mock_key_123') {
    return {
        idempotentReplay: false,
        order: {
            id: 'tx_1',
            razorpayOrderId: 'order_test_1',
            razorpayKeyId: keyId,
            amountPaise: 149900,
            amount: 1499,
            currency: 'INR',
            planCode: 'basic_monthly',
            planName: 'Q-Simutron Basic (Monthly)',
            tier: 'basic',
            billingCycle: 'monthly',
            status: 'created',
        },
    };
}

test('assertRazorpayKeyId allows rzp_live_* and rzp_test_* and blocks invalid keys', () => {
    assert.doesNotThrow(() => assertRazorpayKeyId('rzp_live_abc123'));
    assert.doesNotThrow(() => assertRazorpayKeyId('rzp_test_abc123'));
    assert.throws(() => assertRazorpayKeyId('invalid_key_123'), /missing or invalid/);
    assert.throws(() => assertRazorpayKeyId(''), /missing or invalid/);
});

test('User cancellation never calls verifyPayment or refreshEntitlement', async () => {
    let verifyCalled = false;
    let refreshCalled = false;

    class MockRazorpayCancel {
        constructor(opts) {
            this.opts = opts;
        }
        on() {}
        open() {
            this.opts.modal.ondismiss();
        }
    }

    const res = await executeRazorpayCheckoutFlow(
        { planCode: 'basic_monthly', expectedAmountPaise: 149900, planName: 'Basic' },
        {
            createOrder: async () => makeOrder(),
            verifyPayment: async () => {
                verifyCalled = true;
                return { verified: true, alreadyProcessed: false, status: 'captured' };
            },
            refreshEntitlement: async () => {
                refreshCalled = true;
                return null;
            },
            loadSdk: async () => MockRazorpayCancel,
        }
    );

    assert.equal(res.status, 'cancelled');
    assert.equal(verifyCalled, false);
    assert.equal(refreshCalled, false);
});

test('Payment failure rejects and never calls verifyPayment or refreshEntitlement', async () => {
    let verifyCalled = false;
    let refreshCalled = false;

    class MockRazorpayFail {
        on(event, handler) {
            if (event === 'payment.failed') this.failHandler = handler;
        }
        open() {
            this.failHandler({ error: { description: 'Card declined in test mode' } });
        }
    }

    await assert.rejects(
        () =>
            executeRazorpayCheckoutFlow(
                { planCode: 'basic_monthly', expectedAmountPaise: 149900, planName: 'Basic' },
                {
                    createOrder: async () => makeOrder(),
                    verifyPayment: async () => {
                        verifyCalled = true;
                        return { verified: true, alreadyProcessed: false, status: 'captured' };
                    },
                    refreshEntitlement: async () => {
                        refreshCalled = true;
                        return null;
                    },
                    loadSdk: async () => MockRazorpayFail,
                }
            ),
        /Card declined in test mode/
    );

    assert.equal(verifyCalled, false);
    assert.equal(refreshCalled, false);
});

test('Successful payment verifies with backend and refreshes entitlement', async () => {
    let verifyPayload = null;
    let refreshCalled = false;

    class MockRazorpaySuccess {
        constructor(opts) {
            this.opts = opts;
        }
        on() {}
        open() {
            this.opts.handler({
                razorpay_order_id: 'order_test_1',
                razorpay_payment_id: 'pay_test_1',
                razorpay_signature: 'sig_test_1',
            });
        }
    }

    const res = await executeRazorpayCheckoutFlow(
        { planCode: 'basic_monthly', expectedAmountPaise: 149900, planName: 'Basic' },
        {
            createOrder: async () => makeOrder(),
            verifyPayment: async (payload) => {
                verifyPayload = payload;
                return { verified: true, alreadyProcessed: false, status: 'captured' };
            },
            refreshEntitlement: async () => {
                refreshCalled = true;
                return {
                    plan: 'Basic',
                    isPaidPlan: true,
                    status: 'active',
                    currentPeriodEnd: null,
                    freeLimit: 3,
                    freeCompletedCount: 0,
                    freeRemaining: 3,
                };
            },
            loadSdk: async () => MockRazorpaySuccess,
        }
    );

    assert.equal(res.status, 'activated');
    assert.deepEqual(verifyPayload, {
        razorpay_order_id: 'order_test_1',
        razorpay_payment_id: 'pay_test_1',
        razorpay_signature: 'sig_test_1',
    });
    assert.equal(refreshCalled, true);
    assert.equal(res.entitlement?.plan, 'Basic');
});

test('Razorpay Checkout prefill populates name, email, and contact when available', async () => {
    let capturedOpts = null;

    class MockRazorpayPrefill {
        constructor(opts) {
            capturedOpts = opts;
        }
        on() {}
        open() {
            this.opts?.modal?.ondismiss?.();
            capturedOpts.modal.ondismiss();
        }
    }

    await executeRazorpayCheckoutFlow(
        {
            planCode: 'basic_monthly',
            expectedAmountPaise: 149900,
            planName: 'Basic',
            userName: 'Alice Founder',
            userEmail: 'alice@example.com',
            userPhone: '+919876543210',
        },
        {
            createOrder: async () => makeOrder('rzp_live_abc123'),
            verifyPayment: async () => ({ verified: true, alreadyProcessed: false, status: 'captured' }),
            refreshEntitlement: async () => null,
            loadSdk: async () => MockRazorpayPrefill,
        }
    );

    assert.deepEqual(capturedOpts.prefill, {
        name: 'Alice Founder',
        email: 'alice@example.com',
        contact: '+919876543210',
    });

    await executeRazorpayCheckoutFlow(
        {
            planCode: 'basic_monthly',
            expectedAmountPaise: 149900,
            planName: 'Basic',
            userEmail: 'alice@example.com',
        },
        {
            createOrder: async () => makeOrder('rzp_live_abc123'),
            verifyPayment: async () => ({ verified: true, alreadyProcessed: false, status: 'captured' }),
            refreshEntitlement: async () => null,
            loadSdk: async () => MockRazorpayPrefill,
        }
    );

    assert.deepEqual(capturedOpts.prefill, {
        name: undefined,
        email: 'alice@example.com',
        contact: undefined,
    });
});


function makeJwt(expSeconds) {
    const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
    const payload = Buffer.from(JSON.stringify({ sub: 'user-1', exp: expSeconds })).toString('base64url');
    return `${header}.${payload}.sig`;
}

function withMockLocalStorage(initial = {}) {
    const store = new Map(Object.entries(initial));
    globalThis.localStorage = {
        get length() { return store.size; },
        key(i) { return Array.from(store.keys())[i] ?? null; },
        getItem(k) { return store.has(k) ? store.get(k) : null; },
        setItem(k, v) { store.set(k, String(v)); },
        removeItem(k) { store.delete(k); },
        clear() { store.clear(); },
    };
    globalThis.window = { localStorage: globalThis.localStorage };
    return store;
}

test('readStoredSession returns valid non-expired session and rejects expired token', async () => {
    const { readFileSync, writeFileSync } = await import('node:fs');
    writeFileSync(new URL('../.tmp-test-dist/lib/supabase.js', import.meta.url), 'export const supabase = {};\n');
    const ahUrl = new URL('../.tmp-test-dist/lib/authHeaders.js', import.meta.url);
    writeFileSync(ahUrl, readFileSync(ahUrl, 'utf8').replace("'./supabase'", "'./supabase.js'"));
    const { readStoredSession, clearStoredSession } = await import('../.tmp-test-dist/lib/authHeaders.js');
    const futureExp = Math.floor(Date.now() / 1000) + 3600;
    const validToken = makeJwt(futureExp);
    const store = withMockLocalStorage({
        'sb-proj-auth-token': JSON.stringify({
            access_token: validToken,
            expires_at: futureExp,
            user: { id: 'user-1', email: 'test@example.com' },
        }),
    });

    const session = readStoredSession();
    assert.equal(session?.accessToken, validToken);
    assert.equal(session?.user?.id, 'user-1');

    // Expired token is rejected
    const pastExp = Math.floor(Date.now() / 1000) - 60;
    store.set('sb-proj-auth-token', JSON.stringify({
        access_token: makeJwt(pastExp),
        expires_at: pastExp,
        user: { id: 'user-1', email: 'test@example.com' },
    }));
    assert.equal(readStoredSession(), null);

    // clearStoredSession removes sb-*-auth-token keys
    store.set('sb-proj-auth-token', JSON.stringify({ access_token: validToken }));
    store.set('unrelated-key', 'keep');
    clearStoredSession();
    assert.equal(store.has('sb-proj-auth-token'), false);
    assert.equal(store.get('unrelated-key'), 'keep');
});
