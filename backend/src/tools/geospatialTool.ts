/* ═══════════════════════════════════════════════════════════════════════════
   Q-Simutron — Geospatial Tool (Real Retrieved Data Only)
   Maps real geospatial coordinates returned from a live configured connector.
   Never invents US coordinates or Site-Alpha placeholders.
   ═══════════════════════════════════════════════════════════════════════════ */

import { fetchFromDataFabric, type DataSourceType } from '../dataFabric/index.js';
import { callClaude } from '../groq.js';
import type { MapContentData } from '../types.js';

export async function generateMap(
    query: string,
    source: DataSourceType,
    organizationId?: string
): Promise<MapContentData> {
    console.log(`[Tool] GeospatialTool triggered via ${source}`);

    const rawData = await fetchFromDataFabric(source, query, organizationId);

    if (!rawData.retrieved || rawData.rows.length === 0) {
        return {
            summary: rawData.summary || `No verified geospatial data retrieved from ${rawData.source} (${rawData.status}).`,
            locations: [],
        };
    }

    const rawMap = await callClaude(
        `You are a strict geospatial data formatter for Q-Simutron.
Extract ONLY real coordinates and sites explicitly present in the retrieved rows below.
CRITICAL RULES:
- NEVER invent latitude/longitude coordinates or site names not present in the retrieved rows.
- If no lat/lng fields exist in the retrieved rows, return {"summary":"Retrieved rows contain no geospatial coordinates.","locations":[]}.
Return ONLY valid JSON (no markdown):
{"summary":"1-sentence geospatial summary.","locations":[{"name":"Site","lat":0,"lng":0,"info":"Details","risk":"high|medium|low"}]}
Retrieved Rows (${rawData.rowCount} from ${rawData.source}): ${JSON.stringify(rawData.rows.slice(0, 30))}
Original Query: ${query}`,
        'Map only verified coordinates from the retrieved rows.',
        600
    );

    try {
        return JSON.parse(rawMap.replace(/```json|```/g, '').trim()) as MapContentData;
    } catch {
        return {
            summary: `Retrieved ${rawData.rowCount} row(s) from ${rawData.source}, with no mappable geospatial coordinates.`,
            locations: [],
        };
    }
}
