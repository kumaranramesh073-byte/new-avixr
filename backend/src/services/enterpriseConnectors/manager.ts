/* ═══════════════════════════════════════════════════════════════════════════
   Q-SIMUTRON — Stage 7: Enterprise Connector Foundation Manager
   Provides:
   - Strict tenant isolation (organizationId & userId verification on all ops)
   - Encrypted credential storage via `credentialVault.ts` (never plaintext)
   - Bounded execution timeouts and graceful disconnect
   - Read-only SQL guardrails (`sqlGuard.ts`)
   - Non-sensitive audit logging (`auditLogger.ts`)
   - Pluggable driver registry for Stages 8–10 (Snowflake, BigQuery, Delta Lake)
   ═══════════════════════════════════════════════════════════════════════════ */

import crypto from 'node:crypto';
import {
    decryptCredentials,
    encryptCredentials,
    type EncryptedEnvelope,
} from '../credentialVault.js';
import { EnterpriseAuditLogger } from './auditLogger.js';
import {
    DEFAULT_QUERY_MAX_ROWS,
    DEFAULT_QUERY_TIMEOUT_MS,
    MAX_QUERY_MAX_ROWS,
    MAX_QUERY_TIMEOUT_MS,
    validateReadOnlyQuery,
} from './sqlGuard.js';
import {
    StructuredConnectorError,
    type ConnectorHealthResult,
    type EnterpriseConnectionConfig,
    type EnterpriseConnectorDriver,
    type EnterpriseConnectorType,
    type EnterpriseSchemaMetadata,
    type ReadOnlyQueryRequest,
    type ReadOnlyQueryResult,
    type TenantContext,
} from './types.js';

export interface StoredConnectorRecord {
    config: EnterpriseConnectionConfig;
    encryptedCredentials: EncryptedEnvelope;
}

export interface ConnectorStore {
    save(record: StoredConnectorRecord): Promise<void>;
    getById(connectorId: string): Promise<StoredConnectorRecord | null>;
    listByOrganization(organizationId: string): Promise<EnterpriseConnectionConfig[]>;
    delete(connectorId: string, organizationId: string): Promise<boolean>;
}

export class InMemoryConnectorStore implements ConnectorStore {
    private readonly records = new Map<string, StoredConnectorRecord>();

    async save(record: StoredConnectorRecord): Promise<void> {
        this.records.set(record.config.connectorId, {
            config: { ...record.config },
            encryptedCredentials: { ...record.encryptedCredentials },
        });
    }

    async getById(connectorId: string): Promise<StoredConnectorRecord | null> {
        const found = this.records.get(connectorId);
        if (!found) return null;
        return {
            config: { ...found.config },
            encryptedCredentials: { ...found.encryptedCredentials },
        };
    }

    async listByOrganization(organizationId: string): Promise<EnterpriseConnectionConfig[]> {
        const out: EnterpriseConnectionConfig[] = [];
        for (const rec of this.records.values()) {
            if (rec.config.organizationId === organizationId) {
                out.push({ ...rec.config });
            }
        }
        return out;
    }

    async delete(connectorId: string, organizationId: string): Promise<boolean> {
        const existing = this.records.get(connectorId);
        if (!existing || existing.config.organizationId !== organizationId) {
            return false;
        }
        return this.records.delete(connectorId);
    }
}

export interface RegisterConnectorInput {
    type: EnterpriseConnectorType;
    name: string;
    host?: string;
    port?: number;
    databaseName?: string;
    schemaName?: string;
    warehouse?: string;
    credentials: Record<string, string>;
    timeoutMs?: number;
    maxRows?: number;
    metadata?: Record<string, unknown>;
}

const SUPPORTED_TYPES = new Set<EnterpriseConnectorType>([
    'snowflake',
    'bigquery',
    'delta_lake',
]);

