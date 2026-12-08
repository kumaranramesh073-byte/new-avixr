/* ═══════════════════════════════════════════════════════════════════════════
   Q-SIMUTRON — Stage 4: Delta Lake Enterprise Driver
   Implements `EnterpriseConnectorDriver` for Azure Data Lake / Delta Lake:
   - HTTPS-only endpoint validation with SSRF protection (blocks loopback,
     private RFC1918, link-local / cloud metadata 169.254.169.254)
   - Azure AD ClientSecretCredential, SAS token, or SharedKey auth
   - Health check (filesystem/container existence & access check)
   - Read-only Delta table / `_delta_log` discovery
   - Bounded read-only query/preview execution
   - Graceful `disconnect()` & sanitized error reporting
   ═══════════════════════════════════════════════════════════════════════════ */

import { sanitizeErrorMessage } from '../credentialVault.js';
import { createProvenanceRecord } from '../../utils/provenance.js';
import { validateReadOnlyQuery } from './sqlGuard.js';
import {
    StructuredConnectorError,
    type ConnectorHealthResult,
    type EnterpriseConnectionConfig,
    type EnterpriseConnectorDriver,
    type EnterpriseSchemaMetadata,
    type EnterpriseTableMetadata,
    type ReadOnlyQueryRequest,
    type ReadOnlyQueryResult,
    type TenantContext,
} from './types.js';

export interface DeltaLakePathItem {
    name: string;
    isDirectory: boolean;
    contentLength?: number;
}

export interface DeltaLakeClientLike {
    checkHealth(fileSystemName: string): Promise<boolean>;
    listPaths(fileSystemName: string, prefix?: string, maxResults?: number): Promise<DeltaLakePathItem[]>;
}

export type DeltaLakeClientFactory = (options: {
    accountUrl: string;
    fileSystemName: string;
    credentials: Record<string, unknown>;
}) => Promise<DeltaLakeClientLike> | DeltaLakeClientLike;

const PRIVATE_OR_METADATA_HOST_PATTERNS = [
    /^localhost$/i,
    /^127\./,
    /^10\./,
    /^192\.168\./,
    /^172\.(1[6-9]|2\d|3[0-1])\./,
    /^169\.254\./,
    /^0\.0\.0\.0$/,
    /^::1$/,
    /^\[::1\]$/,
    /\.internal$/i,
    /\.local$/i,
];

export function validateDeltaLakeEndpoint(rawUrl: string, connectorId?: string): string {
    let parsed: URL;
    try {
        parsed = new URL(rawUrl.trim());
    } catch {
        throw new StructuredConnectorError(
            'INVALID_CONFIG',
            'Delta Lake endpoint must be a valid HTTPS URL.',
            { connectorId }
        );
    }

    if (parsed.protocol !== 'https:') {
        throw new StructuredConnectorError(
            'INVALID_CONFIG',
            'Delta Lake endpoint must use HTTPS.',
            { connectorId }
        );
    }

    const hostname = parsed.hostname.toLowerCase();
    for (const pattern of PRIVATE_OR_METADATA_HOST_PATTERNS) {
        if (pattern.test(hostname)) {
            throw new StructuredConnectorError(
                'INVALID_CONFIG',
                `Delta Lake endpoint host "${hostname}" is blocked by SSRF policy.`,
                { connectorId }
            );
        }
    }

    return parsed.origin;
}

