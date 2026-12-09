/* ═══════════════════════════════════════════════════════════════════════════
   Q-SIMUTRON — Stage 7: Enterprise Connector Foundation Types
   Infrastructure-only contracts for upcoming enterprise integrations:
     - snowflake (Stage 8)
     - bigquery (Stage 9)
     - delta_lake (Stage 10)
   Also defines reusable tenant, provenance, and metadata contracts for
   future internal document ingestion and document RAG.
   ═══════════════════════════════════════════════════════════════════════════ */

import type { EvidenceProvenanceRecord } from '../../utils/provenance.js';

export type EnterpriseConnectorType = 'snowflake' | 'bigquery' | 'delta_lake';

export type EnterpriseConnectionState =
    | 'configured'
    | 'connected'
    | 'disconnected'
    | 'error';

export type ConnectorErrorCode =
    | 'UNAUTHORIZED'
    | 'CROSS_TENANT_DENIED'
    | 'INVALID_CONFIG'
    | 'INVALID_SQL'
    | 'LLM_SQL_REJECTED'
    | 'TIMEOUT'
    | 'NOT_CONFIGURED'
    | 'NOT_IMPLEMENTED'
    | 'CONNECTION_FAILED'
    | 'QUERY_FAILED'
    | 'CIRCUIT_OPEN';

export interface TenantContext {
    organizationId: string;
    userId: string;
    role: 'user' | 'admin' | 'superadmin';
}

export interface EnterpriseConnectionConfig {
    connectorId: string;
    organizationId: string;
    ownerUserId: string;
    type: EnterpriseConnectorType;
    name: string;
    host?: string;
    port?: number;
    databaseName?: string;
    schemaName?: string;
    warehouse?: string;
    credentialRefId: string;
    readOnly: true;
    timeoutMs: number;
    maxRows: number;
    status: EnterpriseConnectionState;
    metadata: Record<string, unknown>;
    createdAt: string;
    updatedAt: string;
}

export interface ConnectorHealthResult {
    healthy: boolean;
    connectorId: string;
    type: EnterpriseConnectorType;
    status: EnterpriseConnectionState;
    checkedAt: string;
    latencyMs: number;
    limitations: string[];
    errorCode?: ConnectorErrorCode;
    errorMessage?: string;
}

export interface EnterpriseColumnMetadata {
    name: string;
    dataType: string;
    nullable: boolean;
}

export interface EnterpriseTableMetadata {
    databaseName?: string;
    schemaName?: string;
    tableName: string;
    columns: EnterpriseColumnMetadata[];
}

export interface EnterpriseSchemaMetadata {
    connectorId: string;
    type: EnterpriseConnectorType;
    discoveredAt: string;
    tables: EnterpriseTableMetadata[];
    provenance: EvidenceProvenanceRecord;
    limitations: string[];
}

export type QueryOrigin = 'parameterized_template' | 'analyst_verified';

export interface ReadOnlyQueryRequest {
    sql: string;
    origin: QueryOrigin | 'llm_generated';
    params?: ReadonlyArray<string | number | boolean | null>;
    timeoutMs?: number;
    maxRows?: number;
}

export interface ReadOnlyQueryResult {
    connectorId: string;
    type: EnterpriseConnectorType;
    executedAt: string;
    latencyMs: number;
    columns: string[];
    rows: Record<string, unknown>[];
    rowCount: number;
    truncated: boolean;
    provenance: EvidenceProvenanceRecord;
    limitations: string[];
}

export class StructuredConnectorError extends Error {
    readonly code: ConnectorErrorCode;
    readonly connectorId?: string;
    readonly retryable: boolean;

    constructor(
        code: ConnectorErrorCode,
        message: string,
        options: { connectorId?: string; retryable?: boolean } = {}
    ) {
        super(message);
        this.name = 'StructuredConnectorError';
        this.code = code;
        this.connectorId = options.connectorId;
        this.retryable = options.retryable ?? false;
    }
}

/**
 * Common interface that upcoming Stage 8–10 connector drivers will implement.
 */
export interface EnterpriseConnectorDriver {
    readonly type: EnterpriseConnectorType;
    initialize(
        config: EnterpriseConnectionConfig,
        tenant: TenantContext,
        decryptedCredentials: Record<string, string>
    ): Promise<void>;
    healthCheck(tenant: TenantContext): Promise<ConnectorHealthResult>;
    discoverSchema(tenant: TenantContext): Promise<EnterpriseSchemaMetadata>;
    executeReadOnlyQuery(
        request: ReadOnlyQueryRequest,
        tenant: TenantContext
    ): Promise<ReadOnlyQueryResult>;
    disconnect(tenant: TenantContext): Promise<void>;
}

/**
 * Reusable metadata & provenance contract for future internal document ingestion & RAG.
 */
export interface DocumentIngestionSourceRef {
    documentId: string;
    organizationId: string;
    ownerUserId: string;
    title: string;
    mimeType: string;
    sourceSystem: 'upload' | EnterpriseConnectorType;
    accessScope: 'organization' | 'owner_only';
    ingestedAt: string;
    provenance: EvidenceProvenanceRecord;
}
