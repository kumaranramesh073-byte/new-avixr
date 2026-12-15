import { useState, useEffect, useCallback } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Check, ArrowRight, X } from 'lucide-react';
import { useAuthStore } from '../../store/authStore';
import { useToastStore } from '../../store/toastStore';
import {
    createPaymentOrderApi,
    getPaymentPlansApi,
    verifyPaymentApi,
    type PaymentPlanItem,
} from '../../api/client';
import { executeRazorpayCheckoutFlow } from '../../lib/razorpayCheckout';

const PLAN_FEATURES: Record<string, string[]> = {
    Basic: [
        '5 OCT simulations/day',
        '20 monthly reports',
        '30-day simulation history',
        'Standard support',
    ],
    Plus: [
        '15 OCT simulations/day',
        '75 monthly reports',
        '90-day simulation history',
        'Digital Twin included',
        'Priority support',
    ],
    Pro: [
        '30 OCT simulations/day',
        '200 monthly reports',
        '365-day simulation history',
        'Advanced Digital Twin',
        'Dedicated support',
    ],
};

const FALLBACK_PLANS: PaymentPlanItem[] = [
    { code: 'basic_monthly', name: 'Basic Monthly', subscriptionPlan: 'Basic', billingCycle: 'monthly', displayTotalInr: 1499, maxSeats: 5, monthlyTokenQuota: 25_000_000 } as PaymentPlanItem,
    { code: 'plus_monthly', name: 'Plus Monthly', subscriptionPlan: 'Plus', billingCycle: 'monthly', displayTotalInr: 1999, maxSeats: 10, monthlyTokenQuota: 50_000_000 } as PaymentPlanItem,
    { code: 'pro_monthly', name: 'Pro Monthly', subscriptionPlan: 'Pro', billingCycle: 'monthly', displayTotalInr: 3999, maxSeats: 25, monthlyTokenQuota: 150_000_000 } as PaymentPlanItem,
    { code: 'basic_yearly', name: 'Basic Annual', subscriptionPlan: 'Basic', billingCycle: 'yearly', displayTotalInr: 14990, maxSeats: 5, monthlyTokenQuota: 25_000_000 } as PaymentPlanItem,
    { code: 'plus_yearly', name: 'Plus Annual', subscriptionPlan: 'Plus', billingCycle: 'yearly', displayTotalInr: 19990, maxSeats: 10, monthlyTokenQuota: 50_000_000 } as PaymentPlanItem,
    { code: 'pro_yearly', name: 'Pro Annual', subscriptionPlan: 'Pro', billingCycle: 'yearly', displayTotalInr: 39990, maxSeats: 25, monthlyTokenQuota: 150_000_000 } as PaymentPlanItem,
];

