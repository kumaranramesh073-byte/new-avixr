/* ═══════════════════════════════════════════════════════════════════════════
   Q-Simutron — Text Retriever Tool (Real Retrieved Data Only)
   Summarizes ONLY data actually retrieved from a live configured connector.
   Never pretends an unconnected source was queried.
   ═══════════════════════════════════════════════════════════════════════════ */

import { fetchFromDataFabric, type DataSourceType } from '../dataFabric/index.js';
import { callClaude } from '../groq.js';
import type { TextContentData } from '../types.js';

export async function generateTextAnalysis(
    query: string,
    source: DataSourceType,
    organizationId?: string
): Promise<TextContentData> {
    console.log(`[Tool] TextRetriever triggered via ${source}`);

    const rawData = await fetchFromDataFabric(source, query, organizationId);

    if (!rawData.retrieved || rawData.rows.length === 0) {
        return {
            summary: rawData.summary || `No verified data retrieved from ${rawData.source} (${rawData.status}).`,
        };
    }

    const responseText = await callClaude(
        `You are an enterprise analyst for Q-Simutron.
Analyze ONLY the retrieved records provided below.
CRITICAL RULES:
- Cite ONLY figures, records, and facts actually present in the retrieved rows.
- NEVER invent missing revenue, KPIs, transactions, or operational records.
Write 2-3 focused paragraphs (no markdown headers).
Retrieved Rows (${rawData.rowCount} from ${rawData.source}): ${JSON.stringify(rawData.rows.slice(0, 30))}
Original Query: ${query}`,
        'Provide factual analysis grounded strictly in the retrieved records.',
        600
    );

    return { summary: responseText };
}
