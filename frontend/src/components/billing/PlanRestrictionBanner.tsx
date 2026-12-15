import { useNavigate } from 'react-router-dom';
import { Lock, ArrowRight } from 'lucide-react';

export function PlanRestrictionBanner() {
    const navigate = useNavigate();

    return (
        <div className="rounded-2xl border border-blue-200 bg-gradient-to-br from-blue-50/90 via-white to-indigo-50/80 p-6 shadow-sm">
            <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
                <div className="flex items-start gap-3.5">
                    <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-blue-600 text-white shadow-sm">
                        <Lock className="h-5 w-5" />
                    </div>
                    <div>
                        <h3 className="text-base font-bold text-slate-900">
                            Feature Not Available on the Free Plan
                        </h3>
                        <p className="mt-1 text-sm text-slate-600">
                            This feature is exclusively available on our paid plans. Upgrade your subscription to unlock this functionality and access advanced capabilities.
                        </p>
                    </div>
                </div>
                <button
                    type="button"
                    onClick={() => navigate('/subscription-plans')}
                    className="inline-flex shrink-0 items-center justify-center gap-2 rounded-xl bg-blue-600 px-5 py-2.5 text-sm font-semibold text-white shadow-sm transition hover:bg-blue-700"
                >
                    Upgrade Plan
                    <ArrowRight className="h-4 w-4" />
                </button>
            </div>
        </div>
    );
}
