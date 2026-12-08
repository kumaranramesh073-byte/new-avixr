import { useState, useEffect } from 'react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Settings as SettingsIcon, Save, Shield, BrainCircuit, Trash2, Lock, CreditCard, Check, Download, FileText } from 'lucide-react';
import { useAuthStore } from '../../store/authStore';
import { useToastStore } from '../../store/toastStore';
import {
    acceptLegalDocumentApi,
    createPaymentOrderApi,
    deleteAllCustomerDataApi,
    downloadDataExportApi,
    getConsentPreferencesApi,
    getLegalAcceptanceStatusApi,
    getPaymentPlansApi,
    listDataExportsApi,
    listDeletionRequestsApi,
    requestDataExportApi,
    setConsentPreferenceApi,
    verifyPaymentApi,
    type ConsentCategory,
    type ConsentPreferenceItem,
    type DeletionRequestItem,
    type LegalAcceptanceStatusResponse,
    type PaymentPlanItem,
    type PrivacyExportItem,
} from '../../api/client';
import { executeRazorpayCheckoutFlow } from '../../lib/razorpayCheckout';

export default function Settings() {
    const { businessDNA, completeOnboarding, user, entitlement, refreshEntitlement } = useAuthStore();
    const addToast = useToastStore(s => s.addToast);
    const [dnaForm, setDnaForm] = useState(businessDNA || {
        companyName: '', companyWebsite: '', industry: '', companyDescription: '',
        teamSize: '', goals: [] as string[],
    });
    const [saving, setSaving] = useState(false);
    const [plans, setPlans] = useState<PaymentPlanItem[]>([]);
    const [plansLoading, setPlansLoading] = useState(true);
    const [billingCycle, setBillingCycle] = useState<'monthly' | 'yearly'>('monthly');
    const [checkingOutPlan, setCheckingOutPlan] = useState<string | null>(null);
    const [paymentOutcome, setPaymentOutcome] = useState<{
        status: 'success' | 'failed' | 'cancelled' | 'pending';
        planName: string;
        message: string;
        plan?: PaymentPlanItem;
    } | null>(null);
    const [consents, setConsents] = useState<ConsentPreferenceItem[]>([]);
    const [consentBusy, setConsentBusy] = useState<string | null>(null);
    const [legalStatus, setLegalStatus] = useState<LegalAcceptanceStatusResponse | null>(null);
    const [legalBusy, setLegalBusy] = useState<string | null>(null);
    const [exportsList, setExportsList] = useState<PrivacyExportItem[]>([]);
    const [exportingData, setExportingData] = useState(false);
    const [latestExportToken, setLatestExportToken] = useState<{ id: string; token: string } | null>(null);
    const [deletionRequests, setDeletionRequests] = useState<DeletionRequestItem[]>([]);
    const [deleteConfirmText, setDeleteConfirmText] = useState('');
    const [deletingAll, setDeletingAll] = useState(false);
    const [deletionResult, setDeletionResult] = useState<{
        status: string;
        message: string;
        request?: DeletionRequestItem;
        details?: Record<string, { deleted: boolean; error?: string }>;
    } | null>(null);

    useEffect(() => {
        if (businessDNA) setDnaForm(businessDNA);
    }, [businessDNA]);

    useEffect(() => {
        getConsentPreferencesApi()
            .then((res) => setConsents(res.preferences || []))
            .catch(() => {});
        getLegalAcceptanceStatusApi()
            .then((res) => setLegalStatus(res))
            .catch(() => {});
        listDataExportsApi()
            .then((res) => setExportsList(res.exports || []))
            .catch(() => {});
        listDeletionRequestsApi()
            .then((res) => setDeletionRequests(res.requests || []))
            .catch(() => {});
        getPaymentPlansApi()
            .then((res) => setPlans(res.plans || []))
            .catch(() => {})
            .finally(() => setPlansLoading(false));
        refreshEntitlement().catch(() => {});
    }, [refreshEntitlement]);

    const visiblePlans = plans
        .filter((p) => p.billingCycle === billingCycle && ['Basic', 'Plus', 'Pro'].includes(p.subscriptionPlan))
        .slice(0, 3);
    const testPackagePlan = plans.find((p) => p.code === 'test_1_inr') || null;

    const handleSubscribe = async (plan: PaymentPlanItem) => {
        if (checkingOutPlan) return;
        setCheckingOutPlan(plan.code);
        setPaymentOutcome(null);
        try {
            const result = await executeRazorpayCheckoutFlow(
                {
                    planCode: plan.code,
                    expectedAmountPaise: plan.totalAmountPaise,
                    planName: plan.name,
                    userEmail: user?.email,
                    userName: user?.displayName,
                    userPhone: user?.phone,
                },
                {
                    createOrder: createPaymentOrderApi,
                    verifyPayment: verifyPaymentApi,
                    refreshEntitlement,
                }
            );

            if (result.status === 'activated') {
                setPaymentOutcome({
                    status: 'success',
                    planName: plan.name,
                    message: `${plan.name} payment verified and confirmed.`,
                });
                addToast(`${plan.name} activated!`, 'success');
            } else if (result.status === 'pending') {
                setPaymentOutcome({
                    status: 'pending',
                    planName: plan.name,
                    message: result.message,
                    plan,
                });
                addToast(result.message, 'info');
            } else {
                setPaymentOutcome({
                    status: 'cancelled',
                    planName: plan.name,
                    message: 'Payment was cancelled. No charges were made.',
                    plan,
                });
                addToast('Payment cancelled. No charges were made.', 'info');
            }
        } catch (err: any) {
            const msg = err?.message || 'Payment checkout failed';
            setPaymentOutcome({
                status: 'failed',
                planName: plan.name,
                message: msg,
                plan,
            });
            addToast(msg, 'error');
        } finally {
            setCheckingOutPlan(null);
        }
    };

    const handleToggleConsent = async (category: ConsentCategory, nextGranted: boolean) => {
        setConsentBusy(category);
        try {
            const { preference } = await setConsentPreferenceApi(category, nextGranted);
            setConsents((prev) => prev.map((c) => (c.category === category ? preference : c)));
            addToast(
                `${preference.label} sharing ${nextGranted ? 'enabled' : 'revoked'}`,
                nextGranted ? 'success' : 'info'
            );
        } catch (err: any) {
            addToast(err?.message || 'Failed to update consent preference', 'error');
        } finally {
            setConsentBusy(null);
        }
    };

    const handleAcceptLegal = async (docType: 'terms_of_service' | 'privacy_policy', version: string) => {
        setLegalBusy(docType);
        try {
            const res = await acceptLegalDocumentApi(docType, version);
            setLegalStatus(res.status);
            addToast(`Accepted ${docType === 'terms_of_service' ? 'Terms of Service' : 'Privacy Policy'} v${version}`, 'success');
        } catch (err: any) {
            addToast(err?.message || 'Failed to record policy acceptance', 'error');
        } finally {
            setLegalBusy(null);
        }
    };

    const handleRequestExport = async () => {
        if (exportingData) return;
        setExportingData(true);
        try {
            const res = await requestDataExportApi('personal');
            setExportsList((prev) => [res.exportRequest, ...prev]);
            setLatestExportToken({ id: res.exportRequest.id, token: res.downloadToken });
            addToast('Personal data export ready for secure download (expires in 15 minutes).', 'success');
        } catch (err: any) {
            addToast(err?.message || 'Failed to generate personal data export', 'error');
        } finally {
            setExportingData(false);
        }
    };

    const handleDownloadExport = async (exportId: string, token: string) => {
        try {
            const blob = await downloadDataExportApi(exportId, token);
            const url = URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.href = url;
            a.download = `qsimutron-export-${exportId}.json`;
            a.click();
            URL.revokeObjectURL(url);
            addToast('Export downloaded.', 'success');
        } catch (err: any) {
            addToast(err?.message || 'Export download failed', 'error');
        }
    };

    const handleDeleteAllData = async () => {
        if (deleteConfirmText.trim() !== 'DELETE ALL MY DATA') {
            addToast('Type "DELETE ALL MY DATA" exactly to confirm.', 'error');
            return;
        }
        setDeletingAll(true);
        try {
            const res = await deleteAllCustomerDataApi(deleteConfirmText.trim());
            setDeletionResult(res);
            if (res.request) {
                setDeletionRequests((prev) => [res.request!, ...prev.filter((r) => r.id !== res.request!.id)]);
            }
            setDeleteConfirmText('');
            addToast(res.message, 'info');
        } catch (err: any) {
            addToast(err?.message || 'Deletion request failed', 'error');
        } finally {
            setDeletingAll(false);
        }
    };

    const handleSave = async () => {
        setSaving(true);
        try {
            await completeOnboarding(dnaForm);
            addToast('Business DNA saved to database', 'success');
        } catch (err: any) {
            addToast(err?.message || 'Failed to save Business DNA', 'error');
        } finally {
            setSaving(false);
        }
    };

    return (
        <div className="min-h-full bg-transparent pb-10">
            {/* Header */}
            <div className="flex items-center justify-between border-b bg-background px-4 py-3 lg:px-6">
                <div className="flex items-center gap-3">
                    <div className="flex size-9 items-center justify-center rounded-xl bg-slate-100 text-slate-700">
                        <SettingsIcon size={18} />
                    </div>
                    <div>
                        <h1 className="text-base font-bold tracking-tight text-foreground">Platform Settings</h1>
                        <p className="text-xs text-muted-foreground">Manage your Business DNA & Governance</p>
                    </div>
                </div>
            </div>

            <div className="mx-auto max-w-4xl space-y-6 p-4 lg:p-6">
                
                {/* Business DNA */}
                <Card>
                    <CardHeader className="border-b bg-white/5 pb-4">
                        <div className="flex items-center gap-2">
                            <BrainCircuit size={18} className="text-primary" />
                            <div>
                                <CardTitle className="text-base">Business DNA</CardTitle>
                                <CardDescription className="text-xs">The foundational context used by all AI agents</CardDescription>
                            </div>
                        </div>
                    </CardHeader>
                    <CardContent className="space-y-4 pt-6">
                        <div className="grid gap-4 md:grid-cols-2">
                            <div className="space-y-2">
                                <label className="text-xs font-semibold text-slate-600">Company Name</label>
                                <input
                                    type="text"
                                    value={dnaForm.companyName}
                                    onChange={e => setDnaForm({ ...dnaForm, companyName: e.target.value })}
                                    className="w-full rounded-md border border-slate-200 px-3 py-2 text-sm focus:border-primary focus:outline-none focus:ring-1 focus:ring-primary"
                                />
                            </div>
                            <div className="space-y-2">
                                <label className="text-xs font-semibold text-slate-600">Industry Sector</label>
                                <input
                                    type="text"
                                    value={dnaForm.industry}
                                    onChange={e => setDnaForm({ ...dnaForm, industry: e.target.value })}
                                    className="w-full rounded-md border border-slate-200 px-3 py-2 text-sm focus:border-primary focus:outline-none focus:ring-1 focus:ring-primary"
                                />
                            </div>
                            <div className="space-y-2 md:col-span-2">
                                <label className="text-xs font-semibold text-slate-600">Company Website</label>
                                <input
                                    type="url"
                                    value={dnaForm.companyWebsite || ''}
                                    onChange={e => setDnaForm({ ...dnaForm, companyWebsite: e.target.value })}
                                    className="w-full rounded-md border border-slate-200 px-3 py-2 text-sm focus:border-primary focus:outline-none focus:ring-1 focus:ring-primary"
                                />
                            </div>
                            <div className="space-y-2 md:col-span-2">
                                <label className="text-xs font-semibold text-slate-600">Company Description</label>
                                <textarea
                                    rows={3}
                                    value={dnaForm.companyDescription}
                                    onChange={e => setDnaForm({ ...dnaForm, companyDescription: e.target.value })}
                                    className="w-full rounded-md border border-slate-200 px-3 py-2 text-sm focus:border-primary focus:outline-none focus:ring-1 focus:ring-primary"
                                />
                            </div>
                            <div className="space-y-2">
                                <label className="text-xs font-semibold text-slate-600">Team Size</label>
                                <input
                                    type="text"
                                    value={dnaForm.teamSize || ''}
                                    onChange={e => setDnaForm({ ...dnaForm, teamSize: e.target.value })}
                                    placeholder="e.g. 10–50"
                                    className="w-full rounded-md border border-slate-200 px-3 py-2 text-sm focus:border-primary focus:outline-none focus:ring-1 focus:ring-primary"
                                />
                            </div>
                            <div className="space-y-2">
                                <label className="text-xs font-semibold text-slate-600">Strategic Goals (comma-separated)</label>
                                <input
                                    type="text"
                                    value={(dnaForm.goals || []).join(', ')}
                                    onChange={e => setDnaForm({ ...dnaForm, goals: e.target.value.split(',').map(s => s.trim()).filter(Boolean) })}
                                    placeholder="Revenue Growth, Cost Reduction"
                                    className="w-full rounded-md border border-slate-200 px-3 py-2 text-sm focus:border-primary focus:outline-none focus:ring-1 focus:ring-primary"
                                />
                            </div>
                        </div>
                        <div className="flex justify-end pt-2">
                            <button
                                onClick={handleSave}
                                disabled={saving}
                                className="flex items-center gap-2 rounded-md bg-primary px-4 py-2 text-sm font-medium text-white hover:bg-primary/90 disabled:opacity-70"
                            >
                                <Save size={16} />
                                {saving ? 'Saving...' : 'Save DNA'}
                            </button>
                        </div>
                    </CardContent>
                </Card>

                {/* Subscription & Billing */}
                <Card>
                    <CardHeader className="border-b bg-white/5 pb-4">
                        <div className="flex flex-wrap items-center justify-between gap-3">
                            <div className="flex items-center gap-2">
                                <CreditCard size={18} className="text-primary" />
                                <div>
                                    <CardTitle className="text-base">Subscription &amp; Billing</CardTitle>
                                    <CardDescription className="text-xs">
                                        Current Plan: <span className="font-semibold text-foreground">{entitlement?.plan || 'Free'}</span>
                                        {entitlement && !entitlement.isPaidPlan && (
                                            <> · {entitlement.freeRemaining} of {entitlement.freeLimit} free simulations remaining</>
                                        )}
                                    </CardDescription>
                                </div>
                            </div>
                            <div className="inline-flex rounded-md border border-slate-200 bg-slate-50 p-0.5 text-xs">
                                <button
                                    type="button"
                                    onClick={() => setBillingCycle('monthly')}
                                    className={`rounded px-3 py-1 font-medium transition ${
                                        billingCycle === 'monthly'
                                            ? 'bg-primary text-white shadow-sm'
                                            : 'text-slate-600 hover:text-slate-900'
                                    }`}
                                >
                                    Monthly
                                </button>
                                <button
                                    type="button"
                                    onClick={() => setBillingCycle('yearly')}
                                    className={`rounded px-3 py-1 font-medium transition ${
                                        billingCycle === 'yearly'
                                            ? 'bg-primary text-white shadow-sm'
                                            : 'text-slate-600 hover:text-slate-900'
                                    }`}
                                >
                                    Yearly
                                </button>
                            </div>
                        </div>
                    </CardHeader>
                    <CardContent className="pt-6">
                        {plansLoading ? (
                            <p className="text-xs text-muted-foreground">Loading subscription plans...</p>
                        ) : visiblePlans.length === 0 ? (
                            <p className="text-xs text-muted-foreground">Subscription plans are currently unavailable.</p>
                        ) : (
                            <div className="grid gap-4 md:grid-cols-3">
                                {visiblePlans.map((plan) => {
                                    const isCurrent = entitlement?.isPaidPlan && entitlement.plan === plan.subscriptionPlan;
                                    const isBusy = checkingOutPlan === plan.code;
                                    return (
                                        <div key={plan.code} className="flex flex-col justify-between rounded-lg border border-slate-200 p-4">
                                            <div className="space-y-2">
                                                <div className="flex items-center justify-between">
                                                    <h3 className="text-sm font-bold text-foreground">{plan.subscriptionPlan}</h3>
                                                    {isCurrent && (
                                                        <span className="rounded-full bg-emerald-100 px-2 py-0.5 text-[10px] font-semibold text-emerald-700">
                                                            Active
                                                        </span>
                                                    )}
                                                </div>
                                                <p className="text-xl font-bold text-foreground">
                                                    ₹{plan.displayTotalInr.toLocaleString('en-IN')}
                                                    <span className="text-xs font-normal text-muted-foreground">
                                                        /{plan.billingCycle === 'yearly' ? 'yr' : 'mo'}
                                                    </span>
                                                </p>
                                                <ul className="space-y-1 pt-2 text-xs text-muted-foreground">
                                                    <li className="flex items-center gap-1.5">
                                                        <Check size={12} className="text-primary" />
                                                        Unlimited simulations
                                                    </li>
                                                    <li className="flex items-center gap-1.5">
                                                        <Check size={12} className="text-primary" />
                                                        Up to {plan.maxSeats} team seats
                                                    </li>
                                                    <li className="flex items-center gap-1.5">
                                                        <Check size={12} className="text-primary" />
                                                        {Math.round(plan.monthlyTokenQuota / 1_000_000)}M monthly tokens
                                                    </li>
                                                </ul>
                                            </div>
                                            <button
                                                type="button"
                                                disabled={Boolean(checkingOutPlan) || isCurrent}
                                                onClick={() => handleSubscribe(plan)}
                                                className="mt-4 w-full rounded-md bg-primary px-3 py-2 text-xs font-semibold text-white hover:bg-primary/90 disabled:opacity-60"
                                            >
                                                {isCurrent ? 'Current Plan' : isBusy ? 'Processing...' : `Subscribe ${plan.subscriptionPlan}`}
                                            </button>
                                        </div>
                                    );
                                })}
                            </div>
                        )}

                        {testPackagePlan && (
                            <div className="mt-4 flex flex-wrap items-center justify-between gap-4 rounded-lg border border-dashed border-slate-300 bg-slate-50/70 p-4">
                                <div>
                                    <p className="text-sm font-bold text-foreground">{testPackagePlan.name}</p>
                                    <p className="text-xs text-muted-foreground">
                                        Temporary package for testing the Razorpay checkout integration.
                                    </p>
                                </div>
                                <button
                                    type="button"
                                    disabled={Boolean(checkingOutPlan)}
                                    onClick={() => handleSubscribe(testPackagePlan)}
                                    className="rounded-md bg-primary px-4 py-2 text-xs font-semibold text-white hover:bg-primary/90 disabled:opacity-60"
                                >
                                    {checkingOutPlan === testPackagePlan.code ? 'Processing...' : 'Buy Now – ₹1'}
                                </button>
                            </div>
                        )}

                        {paymentOutcome && (
                            <div
                                className={`mt-4 flex flex-wrap items-center justify-between gap-3 rounded-lg border p-4 text-xs ${
                                    paymentOutcome.status === 'success'
                                        ? 'border-emerald-200 bg-emerald-50 text-emerald-900'
                                        : paymentOutcome.status === 'failed'
                                          ? 'border-red-200 bg-red-50 text-red-900'
                                          : 'border-amber-200 bg-amber-50 text-amber-900'
                                }`}
                            >
                                <div>
                                    <p className="font-bold">
                                        {paymentOutcome.status === 'success'
                                            ? `Payment Success — ${paymentOutcome.planName}`
                                            : paymentOutcome.status === 'failed'
                                              ? `Payment Failed — ${paymentOutcome.planName}`
                                              : paymentOutcome.status === 'cancelled'
                                                ? `Payment Cancelled — ${paymentOutcome.planName}`
                                                : `Payment Pending — ${paymentOutcome.planName}`}
                                    </p>
                                    <p className="mt-0.5">{paymentOutcome.message}</p>
                                </div>
                                {(paymentOutcome.status === 'failed' || paymentOutcome.status === 'cancelled') && paymentOutcome.plan && (
                                    <button
                                        type="button"
                                        disabled={Boolean(checkingOutPlan)}
                                        onClick={() => handleSubscribe(paymentOutcome.plan!)}
                                        className="rounded-md bg-primary px-3 py-1.5 text-xs font-semibold text-white hover:bg-primary/90 disabled:opacity-60"
                                    >
                                        Retry Payment
                                    </button>
                                )}
                            </div>
                        )}
                    </CardContent>
                </Card>

                {/* Governance & Memory */}
                <div className="grid grid-cols-1 gap-6 md:grid-cols-2">
                    <Card>
                        <CardHeader className="border-b bg-white/5 pb-4">
                            <div className="flex items-center gap-2">
                                <Shield size={18} className="text-primary" />
                                <div>
                                    <CardTitle className="text-base">Agent Governance</CardTitle>
                                    <CardDescription className="text-xs">Control autonomous execution limits</CardDescription>
                                </div>
                            </div>
                        </CardHeader>
                        <CardContent className="space-y-4 pt-6">
                            <div className="flex items-center justify-between">
                                <div>
                                    <p className="text-sm font-semibold">Human-in-the-Loop</p>
                                    <p className="text-xs text-muted-foreground">Require approval for high-risk scenarios</p>
                                </div>
                                <div className="relative inline-flex h-6 w-11 items-center rounded-full bg-primary">
                                    <span className="inline-block h-4 w-4 translate-x-6 transform rounded-full bg-white transition" />
                                </div>
                            </div>
                            <div className="flex items-center justify-between">
                                <div>
                                    <p className="text-sm font-semibold">Cross-Module Overrides</p>
                                    <p className="text-xs text-muted-foreground">Allow AI Advisor to override module scores</p>
                                </div>
                                <div className="relative inline-flex h-6 w-11 items-center rounded-full bg-primary">
                                    <span className="inline-block h-4 w-4 translate-x-6 transform rounded-full bg-white transition" />
                                </div>
                            </div>
                        </CardContent>
                    </Card>

                    <Card>
                        <CardHeader className="border-b bg-white/5 pb-4">
                            <div className="flex items-center gap-2">
                                <Lock size={18} className="text-primary" />
                                <div>
                                    <CardTitle className="text-base">Customer Data Sharing &amp; Consent</CardTitle>
                                    <CardDescription className="text-xs">
                                        Explicit per-category consent enforced on the backend before AI or retrieval access
                                    </CardDescription>
                                </div>
                            </div>
                        </CardHeader>
                        <CardContent className="space-y-3 pt-5">
                            {consents.length === 0 ? (
                                <p className="text-xs text-muted-foreground">Loading consent preferences...</p>
                            ) : (
                                consents.map((c) => (
                                    <div key={c.category} className="flex items-start justify-between gap-3 rounded-lg border p-3">
                                        <div>
                                            <p className="text-xs font-semibold">{c.label}</p>
                                            <p className="text-[11px] text-muted-foreground">{c.description}</p>
                                            <p className="mt-1 text-[10px] text-slate-500">
                                                {c.granted && c.grantedAt
                                                    ? `Granted: ${new Date(c.grantedAt).toLocaleString()}`
                                                    : c.revokedAt
                                                      ? `Revoked: ${new Date(c.revokedAt).toLocaleString()}`
                                                      : 'Not granted (denied by default)'}
                                            </p>
                                        </div>
                                        <button
                                            type="button"
                                            disabled={consentBusy === c.category}
                                            onClick={() => handleToggleConsent(c.category, !c.granted)}
                                            className={`shrink-0 rounded-md px-2.5 py-1 text-xs font-medium ${
                                                c.granted
                                                    ? 'bg-emerald-600 text-white hover:bg-emerald-700'
                                                    : 'bg-slate-200 text-slate-700 hover:bg-slate-300'
                                            }`}
                                        >
                                            {consentBusy === c.category ? '...' : c.granted ? 'Granted' : 'Denied'}
                                        </button>
                                    </div>
                                ))
                            )}
                        </CardContent>
                    </Card>
                </div>

                {/* Legal Policies & Personal Data Export */}
                <div className="grid grid-cols-1 gap-6 md:grid-cols-2">
                    <Card>
                        <CardHeader className="border-b bg-white/5 pb-4">
                            <div className="flex items-center gap-2">
                                <FileText size={18} className="text-primary" />
                                <div>
                                    <CardTitle className="text-base">Terms &amp; Privacy Acceptance</CardTitle>
                                    <CardDescription className="text-xs">
                                        Versioned acceptance tracking (separate from AI data-sharing consents)
                                    </CardDescription>
                                </div>
                            </div>
                        </CardHeader>
                        <CardContent className="space-y-3 pt-5">
                            {!legalStatus ? (
                                <p className="text-xs text-muted-foreground">Loading legal document versions...</p>
                            ) : (
                                legalStatus.documents.map((doc) => (
                                    <div key={doc.documentType} className="flex items-start justify-between gap-3 rounded-lg border p-3">
                                        <div>
                                            <p className="text-xs font-semibold">
                                                {doc.documentType === 'terms_of_service' ? 'Terms of Service' : 'Privacy Policy'} · v{doc.currentVersion}
                                            </p>
                                            <p className="text-[11px] text-muted-foreground">{doc.title}</p>
                                            <p className="mt-1 text-[10px] text-slate-500">
                                                {doc.accepted && doc.acceptedAt
                                                    ? `Accepted v${doc.acceptedVersion} on ${new Date(doc.acceptedAt).toLocaleString()}`
                                                    : doc.acceptedVersion
                                                      ? `Re-acceptance required (previously accepted v${doc.acceptedVersion})`
                                                      : 'Acceptance pending'}
                                            </p>
                                        </div>
                                        <button
                                            type="button"
                                            disabled={doc.accepted || legalBusy === doc.documentType}
                                            onClick={() => handleAcceptLegal(doc.documentType, doc.currentVersion)}
                                            className={`shrink-0 rounded-md px-2.5 py-1 text-xs font-medium ${
                                                doc.accepted
                                                    ? 'bg-emerald-100 text-emerald-800'
                                                    : 'bg-primary text-white hover:bg-primary/90 disabled:opacity-50'
                                            }`}
                                        >
                                            {doc.accepted ? 'Accepted' : legalBusy === doc.documentType ? '...' : `Accept v${doc.currentVersion}`}
                                        </button>
                                    </div>
                                ))
                            )}
                        </CardContent>
                    </Card>

                    <Card>
                        <CardHeader className="border-b bg-white/5 pb-4">
                            <div className="flex items-center justify-between gap-2">
                                <div className="flex items-center gap-2">
                                    <Download size={18} className="text-primary" />
                                    <div>
                                        <CardTitle className="text-base">Personal Data Export</CardTitle>
                                        <CardDescription className="text-xs">
                                            Bounded, secret-redacted export with expiring download token
                                        </CardDescription>
                                    </div>
                                </div>
                                <button
                                    type="button"
                                    disabled={exportingData}
                                    onClick={handleRequestExport}
                                    className="rounded-md bg-primary px-3 py-1.5 text-xs font-semibold text-white hover:bg-primary/90 disabled:opacity-50"
                                >
                                    {exportingData ? 'Generating...' : 'Request Export'}
                                </button>
                            </div>
                        </CardHeader>
                        <CardContent className="space-y-3 pt-5">
                            {latestExportToken && (
                                <div className="flex items-center justify-between rounded-lg border border-emerald-200 bg-emerald-50 p-3 text-xs">
                                    <span className="font-medium text-emerald-900">Export bundle ready (expires in 15m)</span>
                                    <button
                                        type="button"
                                        onClick={() => handleDownloadExport(latestExportToken.id, latestExportToken.token)}
                                        className="rounded-md bg-emerald-700 px-2.5 py-1 text-xs font-semibold text-white hover:bg-emerald-800"
                                    >
                                        Download JSON
                                    </button>
                                </div>
                            )}
                            {exportsList.length === 0 ? (
                                <p className="text-xs text-muted-foreground">No export requests recorded yet.</p>
                            ) : (
                                exportsList.slice(0, 3).map((exp) => (
                                    <div key={exp.id} className="rounded-lg border p-2.5 text-xs">
                                        <div className="flex items-center justify-between font-medium">
                                            <span>Status: {exp.status}</span>
                                            <span className="text-[11px] text-muted-foreground">{new Date(exp.createdAt).toLocaleString()}</span>
                                        </div>
                                    </div>
                                ))
                            )}
                        </CardContent>
                    </Card>
                </div>

                {/* Auditable Account & Data Deletion Request */}
                <Card className="border-red-200">
                    <CardHeader className="border-b bg-red-50/50 pb-4">
                        <div className="flex items-center gap-2">
                            <Trash2 size={18} className="text-red-600" />
                            <div>
                                <CardTitle className="text-base text-red-700">Account &amp; Data Deletion Request</CardTitle>
                                <CardDescription className="text-xs">
                                    Submits an auditable deletion request for review. Billing, quota-integrity, and immutable audit logs remain subject to retention exceptions.
                                </CardDescription>
                            </div>
                        </div>
                    </CardHeader>
                    <CardContent className="space-y-3 pt-5">
                        <div className="flex flex-wrap items-center gap-3">
                            <input
                                type="text"
                                value={deleteConfirmText}
                                onChange={(e) => setDeleteConfirmText(e.target.value)}
                                placeholder='Type "DELETE ALL MY DATA" to confirm'
                                className="flex-1 rounded-md border border-red-200 px-3 py-2 text-xs focus:border-red-500 focus:outline-none"
                            />
                            <button
                                type="button"
                                disabled={deletingAll || deleteConfirmText.trim() !== 'DELETE ALL MY DATA'}
                                onClick={handleDeleteAllData}
                                className="rounded-md bg-red-600 px-4 py-2 text-xs font-semibold text-white hover:bg-red-700 disabled:opacity-50"
                            >
                                {deletingAll ? 'Submitting...' : 'Submit Deletion Request'}
                            </button>
                        </div>
                        {(deletionResult || deletionRequests.length > 0) && (
                            <div className="rounded-md border bg-slate-50 p-3 text-xs">
                                <div className="font-semibold">
                                    Status: {deletionResult?.status || deletionRequests[0]?.status}
                                    {deletionResult?.message ? ` — ${deletionResult.message}` : ''}
                                </div>
                            </div>
                        )}
                    </CardContent>
                </Card>
            </div>
        </div>
    );
}
