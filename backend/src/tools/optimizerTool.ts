/* ═══════════════════════════════════════════════════════════════════════════
   Q-Simutron — Constraint Optimization Tool (Real Data Grounded)
   Checks for live connected enterprise sources before running optimization
   analysis; never fabricates solver output or efficiency gains without real data.
   ═══════════════════════════════════════════════════════════════════════════ */

import { fetchFromDataFabric, listConnectedOrgSources } from '../dataFabric/index.js';
import { callClaude } from '../groq.js';
import type { TextContentData } from '../types.js';

export async function runOptimization(
    query: string,
    organizationId?: string
): Promise<TextContentData> {
    console.log('[Tool] OptimizerTool triggered');

    const connectedSources = organizationId
        ? await listConnectedOrgSources(organizationId).catch(() => [])
        : [];

    if (connectedSources.length === 0) {
        return {
            summary:
                'No live enterprise operational data sources are connected for this workspace. ' +
                'Configure and test a real connector in Data Integrations (e.g. Snowflake, SAP S/4HANA, PostgreSQL/Redshift, Delta Lake, or BigQuery) to run optimization analysis on retrieved operational data.',
        };
    }

    const firstSource = connectedSources[0];
    const retrieved = await fetchFromDataFabric(firstSource, query, organizationId);
    if (!retrieved.retrieved || retrieved.rows.length === 0) {
        return {
            summary:
                `Connected source '${retrieved.source}' did not return operational dataset rows (${retrieved.status}: ${retrieved.summary}). ` +
                'No synthetic optimization percentages were generated.',
        };
    }

    const responseText = await callClaude(
        `You are the Q-Simutron Quantitative Optimization Analyst.
Analyze ONLY the retrieved enterprise records below for constraints and bottlenecks.
CRITICAL RULES:
- Never pretend you ran a Gurobi solver if no solver binary executed.
- Cite ONLY metrics and records explicitly present in the retrieved rows below.
- Never invent efficiency gain percentages or cost figures not supported by the retrieved data.
Write 2 focused paragraphs (no markdown).
Retrieved Rows (${retrieved.rowCount} from ${retrieved.source}): ${JSON.stringify(retrieved.rows.slice(0, 30))}
Original Query: ${query}`,
        'Provide factual optimization analysis strictly from retrieved enterprise rows.',
        600
    );

    return { summary: responseText };
}
