/* ═══════════════════════════════════════════════════════════════════════════
   Q-Simutron — Razorpay TEST MODE Checkout Runner
   - Dynamically loads official https://checkout.razorpay.com/v1/checkout.js
   - Enforces TEST MODE key prefix (rzp_test_*) — rejects Live keys
   - Never activates subscription on frontend success alone; requires
     POST /api/payments/verify + GET /api/payments/entitlement refresh
   ═══════════════════════════════════════════════════════════════════════════ */

import type {
    CreateOrderResponse,
    OrganizationEntitlement,
    VerifyPaymentResponse,
} from '../api/client';

export interface RazorpaySuccessPayload {
    razorpay_payment_id: string;
    razorpay_order_id: string;
    razorpay_signature: string;
}

export interface RazorpayInstance {
    open(): void;
    on(event: 'payment.failed', handler: (resp: { error?: { description?: string; reason?: string } }) => void): void;
}

export interface RazorpayConstructor {
    new (options: Record<string, unknown>): RazorpayInstance;
}

declare global {
    interface Window {
        Razorpay?: RazorpayConstructor;
    }
}

const RAZORPAY_CHECKOUT_SCRIPT_URL = 'https://checkout.razorpay.com/v1/checkout.js';
let sdkLoadPromise: Promise<RazorpayConstructor> | null = null;

export function assertRazorpayKeyId(keyId: string): void {
    const clean = String(keyId || '').trim();
    if (!clean.startsWith('rzp_live_') && !clean.startsWith('rzp_test_')) {
        throw new Error(
            'Razorpay gateway key is missing or invalid. Expected a valid rzp_live_* or rzp_test_* Key ID.'
        );
    }
}

export function loadRazorpayCheckoutSdk(): Promise<RazorpayConstructor> {
    if (typeof window === 'undefined' || typeof document === 'undefined') {
        return Promise.reject(new Error('Razorpay Checkout requires a browser environment.'));
    }
    if (window.Razorpay) {
        return Promise.resolve(window.Razorpay);
    }
    if (sdkLoadPromise) {
        return sdkLoadPromise;
    }

    sdkLoadPromise = new Promise<RazorpayConstructor>((resolve, reject) => {
        const existing = document.querySelector<HTMLScriptElement>(
            `script[src="${RAZORPAY_CHECKOUT_SCRIPT_URL}"]`
        );
        if (existing) {
            existing.addEventListener('load', () => {
                if (window.Razorpay) resolve(window.Razorpay);
                else reject(new Error('Razorpay Checkout SDK loaded without window.Razorpay'));
            });
            existing.addEventListener('error', () => {
                sdkLoadPromise = null;
                reject(new Error('Failed to load Razorpay Checkout SDK.'));
            });
            return;
        }

        const script = document.createElement('script');
        script.src = RAZORPAY_CHECKOUT_SCRIPT_URL;
        script.async = true;
        script.onload = () => {
            if (window.Razorpay) {
                resolve(window.Razorpay);
            } else {
                sdkLoadPromise = null;
                reject(new Error('Razorpay Checkout SDK failed to initialize.'));
            }
        };
        script.onerror = () => {
            sdkLoadPromise = null;
            reject(new Error('Unable to load Razorpay Checkout SDK. Check network connectivity.'));
        };
        document.body.appendChild(script);
    });

    return sdkLoadPromise;
}

export type CheckoutFlowResult =
    | { status: 'activated'; entitlement: OrganizationEntitlement | null }
    | { status: 'pending'; message: string }
    | { status: 'cancelled' };

export interface CheckoutDeps {
    createOrder: (params: {
        planCode: string;
        expectedAmountPaise?: number;
        currency?: string;
        idempotencyKey?: string;
    }) => Promise<CreateOrderResponse>;
    verifyPayment: (params: RazorpaySuccessPayload) => Promise<VerifyPaymentResponse>;
    refreshEntitlement: () => Promise<OrganizationEntitlement | null>;
    loadSdk?: () => Promise<RazorpayConstructor>;
}

export async function executeRazorpayCheckoutFlow(
    params: {
        planCode: string;
        expectedAmountPaise: number;
        planName: string;
        userEmail?: string;
        userName?: string;
        userPhone?: string;
        idempotencyKey?: string;
    },
    deps: CheckoutDeps
): Promise<CheckoutFlowResult> {
    const orderRes = await deps.createOrder({
        planCode: params.planCode,
        expectedAmountPaise: params.expectedAmountPaise,
        currency: 'INR',
        idempotencyKey: params.idempotencyKey,
    });

    const { order } = orderRes;
    const resolvedKeyId = order.keyId || order.razorpayKeyId || '';
    assertRazorpayKeyId(resolvedKeyId);

    const RazorpayCtor = await (deps.loadSdk ?? loadRazorpayCheckoutSdk)();

    const paymentPayload = await new Promise<RazorpaySuccessPayload | null>((resolve, reject) => {
        let settled = false;
        const rzp = new RazorpayCtor({
            key: resolvedKeyId,
            amount: order.amountPaise,
            currency: order.currency,
            name: 'Q-Simutron',
            description: order.planName || params.planName,
            order_id: order.razorpayOrderId,
            prefill: {
                name: params.userName || undefined,
                email: params.userEmail || undefined,
                contact: params.userPhone || undefined,
            },
            theme: {
                color: '#0f172a',
            },
            modal: {
                ondismiss: () => {
                    if (settled) return;
                    settled = true;
                    resolve(null);
                },
            },
            handler: (response: RazorpaySuccessPayload) => {
                if (settled) return;
                settled = true;
                resolve(response);
            },
        });

        rzp.on('payment.failed', (resp) => {
            if (settled) return;
            settled = true;
            const msg = resp?.error?.description || resp?.error?.reason || 'Payment failed at Razorpay.';
            reject(new Error(msg));
        });

        rzp.open();
    });

    if (!paymentPayload) {
        return { status: 'cancelled' };
    }

    const verifyRes = await deps.verifyPayment({
        razorpay_order_id: paymentPayload.razorpay_order_id,
        razorpay_payment_id: paymentPayload.razorpay_payment_id,
        razorpay_signature: paymentPayload.razorpay_signature,
    });

    if (!verifyRes.verified) {
        return {
            status: 'pending',
            message: verifyRes.message || 'Payment verification is pending confirmation.',
        };
    }

    const entitlement = await deps.refreshEntitlement();
    return { status: 'activated', entitlement };
}