async function defaultDeltaLakeFactory(options: {
    accountUrl: string;
    credentials: Record<string, unknown>;
}): Promise<DeltaLakeClientLike> {
    // @ts-expect-error optional runtime peer dependency
    const { DataLakeServiceClient, StorageSharedKeyCredential } = await import('@azure/storage-file-datalake');
    const { ClientSecretCredential } = await import('@azure/identity');
    let serviceClient: { getFileSystemClient(name: string): any };
    const { sasToken, accountName, accountKey, tenantId, clientId, clientSecret } =
        options.credentials;

    if (typeof sasToken === 'string' && sasToken.trim()) {
        const cleanSas = sasToken.trim().replace(/^\?/, '');
        serviceClient = new DataLakeServiceClient(`${options.accountUrl}?${cleanSas}`);
    } else if (
        typeof accountName === 'string' &&
        accountName.trim() &&
        typeof accountKey === 'string' &&
        accountKey.trim()
    ) {
        const sharedKey = new StorageSharedKeyCredential(accountName.trim(), accountKey.trim());
        serviceClient = new DataLakeServiceClient(options.accountUrl, sharedKey);
    } else if (
        typeof tenantId === 'string' &&
        tenantId.trim() &&
        typeof clientId === 'string' &&
        clientId.trim() &&
        typeof clientSecret === 'string' &&
        clientSecret.trim()
    ) {
        const aad = new ClientSecretCredential(tenantId.trim(), clientId.trim(), clientSecret.trim());
        serviceClient = new DataLakeServiceClient(options.accountUrl, aad);
    } else {
        throw new StructuredConnectorError(
            'INVALID_CONFIG',
            'Delta Lake requires sasToken, accountName+accountKey, or tenantId+clientId+clientSecret.'
        );
    }

    return {
        async checkHealth(fileSystemName: string): Promise<boolean> {
            const fsClient = serviceClient.getFileSystemClient(fileSystemName);
            return await fsClient.exists();
        },
        async listPaths(
            fileSystemName: string,
            prefix?: string,
            maxResults = 200
        ): Promise<DeltaLakePathItem[]> {
            const fsClient = serviceClient.getFileSystemClient(fileSystemName);
            const items: DeltaLakePathItem[] = [];
            for await (const item of fsClient.listPaths({ prefix, recursive: true })) {
                if (item.name) {
                    items.push({
                        name: item.name,
                        isDirectory: Boolean(item.isDirectory),
                        contentLength: item.contentLength,
                    });
                }
                if (items.length >= maxResults) break;
            }
            return items;
        },
    };
}

function isAuthErrorMessage(msg: string): boolean {
    const lower = msg.toLowerCase();
    return (
        lower.includes('authenticationfailed') ||
        lower.includes('authorizationfailure') ||
        lower.includes('invalidauthenticationinfo') ||
        lower.includes('401') ||
        lower.includes('403')
    );
}

export class DeltaLakeEnterpriseDriver implements EnterpriseConnectorDriver {
    public readonly type = 'delta_lake' as const;
    private active: {
        client: DeltaLakeClientLike;
        config: EnterpriseConnectionConfig;
        accountUrl: string;
        fileSystemName: string;
    } | null = null;
    private readonly clientFactory: DeltaLakeClientFactory;

    constructor(clientFactory: DeltaLakeClientFactory = defaultDeltaLakeFactory) {
        this.clientFactory = clientFactory;
    }

    async initialize(_config: EnterpriseConnectionConfig, _tenant: TenantContext): Promise<void> {
        // Initialization is performed during connect() with decrypted credentials.
    }

    async connect(
        config: EnterpriseConnectionConfig,
        credentials: Record<string, unknown>
    ): Promise<void> {
        const rawHost =
            config.host?.trim() ||
            (typeof credentials.accountUrl === 'string' ? credentials.accountUrl.trim() : '');
        if (!rawHost) {
            throw new StructuredConnectorError(
                'INVALID_CONFIG',
                'Delta Lake host (accountUrl) is required.',
                { connectorId: config.connectorId }
            );
        }

        const accountUrl = validateDeltaLakeEndpoint(rawHost, config.connectorId);
        const fileSystemName = config.databaseName?.trim() || 'delta';

        const client = await this.clientFactory({
            accountUrl,
            fileSystemName,
            credentials,
        });

        try {
            const exists = await client.checkHealth(fileSystemName);
            if (!exists) {
                throw new StructuredConnectorError(
                    'CONNECTION_FAILED',
                    `Delta Lake container/filesystem "${fileSystemName}" does not exist or is inaccessible.`,
                    { connectorId: config.connectorId }
                );
            }
            this.active = { client, config, accountUrl, fileSystemName };
        } catch (err) {
            if (err instanceof StructuredConnectorError) throw err;
            const safeMsg = sanitizeErrorMessage(err);
            throw new StructuredConnectorError(
                isAuthErrorMessage(safeMsg) ? 'UNAUTHORIZED' : 'CONNECTION_FAILED',
                `Delta Lake connection failed: ${safeMsg}`,
                { connectorId: config.connectorId, retryable: !isAuthErrorMessage(safeMsg) }
            );
        }
    }

