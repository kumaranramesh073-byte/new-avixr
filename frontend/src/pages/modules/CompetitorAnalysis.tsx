import { useEffect, useState } from 'react';
import { BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer } from 'recharts';
import { ModuleDashboard } from '../../components/module/ModuleDashboard';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import {
    Activity,
    AlertTriangle,
    CheckCircle2,
    Crosshair,
    ExternalLink,
    Globe,
    Plus,
    Radar,
    RefreshCw,
    Search,
    Sparkles,
    Trash2,
} from 'lucide-react';
import {
    analyzeCompetitorWebsiteApi,
    collectCompetitorSignalsApi,
    compareCompetitorApi,
    deleteCompetitorApi,
    discoverCompetitorsApi,
    listCompetitiveSimulationsApi,
    listCompetitorsApi,
    runCompetitiveSimulationApi,
    runCompetitorMonitorSweepApi,
    saveCompetitorApi,
    type CompetitiveScenarioType,
    type CompetitiveSimulationResult,
    type CompetitorComparisonReport,
    type CompetitorMonitorStatus,
    type CompetitorRecord,
    type DiscoveredCompetitorCandidate,
    type ProbabilisticForecast,
} from '../../api/client';

function CompetitorAnalysisCharts(charts: Record<string, any>) {
    const featureParity = charts.feature_parity || [];
    const pricingMap = charts.pricing_map || [];

    return (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
            <Card className="lg:col-span-2">
                <CardHeader className="pb-2">
                    <CardTitle className="text-base">Feature Parity vs Top Competitor</CardTitle>
                    <CardDescription className="text-xs">Us vs Them across core capabilities</CardDescription>
                </CardHeader>
                <CardContent>
                    <div className="h-[250px] w-full">
                        <ResponsiveContainer width="100%" height="100%">
                            <BarChart data={featureParity} margin={{ top: 10, right: 10, left: -20, bottom: 0 }} layout="vertical">
                                <CartesianGrid strokeDasharray="3 3" horizontal={true} vertical={false} opacity={0.3} />
                                <XAxis type="number" domain={[0, 100]} tick={{ fontSize: 11 }} axisLine={false} tickLine={false} />
                                <YAxis dataKey="feature" type="category" tick={{ fontSize: 11 }} axisLine={false} tickLine={false} width={100} />
                                <Tooltip
                                    cursor={{ fill: 'transparent' }}
                                    contentStyle={{ borderRadius: '8px', border: 'none', boxShadow: '0 4px 6px -1px rgb(0 0 0 / 0.1)' }}
                                    labelStyle={{ fontSize: 12, fontWeight: 'bold', color: '#64748b' }}
                                />
                                <Bar dataKey="us" name="Our Score" fill="hsl(var(--primary))" radius={[0, 4, 4, 0]} barSize={16} />
                                <Bar dataKey="competitor" name="Top Competitor" fill="#94a3b8" radius={[0, 4, 4, 0]} barSize={16} />
                            </BarChart>
                        </ResponsiveContainer>
                    </div>
                </CardContent>
            </Card>

            <Card className="lg:col-span-2">
                <CardHeader className="pb-2">
                    <CardTitle className="text-base">Pricing Position Benchmark</CardTitle>
                    <CardDescription className="text-xs">Tier pricing comparison</CardDescription>
                </CardHeader>
                <CardContent>
                    <div className="h-[220px] w-full">
                        <ResponsiveContainer width="100%" height="100%">
                            <BarChart data={pricingMap} margin={{ top: 10, right: 10, left: -10, bottom: 0 }}>
                                <CartesianGrid strokeDasharray="3 3" vertical={false} opacity={0.3} />
                                <XAxis dataKey="tier" tick={{ fontSize: 11 }} axisLine={false} tickLine={false} />
                                <YAxis tick={{ fontSize: 11 }} axisLine={false} tickLine={false} />
                                <Tooltip
                                    cursor={{ fill: 'transparent' }}
                                    contentStyle={{ borderRadius: '8px', border: 'none', boxShadow: '0 4px 6px -1px rgb(0 0 0 / 0.1)' }}
                                    labelStyle={{ fontSize: 12, fontWeight: 'bold', color: '#64748b' }}
                                />
                                <Bar dataKey="our_price" name="Our Price ($)" fill="hsl(var(--primary))" radius={[4, 4, 0, 0]} barSize={25} />
                                <Bar dataKey="their_price" name="Their Price ($)" fill="#ef4444" radius={[4, 4, 0, 0]} barSize={25} />
                            </BarChart>
                        </ResponsiveContainer>
                    </div>
                </CardContent>
            </Card>
        </div>
    );
}

