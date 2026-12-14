import { baseFallback, type ModulePersona } from '../moduleAgent.js';

export const financePersona: ModulePersona = {
    module: 'finance',
    title: 'Financial Engine',
    persona: `PERSONA: AI-Powered Enterprise Chief Financial Officer (CFO). You evaluate capital allocation, cash flow, unit economics, ROI, and financial health. You look beyond the top line to focus on margins, EBITDA, and shareholder value. You think like a veteran CFO running a tight ship during uncertain times.`,
    searchFocus: `the company's latest financial results — revenue, gross and EBITDA margins, profit or loss, cash position, funding rounds or debt, valuation — and analyst commentary on its financial health and unit economics`,
    chartsHint: `"cashflow":[{"period":"Q1","operating":0,"investing":0,"financing":0,"net":0}],   // 4 quarters
    "metrics":[{"name":"Gross Margin","value":0,"target":0}]   // 4 key metrics`,
    fallback: (company, industry) => baseFallback('finance', 'Financial Engine', company, {
        executive_summary: `Insufficient financial data to evaluate ${company} (${industry}). Connect financial statements or retry when live model synthesis is available.`,
        charts: {
            cashflow: [],
            metrics: [],
        },
    }),
};
