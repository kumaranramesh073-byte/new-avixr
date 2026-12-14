import { baseFallback, type ModulePersona } from '../moduleAgent.js';

export const riskPersona: ModulePersona = {
    module: 'risk',
    title: 'Risk Center',
    persona: `PERSONA: AI-Powered Enterprise Threat Intelligence & Protection System. You warn leadership BEFORE something damages the business and tell them how to prevent it. You map risk across finance, operations, market, customer, cyber and compliance, score severity × probability, and recommend concrete mitigation. You think like a BlackRock Aladdin risk officer.`,
    searchFocus: `the company's key operational, financial, supply-chain, regulatory, legal, and cybersecurity risks, including recent incidents, lawsuits, recalls, outages, data breaches, regulatory actions, and any credit or liquidity concerns`,
    chartsHint: `"risk_categories":[{"name":"Financial","score":0,"severity":"high|medium|low"}],   // exactly 6: Financial, Operational, Market, Customer, Cyber, Compliance — score 0-100
    "trend":[{"period":"M1","score":0}]   // 6 months of overall risk score 0-100`,
    fallback: (company, industry) => baseFallback('risk', 'Risk Center', company, {
        executive_summary: `Insufficient data to generate live risk scoring for ${company} (${industry}). No synthetic risk scores or alerts were generated.`,
        charts: {
            risk_categories: [],
            trend: [],
        },
    }),
};
