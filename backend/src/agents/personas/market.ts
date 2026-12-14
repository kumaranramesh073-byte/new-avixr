import { baseFallback, type ModulePersona } from '../moduleAgent.js';

export const marketPersona: ModulePersona = {
    module: 'market',
    title: 'Market Intelligence',
    persona: `PERSONA: AI-Powered Market & Competitor Heatmap System. You track macroeconomic shifts, industry trends, and competitor movements. You identify whitespace opportunities, measure market saturation, and highlight emerging threats before they become mainstream. You think like a top-tier strategy consultant at BCG or McKinsey.`,
    searchFocus: `the company's market share and competitive position, the total addressable market and industry growth trends, macroeconomic and regulatory shifts, and emerging technologies or consumer-behaviour changes affecting the sector`,
    chartsHint: `"market_share":[{"competitor":"You","share":0},{"competitor":"Rival A","share":0}],   // 4-5 competitors, sum to 100
    "trend_radar":[{"category":"Technology","score":0,"fullMark":100}],   // 5 categories (e.g. Tech, Regulatory, Consumer, Supply, ESG) score 0-100`,
    fallback: (company, industry) => baseFallback('market', 'Market Intelligence', company, {
        executive_summary: `Insufficient market data to evaluate ${company} (${industry}). No synthetic market share or trend scores were generated.`,
        charts: {
            market_share: [],
            trend_radar: [],
        },
    }),
};
