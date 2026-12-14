/* ═══════════════════════════════════════════════════════════════════════════
   Q-SIMUTRON — Stage 7: Read-Only SQL & Execution Safeguards
   - Rejects arbitrary SQL generated directly by an LLM (`llm_generated`).
   - Enforces single-statement read-only queries (SELECT/WITH/SHOW/DESCRIBE/EXPLAIN).
   - Enforces bounded timeoutMs and maxRows limits.
   ═══════════════════════════════════════════════════════════════════════════ */

import { StructuredConnectorError, type ReadOnlyQueryRequest } from './types.js';

export const DEFAULT_QUERY_TIMEOUT_MS = 10_000;
export const MAX_QUERY_TIMEOUT_MS = 30_000;
export const DEFAULT_QUERY_MAX_ROWS = 200;
export const MAX_QUERY_MAX_ROWS = 1_000;

const ALLOWED_LEADING_KEYWORDS = new Set([
    'SELECT',
    'WITH',
    'SHOW',
    'DESCRIBE',
    'DESC',
    'EXPLAIN',
]);

const FORBIDDEN_KEYWORDS_REGEX =
    /\b(INSERT|UPDATE|DELETE|DROP|ALTER|CREATE|TRUNCATE|MERGE|REPLACE|GRANT|REVOKE|EXEC|EXECUTE|CALL|COPY|PUT|GET|ATTACH|DETACH|VACUUM)\b/i;

function stripSqlCommentsAndStrings(sql: string): string {
    return sql
        .replace(/\/\*[\s\S]*?\*\//g, ' ')
        .replace(/--[^\n\r]*/g, ' ')
        .replace(/'(?:''|[^'])*'/g, "''")
        .trim();
}

export interface SqlAllowlistConfig {
    allowedProjects?: readonly string[];
    allowedDatasets?: readonly string[];
    allowedTables?: readonly string[];
}

export interface ValidatedReadOnlyQuery {
    sql: string;
    timeoutMs: number;
    maxRows: number;
}

/**
 * Validates that table references in SQL (FROM / JOIN targets) conform to
 * configured project, dataset, and table allowlists when provided.
 */