const SCENARIO_OPTIONS: Array<{ value: CompetitiveScenarioType; label: string }> = [
    { value: 'price_cut_10', label: 'Competitor Cuts Price 10%' },
    { value: 'price_cut_20', label: 'Competitor Cuts Price 20%' },
    { value: 'price_cut_30', label: 'Competitor Cuts Price 30%' },
    { value: 'new_product_launch', label: 'New Product Launch' },
    { value: 'new_market_entry', label: 'New Market Entry' },
    { value: 'new_features', label: 'Major Feature Release' },
    { value: 'marketing_surge', label: 'Marketing / GTM Surge' },
    { value: 'workforce_expansion', label: 'Workforce / Sales Expansion' },
    { value: 'new_business_model', label: 'Business Model Shift' },
];

type RadarTab = 'competitors' | 'compare' | 'radar' | 'simulator';

export default function CompetitorAnalysis() {
    const [activeTab, setActiveTab] = useState<RadarTab>('competitors');
    const [competitors, setCompetitors] = useState<CompetitorRecord[]>([]);
    const [selectedId, setSelectedId] = useState<string>('');
    const [monitorStatus, setMonitorStatus] = useState<CompetitorMonitorStatus | null>(null);
    const [loadingList, setLoadingList] = useState(false);
    const [busyAction, setBusyAction] = useState<string | null>(null);
    const [errorMsg, setErrorMsg] = useState<string | null>(null);
    const [statusMsg, setStatusMsg] = useState<string | null>(null);

    // Discovery & Add state
    const [discoverQuery, setDiscoverQuery] = useState('');
    const [discovered, setDiscovered] = useState<DiscoveredCompetitorCandidate[]>([]);
    const [discoverWarnings, setDiscoverWarnings] = useState<string[]>([]);
    const [newName, setNewName] = useState('');
    const [newUrl, setNewUrl] = useState('');
    const [newIndustry, setNewIndustry] = useState('');
    const [newType, setNewType] = useState<'direct' | 'indirect' | 'substitute'>('direct');

    // Comparison, Signals/Forecasts, Simulations
    const [comparison, setComparison] = useState<CompetitorComparisonReport | null>(null);
    const [forecasts, setForecasts] = useState<ProbabilisticForecast[]>([]);
    const [sourcesChecked, setSourcesChecked] = useState<Record<string, string>>({});
    const [scenarioType, setScenarioType] = useState<CompetitiveScenarioType>('price_cut_20');
    const [customDetails, setCustomDetails] = useState('');
    const [simResult, setSimResult] = useState<CompetitiveSimulationResult | null>(null);
    const [savedSimulations, setSavedSimulations] = useState<Array<Record<string, unknown>>>([]);

    const selectedCompetitor = competitors.find((c) => c.id === selectedId) || competitors[0] || null;

    async function loadCompetitors() {
        setLoadingList(true);
        setErrorMsg(null);
        try {
            const data = await listCompetitorsApi();
            setCompetitors(data.competitors);
            setMonitorStatus(data.monitorStatus);
            if (!selectedId && data.competitors.length > 0) {
                setSelectedId(data.competitors[0].id);
            }
        } catch (err) {
            setErrorMsg(err instanceof Error ? err.message : 'Failed to load competitors');
        } finally {
            setLoadingList(false);
        }
    }

    async function loadSavedSimulations() {
        try {
            const data = await listCompetitiveSimulationsApi();
            setSavedSimulations(data.simulations || []);
        } catch {
            // Non-blocking
        }
    }

    useEffect(() => {
        void loadCompetitors();
        void loadSavedSimulations();
    }, []);

    async function handleDiscover() {
        setBusyAction('discover');
        setErrorMsg(null);
        setStatusMsg(null);
        try {
            const res = await discoverCompetitorsApi(discoverQuery || undefined);
            setDiscovered(res.candidates);
            setDiscoverWarnings(res.warnings || []);
            setStatusMsg(`Found ${res.candidates.length} public competitor candidate(s) via ${res.provider}.`);
        } catch (err) {
            setErrorMsg(err instanceof Error ? err.message : 'Discovery failed');
        } finally {
            setBusyAction(null);
        }
    }

    async function handleAddCompetitor(e: React.FormEvent) {
        e.preventDefault();
        if (!newName.trim()) return;
        setBusyAction('add');
        setErrorMsg(null);
        setStatusMsg(null);
        try {
            const { competitor } = await saveCompetitorApi({
                competitorName: newName.trim(),
                websiteUrl: newUrl.trim() || undefined,
                industry: newIndustry.trim() || undefined,
                competitorType: newType,
                discoverySource: 'manual',
                analyzeNow: Boolean(newUrl.trim()),
            });
            setNewName('');
            setNewUrl('');
            setNewIndustry('');
            await loadCompetitors();
            setSelectedId(competitor.id);
            setStatusMsg(`Saved ${competitor.competitorName}.`);
        } catch (err) {
            setErrorMsg(err instanceof Error ? err.message : 'Failed to save competitor');
        } finally {
            setBusyAction(null);
        }
    }

    async function handleSaveDiscovered(candidate: DiscoveredCompetitorCandidate) {
        setBusyAction(`save-${candidate.competitorName}`);
        setErrorMsg(null);
        try {
            const { competitor } = await saveCompetitorApi({
                competitorName: candidate.competitorName,
                websiteUrl: candidate.websiteUrl,
                competitorType: candidate.competitorType,
                discoverySource: 'discovered',
                analyzeNow: true,
            });
            await loadCompetitors();
            setSelectedId(competitor.id);
            setStatusMsg(`Added discovered competitor ${competitor.competitorName} and analyzed website.`);
        } catch (err) {
            setErrorMsg(err instanceof Error ? err.message : 'Failed to save discovered competitor');
        } finally {
            setBusyAction(null);
        }
    }

    async function handleDelete(id: string) {
        setBusyAction(`del-${id}`);
        setErrorMsg(null);
        try {
            await deleteCompetitorApi(id);
            await loadCompetitors();
            if (selectedId === id) setSelectedId('');
            setStatusMsg('Competitor removed.');
        } catch (err) {
            setErrorMsg(err instanceof Error ? err.message : 'Delete failed');
        } finally {
            setBusyAction(null);
        }
    }

    async function handleAnalyze(comp: CompetitorRecord) {
        setBusyAction(`analyze-${comp.id}`);
        setErrorMsg(null);
        try {
            await analyzeCompetitorWebsiteApi(comp.id, comp.websiteUrl || undefined);
            await loadCompetitors();
            setStatusMsg(`Re-analyzed ${comp.competitorName} website.`);
        } catch (err) {
            setErrorMsg(err instanceof Error ? err.message : 'Website analysis failed');
        } finally {
            setBusyAction(null);
        }
    }

    async function handleCompare() {
        if (!selectedCompetitor) return;
        setBusyAction('compare');
        setErrorMsg(null);
        try {
            const res = await compareCompetitorApi(selectedCompetitor.id);
            setComparison(res.comparison);
        } catch (err) {
            setErrorMsg(err instanceof Error ? err.message : 'Comparison failed');
        } finally {
            setBusyAction(null);
        }
    }

    async function handleCollectSignals() {
        if (!selectedCompetitor) return;
        setBusyAction('signals');
        setErrorMsg(null);
        try {
            const res = await collectCompetitorSignalsApi(selectedCompetitor.id);
            setForecasts(res.forecasts || []);
            setSourcesChecked(res.sourcesChecked || {});
            await loadCompetitors();
            setStatusMsg(`Collected ${res.signalsAdded} new verified weak signal(s) for ${selectedCompetitor.competitorName}.`);
        } catch (err) {
            setErrorMsg(err instanceof Error ? err.message : 'Signal collection failed');
        } finally {
            setBusyAction(null);
        }
    }

    async function handleMonitorSweep() {
        setBusyAction('sweep');
        setErrorMsg(null);
        try {
            const res = await runCompetitorMonitorSweepApi();
            setMonitorStatus(res.monitorStatus);
            setSourcesChecked(res.sourcesChecked || {});
            await loadCompetitors();
            setStatusMsg(`Monitoring sweep checked ${res.competitorsChecked} competitor(s), added ${res.signalsAdded} signal(s).`);
        } catch (err) {
            setErrorMsg(err instanceof Error ? err.message : 'Monitoring sweep failed');
        } finally {
            setBusyAction(null);
        }
    }

    async function handleRunSimulation() {
        if (!selectedCompetitor) return;
        setBusyAction('simulate');
        setErrorMsg(null);
        try {
            const res = await runCompetitiveSimulationApi(
                selectedCompetitor.id,
                scenarioType,
                customDetails || undefined
            );
            setSimResult(res.simulation);
            await loadSavedSimulations();
        } catch (err) {
            setErrorMsg(err instanceof Error ? err.message : 'Simulation failed');
        } finally {
            setBusyAction(null);
        }
    }

    return (
        <div className="space-y-6">
            <Card className="border-orange-200/70">
                <CardHeader className="pb-3">
                    <div className="flex flex-wrap items-center justify-between gap-3">
                        <div>
                            <CardTitle className="flex items-center gap-2 text-lg">
                                <Radar className="h-5 w-5 text-orange-600" />
                                Competitor Intelligence & Early-Warning Radar
                            </CardTitle>
                            <CardDescription>
                                Genuine public website scraping, Business DNA comparison, weak-signal radar, and simulation. No simulated monitoring or fabricated pricing.
                            </CardDescription>
                        </div>
                        <div className="flex items-center gap-2 text-xs">
                            <span
                                className={`rounded-full px-2.5 py-1 font-medium ${
                                    monitorStatus?.status === 'Scheduled'
                                        ? 'bg-emerald-100 text-emerald-700'
                                        : monitorStatus?.status === 'Error'
                                          ? 'bg-red-100 text-red-700'
                                          : 'bg-slate-100 text-slate-700'
                                }`}
                            >
                                Monitor: {monitorStatus?.status || 'Not Scheduled'}
                            </span>
                            <button
                                onClick={handleMonitorSweep}
                                disabled={busyAction === 'sweep'}
                                className="inline-flex items-center gap-1 rounded-md border px-2.5 py-1 font-medium hover:bg-slate-50 disabled:opacity-50"
                            >
                                <RefreshCw className={`h-3.5 w-3.5 ${busyAction === 'sweep' ? 'animate-spin' : ''}`} />
                                Run Sweep
                            </button>
                        </div>
                    </div>

                    <div className="mt-3 flex flex-wrap gap-2 border-t pt-3">
                        {(
                            [
                                ['competitors', 'Competitors & Discovery'],
                                ['compare', 'Comparison & Pricing'],
                                ['radar', 'Early-Warning Radar'],
                                ['simulator', 'Competitive Simulator'],
                            ] as Array<[RadarTab, string]>
                        ).map(([tab, label]) => (
                            <button
                                key={tab}
                                onClick={() => setActiveTab(tab)}
                                className={`rounded-md px-3 py-1.5 text-xs font-medium transition ${
                                    activeTab === tab
                                        ? 'bg-orange-600 text-white'
                                        : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
                                }`}
                            >
                                {label}
                            </button>
                        ))}
                    </div>
                </CardHeader>

                <CardContent className="space-y-4">
                    {errorMsg && (
                        <div className="flex items-center gap-2 rounded-md border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700">
                            <AlertTriangle className="h-4 w-4 shrink-0" />
                            <span>{errorMsg}</span>
                        </div>
                    )}
                    {statusMsg && (
                        <div className="flex items-center gap-2 rounded-md border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs text-emerald-700">
                            <CheckCircle2 className="h-4 w-4 shrink-0" />
                            <span>{statusMsg}</span>
                        </div>
                    )}

                    {/* Competitor selector for Compare / Radar / Simulator tabs */}
                    {activeTab !== 'competitors' && (
                        <div className="flex flex-wrap items-center gap-3 rounded-md border bg-slate-50/70 p-3">
                            <label className="text-xs font-medium text-slate-700">Active Competitor:</label>
                            <select
                                value={selectedCompetitor?.id || ''}
                                onChange={(e) => setSelectedId(e.target.value)}
                                className="rounded-md border bg-white px-2.5 py-1 text-xs"
                            >
                                {competitors.length === 0 && <option value="">No competitors saved yet</option>}
                                {competitors.map((c) => (
                                    <option key={c.id} value={c.id}>
                                        {c.competitorName} ({c.competitorType} · {c.discoverySource})
                                    </option>
                                ))}
                            </select>
                            {selectedCompetitor?.lastVerifiedAt && (
                                <span className="text-[11px] text-slate-500">
                                    Last verified: {new Date(selectedCompetitor.lastVerifiedAt).toLocaleString()}
                                </span>
                            )}
                        </div>
                    )}

                    {activeTab === 'competitors' && (
                        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
                            <div className="space-y-4">
                                <form onSubmit={handleAddCompetitor} className="space-y-2.5 rounded-lg border p-3">
                                    <div className="text-xs font-semibold text-slate-800">Add Competitor Manually</div>
                                    <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                                        <input
                                            type="text"
                                            placeholder="Competitor Name *"
                                            value={newName}
                                            onChange={(e) => setNewName(e.target.value)}
                                            className="rounded-md border px-2.5 py-1.5 text-xs"
                                            required
                                        />
                                        <input
                                            type="url"
                                            placeholder="https://competitor.com"
                                            value={newUrl}
                                            onChange={(e) => setNewUrl(e.target.value)}
                                            className="rounded-md border px-2.5 py-1.5 text-xs"
                                        />
                                        <input
                                            type="text"
                                            placeholder="Industry (optional)"
                                            value={newIndustry}
                                            onChange={(e) => setNewIndustry(e.target.value)}
                                            className="rounded-md border px-2.5 py-1.5 text-xs"
                                        />
                                        <select
                                            value={newType}
                                            onChange={(e) => setNewType(e.target.value as 'direct' | 'indirect' | 'substitute')}
                                            className="rounded-md border px-2.5 py-1.5 text-xs"
                                        >
                                            <option value="direct">Direct Competitor</option>
                                            <option value="indirect">Indirect Competitor</option>
                                            <option value="substitute">Substitute</option>
                                        </select>
                                    </div>
                                    <button
                                        type="submit"
                                        disabled={busyAction === 'add'}
                                        className="inline-flex items-center gap-1 rounded-md bg-slate-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-50"
                                    >
                                        <Plus className="h-3.5 w-3.5" />
                                        {busyAction === 'add' ? 'Saving & Analyzing...' : 'Save & Analyze'}
                                    </button>
                                </form>

                                <div className="space-y-2.5 rounded-lg border p-3">
                                    <div className="text-xs font-semibold text-slate-800">Auto-Discover Public Competitors</div>
                                    <div className="flex gap-2">
                                        <input
                                            type="text"
                                            placeholder="Optional search query (defaults to Business DNA)"
                                            value={discoverQuery}
                                            onChange={(e) => setDiscoverQuery(e.target.value)}
                                            className="flex-1 rounded-md border px-2.5 py-1.5 text-xs"
                                        />
                                        <button
                                            type="button"
                                            onClick={handleDiscover}
                                            disabled={busyAction === 'discover'}
                                            className="inline-flex items-center gap-1 rounded-md bg-orange-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-orange-700 disabled:opacity-50"
                                        >
                                            <Search className="h-3.5 w-3.5" />
                                            {busyAction === 'discover' ? 'Searching...' : 'Discover'}
                                        </button>
                                    </div>
                                    {discoverWarnings.map((w, i) => (
                                        <div key={i} className="text-[11px] text-amber-700">{w}</div>
                                    ))}
                                    {discovered.length > 0 && (
                                        <div className="max-h-64 space-y-2 overflow-y-auto pt-1">
                                            {discovered.map((cand) => (
                                                <div key={cand.websiteUrl} className="flex items-start justify-between gap-2 rounded border bg-slate-50 p-2 text-xs">
                                                    <div className="min-w-0">
                                                        <div className="font-semibold">{cand.competitorName}</div>
                                                        <a
                                                            href={cand.websiteUrl}
                                                            target="_blank"
                                                            rel="noreferrer"
                                                            className="inline-flex items-center gap-1 text-[11px] text-blue-600 hover:underline"
                                                        >
                                                            {cand.websiteUrl}
                                                            <ExternalLink className="h-3 w-3" />
                                                        </a>
                                                        <div className="mt-0.5 line-clamp-2 text-[11px] text-slate-600">{cand.snippet}</div>
                                                        <div className="mt-1 flex gap-1.5 text-[10px]">
                                                            <span className="rounded bg-orange-100 px-1.5 py-0.5 text-orange-700">discovered</span>
                                                            <span className="rounded bg-slate-200 px-1.5 py-0.5 text-slate-700">{cand.competitorType}</span>
                                                        </div>
                                                    </div>
                                                    <button
                                                        onClick={() => handleSaveDiscovered(cand)}
                                                        disabled={busyAction === `save-${cand.competitorName}`}
                                                        className="shrink-0 rounded bg-slate-900 px-2 py-1 text-[11px] text-white hover:bg-slate-800 disabled:opacity-50"
                                                    >
                                                        Add
                                                    </button>
                                                </div>
                                            ))}
                                        </div>
                                    )}
                                </div>
                            </div>

                            <div className="space-y-2 rounded-lg border p-3">
                                <div className="flex items-center justify-between">
                                    <div className="text-xs font-semibold text-slate-800">
                                        Tracked Competitors ({competitors.length})
                                    </div>
                                    {loadingList && <span className="text-[11px] text-slate-500">Refreshing...</span>}
                                </div>
                                {competitors.length === 0 ? (
                                    <div className="py-8 text-center text-xs text-slate-500">
                                        No competitors saved for this organization yet. Add one manually or run public discovery.
                                    </div>
                                ) : (
                                    <div className="max-h-[420px] space-y-2 overflow-y-auto">
                                        {competitors.map((comp) => (
                                            <div
                                                key={comp.id}
                                                onClick={() => setSelectedId(comp.id)}
                                                className={`cursor-pointer rounded-md border p-2.5 text-xs transition ${
                                                    selectedCompetitor?.id === comp.id
                                                        ? 'border-orange-500 bg-orange-50/40'
                                                        : 'hover:bg-slate-50'
                                                }`}
                                            >
                                                <div className="flex items-start justify-between gap-2">
                                                    <div>
                                                        <div className="flex flex-wrap items-center gap-1.5 font-semibold">
                                                            <span>{comp.competitorName}</span>
                                                            <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-normal text-slate-700">
                                                                {comp.discoverySource}
                                                            </span>
                                                            <span className="rounded bg-blue-50 px-1.5 py-0.5 text-[10px] font-normal text-blue-700">
                                                                {comp.competitorType}
                                                            </span>
                                                        </div>
                                                        {comp.websiteUrl && (
                                                            <div className="mt-0.5 flex items-center gap-1 text-[11px] text-slate-500">
                                                                <Globe className="h-3 w-3" />
                                                                <span>{comp.websiteUrl}</span>
                                                            </div>
                                                        )}
                                                    </div>
                                                    <div className="flex items-center gap-1">
                                                        {comp.websiteUrl && (
                                                            <button
                                                                type="button"
                                                                onClick={(e) => {
                                                                    e.stopPropagation();
                                                                    void handleAnalyze(comp);
                                                                }}
                                                                disabled={busyAction === `analyze-${comp.id}`}
                                                                className="rounded border px-2 py-1 text-[11px] hover:bg-white disabled:opacity-50"
                                                                title="Re-analyze public website"
                                                            >
                                                                {busyAction === `analyze-${comp.id}` ? '...' : 'Analyze'}
                                                            </button>
                                                        )}
                                                        <button
                                                            type="button"
                                                            onClick={(e) => {
                                                                e.stopPropagation();
                                                                void handleDelete(comp.id);
                                                            }}
                                                            disabled={busyAction === `del-${comp.id}`}
                                                            className="rounded border p-1 text-red-600 hover:bg-red-50 disabled:opacity-50"
                                                            title="Delete competitor"
                                                        >
                                                            <Trash2 className="h-3.5 w-3.5" />
                                                        </button>
                                                    </div>
                                                </div>
                                                <div className="mt-1.5 flex flex-wrap gap-3 text-[11px] text-slate-600">
                                                    <span>Pricing: {comp.analysis?.pricingStatus || 'Not Publicly Available'}</span>
                                                    <span>Signals: {comp.signals.length}</span>
                                                    <span>History: {comp.history.length}</span>
                                                </div>
                                            </div>
                                        ))}
                                    </div>
                                )}
                            </div>
                        </div>
                    )}

                    {activeTab === 'compare' && selectedCompetitor && (
                        <div className="space-y-4">
                            <div className="flex items-center justify-between">
                                <div className="text-xs text-slate-600">
                                    Compare your Business DNA against <strong>{selectedCompetitor.competitorName}</strong> using only verified website & profile data.
                                </div>
                                <button
                                    onClick={handleCompare}
                                    disabled={busyAction === 'compare'}
                                    className="rounded-md bg-slate-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-50"
                                >
                                    {busyAction === 'compare' ? 'Comparing...' : 'Run DNA Comparison'}
                                </button>
                            </div>

                            {selectedCompetitor.analysis && (
                                <div className="grid grid-cols-1 gap-3 rounded-lg border p-3 text-xs md:grid-cols-2">
                                    <div>
                                        <div className="font-semibold text-slate-800">Extracted Pricing Plans</div>
                                        {selectedCompetitor.analysis.pricingPlans.length === 0 ? (
                                            <div className="mt-1 text-slate-500">Not Publicly Available</div>
                                        ) : (
                                            <ul className="mt-1 space-y-1">
                                                {selectedCompetitor.analysis.pricingPlans.map((p, idx) => (
                                                    <li key={idx} className="rounded bg-slate-50 px-2 py-1">
                                                        <strong>{p.planName}:</strong> {p.price}{' '}
                                                        <span className="text-[10px] text-slate-500">({p.status})</span>
                                                    </li>
                                                ))}
                                            </ul>
                                        )}
                                    </div>
                                    <div>
                                        <div className="font-semibold text-slate-800">Historical Website Changes</div>
                                        {selectedCompetitor.history.length === 0 ? (
                                            <div className="mt-1 text-slate-500">No historical changes recorded yet.</div>
                                        ) : (
                                            <ul className="mt-1 max-h-36 space-y-1 overflow-y-auto">
                                                {selectedCompetitor.history.map((h, idx) => (
                                                    <li key={idx} className="rounded bg-slate-50 px-2 py-1">
                                                        <span className="text-[10px] text-slate-500">
                                                            {new Date(h.recordedAt).toLocaleString()} —{' '}
                                                        </span>
                                                        {h.changes.join('; ') || h.summary}
                                                    </li>
                                                ))}
                                            </ul>
                                        )}
                                    </div>
                                </div>
                            )}

                            {comparison && (
                                <div className="overflow-x-auto rounded-lg border">
                                    <table className="w-full text-left text-xs">
                                        <thead className="bg-slate-50 text-slate-700">
                                            <tr>
                                                <th className="p-2">Dimension</th>
                                                <th className="p-2">Our Business DNA</th>
                                                <th className="p-2">{comparison.competitorName}</th>
                                                <th className="p-2">Status</th>
                                            </tr>
                                        </thead>
                                        <tbody>
                                            {comparison.sections.map((row) => (
                                                <tr key={row.dimension} className="border-t">
                                                    <td className="p-2 font-medium">{row.dimension}</td>
                                                    <td className="p-2 text-slate-600">{row.ourBusiness}</td>
                                                    <td className="p-2 text-slate-600">{row.competitor}</td>
                                                    <td className="p-2">
                                                        <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px]">
                                                            {row.status}
                                                        </span>
                                                    </td>
                                                </tr>
                                            ))}
                                        </tbody>
                                    </table>
                                </div>
                            )}
                        </div>
                    )}

                    {activeTab === 'radar' && selectedCompetitor && (
                        <div className="space-y-4">
                            <div className="flex flex-wrap items-center justify-between gap-2">
                                <div className="text-xs text-slate-600">
                                    Collect verifiable weak signals (arXiv, public web search, website announcements) for{' '}
                                    <strong>{selectedCompetitor.competitorName}</strong>.
                                </div>
                                <button
                                    onClick={handleCollectSignals}
                                    disabled={busyAction === 'signals'}
                                    className="inline-flex items-center gap-1 rounded-md bg-orange-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-orange-700 disabled:opacity-50"
                                >
                                    <Activity className="h-3.5 w-3.5" />
                                    {busyAction === 'signals' ? 'Scanning Sources...' : 'Scan Weak Signals'}
                                </button>
                            </div>

                            {Object.keys(sourcesChecked).length > 0 && (
                                <div className="flex flex-wrap gap-2 text-[11px]">
                                    {Object.entries(sourcesChecked).map(([src, st]) => (
                                        <span key={src} className="rounded border bg-slate-50 px-2 py-0.5">
                                            <strong>{src}:</strong> {st}
                                        </span>
                                    ))}
                                </div>
                            )}

                            <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
                                <div className="space-y-2 rounded-lg border p-3">
                                    <div className="text-xs font-semibold">
                                        Verified Weak Signals ({selectedCompetitor.signals.length})
                                    </div>
                                    {selectedCompetitor.signals.length === 0 ? (
                                        <div className="py-4 text-xs text-slate-500">
                                            No weak signals collected yet. Click &quot;Scan Weak Signals&quot; to query public sources.
                                        </div>
                                    ) : (
                                        <div className="max-h-72 space-y-2 overflow-y-auto">
                                            {selectedCompetitor.signals.map((sig) => (
                                                <div key={sig.id} className="rounded border bg-slate-50 p-2 text-xs">
                                                    <div className="flex items-center justify-between gap-2">
                                                        <span className="font-medium">{sig.title}</span>
                                                        <span className="rounded bg-slate-200 px-1.5 py-0.5 text-[10px]">
                                                            {sig.source}
                                                        </span>
                                                    </div>
                                                    <div className="mt-1 text-[11px] text-slate-600">{sig.summary}</div>
                                                    <a
                                                        href={sig.url}
                                                        target="_blank"
                                                        rel="noreferrer"
                                                        className="mt-1 inline-flex items-center gap-1 text-[11px] text-blue-600 hover:underline"
                                                    >
                                                        Source <ExternalLink className="h-3 w-3" />
                                                    </a>
                                                </div>
                                            ))}
                                        </div>
                                    )}
                                </div>

                                <div className="space-y-2 rounded-lg border p-3">
                                    <div className="text-xs font-semibold">Probabilistic Forecasts</div>
                                    {forecasts.length === 0 ? (
                                        <div className="py-4 text-xs text-slate-500">
                                            No forecasts generated. Forecasts require verified supporting signals.
                                        </div>
                                    ) : (
                                        <div className="max-h-72 space-y-2 overflow-y-auto">
                                            {forecasts.map((fc) => (
                                                <div key={fc.id} className="rounded border bg-amber-50/40 p-2.5 text-xs">
                                                    <div className="flex items-center justify-between">
                                                        <span className="font-semibold">{fc.predictedEvent}</span>
                                                        <span className="rounded bg-amber-100 px-1.5 py-0.5 text-[11px] font-semibold text-amber-800">
                                                            {Math.round(fc.probability)}% ({fc.timeHorizon})
                                                        </span>
                                                    </div>
                                                    <p className="mt-1 text-[11px] text-slate-700">{fc.reasoning}</p>
                                                    <div className="mt-1 text-[10px] text-slate-500">
                                                        <strong>Limitations:</strong> {fc.limitations}
                                                    </div>
                                                    <div className="mt-1 text-[10px] italic text-slate-500">{fc.disclaimer}</div>
                                                </div>
                                            ))}
                                        </div>
                                    )}
                                </div>
                            </div>
                        </div>
                    )}

                    {activeTab === 'simulator' && selectedCompetitor && (
                        <div className="space-y-4">
                            <div className="grid grid-cols-1 gap-2 rounded-lg border p-3 sm:grid-cols-3">
                                <select
                                    value={scenarioType}
                                    onChange={(e) => setScenarioType(e.target.value as CompetitiveScenarioType)}
                                    className="rounded-md border px-2.5 py-1.5 text-xs"
                                >
                                    {SCENARIO_OPTIONS.map((opt) => (
                                        <option key={opt.value} value={opt.value}>
                                            {opt.label}
                                        </option>
                                    ))}
                                </select>
                                <input
                                    type="text"
                                    placeholder="Optional scenario details (e.g. Q3 enterprise bundle)"
                                    value={customDetails}
                                    onChange={(e) => setCustomDetails(e.target.value)}
                                    className="rounded-md border px-2.5 py-1.5 text-xs"
                                />
                                <button
                                    onClick={handleRunSimulation}
                                    disabled={busyAction === 'simulate'}
                                    className="inline-flex items-center justify-center gap-1 rounded-md bg-slate-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-50"
                                >
                                    <Sparkles className="h-3.5 w-3.5" />
                                    {busyAction === 'simulate' ? 'Simulating...' : 'Run Competitive Simulation'}
                                </button>
                            </div>

                            {simResult && (
                                <div className="rounded-lg border bg-slate-50 p-3 text-xs">
                                    <div className="flex flex-wrap items-center justify-between gap-2">
                                        <span className="font-semibold">{simResult.scenarioTitle}</span>
                                        <span className="rounded bg-purple-100 px-2 py-0.5 text-[10px] font-semibold text-purple-800">
                                            {String(simResult.simulation?.data_classification || 'AI_SIMULATION')}
                                        </span>
                                    </div>
                                    {simResult.simulation?.message && (
                                        <div className="mt-2 rounded border border-amber-200 bg-amber-50 p-2 text-amber-800">
                                            {String(simResult.simulation.message)}
                                        </div>
                                    )}
                                    {simResult.simulation?.executive_summary && (
                                        <p className="mt-2 text-slate-700">{String(simResult.simulation.executive_summary)}</p>
                                    )}
                                    {typeof simResult.simulation?.market_score === 'number' && (
                                        <div className="mt-2 flex gap-4 text-[11px] text-slate-600">
                                            <span>Market Score: <strong>{simResult.simulation.market_score}</strong></span>
                                            {simResult.simulation.risk_level && (
                                                <span>Risk Level: <strong>{String(simResult.simulation.risk_level)}</strong></span>
                                            )}
                                        </div>
                                    )}
                                    {simResult.assumptions?.length > 0 && (
                                        <ul className="mt-2 list-disc pl-4 text-[11px] text-slate-600">
                                            {simResult.assumptions.map((a, i) => (
                                                <li key={i}>{a}</li>
                                            ))}
                                        </ul>
                                    )}
                                </div>
                            )}

                            {savedSimulations.length > 0 && (
                                <div className="rounded-lg border p-3 text-xs">
                                    <div className="mb-2 font-semibold">Saved Competitive Simulations ({savedSimulations.length})</div>
                                    <div className="max-h-40 space-y-1.5 overflow-y-auto">
                                        {savedSimulations.map((sim, idx) => (
                                            <div key={String(sim.id || idx)} className="flex items-center justify-between rounded bg-slate-50 px-2.5 py-1.5">
                                                <span>{String(sim.query || 'Competitive Scenario')}</span>
                                                <span className="text-[11px] text-slate-500">
                                                    Score: {String(sim.market_score ?? 'N/A')} · {String(sim.data_classification || 'AI_SIMULATION')}
                                                </span>
                                            </div>
                                        ))}
                                    </div>
                                </div>
                            )}
                        </div>
                    )}
                </CardContent>
            </Card>

            <ModuleDashboard
                moduleKey="competitor"
                title="Competitor War Room"
                subtitle="Strategic threat intelligence & positioning"
                icon={Crosshair}
                accent="bg-orange-100 text-orange-600"
                extraCharts={CompetitorAnalysisCharts}
            />
        </div>
    );
}