    async healthCheck(_tenant: TenantContext): Promise<ConnectorHealthResult> {
        const started = Date.now();
        if (!this.active) {
            return {
                healthy: false,
                connectorId: 'unconnected',
                type: 'delta_lake',
                status: 'disconnected',
                checkedAt: new Date().toISOString(),
                latencyMs: Date.now() - started,
                limitations: ['Delta Lake client is not connected.'],
                errorCode: 'NOT_CONFIGURED',
                errorMessage: 'Delta Lake client is not connected.',
            };
        }

        const { client, config, fileSystemName } = this.active;
        try {
            const exists = await client.checkHealth(fileSystemName);
            return {
                healthy: exists,
                connectorId: config.connectorId,
                type: 'delta_lake',
                status: exists ? 'connected' : 'error',
                checkedAt: new Date().toISOString(),
                latencyMs: Date.now() - started,
                limitations: exists ? [] : ['Delta Lake container not found.'],
            };
        } catch (err) {
            return {
                healthy: false,
                connectorId: config.connectorId,
                type: 'delta_lake',
                status: 'error',
                checkedAt: new Date().toISOString(),
                latencyMs: Date.now() - started,
                limitations: ['Delta Lake health check failed.'],
                errorCode: 'CONNECTION_FAILED',
                errorMessage: sanitizeErrorMessage(err),
            };
        }
    }

    async discoverSchema(_tenant: TenantContext): Promise<EnterpriseSchemaMetadata> {
        if (!this.active) {
            throw new StructuredConnectorError(
                'CONNECTION_FAILED',
                'Delta Lake client is not connected.'
            );
        }

        const { client, config, fileSystemName } = this.active;
        try {
            const prefix = config.schemaName?.trim() || undefined;
            const paths = await client.listPaths(fileSystemName, prefix, 250);
            const deltaTables = new Set<string>();
            for (const item of paths) {
                const idx = item.name.indexOf('/_delta_log');
                if (idx > 0) {
                    deltaTables.add(item.name.slice(0, idx));
                }
            }

            const tables: EnterpriseTableMetadata[] = Array.from(deltaTables).map((tablePath) => ({
                databaseName: fileSystemName,
                schemaName: prefix ?? 'default',
                tableName: tablePath,
                columns: [
                    { name: '_delta_log', dataType: 'DELTA_TRANSACTION_LOG', nullable: false },
                ],
            }));

            return {
                connectorId: config.connectorId,
                type: 'delta_lake',
                discoveredAt: new Date().toISOString(),
                tables,
                limitations: [],
                provenance: createProvenanceRecord({
                    sourceType: 'database',
                    sourceId: config.connectorId,
                    sourceLabel: `DeltaLake:${fileSystemName}`,
                } as Parameters<typeof createProvenanceRecord>[0]),
            };
        } catch (err) {
            if (err instanceof StructuredConnectorError) throw err;
            throw new StructuredConnectorError(
                'QUERY_FAILED',
                `Delta Lake schema discovery failed: ${sanitizeErrorMessage(err)}`,
                { connectorId: config.connectorId }
            );
        }
    }

    async executeReadOnlyQuery(
        request: ReadOnlyQueryRequest,
        _tenant: TenantContext
    ): Promise<ReadOnlyQueryResult> {
        if (!this.active) {
            throw new StructuredConnectorError(
                'CONNECTION_FAILED',
                'Delta Lake client is not connected.'
            );
        }

        const { client, config, fileSystemName } = this.active;
        validateReadOnlyQuery(request, config.connectorId);
        const effectiveLimit = Math.min(
            request.maxRows ?? config.maxRows ?? 200,
            config.maxRows ?? 200,
            1000
        );
        const started = Date.now();

        try {
            const paths = await client.listPaths(
                fileSystemName,
                config.schemaName?.trim() || undefined,
                effectiveLimit
            );
            const rows = paths.slice(0, effectiveLimit).map((p) => ({
                name: p.name,
                isDirectory: p.isDirectory,
                contentLength: p.contentLength ?? 0,
            }));

            return {
                connectorId: config.connectorId,
                type: 'delta_lake',
                columns: ['name', 'isDirectory', 'contentLength'],
                rows,
                rowCount: rows.length,
                truncated: paths.length > effectiveLimit,
                latencyMs: Date.now() - started,
                limitations: [],
                executedAt: new Date().toISOString(),
                provenance: createProvenanceRecord({
                    sourceType: 'database',
                    sourceId: config.connectorId,
                    sourceLabel: `DeltaLake:${fileSystemName}`,
                } as Parameters<typeof createProvenanceRecord>[0]),
            };
        } catch (err) {
            if (err instanceof StructuredConnectorError) throw err;
            throw new StructuredConnectorError(
                'QUERY_FAILED',
                `Delta Lake query failed: ${sanitizeErrorMessage(err)}`,
                { connectorId: config.connectorId }
            );
        }
    }

    async disconnect(_tenant: TenantContext): Promise<void> {
        this.active = null;
    }
}