export function validateSqlAllowlist(
    sql: string,
    allowlist: SqlAllowlistConfig | undefined,
    connectorId?: string
): void {
    if (!allowlist) return;
    const hasProjectList = Array.isArray(allowlist.allowedProjects) && allowlist.allowedProjects.length > 0;
    const hasDatasetList = Array.isArray(allowlist.allowedDatasets) && allowlist.allowedDatasets.length > 0;
    const hasTableList = Array.isArray(allowlist.allowedTables) && allowlist.allowedTables.length > 0;
    if (!hasProjectList && !hasDatasetList && !hasTableList) return;

    const projectSet = new Set((allowlist.allowedProjects ?? []).map((s) => s.toLowerCase()));
    const datasetSet = new Set((allowlist.allowedDatasets ?? []).map((s) => s.toLowerCase()));
    const tableSet = new Set((allowlist.allowedTables ?? []).map((s) => s.toLowerCase()));

    const refRegex = /\b(?:FROM|JOIN)\s+`?([A-Za-z0-9_\-:.]+)`?/gi;
    let match: RegExpExecArray | null;
    while ((match = refRegex.exec(sql)) !== null) {
        const rawRef = match[1].replace(/`/g, '');
        if (rawRef.startsWith('(')) continue;
        const parts = rawRef.split('.');
        if (parts.length === 3) {
            const [proj, ds, tbl] = parts;
            if (hasProjectList && !projectSet.has(proj.toLowerCase())) {
                throw new StructuredConnectorError(
                    'INVALID_SQL',
                    `Query references project '${proj}' outside the configured allowlist.`,
                    { connectorId }
                );
            }
            if (hasDatasetList && !datasetSet.has(ds.toLowerCase())) {
                throw new StructuredConnectorError(
                    'INVALID_SQL',
                    `Query references dataset '${ds}' outside the configured allowlist.`,
                    { connectorId }
                );
            }
            if (hasTableList && !tableSet.has(`${ds}.${tbl}`.toLowerCase()) && !tableSet.has(tbl.toLowerCase())) {
                throw new StructuredConnectorError(
                    'INVALID_SQL',
                    `Query references table '${rawRef}' outside the configured allowlist.`,
                    { connectorId }
                );
            }
        } else if (parts.length === 2) {
            const [ds, tbl] = parts;
            if (hasDatasetList && !datasetSet.has(ds.toLowerCase())) {
                throw new StructuredConnectorError(
                    'INVALID_SQL',
                    `Query references dataset '${ds}' outside the configured allowlist.`,
                    { connectorId }
                );
            }
            if (hasTableList && !tableSet.has(`${ds}.${tbl}`.toLowerCase()) && !tableSet.has(tbl.toLowerCase())) {
                throw new StructuredConnectorError(
                    'INVALID_SQL',
                    `Query references table '${rawRef}' outside the configured allowlist.`,
                    { connectorId }
                );
            }
        } else if (parts.length === 1 && hasTableList) {
            const tbl = parts[0];
            if (!tableSet.has(tbl.toLowerCase())) {
                throw new StructuredConnectorError(
                    'INVALID_SQL',
                    `Query references table '${tbl}' outside the configured allowlist.`,
                    { connectorId }
                );
            }
        }
    }
}

export function validateReadOnlyQuery(
    request: ReadOnlyQueryRequest,
    connectorId?: string
): ValidatedReadOnlyQuery {
    if (!request || typeof request !== 'object') {
        throw new StructuredConnectorError('INVALID_SQL', 'Query request must be an object.', {
            connectorId,
        });
    }

    if (request.origin === 'llm_generated') {
        throw new StructuredConnectorError(
            'LLM_SQL_REJECTED',
            'Direct execution of arbitrary LLM-generated SQL is prohibited.',
            { connectorId }
        );
    }

    if (typeof request.sql !== 'string' || !request.sql.trim()) {
        throw new StructuredConnectorError('INVALID_SQL', 'SQL query string is required.', {
            connectorId,
        });
    }

    const rawSql = request.sql.trim();
    const stripped = stripSqlCommentsAndStrings(rawSql).replace(/;+\s*$/, '');
    if (!stripped) {
        throw new StructuredConnectorError('INVALID_SQL', 'SQL query cannot be empty.', {
            connectorId,
        });
    }

    if (stripped.includes(';')) {
        throw new StructuredConnectorError(
            'INVALID_SQL',
            'Multi-statement SQL execution is not permitted.',
            { connectorId }
        );
    }

    const firstToken = stripped.split(/\s+/)[0]?.toUpperCase() ?? '';
    if (!ALLOWED_LEADING_KEYWORDS.has(firstToken)) {
        throw new StructuredConnectorError(
            'INVALID_SQL',
            `Only read-only queries (SELECT, WITH, SHOW, DESCRIBE, EXPLAIN) are permitted; received '${firstToken}'.`,
            { connectorId }
        );
    }

    if (FORBIDDEN_KEYWORDS_REGEX.test(stripped)) {
        throw new StructuredConnectorError(
            'INVALID_SQL',
            'Query contains forbidden write, DDL, or privilege-altering keywords.',
            { connectorId }
        );
    }

    const requestedTimeout = request.timeoutMs ?? DEFAULT_QUERY_TIMEOUT_MS;
    const timeoutMs =
        typeof requestedTimeout === 'number' && Number.isFinite(requestedTimeout)
            ? Math.min(Math.max(500, Math.floor(requestedTimeout)), MAX_QUERY_TIMEOUT_MS)
            : DEFAULT_QUERY_TIMEOUT_MS;

    const requestedMaxRows = request.maxRows ?? DEFAULT_QUERY_MAX_ROWS;
    const maxRows =
        typeof requestedMaxRows === 'number' && Number.isFinite(requestedMaxRows)
            ? Math.min(Math.max(1, Math.floor(requestedMaxRows)), MAX_QUERY_MAX_ROWS)
            : DEFAULT_QUERY_MAX_ROWS;

    return {
        sql: rawSql.replace(/;+\s*$/, ''),
        timeoutMs,
        maxRows,
    };
}
