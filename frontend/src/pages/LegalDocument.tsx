import { ArrowLeft, FileText, ShieldCheck } from 'lucide-react';
import { Link } from 'react-router-dom';

interface LegalDocumentProps {
    type: 'terms' | 'privacy';
}

export default function LegalDocument({ type }: LegalDocumentProps) {
    const isTerms = type === 'terms';

    return (
        <div className="min-h-screen bg-slate-50 px-4 py-10 text-slate-900">
            <div className="mx-auto max-w-3xl rounded-2xl border border-slate-200 bg-white p-8 shadow-sm">
                <div className="mb-6 flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 pb-4">
                    <div className="flex items-center gap-3">
                        <div className="flex size-10 items-center justify-center rounded-xl bg-indigo-50 text-indigo-600">
                            {isTerms ? <FileText size={20} /> : <ShieldCheck size={20} />}
                        </div>
                        <div>
                            <h1 className="text-xl font-bold tracking-tight">
                                {isTerms ? 'Terms of Service' : 'Privacy Policy'}
                            </h1>
                            <p className="text-xs text-slate-500">
                                Q-Simutron by AVIXR Technology Pvt Ltd · Version 2026.1
                            </p>
                        </div>
                    </div>
                    <Link
                        to="/"
                        className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-600 hover:bg-slate-50"
                    >
                        <ArrowLeft size={13} /> Back to Platform
                    </Link>
                </div>

                <div className="mb-6 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-xs text-amber-900">
                    <strong>Notice:</strong> This document is provided as the active software platform policy structure (Legal Counsel Review Draft v2026.1) matching backend acceptance tracking in{' '}
                    <code>/api/privacy/legal/status</code>. Final statutory wording should be reviewed by qualified legal counsel prior to commercial launch.
                </div>

                {isTerms ? (
                    <div className="space-y-4 text-sm leading-relaxed text-slate-700">
                        <section>
                            <h2 className="mb-1 text-base font-semibold text-slate-900">1. Platform Scope &amp; Decision Support</h2>
                            <p>
                                Q-Simutron provides quantitative modeling, scenario simulations, FMEA risk analysis, and decision intelligence workflows for authorized enterprise organizations. Simulation projections and AI-assisted narratives are analytical tools and do not constitute regulated financial, legal, or investment advice.
                            </p>
                        </section>
                        <section>
                            <h2 className="mb-1 text-base font-semibold text-slate-900">2. Tenant Isolation &amp; Account Security</h2>
                            <p>
                                Organizations are logically isolated using tenant-scoped authorization and Row-Level Security (RLS). Customers must safeguard workspace credentials, OAuth tokens, and third-party database secrets, and must only connect authorized external data sources.
                            </p>
                        </section>
                        <section>
                            <h2 className="mb-1 text-base font-semibold text-slate-900">3. Read-Only Data Connectors</h2>
                            <p>
                                Enterprise warehouse integrations (including Snowflake, Google BigQuery, Azure Delta Lake, Google Drive, and Google Sheets) operate under customer-controlled consent and read-only SQL/retrieval guardrails.
                            </p>
                        </section>
                        <section>
                            <h2 className="mb-1 text-base font-semibold text-slate-900">4. Usage Quotas &amp; Billing</h2>
                            <p>
                                Trial plans enforce explicit simulation allowances before requiring an active paid subscription. Billing addresses, GST tax fields, and invoices are managed through verified billing endpoints.
                            </p>
                        </section>
                    </div>
                ) : (
                    <div className="space-y-4 text-sm leading-relaxed text-slate-700">
                        <section>
                            <h2 className="mb-1 text-base font-semibold text-slate-900">1. Data Minimization &amp; Explicit AI Consent</h2>
                            <p>
                                Customers explicitly control consent across independent categories (<code>uploaded_files</code>, <code>business_dna</code>, and <code>enterprise_connectors</code>). AI workflows check active backend consent records before accessing restricted customer context.
                            </p>
                        </section>
                        <section>
                            <h2 className="mb-1 text-base font-semibold text-slate-900">2. Credential &amp; Storage Encryption</h2>
                            <p>
                                Connector secrets are encrypted at rest using envelope encryption (AES-256-GCM) via the backend credential vault and are never returned in API responses or application logs. Uploaded files are stored in private tenant-scoped buckets accessed through short-lived signed URLs.
                            </p>
                        </section>
                        <section>
                            <h2 className="mb-1 text-base font-semibold text-slate-900">3. Data Subject Rights (Export &amp; Erasure)</h2>
                            <p>
                                Authenticated users can request a redacted JSON personal data export (valid for 15 minutes via a cryptographic download token) or initiate irreversible deletion of personal and tenant customer records from Settings &rarr; Privacy &amp; Governance.
                            </p>
                        </section>
                        <section>
                            <h2 className="mb-1 text-base font-semibold text-slate-900">4. Versioned Legal Acceptance</h2>
                            <p>
                                Acceptance of each policy version is recorded independently of operational AI consent toggles with timestamps and version identifiers.
                            </p>
                        </section>
                    </div>
                )}

                <div className="mt-8 flex items-center justify-between border-t border-slate-100 pt-4 text-xs text-slate-500">
                    <span>AVIXR Technology Pvt Ltd</span>
                    <div className="flex gap-4">
                        <Link to="/terms" className="font-medium text-indigo-600 hover:underline">
                            Terms of Service
                        </Link>
                        <Link to="/privacy" className="font-medium text-indigo-600 hover:underline">
                            Privacy Policy
                        </Link>
                    </div>
                </div>
            </div>
        </div>
    );
}
