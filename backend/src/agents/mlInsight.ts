/* ═══════════════════════════════════════════════════════════════════════════
   Enterprise GenAI Platform — ML Insight Agent
   Handles timeseries, predictive analytics, and heavy ML inference summaries.
   ═══════════════════════════════════════════════════════════════════════════ */

import { generateChart } from '../tools/chartingTool.js';
import { generateTextAnalysis } from '../tools/textRetriever.js';
import type { OrchestrationStep, ApplicationDataObject } from '../agentTypes.js';
import type { DataSourceType } from '../dataFabric/index.js';

export async function executeMLInsight(
    query: string,
    step: OrchestrationStep
): Promise<ApplicationDataObject> {
    console.log(`[Agent] ML Insight → Tooling...`);

    let content;
    const source = (step.dataSource as DataSourceType) || 'unconfigured';
    if (step.type === 'chart') {
        content = await generateChart(query, source, step.organizationId);
    } else {
        content = await generateTextAnalysis(query, source, step.organizationId);
    }

    return {
        type: "AgentResult",
        id: `ml-${Date.now()}`,
        properties: { agent: "MLInsight" },
        data: content
    };
}
