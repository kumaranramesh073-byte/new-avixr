/* ═══════════════════════════════════════════════════════════════════════════
   Enterprise GenAI Platform — Information Retrieval Agent
   Retrieves structured or unstructured data via specific tools.
   ═══════════════════════════════════════════════════════════════════════════ */

import { generateTable } from '../tools/tableRetriever.js';
import { generateTextAnalysis } from '../tools/textRetriever.js';
import type { OrchestrationStep, ApplicationDataObject } from '../agentTypes.js';
import type { DataSourceType } from '../dataFabric/index.js';

export async function executeInfoRetrieval(
    query: string,
    step: OrchestrationStep
): Promise<ApplicationDataObject> {
    console.log(`[Agent] InfoRetrieval → Tooling...`);

    let content;
    const source = (step.dataSource as DataSourceType) || 'unconfigured';
    if (step.type === 'table') {
        content = await generateTable(query, source, step.organizationId);
    } else {
        content = await generateTextAnalysis(query, source, step.organizationId);
    }

    return {
        type: "AgentResult",
        id: `ir-${Date.now()}`,
        properties: { agent: "InfoRetrieval" },
        data: content
    };
}
