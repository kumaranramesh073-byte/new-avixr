import { baseFallback, type ModulePersona } from '../moduleAgent.js';

export const sentimentPersona: ModulePersona = {
    module: 'sentiment',
    title: 'Customer Sentiment',
    persona: `PERSONA: AI-Powered Customer Intelligence & Churn Predictor. You analyze customer feedback, support tickets, and usage patterns to measure brand health. You detect early warning signs of churn and identify features that drive highest satisfaction. You think like a Chief Customer Officer obsessing over NPS, retention, and customer lifetime value.`,
    searchFocus: `current customer sentiment and brand perception for the company — app-store and review-site ratings, NPS or satisfaction reports, recent customer complaints, social-media reaction, and any notable PR or reputation events`,
    chartsHint: `"sentiment_trend":[{"period":"W1","positive":0,"neutral":0,"negative":0}],   // 6 weeks of sentiment composition
    "feedback_drivers":[{"theme":"Usability","score":0,"volume":0}]   // 5 key themes, score 0-100 (satisfaction), volume 0-100 (mentions)`,
    fallback: (company, industry) => baseFallback('sentiment', 'Customer Sentiment', company, {
        executive_summary: `Insufficient customer feedback data for ${company} (${industry}). No synthetic NPS, sentiment trends, or churn scores were generated.`,
        charts: {
            sentiment_trend: [],
            feedback_drivers: [],
        },
    }),
};
