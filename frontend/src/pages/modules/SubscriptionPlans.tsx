import { useState, useEffect, useCallback } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Check } from 'lucide-react';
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
        <div className="min-h-full bg-white px-6 py-10 text-slate-900">
            <div className="mx-auto max-w-5xl">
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

                    <div className="mt-6 inline-flex rounded-full border border-slate-200 bg-slate-100 p-1 text-xs font-semibold">
                        <button
                            type="button"
                            onClick={() => setBillingCycle('monthly')}
                            className={`rounded-full px-5 py-1.5 transition ${
                                billingCycle === 'monthly'
                                    ? 'bg-white text-slate-900 shadow-sm'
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
                                    ? 'bg-white text-slate-900 shadow-sm'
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

                <div className="mt-8 grid gap-6 md:grid-cols-3">
                    {visiblePlans.map((plan) => {
                        const isCurrent = entitlement?.isPaidPlan && entitlement.plan === plan.subscriptionPlan;
                        const isBusy = checkingOutPlan === plan.code;
                        const features = PLAN_FEATURES[plan.subscriptionPlan] || [];
                        return (
                            <div
                                key={plan.code}
                                className="flex flex-col justify-between rounded-2xl border border-slate-200/90 border-t-[3px] border-t-amber-400 bg-white/90 p-6 shadow-sm transition hover:-translate-y-1 hover:shadow-md"
                            >
                                <div>
                                    <div className="flex items-center justify-between">
                                        <h2 className="text-lg font-bold text-slate-900">{plan.subscriptionPlan}</h2>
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
                                        <span className="text-sm text-slate-500">
                                            /{plan.billingCycle === 'yearly' ? 'year' : 'month'}
                                        </span>
                                    </div>
                                    {plan.billingCycle === 'yearly' && (
                                        <p className="mt-1 text-xs text-slate-400">Billed yearly</p>
                                    )}

                                    <ul className="mt-6 space-y-2.5 text-sm text-slate-600">
                                        {features.map((feat) => (
                                            <li key={feat} className="flex items-center gap-2">
                                                <Check size={15} className="shrink-0 text-blue-600" />
                                                <span>{feat}</span>
                                            </li>
                                        ))}
                                    </ul>
                                </div>

                                <button
                                    type="button"
                                    disabled={Boolean(checkingOutPlan) || isCurrent}
                                    onClick={() => void handleSubscribe(plan)}
                                    className="mt-8 w-full rounded-xl border border-blue-600 bg-white px-4 py-2.5 text-sm font-semibold text-blue-600 transition hover:bg-blue-600 hover:text-white disabled:cursor-not-allowed disabled:opacity-50"
                                >
                                    {isCurrent
                                        ? 'Current plan'
                                        : isBusy
                                          ? 'Opening Razorpay…'
                                          : `Choose ${plan.subscriptionPlan}`}
                                </button>
                            </div>
                        );
                    })}
                </div>

                <p className="mt-8 text-center text-xs text-slate-500">
                    Free plan: 2 OCT simulations. Prices are in Indian rupees. Payments are securely processed by Razorpay.
                </p>
            </div>
        </div>
    );
}