async function withTimeout<T>(
    promise: Promise<T>,
    timeoutMs: number,
    connectorId: string,
    operation: string
): Promise<T> {
    let timer: NodeJS.Timeout | undefined;
    try {
        return await Promise.race([
            promise,
            new Promise<never>((_, reject) => {
                timer = setTimeout(() => {
                    reject(
                        new StructuredConnectorError(
                            'TIMEOUT',
                            `${operation} timed out after ${timeoutMs}ms.`,
                            { connectorId, retryable: true }
                        )
                    );
                }, timeoutMs);
            }),
        ]);
    } finally {
        if (timer) clearTimeout(timer);
    }
}

export interface ConnectorCircuitState {
    consecutiveFailures: number;
    openUntilMs: number | null;
    isOpen: boolean;
}

export class EnterpriseConnectorManager {
    private readonly store: ConnectorStore;
    private readonly auditLogger: EnterpriseAuditLogger;
    private readonly drivers = new Map<EnterpriseConnectorType, EnterpriseConnectorDriver>();
    private readonly activeConnections = new Map<string, EnterpriseConnectorDriver>();
    private readonly circuitStates = new Map<string, { consecutiveFailures: number; openUntilMs: number | null }>();
    private readonly circuitFailureThreshold: number;
    private readonly circuitCooldownMs: number;

    constructor(options: {
        store?: ConnectorStore;
        auditLogger?: EnterpriseAuditLogger;
        circuitFailureThreshold?: number;
        circuitCooldownMs?: number;
    } = {}) {
        this.store = options.store ?? new InMemoryConnectorStore();
        this.auditLogger = options.auditLogger ?? new EnterpriseAuditLogger();
        this.circuitFailureThreshold = options.circuitFailureThreshold ?? 5;
        this.circuitCooldownMs = options.circuitCooldownMs ?? 30_000;
    }

    getCircuitState(connectorId: string): ConnectorCircuitState {
        const entry = this.circuitStates.get(connectorId);
        if (!entry) return { consecutiveFailures: 0, openUntilMs: null, isOpen: false };
        const isOpen = entry.openUntilMs !== null && Date.now() < entry.openUntilMs;
        return {
            consecutiveFailures: entry.consecutiveFailures,
            openUntilMs: isOpen ? entry.openUntilMs : null,
            isOpen,
        };
    }

    resetCircuitBreaker(connectorId: string): void {
        this.circuitStates.delete(connectorId);
    }

    private assertCircuitClosed(connectorId: string): void {
        const state = this.getCircuitState(connectorId);
        if (state.isOpen) {
            throw new StructuredConnectorError(
                'CIRCUIT_OPEN',
                `Connector '${connectorId}' circuit breaker is temporarily open after repeated upstream failures.`,
                { connectorId, retryable: true }
            );
        }
    }

    private recordCircuitSuccess(connectorId: string): void {
        this.circuitStates.delete(connectorId);
    }

    private recordCircuitFailure(connectorId: string): void {
        const prev = this.circuitStates.get(connectorId) ?? { consecutiveFailures: 0, openUntilMs: null };
        const consecutiveFailures = prev.consecutiveFailures + 1;
        const openUntilMs = consecutiveFailures >= this.circuitFailureThreshold
            ? Date.now() + this.circuitCooldownMs
            : null;
        this.circuitStates.set(connectorId, { consecutiveFailures, openUntilMs });
    }

    registerDriver(driver: EnterpriseConnectorDriver): void {
        if (!SUPPORTED_TYPES.has(driver.type)) {
            throw new StructuredConnectorError(
                'INVALID_CONFIG',
                `Unsupported enterprise connector type: ${String(driver.type)}`
            );
        }
        this.drivers.set(driver.type, driver);
    }

    private assertTenant(tenant: TenantContext | null | undefined): TenantContext {
        if (
            !tenant ||
            typeof tenant.organizationId !== 'string' ||
            !tenant.organizationId.trim() ||
            typeof tenant.userId !== 'string' ||
            !tenant.userId.trim()
        ) {
            throw new StructuredConnectorError(
                'UNAUTHORIZED',
                'Authenticated tenant context (organizationId and userId) is required.'
            );
        }
        return tenant;
    }

