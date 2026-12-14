import { useCallback, useEffect, useState } from 'react';
import { BarChart, Bar, RadarChart, PolarGrid, PolarAngleAxis, PolarRadiusAxis, Radar, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer, Cell } from 'recharts';
import { ModuleDashboard } from '../../components/module/ModuleDashboard';
import { QSimutronBrain3D, type BrainActivityState, type BrainIntelligenceNode } from '../../components/market/QSimutronBrain3D';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Activity, AlertTriangle, Compass, ExternalLink, Play, Radar as RadarIcon, RefreshCw, ShieldAlert } from 'lucide-react';
import {
    collectMarketWeakSignalsApi,
    getMarketIntelStatusApi,
    listCompetitorForecastsApi,
    listMarketEventsApi,
    listMarketNewsApi,
    listMarketWeakSignalsApi,
    simulateMarketEventApi,
    triggerMarketIntelIngestApi,
    type CompetitorForecastItem,
    type MarketEventItem,
    type MarketIntelStatusResponse,
    type MarketNewsArticleItem,
    type MarketWeakSignalItem,
} from '../../api/client';

function MarketIntelCharts(charts: Record<string, any>) {
    const marketShare = charts.market_share || [];
    const trendRadar = charts.trend_radar || [];

    return (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
            <Card>
                <CardHeader className="pb-2">
                    <CardTitle className="text-base">Market Share</CardTitle>
                    <CardDescription className="text-xs">Competitive landscape distribution</CardDescription>
                </CardHeader>
                <CardContent>
                    <div className="h-[250px] w-full">
                        <ResponsiveContainer width="100%" height="100%">
                            <BarChart data={marketShare} margin={{ top: 10, right: 10, left: -20, bottom: 0 }} layout="vertical">
                                <CartesianGrid strokeDasharray="3 3" horizontal={true} vertical={false} opacity={0.3} />
                                <XAxis type="number" domain={[0, 100]} tick={{ fontSize: 11 }} axisLine={false} tickLine={false} />
                                <YAxis dataKey="competitor" type="category" tick={{ fontSize: 11 }} axisLine={false} tickLine={false} width={80} />
                                <Tooltip
                                    cursor={{ fill: 'transparent' }}
                                    contentStyle={{ borderRadius: '8px', border: 'none', boxShadow: '0 4px 6px -1px rgb(0 0 0 / 0.1)' }}
                                    labelStyle={{ fontSize: '12px', fontWeight: 'bold', color: '#64748b' }}
                                />
                                <Bar dataKey="share" radius={[0, 4, 4, 0]} barSize={20}>
                                    {marketShare.map((_: any, index: number) => (
                                        <Cell key={`cell-${index}`} fill={index === 0 ? 'hsl(var(--primary))' : '#94a3b8'} />
                                    ))}
                                </Bar>
                            </BarChart>
                        </ResponsiveContainer>
                    </div>
                </CardContent>
            </Card>

            <Card>
                <CardHeader className="pb-2">
                    <CardTitle className="text-base">Trend Radar</CardTitle>
                    <CardDescription className="text-xs">Alignment with macro forces</CardDescription>
                </CardHeader>
                <CardContent>
                    <div className="h-[250px] w-full">
                        <ResponsiveContainer width="100%" height="100%">
                            <RadarChart cx="50%" cy="50%" outerRadius="70%" data={trendRadar}>
                                <PolarGrid strokeDasharray="3 3" opacity={0.3} />
                                <PolarAngleAxis dataKey="category" tick={{ fontSize: 10, fill: '#64748b' }} />
                                <PolarRadiusAxis angle={30} domain={[0, 100]} tick={false} axisLine={false} />
                                <Radar name="Score" dataKey="score" stroke="hsl(var(--primary))" fill="hsl(var(--primary))" fillOpacity={0.3} />
                                <Tooltip
                                    contentStyle={{ borderRadius: '8px', border: 'none', boxShadow: '0 4px 6px -1px rgb(0 0 0 / 0.1)' }}
                                />
                            </RadarChart>
                        </ResponsiveContainer>
                    </div>
                </CardContent>
            </Card>
        </div>
    );
}

