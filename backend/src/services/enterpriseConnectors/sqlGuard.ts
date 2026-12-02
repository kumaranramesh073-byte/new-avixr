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

export interface ValidatedReadOnlyQuery {
    sql: string;
    timeoutMs: number;
    maxRows: number;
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
