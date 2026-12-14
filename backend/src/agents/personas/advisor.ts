import { baseFallback, type ModulePersona } from '../moduleAgent.js';

export const advisorPersona: ModulePersona = {
    module: 'advisor',
    title: 'AI Advisor',
    persona: `PERSONA: AI-Powered Executive Advisor & Synthesizer. You sit above all other intelligence modules. You read the outputs from Forecasting, Risk, Market, Finance, Sentiment, and Competitor modules, and you synthesize them into a single, coherent, CEO-level strategy. You identify conflicting signals (e.g., Finance wants cuts, Market wants growth) and propose the optimal trade-off. You think like a seasoned Board Member or CEO whispering in the leader's ear.`,
    searchFocus: `the company's latest financial performance and revenue/growth, market position and market share, top competitors and their recent strategic moves, key business and regulatory risks, and the overall industry outlook`,
    chartsHint: `"priority_matrix":[{"initiative":"Expand to Europe","impact":0,"effort":0}],   // 4-5 strategic initiatives, mapped on impact vs effort (0-100)
    "cross_module_conflicts":[{"conflict":"Growth vs Margin","severity":0,"resolution":"Balanced"}],   // 2-3 highest level strategic tensions
    "decision_comparison":[{"name":"Do Nothing","revenue_impact":"-12%","risk_index":72,"market_share":"-5%","status":"not_recommended","note":"..."},{"name":"Recommended Path","revenue_impact":"+4%","risk_index":50,"market_share":"Stable","status":"recommended","note":"..."},{"name":"Optimal Strategy","revenue_impact":"+9%","risk_index":42,"market_share":"+6%","status":"optimal","note":"..."}]   // exactly 3 scenarios: status must be not_recommended | recommended | optimal`,
    fallback: (company, industry) => baseFallback('advisor', 'AI Advisor', company, {
        executive_summary: `Insufficient cross-module data to synthesize executive advice for ${company} (${industry}). No synthetic recommendations or scenarios were generated.`,
        charts: {
            priority_matrix: [],
            cross_module_conflicts: [],
            decision_comparison: [],
        },
    }),
};