    private async requireAuthorizedRecord(
        connectorId: string,
        tenant: TenantContext,
        operation: string
    ): Promise<StoredConnectorRecord> {
        const validTenant = this.assertTenant(tenant);
        const record = await this.store.getById(connectorId);
        if (!record) {
            throw new StructuredConnectorError(
                'NOT_CONFIGURED',
                `Enterprise connector '${connectorId}' was not found.`,
                { connectorId }
            );
        }
        if (record.config.organizationId !== validTenant.organizationId) {
            await this.auditLogger.log({
                eventType: 'authorization_failure',
                organizationId: validTenant.organizationId,
                actorUserId: validTenant.userId,
                connectorId,
                connectorType: record.config.type,
                outcome: 'denied',
                errorCode: 'CROSS_TENANT_DENIED',
                details: { operation },
            });
            throw new StructuredConnectorError(
                'CROSS_TENANT_DENIED',
                'Cross-tenant connector access denied.',
                { connectorId }
            );
        }
        return record;
    }

    private getDriver(type: EnterpriseConnectorType, connectorId: string): EnterpriseConnectorDriver {
        const driver = this.drivers.get(type);
        if (!driver) {
            throw new StructuredConnectorError(
                'NOT_IMPLEMENTED',
                `Driver for '${type}' is not registered yet (reserved for Stages 8–10).`,
                { connectorId }
            );
        }
        return driver;
    }

    async createConnector(
        input: RegisterConnectorInput,
        tenant: TenantContext
    ): Promise<EnterpriseConnectionConfig> {
        const validTenant = this.assertTenant(tenant);
        if (!SUPPORTED_TYPES.has(input.type)) {
            throw new StructuredConnectorError(
                'INVALID_CONFIG',
                `Unsupported connector type '${String(input.type)}'.`
            );
        }
        const name = typeof input.name === 'string' ? input.name.trim() : '';
        if (!name) {
            throw new StructuredConnectorError('INVALID_CONFIG', 'Connector name is required.');
        }

        const now = new Date().toISOString();
        const connectorId = `conn_${crypto.randomUUID()}`;
        const credentialRefId = `vault_${crypto.randomUUID()}`;
        const encryptedCredentials = encryptCredentials(input.credentials ?? {});

        const timeoutMs =
            typeof input.timeoutMs === 'number' && Number.isFinite(input.timeoutMs)
                ? Math.min(Math.max(500, Math.floor(input.timeoutMs)), MAX_QUERY_TIMEOUT_MS)
                : DEFAULT_QUERY_TIMEOUT_MS;
        const maxRows =
            typeof input.maxRows === 'number' && Number.isFinite(input.maxRows)
                ? Math.min(Math.max(1, Math.floor(input.maxRows)), MAX_QUERY_MAX_ROWS)
                : DEFAULT_QUERY_MAX_ROWS;

        const config: EnterpriseConnectionConfig = {
            connectorId,
            organizationId: validTenant.organizationId,
            ownerUserId: validTenant.userId,
            type: input.type,
            name,
            host: input.host?.trim() || undefined,
            port: input.port,
            databaseName: input.databaseName?.trim() || undefined,
            schemaName: input.schemaName?.trim() || undefined,
            warehouse: input.warehouse?.trim() || undefined,
            credentialRefId,
            readOnly: true,
            timeoutMs,
            maxRows,
            status: 'configured',
            metadata: input.metadata ? { ...input.metadata } : {},
            createdAt: now,
            updatedAt: now,
        };

        await this.store.save({ config, encryptedCredentials });
        await this.auditLogger.log({
            eventType: 'connector_created',
            organizationId: validTenant.organizationId,
            actorUserId: validTenant.userId,
            connectorId,
            connectorType: config.type,
            outcome: 'success',
            details: { name: config.name, credentialRefId },
        });

        return { ...config };
    }

