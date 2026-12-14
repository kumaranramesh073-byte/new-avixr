/* ═══════════════════════════════════════════════════════════════════════════
   Q-Simutron — Table Retriever Tool (Real Retrieved Data Only)
   Maps real rows returned by a live enterprise connector directly to
   TableContentData without inventing or synthesizing enterprise records.
   ═══════════════════════════════════════════════════════════════════════════ */

import { fetchFromDataFabric, type DataSourceType } from '../dataFabric/index.js';
import type { TableContentData } from '../types.js';

export async function generateTable(
    query: string,
    source: DataSourceType,
    organizationId?: string
): Promise<TableContentData> {
    console.log(`[Tool] TableRetriever triggered via ${source}`);

    const rawData = await fetchFromDataFabric(source, query, organizationId);

    if (!rawData.retrieved) {
        return {
            summary: rawData.summary || `No verified data retrieved from ${rawData.source} (${rawData.status}).`,
            columns: ['Connector', 'Status', 'Detail'],
            rows: [[rawData.source, rawData.status, rawData.error || rawData.summary]],
        };
    }

    if (rawData.rows.length === 0) {
        return {
            summary: `${rawData.source} connected successfully, but the query returned 0 rows.`,
            columns: rawData.columns && rawData.columns.length > 0 ? rawData.columns : ['Status'],
            rows: [],
        };
    }

    const columns = rawData.columns && rawData.columns.length > 0
        ? rawData.columns
        : Object.keys(rawData.rows[0]);

    const rows = rawData.rows.slice(0, 50).map((row) =>
        columns.map((col) => {
            const val = row[col];
            if (val === null || val === undefined) return '';
            if (typeof val === 'object') return JSON.stringify(val);
            return String(val);
        })
    );

    return {
        summary: rawData.summary,
        columns,
        rows,
    };
}
