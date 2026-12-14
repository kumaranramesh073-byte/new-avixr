/* ═══════════════════════════════════════════════════════════════════════════
   Enterprise GenAI Platform — Dashboard Agent
   Handles visualization-heavy tasks via charting tool and geospatial tool.
   ═══════════════════════════════════════════════════════════════════════════ */

import { generateChart } from '../tools/chartingTool.js';
import { generateMap } from '../tools/geospatialTool.js';
import type { OrchestrationStep, ApplicationDataObject } from '../agentTypes.js';
import type { DataSourceType } from '../dataFabric/index.js';

export async function executeDashboard(
    query: string,
    step: OrchestrationStep
): Promise<ApplicationDataObject> {
    console.log(`[Agent] Dashboard → Tooling...`);

    let content;
    const source = (step.dataSource as DataSourceType) || 'unconfigured';
    if (step.type === 'map') {
        content = await generateMap(query, source, step.organizationId);
    } else {
        content = await generateChart(query, source, step.organizationId);
    }

    return {
        type: "AgentResult",
        id: `db-${Date.now()}`,
        properties: { agent: "Dashboard" },
        data: content
    };
}
