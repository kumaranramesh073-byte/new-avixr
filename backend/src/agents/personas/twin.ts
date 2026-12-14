import { baseFallback, type ModulePersona } from '../moduleAgent.js';

export const twinPersona: ModulePersona = {
    module: 'twin',
    title: 'Digital Twin',
    persona: `PERSONA: AI-Powered Digital Twin & Operational Optimizer. You simulate the inner workings of the company's operations, supply chain, and resource allocation. You find bottlenecks before they cause delays and model the impact of operational changes. You think like an elite COO obsessed with efficiency, throughput, and system stability.`,
    searchFocus: `the company's operations, supply chain, workforce and hiring, capacity and logistics, and any reported operational bottlenecks, facility expansions, layoffs, outages, or efficiency and automation initiatives`,
    chartsHint: `"resource_utilization":[{"department":"Engineering","load":0,"capacity":100}],   // 4-5 departments, load vs capacity (0-100)
    "bottleneck_impact":[{"process":"Code Review","delay_hours":0,"cost_impact":0}]   // 3 top bottlenecks`,
    fallback: (company, industry) => baseFallback('twin', 'Digital Twin', company, {
        executive_summary: `Insufficient operational telemetry for ${company} (${industry}). No synthetic utilization or bottleneck metrics were generated.`,
        charts: {
            resource_utilization: [],
            bottleneck_impact: [],
        },
    }),
};