export default function SubscriptionPlans() {
    const [searchParams, setSearchParams] = useSearchParams();
    const { user, entitlement, refreshEntitlement } = useAuthStore();
    const addToast = useToastStore((s) => s.addToast);

    const initialCycle = searchParams.get('cycle') === 'annual' || searchParams.get('cycle') === 'yearly' ? 'yearly' : 'monthly';
    const [billingCycle, setBillingCycle] = useState<'monthly' | 'yearly'>(initialCycle);
    const [plans, setPlans] = useState<PaymentPlanItem[]>(FALLBACK_PLANS);
    const [checkingOutPlan, setCheckingOutPlan] = useState<string | null>(null);
    const [compareOpen, setCompareOpen] = useState(false);
    const [paymentOutcome, setPaymentOutcome] = useState<{
        status: 'success' | 'failed' | 'cancelled' | 'pending';
        planName: string;
        message: string;
    } | null>(null);

    useEffect(() => {
        getPaymentPlansApi()
            .then((res) => {
                if (Array.isArray(res.plans) && res.plans.length > 0) {
                    setPlans(res.plans);
                }
            })
            .catch(() => {});
        refreshEntitlement().catch(() => {});
    }, [refreshEntitlement]);

    const visiblePlans = plans.filter(
        (p) => p.billingCycle === billingCycle && ['Basic', 'Plus', 'Pro'].includes(p.subscriptionPlan),
    );

    const handleSubscribe = useCallback(async (plan: PaymentPlanItem) => {
        if (checkingOutPlan) return;
        setCheckingOutPlan(plan.code);
        setPaymentOutcome(null);
        try {
            const result = await executeRazorpayCheckoutFlow(
                {
                    planCode: plan.code,
                    expectedAmountPaise: Math.round(plan.displayTotalInr * 100),
                    planName: plan.subscriptionPlan,
                    userEmail: user?.email,
                },
                {
                    createOrder: (planCode) => createPaymentOrderApi(planCode),
                    verifyPayment: (payload) => verifyPaymentApi(payload),
                    refreshEntitlement: () => refreshEntitlement(),
                },
            );
            if (result.status === 'activated') {
                const activePlan = result.entitlement?.plan || plan.subscriptionPlan;
                setPaymentOutcome({
                    status: 'success',
                    planName: plan.subscriptionPlan,
                    message: `Subscription activated (${activePlan}).`,
                });
                addToast(`Subscribed to ${plan.subscriptionPlan}!`, 'success');
            } else {
                const msg = result.status === 'pending' ? result.message : 'Payment cancelled.';
                setPaymentOutcome({
                    status: result.status,
                    planName: plan.subscriptionPlan,
                    message: msg,
                });
                addToast(msg, 'info');
            }
        } catch (err: any) {
            const msg = err?.message || 'Payment could not be completed.';
            const status = msg.toLowerCase().includes('cancel') ? 'cancelled' : 'failed';
            setPaymentOutcome({ status, planName: plan.subscriptionPlan, message: msg });
            addToast(msg, status === 'cancelled' ? 'info' : 'error');
        } finally {
            setCheckingOutPlan(null);
        }
    }, [checkingOutPlan, user, refreshEntitlement, addToast]);

    // Auto-resume checkout if redirected from landing -> auth -> subscription-plans
    useEffect(() => {
        const pendingPlan = searchParams.get('plan');
        if (!pendingPlan || visiblePlans.length === 0 || checkingOutPlan) return;
        const match = visiblePlans.find(
            (p) => p.subscriptionPlan.toLowerCase() === pendingPlan.toLowerCase(),
        );
        if (match) {
            searchParams.delete('plan');
            searchParams.delete('cycle');
            setSearchParams(searchParams, { replace: true });
            void handleSubscribe(match);
        }
    }, [searchParams, setSearchParams, visiblePlans, checkingOutPlan, handleSubscribe]);

    return (
        <div className="relative min-h-full overflow-hidden bg-white px-6 py-10 text-slate-900">
            <style>{`
                @keyframes qsimCubeRotate {
                    0% { transform: rotateX(-18deg) rotateY(0deg) translateY(0px); }
                    50% { transform: rotateX(-24deg) rotateY(180deg) translateY(-10px); }
                    100% { transform: rotateX(-18deg) rotateY(360deg) translateY(0px); }
                }
                .qsim-cube-scene { perspective: 900px; }
                .qsim-cube {
                    width: 100%; height: 100%; position: relative;
                    transform-style: preserve-3d;
                    animation: qsimCubeRotate 18s linear infinite;
                }
                .qsim-cube-face {
                    position: absolute; inset: 0; border-radius: 16px;
                    border: 1px solid rgba(99, 102, 241, 0.35);
                    background: linear-gradient(135deg, rgba(37, 99, 235, 0.22), rgba(124, 58, 237, 0.24));
                    box-shadow: 0 0 36px rgba(59, 130, 246, 0.18), inset 0 0 24px rgba(139, 92, 246, 0.16);
                    backdrop-filter: blur(2px);
                }
            `}</style>
            <div
                aria-hidden="true"
                className="pointer-events-none absolute inset-0 z-0 flex items-center justify-center overflow-hidden"
            >
                <div className="qsim-cube-scene h-44 w-44 sm:h-64 sm:w-64 opacity-70">
                    <div className="qsim-cube">
                        <div className="qsim-cube-face" style={{ transform: 'translateZ(88px)' }} />
                        <div className="qsim-cube-face" style={{ transform: 'rotateY(180deg) translateZ(88px)' }} />
                        <div className="qsim-cube-face" style={{ transform: 'rotateY(90deg) translateZ(88px)' }} />
                        <div className="qsim-cube-face" style={{ transform: 'rotateY(-90deg) translateZ(88px)' }} />
                        <div className="qsim-cube-face" style={{ transform: 'rotateX(90deg) translateZ(88px)' }} />
                        <div className="qsim-cube-face" style={{ transform: 'rotateX(-90deg) translateZ(88px)' }} />
                    </div>
                </div>
            </div>
            <div className="relative z-10 mx-auto max-w-5xl">
                <div className="text-center">
                    <p className="text-xs font-semibold uppercase tracking-[0.16em] text-blue-600">
                        Plans and payments
                    </p>
                    <h1 className="mt-2 text-3xl font-bold tracking-tight text-slate-900">
                        Subscription &amp; Billing
                    </h1>
                    <p className="mt-2 text-sm text-slate-500">
                        Manage your plan, simulation usage and payments.
                    </p>

                    <div className="mt-6 inline-flex rounded-full border border-slate-200 bg-white p-1 text-xs font-semibold shadow-sm">
                        <button
                            type="button"
                            onClick={() => setBillingCycle('monthly')}
                            className={`rounded-full px-5 py-1.5 transition ${
                                billingCycle === 'monthly'
                                    ? 'bg-[#1d4ed8] text-white shadow-sm'
                                    : 'text-slate-600 hover:text-slate-900'
                            }`}
                        >
                            Monthly
                        </button>
                        <button
                            type="button"
                            onClick={() => setBillingCycle('yearly')}
                            className={`rounded-full px-5 py-1.5 transition ${
                                billingCycle === 'yearly'
                                    ? 'bg-[#1d4ed8] text-white shadow-sm'
                                    : 'text-slate-600 hover:text-slate-900'
                            }`}
                        >
                            Annual
                        </button>
                    </div>
                </div>

                {paymentOutcome && (
                    <div
                        className={`mt-6 rounded-xl border p-4 text-sm ${
                            paymentOutcome.status === 'success'
                                ? 'border-emerald-200 bg-emerald-50 text-emerald-900'
                                : paymentOutcome.status === 'cancelled'
                                  ? 'border-amber-200 bg-amber-50 text-amber-900'
                                  : 'border-red-200 bg-red-50 text-red-900'
                        }`}
                    >
                        <p className="font-semibold">
                            {paymentOutcome.status === 'success'
                                ? `Payment Success — ${paymentOutcome.planName}`
                                : paymentOutcome.status === 'cancelled'
                                  ? `Payment Cancelled — ${paymentOutcome.planName}`
                                  : `Payment Failed — ${paymentOutcome.planName}`}
                        </p>
                        <p className="mt-0.5 text-xs">{paymentOutcome.message}</p>
                    </div>
                )}

                <div className="relative mt-10">
                    {/* Floating 3D-style Q-Simutron blue cube behind the glass cards */}
                    <div
                        aria-hidden="true"
                        className="pointer-events-none absolute left-[31%] top-1/2 hidden h-44 w-44 -translate-y-1/2 rotate-12 rounded-3xl bg-gradient-to-br from-blue-500 via-indigo-600 to-blue-700 opacity-85 shadow-2xl md:block"
                    />

                    <div className="relative z-10 grid gap-6 md:grid-cols-3">
                        {visiblePlans.map((plan) => {
                            const isCurrent = entitlement?.isPaidPlan && entitlement.plan === plan.subscriptionPlan;
                            const isBusy = checkingOutPlan === plan.code;
                            const features = PLAN_FEATURES[plan.subscriptionPlan] || [];
                            return (
                                <div
                                    key={plan.code}
                                    className="flex flex-col justify-between rounded-2xl border border-slate-200/80 border-t-[2px] border-t-[#c8a24a] bg-white/75 p-6 shadow-md backdrop-blur-md transition hover:-translate-y-1 hover:shadow-lg"
                                >
                                    <div>
                                        <div className="flex items-center justify-between">
                                            <h2 className="text-base font-bold text-slate-900">{plan.subscriptionPlan}</h2>
                                            {isCurrent && (
                                                <span className="rounded-full bg-emerald-100 px-2.5 py-0.5 text-[11px] font-semibold text-emerald-700">
                                                    Current plan
                                                </span>
                                            )}
                                        </div>
                                        <div className="mt-4 flex items-baseline gap-1">
                                            <span className="text-3xl font-extrabold tracking-tight text-slate-900">
                                                ₹{plan.displayTotalInr.toLocaleString('en-IN')}
                                            </span>
                                            <span className="text-xs text-slate-500">
                                                /{plan.billingCycle === 'yearly' ? 'year' : 'month'}
                                            </span>
                                        </div>
                                        <p className="mt-1 text-xs text-slate-400">
                                            {plan.billingCycle === 'yearly' ? 'Billed yearly' : 'Billed monthly'}
                                        </p>

                                        <ul className="mt-6 space-y-2.5 text-xs text-slate-600">
                                            {features.map((feat) => (
                                                <li key={feat} className="flex items-center gap-2">
                                                    <Check size={14} className="shrink-0 text-blue-600" />
                                                    <span>{feat}</span>
                                                </li>
                                            ))}
                                        </ul>
                                    </div>

                                    <button
                                        type="button"
                                        disabled={Boolean(checkingOutPlan) || isCurrent}
                                        onClick={() => void handleSubscribe(plan)}
                                        className="mt-8 flex w-full items-center justify-center gap-1.5 rounded-lg border border-blue-700/70 bg-white/90 px-4 py-2.5 text-xs font-semibold text-slate-800 transition hover:bg-[#1d4ed8] hover:text-white disabled:cursor-not-allowed disabled:opacity-50"
                                    >
                                        {isCurrent ? (
                                            'Current plan'
                                        ) : isBusy ? (
                                            'Opening Razorpay…'
                                        ) : (
                                            <>
                                                <span>Choose {plan.subscriptionPlan}</span>
                                                <ArrowRight size={13} />
                                            </>
                                        )}
                                    </button>
                                </div>
                            );
                        })}
                    </div>
                </div>

                <div className="mt-8 flex justify-center">
                    <button
                        type="button"
                        onClick={() => setCompareOpen(true)}
                        className="inline-flex items-center gap-2 rounded-lg bg-[#1d4ed8] px-6 py-2.5 text-xs font-semibold text-white shadow-md transition hover:bg-slate-900"
                    >
                        <span>Explore plans</span>
                        <ArrowRight size={14} />
                    </button>
                </div>

                <p className="mt-6 text-center text-[11px] text-slate-500">
                    Free plan: 2 OCT simulations. Prices are in Indian rupees. Monthly plans renew every month and annual plans once a year. Payments are processed securely by Razorpay.
                </p>

                {compareOpen && (
                    <div
                        className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4 backdrop-blur-sm"
                        onClick={() => setCompareOpen(false)}
                    >
                        <div
                            className="relative w-full max-w-4xl rounded-2xl border border-slate-200 bg-white/95 p-6 shadow-2xl"
                            onClick={(e) => e.stopPropagation()}
                        >
                            <div className="flex items-center justify-between border-b border-slate-100 pb-3">
                                <div>
                                    <p className="text-[11px] font-semibold uppercase tracking-wider text-blue-600">Compare plans</p>
                                    <h3 className="text-lg font-bold text-slate-900">What each plan includes</h3>
                                </div>
                                <button
                                    type="button"
                                    onClick={() => setCompareOpen(false)}
                                    className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
                                    aria-label="Close plan comparison"
                                >
                                    <X size={18} />
                                </button>
                            </div>
                            <div className="mt-5 grid gap-4 md:grid-cols-3">
                                {visiblePlans.map((plan) => (
                                    <div key={plan.code} className="rounded-xl border border-slate-200 border-t-2 border-t-[#c8a24a] bg-white p-4">
                                        <h4 className="font-bold text-slate-900">{plan.subscriptionPlan} plan</h4>
                                        <p className="mt-1 text-xl font-extrabold text-slate-900">
                                            ₹{plan.displayTotalInr.toLocaleString('en-IN')}
                                            <span className="text-xs font-normal text-slate-500">/{plan.billingCycle === 'yearly' ? 'year' : 'month'}</span>
                                        </p>
                                        <ul className="mt-4 space-y-2 text-xs text-slate-600">
                                            {(PLAN_FEATURES[plan.subscriptionPlan] || []).map((f) => (
                                                <li key={f} className="flex items-center gap-1.5">
                                                    <Check size={13} className="text-blue-600" />
                                                    <span>{f}</span>
                                                </li>
                                            ))}
                                        </ul>
                                    </div>
                                ))}
                            </div>
                        </div>
                    </div>
                )}
            </div>
        </div>
    );
}
