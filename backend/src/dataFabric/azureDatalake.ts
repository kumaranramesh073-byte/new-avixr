/* ═══════════════════════════════════════════════════════════════════════════
   Q-Simutron — Genuine Azure Data Lake Storage Gen2 Connector
   Uses official `@azure/storage-file-datalake` + `@azure/identity`.
   Supports Entra ID ClientSecretCredential or SAS token. Zero fake docs.
   ═══════════════════════════════════════════════════════════════════════════ */

import { DataLakeServiceClient } from '@azure/storage-file-datalake';
import { ClientSecretCredential } from '@azure/identity';
import { sanitizeErrorMessage } from '../services/credentialVault.js';
import {
    validateHttpEndpointUrl,
    type ConnectorQueryResult,
    type ConnectorTestResult,
    type ResolvedConnectorConfig,
} from './types.js';

const PROTOCOL = 'Azure Data Lake Gen2 (@azure/storage-file-datalake)';

function normalizeAccountUrl(rawHost: string): string {
    const trimmed = rawHost.trim();
    if (!trimmed.includes('.') && !trimmed.startsWith('http')) {
        return `https://${trimmed}.dfs.core.windows.net`;
    }
    return validateHttpEndpointUrl(trimmed, 'Azure Data Lake account URL').origin;
}

function validateAzureConfig(cfg: ResolvedConnectorConfig): string[] {
    const missing: string[] = [];
    if (!cfg.host?.trim()) missing.push('host (ADLS Gen2 account URL or account name)');
    const hasSas = Boolean(cfg.credentials.sasToken);
    const hasSp = Boolean(
        cfg.credentials.tenantId && cfg.credentials.clientId && cfg.credentials.clientSecret
    );
    if (!hasSas && !hasSp) {
        missing.push('Entra ID credentials (tenantId, clientId, clientSecret) or sasToken');
    }
    return missing;
}

function buildDataLakeClient(cfg: ResolvedConnectorConfig): DataLakeServiceClient {
    const accountUrl = normalizeAccountUrl(cfg.host!);
    if (cfg.credentials.sasToken) {
        const sas = cfg.credentials.sasToken.replace(/^\?/, '');
        return new DataLakeServiceClient(`${accountUrl}?${sas}`);
    }
    const cred = new ClientSecretCredential(
        cfg.credentials.tenantId,
        cfg.credentials.clientId,
        cfg.credentials.clientSecret
    );
    return new DataLakeServiceClient(accountUrl, cred);
}

function classifyAzureError(err: unknown): 'Authentication Failed' | 'Connection Failed' {
    const msg = sanitizeErrorMessage(err).toLowerCase();
    const status = (err as { statusCode?: number })?.statusCode;
    if (
        status === 401 ||
        status === 403 ||
        msg.includes('aadsts') ||
        msg.includes('authentication') ||
        msg.includes('authorizationfailure') ||
        msg.includes('credential')
    ) {
        return 'Authentication Failed';
    }
    return 'Connection Failed';
}

export async function testAzureDataLakeConnection(cfg: ResolvedConnectorConfig): Promise<ConnectorTestResult> {
    const start = Date.now();
    const missing = validateAzureConfig(cfg);
    if (missing.length > 0) {
        return {
            connected: false,
            status: 'Not Configured',
            source: cfg.name,
            protocol: PROTOCOL,
            latencyMs: Date.now() - start,
            missingRequirements: missing,
            error: `Missing Azure Data Lake configuration: ${missing.join(', ')}`,
        };
    }

    try {
        const client = buildDataLakeClient(cfg);
        const filesystems: string[] = [];
        for await (const fsItem of client.listFileSystems()) {
            filesystems.push(fsItem.name);
            if (filesystems.length >= 20) break;
        }
        return {
            connected: true,
            status: 'Connected',
            source: cfg.name,
            protocol: PROTOCOL,
            latencyMs: Date.now() - start,
            recordCount: filesystems.length,
            serverInfo: {
                accountUrl: normalizeAccountUrl(cfg.host!),
                filesystems,
            },
        };
    } catch (err) {
        return {
            connected: false,
            status: classifyAzureError(err),
            source: cfg.name,
            protocol: PROTOCOL,
            latencyMs: Date.now() - start,
            error: sanitizeErrorMessage(err),
        };
    }
}

export async function queryAzureDataLake(
    cfg: ResolvedConnectorConfig,
    rawQuery: string
): Promise<ConnectorQueryResult> {
    const start = Date.now();
    const missing = validateAzureConfig(cfg);
    if (missing.length > 0) {
        return {
            connected: false,
            retrieved: false,
            status: 'Not Configured',
            source: cfg.name,
            protocol: PROTOCOL,
            latencyMs: Date.now() - start,
            rows: [],
            rowCount: 0,
            missingRequirements: missing,
            summary: `Azure Data Lake is Not Configured. Missing: ${missing.join(', ')}.`,
            error: `Missing Azure Data Lake configuration: ${missing.join(', ')}`,
        };
    }

    try {
        const client = buildDataLakeClient(cfg);
        const fsName = (cfg.databaseName || '').trim();
        if (!fsName) {
            const filesystems: Record<string, unknown>[] = [];
            for await (const fsItem of client.listFileSystems()) {
                filesystems.push({
                    filesystem: fsItem.name,
                    lastModified: fsItem.properties?.lastModified?.toISOString() ?? null,
                });
                if (filesystems.length >= 50) break;
            }
            return {
                connected: true,
                retrieved: true,
                status: 'Connected',
                source: cfg.name,
                protocol: PROTOCOL,
                latencyMs: Date.now() - start,
                columns: ['filesystem', 'lastModified'],
                rows: filesystems,
                rowCount: filesystems.length,
                summary: `Listed ${filesystems.length} ADLS Gen2 filesystem(s). Specify databaseName to inspect paths.`,
            };
        }

        const fsClient = client.getFileSystemClient(fsName);
        const pathPrefix = rawQuery.trim().startsWith('/') ? rawQuery.trim().slice(1) : '';
        const paths: Record<string, unknown>[] = [];
        for await (const item of fsClient.listPaths({ path: pathPrefix, recursive: false })) {
            paths.push({
                name: item.name,
                isDirectory: Boolean(item.isDirectory),
                contentLength: item.contentLength ?? 0,
                lastModified: item.lastModified ? new Date(item.lastModified).toISOString() : null,
            });
            if (paths.length >= 50) break;
        }
        return {
            connected: true,
            retrieved: true,
            status: 'Connected',
            source: cfg.name,
            protocol: PROTOCOL,
            latencyMs: Date.now() - start,
            columns: ['name', 'isDirectory', 'contentLength', 'lastModified'],
            rows: paths,
            rowCount: paths.length,
            summary: `Listed ${paths.length} path(s) in ADLS filesystem '${fsName}'.`,
        };
    } catch (err) {
        const msg = sanitizeErrorMessage(err);
        const status = classifyAzureError(err);
        return {
            connected: false,
            retrieved: false,
            status,
            source: cfg.name,
            protocol: PROTOCOL,
            latencyMs: Date.now() - start,
            rows: [],
            rowCount: 0,
            summary: `Azure Data Lake query failed (${status}): ${msg}`,
            error: msg,
        };
    }
}
