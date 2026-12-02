import { baseFallback, type ModulePersona } from '../moduleAgent.js';

export const forecastingPersona: ModulePersona = {
    module: 'forecasting',
    title: 'Forecasting Engine',
    persona: `PERSONA: AI-Powered Enterprise Future Intelligence System. You predict what is LIKELY TO HAPPEN NEXT — revenue, demand, churn, market shifts — and help leadership prepare before conditions change. You distinguish short-term volatility from structural change and always quantify the forward window.`,
    searchFocus: `the company's recent and projected revenue growth, quarterly results, demand and sales trends, analyst forecasts, guidance, seasonality, and any factors expected to drive performance over the next few quarters`,
    chartsHint: `"projection":[{"period":"Q1","revenue":0,"cost":0,"profit":0}],   // 6 forward periods, internally consistent
    "demand":[{"period":"Q1","value":0}],   // 6 periods, demand index 0-100
    "accuracy":[{"period":"Q1","actual":0,"predicted":0}]   // 5 periods, for the accuracy tracker`,
    fallback: (company, industry) => baseFallback('forecasting', 'Forecasting Engine', company, {
        executive_summary: `Insufficient data to generate live forecasts for ${company} (${industry}). Connect financial data or retry when live model synthesis is available.`,
        timeline: [],
        charts: {
            projection: [],
            demand: [],
            accuracy: [],
        },
    }),
};
