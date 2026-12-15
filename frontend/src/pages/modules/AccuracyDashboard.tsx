import { useEffect, useState } from 'react';
import { getAuthHeaders } from '../../lib/authHeaders';

const API_BASE =
    import.meta.env.VITE_API_BASE ||
    (import.meta.env.PROD ? 'https://new-avixr.onrender.com/api' : 'http://localhost:3100/api');

interface EvaluationReport {
    capturedCount: number;
    awaitingOutcomeCount: number;
    evaluatedCount: number;
    overall: {
        status: 'VERIFIED' | 'INSUFFICIENT_GROUND_TRUTH';
        sampleSize: number;
        directionalAccuracyPct: number | null;
        intervalCoveragePct: number | null;
        errorMetrics: {
            mae: number | null;
            rmse: number | null;
            mape: number | null;
        };
    };
    byModelVersion: Record<string, {
        status: 'VERIFIED' | 'INSUFFICIENT_GROUND_TRUTH';
        sampleSize: number;
        errorMetrics: { mae: number | null; rmse: number | null };
    }>;
}

export default function AccuracyDashboard() {
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState<string | null>(null);
    const [evaluation, setEvaluation] = useState<EvaluationReport | null>(null);

    useEffect(() => {
        let active = true;
        async function load() {
            setLoading(true);
            setError(null);
            try {
                const headers = await getAuthHeaders();
                const res = await fetch(`${API_BASE}/accuracy/evaluation`, { headers });
                if (!res.ok) throw new Error(`HTTP ${res.status}`);
                const data = await res.json();
                if (active) setEvaluation(data.evaluation || null);
            } catch (err: any) {
                if (active) setError(err?.message || 'Failed to load accuracy evaluation');
            } finally {
                if (active) setLoading(false);
            }
        }
        void load();
        return () => { active = false; };
    }, []);

    return (
        <div className="min-h-full bg-background p-6 text-foreground">
            <div className="mx-auto max-w-5xl space-y-6">
                <div>
                    <h1 className="text-2xl font-bold">Prediction Accuracy &amp; Forward Validation</h1>
                    <p className="text-sm text-muted-foreground">
                        Point-in-time SEC EDGAR outcome matching and forward accuracy metrics.
                    </p>
                </div>

                {loading && <p className="text-sm text-muted-foreground">Loading accuracy metrics…</p>}
                {error && <p className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-700">{error}</p>}

                {!loading && !error && evaluation && (
                    <>
                        <div className="grid gap-4 md:grid-cols-4">
                            <div className="rounded-xl border p-4">
                                <p className="text-xs text-muted-foreground">Predictions Captured</p>
                                <p className="mt-1 text-2xl font-bold">{evaluation.capturedCount}</p>
                            </div>
                            <div className="rounded-xl border p-4">
                                <p className="text-xs text-muted-foreground">Awaiting Outcomes</p>
                                <p className="mt-1 text-2xl font-bold">{evaluation.awaitingOutcomeCount}</p>
                            </div>
                            <div className="rounded-xl border p-4">
                                <p className="text-xs text-muted-foreground">Evaluated (Sample Size)</p>
                                <p className="mt-1 text-2xl font-bold">{evaluation.evaluatedCount}</p>
                            </div>
                            <div className="rounded-xl border p-4">
                                <p className="text-xs text-muted-foreground">Verification Status</p>
                                <p className="mt-1 text-xs sm:text-sm font-bold break-words leading-snug">{evaluation.overall.status}</p>
                            </div>
                        </div>

                        {evaluation.overall.status !== 'VERIFIED' ? (
                            <div className="rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900">
                                <strong>INSUFFICIENT_GROUND_TRUTH / NOT_VERIFIED:</strong> At least 3 matched SEC EDGAR outcomes are required before verified MAE, RMSE, MAPE, or directional accuracy can be reported.
                            </div>
                        ) : (
                            <div className="grid gap-4 md:grid-cols-4">
                                <div className="rounded-xl border p-4">
                                    <p className="text-xs text-muted-foreground">MAE (n={evaluation.overall.sampleSize})</p>
                                    <p className="mt-1 text-xl font-bold">{evaluation.overall.errorMetrics.mae ?? 'N/A'}</p>
                                </div>
                                <div className="rounded-xl border p-4">
                                    <p className="text-xs text-muted-foreground">RMSE (n={evaluation.overall.sampleSize})</p>
                                    <p className="mt-1 text-xl font-bold">{evaluation.overall.errorMetrics.rmse ?? 'N/A'}</p>
                                </div>
                                <div className="rounded-xl border p-4">
                                    <p className="text-xs text-muted-foreground">Directional Accuracy</p>
                                    <p className="mt-1 text-xl font-bold">{evaluation.overall.directionalAccuracyPct ?? 'N/A'}%</p>
                                </div>
                                <div className="rounded-xl border p-4">
                                    <p className="text-xs text-muted-foreground">Interval Coverage</p>
                                    <p className="mt-1 text-xl font-bold">{evaluation.overall.intervalCoveragePct ?? 'N/A'}%</p>
                                </div>
                            </div>
                        )}
                    </>
                )}
            </div>
        </div>
    );
}
