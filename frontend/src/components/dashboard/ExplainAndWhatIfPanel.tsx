import { useMemo, useState } from 'react';
import { Info, Play, RotateCcw, Sliders } from 'lucide-react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import type { SimulationResponse } from './types';

export interface WhatIfScenarioModifiers {
    demandShockPct: number;
    pricingChangePct: number;
    supplyCostPct: number;
    mitigationEffortPct: number;
}

const DEFAULT_MODIFIERS: WhatIfScenarioModifiers = {
    demandShockPct: 0,
    pricingChangePct: 0,
    supplyCostPct: 0,
    mitigationEffortPct: 0,
};

function clampScore(value: number, min = 0, max = 100): number {
    return Math.round(Math.max(min, Math.min(max, value)) * 10) / 10;
}

export function ExplainAndWhatIfPanel({
    data,
    onRunBackendScenario,
    isRunning = false,
}: {
    data: SimulationResponse;
    onRunBackendScenario?: (scenarioNote: string, modifiers: WhatIfScenarioModifiers) => void;
    isRunning?: boolean;
}) {
    const [explainTopic, setExplainTopic] = useState<'market' | 'risk' | 'strategy' | 'financial'>('market');
    const [modifiers, setModifiers] = useState<WhatIfScenarioModifiers>(DEFAULT_MODIFIERS);

    const isModified =
        modifiers.demandShockPct !== 0 ||
        modifiers.pricingChangePct !== 0 ||
        modifiers.supplyCostPct !== 0 ||
        modifiers.mitigationEffortPct !== 0;

    // Transparent deterministic sensitivity preview (explicitly separate from live LLM/MC re-run)
    const sensitivity = useMemo(() => {
        const { demandShockPct, pricingChangePct, supplyCostPct, mitigationEffortPct } = modifiers;

        const marketDelta = demandShockPct * 0.45 + pricingChangePct * 0.25 - supplyCostPct * 0.15;
        const rpnDelta = -demandShockPct * 0.2 + supplyCostPct * 0.55 - mitigationEffortPct * 0.45;
        const stabilityDelta = demandShockPct * 0.2 - supplyCostPct * 0.3 + mitigationEffortPct * 0.4;

        const projectedMarket = clampScore(data.market_score + marketDelta);
        const projectedRpn = clampScore(data.blackrock_output.rpn + rpnDelta, 1, 100);
        const projectedStability = clampScore(data.vanguard_output.stability_score + stabilityDelta);

        const baseRevenue = data.ecosystem_output.financial_projection.reduce((s, r) => s + (r.revenue || 0), 0);
        const baseCost = data.ecosystem_output.financial_projection.reduce((s, r) => s + (r.cost || 0), 0);

        const adjRevenue = Math.round(baseRevenue * (1 + demandShockPct / 100) * (1 + pricingChangePct / 100));
        const adjCost = Math.round(baseCost * (1 + supplyCostPct / 100 + mitigationEffortPct * 0.002));
        const adjProfit = adjRevenue - adjCost;
        const baseProfit = baseRevenue - baseCost;

        return {
            projectedMarket,
            projectedRpn,
            projectedStability,
            baseRevenue,
            adjRevenue,
            baseProfit,
            adjProfit,
        };
    }, [data, modifiers]);

    const explanationContent = useMemo(() => {
        if (explainTopic === 'market') {
            return {
                title: 'Market Score & Threat Velocity Breakdown',
                summary: `Composite Market Score (${data.market_score}/100) summarizes signal strength across ${data.bloomberg_output.threats.length} tracked threat signals with a Bloomberg velocity of ${data.bloomberg_output.market_velocity}/100.`,
                factors: [
                    `Active threats tracked: ${data.bloomberg_output.threats.length}`,
                    `Competitor Threat index: ${data.competitor_threat}/100`,
                    `Volatility index: ${data.volatility_index}/100`,
                ],
                caveat: 'Scores reflect agent synthesis conditioned on configured Business DNA and available intelligence sources; they are scenario indicators rather than guaranteed market outcomes.',
            };
        }
        if (explainTopic === 'risk') {
            return {
                title: 'BlackRock FMEA Risk Priority (RPN) Breakdown',
                summary: `Risk Priority Number (${data.blackrock_output.rpn}/100 · ${data.blackrock_output.risk_category}) weights Severity × Occurrence × Detection exposure across ${data.blackrock_output.ripple_effects.length} downstream ripple chains.`,
                factors: [
                    `Risk Classification: ${data.blackrock_output.risk_category}`,
                    `Capital Recommendation: ${data.blackrock_output.capital_recommendation}`,
                    ...data.blackrock_output.ripple_effects.slice(0, 2),
                ],
                caveat: 'RPN estimates depend on identified operational dependencies. Unconnected private systems are excluded unless consented and linked.',
            };
        }
        if (explainTopic === 'strategy') {
            return {
                title: 'Vanguard Strategic Stability Breakdown',
                summary: `Stability Score (${data.vanguard_output.stability_score}/100) reflects resilience across ${data.vanguard_output.actions.length} recommended execution milestones.`,
                factors: [
                    `Long-term outlook: ${data.vanguard_output.long_term_outlook}`,
                    ...data.vanguard_output.actions.slice(0, 2).map((a) => `${a.timeline}: ${a.step}`),
                ],
                caveat: 'Action timelines assume organizational execution capacity matching your Business DNA profile.',
            };
        }
        const totalRev = data.ecosystem_output.financial_projection.reduce((s, p) => s + (p.revenue || 0), 0);
        const totalProfit = data.ecosystem_output.financial_projection.reduce((s, p) => s + (p.profit || 0), 0);
        return {
            title: 'Financial Projection & Opportunity Breakdown',
            summary: `Horizon totals ${data.ecosystem_output.financial_projection.length} periods with cumulative projected revenue ${totalRev.toLocaleString()} and profit ${totalProfit.toLocaleString()}.`,
            factors: [
                `Revenue periods modeled: ${data.ecosystem_output.financial_projection.length}`,
                `Tracked growth opportunities: ${data.ecosystem_output.opportunities.length}`,
                `Top sector contribution: ${data.ecosystem_output.sector_breakdown[0]?.name || 'N/A'}`,
            ],
            caveat: 'Multi-period projections combine deterministic unit arithmetic and scenario parameters; verify against audited ERP ledger exports.',
        };
    }, [data, explainTopic]);

    const handleTriggerBackendRun = () => {
        if (!onRunBackendScenario) return;
        const summary = [
            `What-If Scenario:`,
            `Demand ${modifiers.demandShockPct >= 0 ? '+' : ''}${modifiers.demandShockPct}%`,
            `Pricing ${modifiers.pricingChangePct >= 0 ? '+' : ''}${modifiers.pricingChangePct}%`,
            `Supply Cost ${modifiers.supplyCostPct >= 0 ? '+' : ''}${modifiers.supplyCostPct}%`,
            `Mitigation ${modifiers.mitigationEffortPct}%`,
        ].join(', ');
        onRunBackendScenario(summary, modifiers);
    };

    return (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
            {/* Explain This Card */}
            <Card>
                <CardHeader className="pb-3">
                    <div className="flex items-center justify-between gap-2 flex-wrap">
                        <div className="flex items-center gap-2">
                            <div className="flex size-8 items-center justify-center rounded-lg bg-blue-100 text-blue-600">
                                <Info size={15} />
                            </div>
                            <div>
                                <CardTitle className="text-base">Explain This Simulation</CardTitle>
                                <CardDescription className="text-xs">
                                    Inspect formula drivers, inputs, and confidence boundaries
                                </CardDescription>
                            </div>
                        </div>
                        <Badge variant="outline" className="text-[10px]">Auditability</Badge>
                    </div>
                    <div className="mt-2 flex flex-wrap gap-1.5">
                        {(
                            [
                                ['market', 'Market Score'],
                                ['risk', 'Risk RPN'],
                                ['strategy', 'Strategy'],
                                ['financial', 'Financials'],
                            ] as const
                        ).map(([key, label]) => (
                            <button
                                key={key}
                                type="button"
                                onClick={() => setExplainTopic(key)}
                                className={`rounded-md px-2.5 py-1 text-xs font-medium transition-colors ${
                                    explainTopic === key
                                        ? 'bg-primary text-primary-foreground'
                                        : 'bg-muted text-muted-foreground hover:text-foreground'
                                }`}
                            >
                                {label}
                            </button>
                        ))}
                    </div>
                </CardHeader>
                <CardContent className="space-y-3 text-xs">
                    <div className="font-semibold text-foreground">{explanationContent.title}</div>
                    <p className="leading-relaxed text-muted-foreground">{explanationContent.summary}</p>
                    <ul className="space-y-1.5 rounded-lg border bg-muted/40 p-3">
                        {explanationContent.factors.map((f, idx) => (
                            <li key={idx} className="text-foreground/85">
                                • {f}
                            </li>
                        ))}
                    </ul>
                    <div className="rounded-lg border border-amber-200 bg-amber-50/70 p-2.5 text-[11px] text-amber-900">
                        <strong>Boundary:</strong> {explanationContent.caveat}
                    </div>
                </CardContent>
            </Card>

            {/* What-If Sandbox Card */}
            <Card>
                <CardHeader className="pb-3">
                    <div className="flex items-center justify-between gap-2 flex-wrap">
                        <div className="flex items-center gap-2">
                            <div className="flex size-8 items-center justify-center rounded-lg bg-violet-100 text-violet-600">
                                <Sliders size={15} />
                            </div>
                            <div>
                                <CardTitle className="text-base">What If? Scenario Sandbox</CardTitle>
                                <CardDescription className="text-xs">
                                    Stress-test assumptions with deterministic sensitivity &amp; backend re-run
                                </CardDescription>
                            </div>
                        </div>
                        <button
                            type="button"
                            onClick={() => setModifiers(DEFAULT_MODIFIERS)}
                            disabled={!isModified}
                            className="inline-flex items-center gap-1 rounded border px-2 py-1 text-[11px] font-medium text-muted-foreground hover:text-foreground disabled:opacity-40"
                        >
                            <RotateCcw size={11} /> Reset
                        </button>
                    </div>
                </CardHeader>
                <CardContent className="space-y-4 text-xs">
                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                        <label className="space-y-1">
                            <div className="flex justify-between font-medium">
                                <span>Demand Shock</span>
                                <span>{modifiers.demandShockPct > 0 ? `+${modifiers.demandShockPct}` : modifiers.demandShockPct}%</span>
                            </div>
                            <input
                                type="range"
                                min={-30}
                                max={30}
                                step={5}
                                value={modifiers.demandShockPct}
                                onChange={(e) => setModifiers((m) => ({ ...m, demandShockPct: Number(e.target.value) }))}
                                className="w-full"
                            />
                        </label>
                        <label className="space-y-1">
                            <div className="flex justify-between font-medium">
                                <span>Pricing Shift</span>
                                <span>{modifiers.pricingChangePct > 0 ? `+${modifiers.pricingChangePct}` : modifiers.pricingChangePct}%</span>
                            </div>
                            <input
                                type="range"
                                min={-20}
                                max={20}
                                step={2}
                                value={modifiers.pricingChangePct}
                                onChange={(e) => setModifiers((m) => ({ ...m, pricingChangePct: Number(e.target.value) }))}
                                className="w-full"
                            />
                        </label>
                        <label className="space-y-1">
                            <div className="flex justify-between font-medium">
                                <span>Supply Cost Pressure</span>
                                <span>{modifiers.supplyCostPct > 0 ? `+${modifiers.supplyCostPct}` : modifiers.supplyCostPct}%</span>
                            </div>
                            <input
                                type="range"
                                min={-20}
                                max={30}
                                step={5}
                                value={modifiers.supplyCostPct}
                                onChange={(e) => setModifiers((m) => ({ ...m, supplyCostPct: Number(e.target.value) }))}
                                className="w-full"
                            />
                        </label>
                        <label className="space-y-1">
                            <div className="flex justify-between font-medium">
                                <span>Risk Mitigation Effort</span>
                                <span>{modifiers.mitigationEffortPct}%</span>
                            </div>
                            <input
                                type="range"
                                min={0}
                                max={30}
                                step={5}
                                value={modifiers.mitigationEffortPct}
                                onChange={(e) => setModifiers((m) => ({ ...m, mitigationEffortPct: Number(e.target.value) }))}
                                className="w-full"
                            />
                        </label>
                    </div>

                    <div className="grid grid-cols-3 gap-2 rounded-lg border bg-muted/40 p-3 text-center">
                        <div>
                            <div className="text-[10px] text-muted-foreground">Proj. Market Score</div>
                            <div className="text-sm font-bold text-foreground">{sensitivity.projectedMarket}/100</div>
                            <div className="text-[10px] text-muted-foreground">Base {data.market_score}</div>
                        </div>
                        <div>
                            <div className="text-[10px] text-muted-foreground">Proj. Risk RPN</div>
                            <div className="text-sm font-bold text-foreground">{sensitivity.projectedRpn}/100</div>
                            <div className="text-[10px] text-muted-foreground">Base {data.blackrock_output.rpn}</div>
                        </div>
                        <div>
                            <div className="text-[10px] text-muted-foreground">Proj. Net Profit</div>
                            <div className="text-sm font-bold text-foreground">{sensitivity.adjProfit.toLocaleString()}</div>
                            <div className="text-[10px] text-muted-foreground">Base {sensitivity.baseProfit.toLocaleString()}</div>
                        </div>
                    </div>

                    {onRunBackendScenario && (
                        <button
                            type="button"
                            disabled={isRunning}
                            onClick={handleTriggerBackendRun}
                            className="inline-flex w-full items-center justify-center gap-2 rounded-lg bg-primary px-4 py-2 text-xs font-semibold text-primary-foreground transition-colors hover:bg-primary/90 disabled:opacity-60"
                        >
                            <Play size={13} />
                            {isRunning ? 'Re-running Backend OCT Simulation...' : 'Run Full Backend Re-Simulation with Scenario'}
                        </button>
                    )}
                </CardContent>
            </Card>
        </div>
    );
}