    async listConnectors(tenant: TenantContext): Promise<EnterpriseConnectionConfig[]> {
        const validTenant = this.assertTenant(tenant);
        return this.store.listByOrganization(validTenant.organizationId);
    }

    async initializeConnection(
        connectorId: string,
        tenant: TenantContext
    ): Promise<EnterpriseConnectionConfig> {
        const record = await this.requireAuthorizedRecord(connectorId, tenant, 'initialize');
        const driver = this.getDriver(record.config.type, connectorId);
        const decrypted = decryptCredentials(record.encryptedCredentials);

        try {
            await withTimeout(
                driver.initialize(record.config, tenant, decrypted),
                record.config.timeoutMs,
                connectorId,
                'Connection initialization'
            );
            this.activeConnections.set(connectorId, driver);
            record.config.status = 'connected';
            record.config.updatedAt = new Date().toISOString();
            await this.store.save(record);

            await this.auditLogger.log({
                eventType: 'connection_attempt',
                organizationId: tenant.organizationId,
                actorUserId: tenant.userId,
                connectorId,
                connectorType: record.config.type,
                outcome: 'success',
            });
            return { ...record.config };
        } catch (err: any) {
            record.config.status = 'error';
            record.config.updatedAt = new Date().toISOString();
            await this.store.save(record);
            const code = err instanceof StructuredConnectorError ? err.code : 'CONNECTION_FAILED';
            await this.auditLogger.log({
                eventType: 'connection_attempt',
                organizationId: tenant.organizationId,
                actorUserId: tenant.userId,
                connectorId,
                connectorType: record.config.type,
                outcome: 'failure',
                errorCode: code,
                details: { message: err?.message },
            });
            throw err;
        }
    }

    async healthCheck(
        connectorId: string,
        tenant: TenantContext
    ): Promise<ConnectorHealthResult> {
        const record = await this.requireAuthorizedRecord(connectorId, tenant, 'health_check');
        const driver = this.getDriver(record.config.type, connectorId);

        try {
            const result = await withTimeout(
                driver.healthCheck(tenant),
                record.config.timeoutMs,
                connectorId,
                'Health check'
            );
            await this.auditLogger.log({
                eventType: 'health_check',
                organizationId: tenant.organizationId,
                actorUserId: tenant.userId,
                connectorId,
                connectorType: record.config.type,
                outcome: result.healthy ? 'success' : 'failure',
                errorCode: result.errorCode,
            });
            return result;
        } catch (err: any) {
            const code = err instanceof StructuredConnectorError ? err.code : 'CONNECTION_FAILED';
            await this.auditLogger.log({
                eventType: 'health_check',
                organizationId: tenant.organizationId,
                actorUserId: tenant.userId,
                connectorId,
                connectorType: record.config.type,
                outcome: 'failure',
                errorCode: code,
            });
            throw err;
        }
    }

    async discoverSchema(
        connectorId: string,
        tenant: TenantContext
    ): Promise<EnterpriseSchemaMetadata> {
        const record = await this.requireAuthorizedRecord(connectorId, tenant, 'schema_discovery');
        const driver = this.getDriver(record.config.type, connectorId);

        try {
            const schema = await withTimeout(
                driver.discoverSchema(tenant),
                record.config.timeoutMs,
                connectorId,
                'Schema discovery'
            );
            await this.auditLogger.log({
                eventType: 'schema_discovery',
                organizationId: tenant.organizationId,
                actorUserId: tenant.userId,
                connectorId,
                connectorType: record.config.type,
                outcome: 'success',
                details: { tableCount: schema.tables.length },
            });
            return schema;
        } catch (err: any) {
            const code = err instanceof StructuredConnectorError ? err.code : 'QUERY_FAILED';
            await this.auditLogger.log({
                eventType: 'schema_discovery',
                organizationId: tenant.organizationId,
                actorUserId: tenant.userId,
                connectorId,
                connectorType: record.config.type,
                outcome: 'failure',
                errorCode: code,
            });
            throw err;
        }
    }