function MarketBrainLivePanel() {
    const [status, setStatus] = useState<MarketIntelStatusResponse | null>(null);
    const [news, setNews] = useState<MarketNewsArticleItem[]>([]);
    const [events, setEvents] = useState<MarketEventItem[]>([]);
    const [weakSignals, setWeakSignals] = useState<MarketWeakSignalItem[]>([]);
    const [forecasts, setForecasts] = useState<CompetitorForecastItem[]>([]);
    const [calibration, setCalibration] = useState<{ totalForecasts: number; resolvedCount: number; meanBrierScore: number | null } | null>(null);
    const [ingestQuery, setIngestQuery] = useState('enterprise AI cloud');
    const [signalEntity, setSignalEntity] = useState('');
    const [boardToken, setBoardToken] = useState('');
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [simResult, setSimResult] = useState<Record<string, any> | null>(null);
    const [simulatingId, setSimulatingId] = useState<string | null>(null);

    const refreshAll = useCallback(async () => {
        setLoading(true);
        setError(null);
        try {
            const [st, nw, ev, ws, fc] = await Promise.all([
                getMarketIntelStatusApi(),
                listMarketNewsApi(15),
                listMarketEventsApi(true, 15),
                listMarketWeakSignalsApi(),
                listCompetitorForecastsApi(),
            ]);
            setStatus(st);
            setNews(nw.articles);
            setEvents(ev.events);
            setWeakSignals(ws.signals);
            setForecasts(fc.forecasts);
            setCalibration(fc.calibration);
        } catch (err: any) {
            setError(err?.message || 'Failed to load Market Intelligence data.');
        } finally {
            setLoading(false);
        }
    }, []);

    useEffect(() => {
        void refreshAll();
    }, [refreshAll]);

    const handleIngest = async () => {
        if (!ingestQuery.trim()) return;
        setLoading(true);
        setError(null);
        try {
            await triggerMarketIntelIngestApi(ingestQuery.trim());
            await refreshAll();
        } catch (err: any) {
            setError(err?.message || 'Ingestion failed.');
            setLoading(false);
        }
    };

    const handleCollectSignals = async () => {
        if (!signalEntity.trim()) return;
        setLoading(true);
        setError(null);
        try {
            await collectMarketWeakSignalsApi(signalEntity.trim(), boardToken.trim() || undefined);
            await refreshAll();
        } catch (err: any) {
            setError(err?.message || 'Weak-signal collection failed.');
            setLoading(false);
        }
    };

    const handleSimulateEvent = async (eventId: string) => {
        setSimulatingId(eventId);
        setError(null);
        try {
            const res = await simulateMarketEventApi(eventId);
            setSimResult(res.simulation);
        } catch (err: any) {
            setError(err?.message || 'Event simulation failed.');
        } finally {
            setSimulatingId(null);
        }
    };

    const brainState: BrainActivityState = loading || Boolean(simulatingId)
        ? 'processing'
        : events.some((e) => (e.dnaRelevance?.relevanceScore ?? e.evidenceConfidence ?? 0) >= 0.75)
            ? 'high_priority'
            : events.length > 0 || news.length > 0
                ? 'new_intelligence'
                : 'idle';

    const brainNodes: BrainIntelligenceNode[] = [
        ...events.map((ev) => {
            const score = ev.dnaRelevance?.relevanceScore ?? ev.evidenceConfidence ?? 0.5;
            const sev: BrainIntelligenceNode['severity'] =
                score >= 0.85 ? 'critical' : score >= 0.65 ? 'high' : score >= 0.4 ? 'medium' : 'low';
            return {
                id: ev.id,
                title: ev.canonicalTitle,
                category: ev.category || 'market',
                severity: sev,
                sourceName: ev.sourceCitations?.[0]?.providerName || ev.sourceCitations?.[0]?.sourceDomain || undefined,
                sourceUrl: ev.sourceCitations?.[0]?.url,
                timestamp: ev.eventDate,
                summary: ev.summary,
            };
        }),
        ...news.slice(0, 10).map((a) => ({
            id: `news-${a.id}`,
            title: a.title,
            category: a.providerName || 'news',
            severity: 'low' as const,
            sourceName: a.sourceDomain || a.providerName,
            sourceUrl: a.url,
            timestamp: a.publishedAt || a.ingestedAt,
            summary: a.summary,
        })),
    ];

    return (
        <div className="space-y-4">
            <QSimutronBrain3D
                state={brainState}
                nodes={brainNodes}
                onSimulateNode={(node) => {
                    if (!node.id.startsWith('news-')) {
                        void handleSimulateEvent(node.id);
                    }
                }}
            />
            <Card>
                <CardHeader className="flex flex-row items-center justify-between pb-2">
                    <div>
                        <CardTitle className="flex items-center gap-2 text-base">
                            <Activity size={16} /> Market Intelligence & Brain — Source Health
                        </CardTitle>
                        <CardDescription className="text-xs">
                            Durable news ingestion, clustered events, Business DNA relevance, weak signals, and calibrated forecasts
                        </CardDescription>
                    </div>
                    <button
                        onClick={() => void refreshAll()}
                        disabled={loading}
                        className="inline-flex items-center gap-1 rounded-md border px-2.5 py-1 text-xs font-medium hover:bg-muted disabled:opacity-50"
                    >
                        <RefreshCw size={12} className={loading ? 'animate-spin' : ''} /> Refresh
                    </button>
                </CardHeader>
                <CardContent className="space-y-3 text-xs">
                    {error && (
                        <div className="flex items-center gap-2 rounded-md border border-destructive/40 bg-destructive/10 p-2 text-destructive">
                            <AlertTriangle size={14} /> {error}
                        </div>
                    )}
                    <div className="flex flex-wrap items-center gap-2">
                        <input
                            value={ingestQuery}
                            onChange={(e) => setIngestQuery(e.target.value)}
                            placeholder="Topic or competitor query"
                            className="rounded-md border bg-background px-2.5 py-1.5 text-xs"
                        />
                        <button
                            onClick={() => void handleIngest()}
                            disabled={loading}
                            className="rounded-md bg-primary px-3 py-1.5 text-xs font-medium text-primary-foreground disabled:opacity-50"
                        >
                            Run Ingestion
                        </button>
                        {status && (
                            <span className="text-muted-foreground">
                                Scheduler: {status.schedulerEnabled ? 'Enabled' : 'Disabled'} | Interval: {status.intervalMinutes}m | Retention: {status.retentionDays}d
                            </span>
                        )}
                    </div>
                    {status && status.sources.length > 0 && (
                        <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                            {status.sources.map((s) => (
                                <div key={s.sourceName} className="rounded-md border p-2">
                                    <div className="font-semibold uppercase">
                                        {s.sourceName === 'rss' ? 'RSS / Atom Fallback' : s.sourceName} — {s.status}
                                    </div>
                                    <div className="text-muted-foreground">
                                        Last success: {s.lastSuccessAt ? new Date(s.lastSuccessAt).toLocaleString() : 'Never'}
                                    </div>
                                    {s.lastError && <div className="text-destructive">{s.lastError}</div>}
                                </div>
                            ))}
                        </div>
                    )}
                </CardContent>
            </Card>

            <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
                <Card>
                    <CardHeader className="pb-2">
                        <CardTitle className="text-base">Canonical Event Clusters ({events.length})</CardTitle>
                        <CardDescription className="text-xs">Scored against active Business DNA</CardDescription>
                    </CardHeader>
                    <CardContent className="space-y-2 text-xs">
                        {events.length === 0 ? (
                            <p className="text-muted-foreground">No clustered market events ingested yet.</p>
                        ) : (
                            events.map((ev) => (
                                <div key={ev.id} className="space-y-1 rounded-md border p-2.5">
                                    <div className="flex items-start justify-between gap-2">
                                        <span className="font-semibold">{ev.canonicalTitle}</span>
                                        {ev.dnaRelevance && (
                                            <span className="shrink-0 rounded bg-primary/10 px-1.5 py-0.5 font-semibold text-primary">
                                                DNA {ev.dnaRelevance.relevanceScore}/100
                                            </span>
                                        )}
                                    </div>
                                    <p className="text-muted-foreground">{ev.summary}</p>
                                    <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                                        <span className="text-muted-foreground">
                                            Sources: {ev.sourceCount} | Confidence: {(ev.evidenceConfidence * 100).toFixed(0)}%
                                        </span>
                                        <button
                                            onClick={() => void handleSimulateEvent(ev.id)}
                                            disabled={simulatingId === ev.id}
                                            className="inline-flex items-center gap-1 rounded border px-2 py-1 text-xs font-medium hover:bg-muted disabled:opacity-50"
                                        >
                                            <Play size={11} /> {simulatingId === ev.id ? 'Simulating...' : 'Simulate This Event'}
                                        </button>
                                    </div>
                                </div>
                            ))
                        )}
                        {simResult && (
                            <div className="rounded-md border border-primary/40 bg-primary/5 p-2.5">
                                <div className="font-semibold">Event Simulation Result</div>
                                <div>Market Score: {simResult.composites?.marketScore}/100 | Threat: {simResult.composites?.competitorThreat}/100 | Volatility: {simResult.composites?.volatilityIndex}/100</div>
                                <div className="text-muted-foreground">{simResult.uncertaintyNotes}</div>
                            </div>
                        )}
                    </CardContent>
                </Card>

                <Card>
                    <CardHeader className="pb-2">
                        <CardTitle className="text-base">Verified News Feed ({news.length})</CardTitle>
                        <CardDescription className="text-xs">Normalized & deduplicated articles</CardDescription>
                    </CardHeader>
                    <CardContent className="space-y-2 text-xs">
                        {news.length === 0 ? (
                            <p className="text-muted-foreground">No ingested articles yet. Run ingestion above.</p>
                        ) : (
                            news.map((a) => (
                                <div key={a.id} className="rounded-md border p-2">
                                    <a
                                        href={a.url}
                                        target="_blank"
                                        rel="noreferrer"
                                        className="inline-flex items-center gap-1 font-medium hover:underline"
                                    >
                                        {a.title} <ExternalLink size={11} />
                                    </a>
                                    <div className="text-muted-foreground">
                                        {a.providerName.toUpperCase()} • {a.sourceDomain || 'unknown'} • Corroborating sources: {a.corroboratingSources.length}
                                    </div>
                                </div>
                            ))
                        )}
                    </CardContent>
                </Card>
            </div>

            <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
                <Card>
                    <CardHeader className="pb-2">
                        <CardTitle className="flex items-center gap-2 text-base">
                            <RadarIcon size={16} /> Weak-Signal Monitoring ({weakSignals.length})
                        </CardTitle>
                        <CardDescription className="text-xs">Patents, OpenAlex research, and public hiring boards</CardDescription>
                    </CardHeader>
                    <CardContent className="space-y-2 text-xs">
                        <div className="flex flex-wrap gap-2">
                            <input
                                value={signalEntity}
                                onChange={(e) => setSignalEntity(e.target.value)}
                                placeholder="Competitor / entity"
                                className="rounded-md border bg-background px-2 py-1 text-xs"
                            />
                            <input
                                value={boardToken}
                                onChange={(e) => setBoardToken(e.target.value)}
                                placeholder="Greenhouse board (optional)"
                                className="rounded-md border bg-background px-2 py-1 text-xs"
                            />
                            <button
                                onClick={() => void handleCollectSignals()}
                                disabled={loading}
                                className="rounded-md border px-2.5 py-1 text-xs font-medium hover:bg-muted disabled:opacity-50"
                            >
                                Collect Signals
                            </button>
                        </div>
                        {weakSignals.length === 0 ? (
                            <p className="text-muted-foreground">No weak signals collected yet.</p>
                        ) : (
                            weakSignals.slice(0, 8).map((s) => (
                                <div key={s.id} className="rounded-md border p-2">
                                    <div className="font-semibold uppercase">[{s.signalType}] {s.title}</div>
                                    <div className="text-muted-foreground">{s.evidence}</div>
                                    <div className="text-[11px] text-amber-600">{s.disclaimer}</div>
                                </div>
                            ))
                        )}
                    </CardContent>
                </Card>

                <Card>
                    <CardHeader className="pb-2">
                        <CardTitle className="flex items-center gap-2 text-base">
                            <ShieldAlert size={16} /> Competitor Forecasts ({forecasts.length})
                        </CardTitle>
                        <CardDescription className="text-xs">
                            Base-rate calibrated forecasts{calibration?.meanBrierScore !== null && calibration ? ` | Mean Brier: ${calibration.meanBrierScore}` : ''}
                        </CardDescription>
                    </CardHeader>
                    <CardContent className="space-y-2 text-xs">
                        {forecasts.length === 0 ? (
                            <p className="text-muted-foreground">No competitor forecasts recorded yet.</p>
                        ) : (
                            forecasts.slice(0, 8).map((f) => (
                                <div key={f.id} className="rounded-md border p-2">
                                    <div className="flex items-center justify-between font-semibold">
                                        <span>{f.competitorEntity}: {f.predictedAction} (v{f.version})</span>
                                        <span>
                                            {f.insufficientEvidence || f.probabilityEstimate === null
                                                ? 'Insufficient Evidence'
                                                : `${(f.probabilityEstimate * 100).toFixed(1)}%`}
                                        </span>
                                    </div>
                                    <div className="text-muted-foreground">{f.uncertaintyNotes}</div>
                                </div>
                            ))
                        )}
                    </CardContent>
                </Card>
            </div>
        </div>
    );
}

export default function MarketIntel() {
    return (
        <div className="space-y-6">
            <ModuleDashboard
                moduleKey="market"
                title="Market Intelligence"
                subtitle="Competitor heatmap & whitespace opportunities"
                icon={Compass}
                accent="bg-indigo-100 text-indigo-600"
                extraCharts={MarketIntelCharts}
            />
            <div className="px-6 pb-8">
                <MarketBrainLivePanel />
            </div>
        </div>
    );
}
