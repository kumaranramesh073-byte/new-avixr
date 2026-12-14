/* ═══════════════════════════════════════════════════════════════════════════
   Q-Simutron — Charting Tool (Real Retrieved Data Only)
   Retrieves real records from a configured Data Fabric connector first.
   Never instructs an LLM to invent metrics or falls back to fake chart points.
   ═══════════════════════════════════════════════════════════════════════════ */

import { fetchFromDataFabric, type DataSourceType } from '../dataFabric/index.js';
import { callClaude } from '../groq.js';
import type { ChartContentData } from '../types.js';

export async function generateChart(
    query: string,
    source: DataSourceType,
    organizationId?: string
): Promise<ChartContentData> {
    console.log(`[Tool] ChartingTool triggered via ${source}`);

    const rawData = await fetchFromDataFabric(source, query, organizationId);

    if (!rawData.retrieved || rawData.rows.length === 0) {
        return {
            summary: rawData.summary || `No verified data retrieved from ${rawData.source} (${rawData.status}).`,
            chartType: 'bar',
            data: [],
            xKey: 'name',
            bars: [],
        };
    }

    const rawChart = await callClaude(
        `You are a strict data formatter for Q-Simutron.
Transform ONLY the retrieved rows below into a Recharts-compatible ChartContentData JSON object.
CRITICAL RULES:
- Use ONLY numbers and labels explicitly present in the retrieved rows below.
- NEVER invent, extrapolate, or synthesize missing metrics or categories.
Return ONLY valid JSON (no markdown):
{"summary":"1-sentence factual summary of the retrieved metrics.","chartType":"bar","data":[{"name":"Label","value":number}],"xKey":"name","bars":[{"key":"value","color":"#2563FF","name":"Metric Name"}]}
Retrieved Rows (${rawData.rowCount} from ${rawData.source}): ${JSON.stringify(rawData.rows.slice(0, 30))}
Original Query: ${query}`,
        'Format retrieved rows strictly as ChartContentData without inventing values.',
        600
    );

    try {
        return JSON.parse(rawChart.replace(/```json|```/g, '').trim()) as ChartContentData;
    } catch {
        return {
            summary: `Retrieved ${rawData.rowCount} row(s) from ${rawData.source}, but could not map numeric series cleanly.`,
            chartType: 'bar',
            data: [],
            xKey: 'name',
            bars: [],
        };
    }
}