    async executeReadOnlyQuery(
        connectorId: string,
        request: ReadOnlyQueryRequest,
        tenant: TenantContext
    ): Promise<ReadOnlyQueryResult> {
        const record = await this.requireAuthorizedRecord(connectorId, tenant, 'query_execution');
        this.assertCircuitClosed(connectorId);
        const driver = this.getDriver(record.config.type, connectorId);

        let validated;
        try {
            validated = validateReadOnlyQuery(
                {
                    ...request,
                    timeoutMs: request.timeoutMs ?? record.config.timeoutMs,
                    maxRows: request.maxRows ?? record.config.maxRows,
                },
                connectorId
            );
        } catch (err: any) {
            const code = err instanceof StructuredConnectorError ? err.code : 'INVALID_SQL';
            await this.auditLogger.log({
                eventType: 'query_execution_attempt',
                organizationId: tenant.organizationId,
                actorUserId: tenant.userId,
                connectorId,
                connectorType: record.config.type,
                outcome: 'denied',
                errorCode: code,
                details: { origin: request?.origin },
            });
            throw err;
        }

        try {
            const result = await withTimeout(
                driver.executeReadOnlyQuery(
                    {
                        ...request,
                        sql: validated.sql,
                        timeoutMs: validated.timeoutMs,
                        maxRows: validated.maxRows,
                    },
                    tenant
                ),
                validated.timeoutMs,
                connectorId,
                'Read-only query execution'
            );

            this.recordCircuitSuccess(connectorId);
            await this.auditLogger.log({
                eventType: 'query_execution_attempt',
                organizationId: tenant.organizationId,
                actorUserId: tenant.userId,
                connectorId,
                connectorType: record.config.type,
                outcome: 'success',
                details: { rowCount: result.rowCount, truncated: result.truncated },
            });
            return result;
        } catch (err: any) {
            this.recordCircuitFailure(connectorId);
            const code = err instanceof StructuredConnectorError ? err.code : 'QUERY_FAILED';
            await this.auditLogger.log({
                eventType: 'query_execution_attempt',
                organizationId: tenant.organizationId,
                actorUserId: tenant.userId,
                connectorId,
                connectorType: record.config.type,
                outcome: 'failure',
                errorCode: code,
            });
            throw err;
        }
    }

    async disconnectConnector(
        connectorId: string,
        tenant: TenantContext
    ): Promise<void> {
        const record = await this.requireAuthorizedRecord(connectorId, tenant, 'disconnect');
        const active = this.activeConnections.get(connectorId);
        if (active) {
            await withTimeout(
                active.disconnect(tenant),
                record.config.timeoutMs,
                connectorId,
                'Graceful disconnect'
            );
            this.activeConnections.delete(connectorId);
        }
        record.config.status = 'disconnected';
        record.config.updatedAt = new Date().toISOString();
        await this.store.save(record);
    }

    async deleteConnector(
        connectorId: string,
        tenant: TenantContext
    ): Promise<boolean> {
        const record = await this.requireAuthorizedRecord(connectorId, tenant, 'delete');
        const active = this.activeConnections.get(connectorId);
        if (active) {
            await active.disconnect(tenant).catch(() => {});
            this.activeConnections.delete(connectorId);
        }
        const deleted = await this.store.delete(connectorId, tenant.organizationId);
        await this.auditLogger.log({
            eventType: 'connector_deleted',
            organizationId: tenant.organizationId,
            actorUserId: tenant.userId,
            connectorId,
            connectorType: record.config.type,
            outcome: deleted ? 'success' : 'failure',
        });
        return deleted;
    }
}
