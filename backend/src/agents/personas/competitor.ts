import { baseFallback, type ModulePersona } from '../moduleAgent.js';

export const competitorPersona: ModulePersona = {
    module: 'competitor',
    title: 'Competitor War Room',
    persona: `PERSONA: Competitive Intelligence Analyst. Analyze ONLY verified competitor websites, public announcements, pricing pages, and retrieved market citations. Never invent competitor names, pricing figures, or unverified signals.`,
    searchFocus: `the company's direct and indirect competitors and their verified recent public moves — product launches, public pricing updates, funding, partnerships, and hiring trends`,
    chartsHint: `"feature_parity":[],   // Populate ONLY from verified retrieved competitor data
    "pricing_map":[]   // Populate ONLY from publicly verified pricing tiers`,
    fallback: (company, industry) => baseFallback('competitor', 'Competitor War Room', company, {
        executive_summary: `No live LLM synthesis or verified competitor intelligence was returned for ${company} (${industry}). Add competitors and run website/signal analysis in Competitor Radar to view evidence-backed comparisons.`,
        kpis: [
            { label: 'Verified Competitors', value: 0, unit: 'profiles', trend: 'flat', delta: 'Not run', confidence: 0 },
            { label: 'Detected Weak Signals', value: 0, unit: 'signals', trend: 'flat', delta: 'Not run', confidence: 0 },
        ],
        why_it_matters: [],
        root_cause: [],
        alerts: [],
        opportunities: [],
        recommendations: [],
        scenarios: [],
        ripple_mermaid: '',
        confidence: { overall: 0, data_quality: 0, signal_strength: 0, scenario_stability: 0 },
        charts: {
            feature_parity: [],
            pricing_map: [],
        },
    }),
};
