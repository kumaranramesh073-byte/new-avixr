/* ═══════════════════════════════════════════════════════════════════════════
   Q-Simutron — Genuine Enterprise Data Fabric Dispatcher
   Routes connection tests and live queries strictly to real official drivers
   and vendor APIs using encrypted org configs or backend env variables.
   ZERO AI simulation, ZERO fake records, ZERO silent mock fallbacks.
   ═══════════════════════════════════════════════════════════════════════════ */

import { supabaseAdmin } from '../middleware/auth.js';
import { decryptCredentials, sanitizeErrorMessage } from '../services/credentialVault.js';
import { testSnowflakeConnection, querySnowflake } from './snowflake.js';
import { testAzureDataLakeConnection, queryAzureDataLake } from './azureDatalake.js';
import { testBigQueryConnection, queryBigQuery } from './bigquery.js';
import { testDeltaLakeConnection, queryDeltaLake } from './deltalake.js';
import { testPostgresOrRedshiftConnection, queryPostgresOrRedshift } from './postgresRedshift.js';
import { testMongoConnection, queryMongo } from './mongodb.js';
import { testKafkaConnection, queryKafka } from './kafka.js';
import { testSapConnection, querySap } from './sapOdata.js';
import { testSalesforceConnection, querySalesforce } from './salesforce.js';
import { testWeaviateConnection, queryWeaviate } from './weaviate.js';
import {
    testOsiPiConnection,
    queryOsiPi,
    testMaximoConnection,
    queryMaximo,
} from './industrialRest.js';
import {
    CONNECTOR_CATALOG,
    getCatalogEntry,
    normalizeConnectorType,
    type ConnectorQueryResult,
    type ConnectorTestResult,
    type ConnectorType,
    type DataSourceType,
    type ResolvedConnectorConfig,
} from './types.js';

export type {
    ConnectorCatalogEntry,
    ConnectorQueryResult,
    ConnectorStatus,
    ConnectorTestResult,
    ConnectorType,
    DataSourceType,
    ResolvedConnectorConfig,
} from './types.js';
export { CONNECTOR_CATALOG, getCatalogEntry, normalizeConnectorType } from './types.js';

function resolveEnvConfig(type: ConnectorType): ResolvedConnectorConfig | null {
    const entry = getCatalogEntry(type);
    const name = entry?.name ?? type;

    switch (type) {
        case 'snowflake':
            if (!process.env.SNOWFLAKE_ACCOUNT) return null;
            return {
                name,
                type,
                host: process.env.SNOWFLAKE_ACCOUNT,
                databaseName: process.env.SNOWFLAKE_DATABASE,
                schemaName: process.env.SNOWFLAKE_SCHEMA,
                warehouse: process.env.SNOWFLAKE_WAREHOUSE,
                username: process.env.SNOWFLAKE_USERNAME,
                credentials: {
                    ...(process.env.SNOWFLAKE_PASSWORD ? { password: process.env.SNOWFLAKE_PASSWORD } : {}),
                    ...(process.env.SNOWFLAKE_PRIVATE_KEY ? { privateKey: process.env.SNOWFLAKE_PRIVATE_KEY } : {}),
                    ...(process.env.SNOWFLAKE_OAUTH_TOKEN ? { token: process.env.SNOWFLAKE_OAUTH_TOKEN } : {}),
                },
                metadata: { origin: 'env' },
            };
        case 'sap':
            if (!process.env.SAP_BASE_URL) return null;
            return {
                name,
                type,
                host: process.env.SAP_BASE_URL,
                schemaName: process.env.SAP_SERVICE_PATH,
                databaseName: process.env.SAP_CLIENT,
                username: process.env.SAP_USERNAME,
                credentials: {
                    ...(process.env.SAP_PASSWORD ? { password: process.env.SAP_PASSWORD } : {}),
                    ...(process.env.SAP_TOKEN_URL ? { tokenUrl: process.env.SAP_TOKEN_URL } : {}),
                    ...(process.env.SAP_CLIENT_ID ? { clientId: process.env.SAP_CLIENT_ID } : {}),
                    ...(process.env.SAP_CLIENT_SECRET ? { clientSecret: process.env.SAP_CLIENT_SECRET } : {}),
                },
                metadata: { origin: 'env' },
            };
        case 'azure':
            if (!process.env.AZURE_STORAGE_ACCOUNT_URL) return null;
            return {
                name,
                type,
                host: process.env.AZURE_STORAGE_ACCOUNT_URL,
                databaseName: process.env.AZURE_STORAGE_FILESYSTEM,
                credentials: {
                    ...(process.env.AZURE_TENANT_ID ? { tenantId: process.env.AZURE_TENANT_ID } : {}),
                    ...(process.env.AZURE_CLIENT_ID ? { clientId: process.env.AZURE_CLIENT_ID } : {}),
                    ...(process.env.AZURE_CLIENT_SECRET ? { clientSecret: process.env.AZURE_CLIENT_SECRET } : {}),
                    ...(process.env.AZURE_STORAGE_SAS_TOKEN ? { sasToken: process.env.AZURE_STORAGE_SAS_TOKEN } : {}),
                },
                metadata: { origin: 'env' },
            };
        case 'salesforce':
            if (!process.env.SALESFORCE_LOGIN_URL && !process.env.SALESFORCE_INSTANCE_URL) return null;
            return {
                name,
                type,
                host: process.env.SALESFORCE_INSTANCE_URL || process.env.SALESFORCE_LOGIN_URL,
                username: process.env.SALESFORCE_USERNAME,
                credentials: {
                    ...(process.env.SALESFORCE_CLIENT_ID ? { clientId: process.env.SALESFORCE_CLIENT_ID } : {}),
                    ...(process.env.SALESFORCE_CLIENT_SECRET ? { clientSecret: process.env.SALESFORCE_CLIENT_SECRET } : {}),
                    ...(process.env.SALESFORCE_PASSWORD ? { password: process.env.SALESFORCE_PASSWORD } : {}),
                    ...(process.env.SALESFORCE_ACCESS_TOKEN ? { accessToken: process.env.SALESFORCE_ACCESS_TOKEN } : {}),
                },
                metadata: { origin: 'env' },
            };
        case 'osi_pi':
            if (!process.env.OSI_PI_BASE_URL) return null;
            return {
                name,
                type,
                host: process.env.OSI_PI_BASE_URL,
                username: process.env.OSI_PI_USERNAME,
                credentials: {
                    ...(process.env.OSI_PI_PASSWORD ? { password: process.env.OSI_PI_PASSWORD } : {}),
                    ...(process.env.OSI_PI_BEARER_TOKEN ? { token: process.env.OSI_PI_BEARER_TOKEN } : {}),
                },
                metadata: { origin: 'env' },
            };
        case 'maximo':
            if (!process.env.MAXIMO_BASE_URL) return null;
            return {
                name,
                type,
                host: process.env.MAXIMO_BASE_URL,
                username: process.env.MAXIMO_USERNAME,
                credentials: {
                    ...(process.env.MAXIMO_API_KEY ? { apiKey: process.env.MAXIMO_API_KEY } : {}),
                    ...(process.env.MAXIMO_PASSWORD ? { password: process.env.MAXIMO_PASSWORD } : {}),
                },
                metadata: { origin: 'env' },
            };
        case 'bigquery':
            if (!process.env.BIGQUERY_PROJECT_ID) return null;
            return {
                name,
                type,
                databaseName: process.env.BIGQUERY_PROJECT_ID,
                credentials: {
                    ...(process.env.GOOGLE_APPLICATION_CREDENTIALS_JSON
                        ? { serviceAccountJson: process.env.GOOGLE_APPLICATION_CREDENTIALS_JSON }
                        : {}),
                },
                metadata: { origin: 'env' },
            };
        case 'deltalake':
            if (!process.env.DATABRICKS_HOST) return null;
            return {
                name,
                type,
                host: process.env.DATABRICKS_HOST,
                warehouse: process.env.DATABRICKS_WAREHOUSE_ID,
                databaseName: process.env.DATABRICKS_CATALOG,
                schemaName: process.env.DATABRICKS_SCHEMA,
                credentials: {
                    ...(process.env.DATABRICKS_TOKEN ? { token: process.env.DATABRICKS_TOKEN } : {}),
                },
                metadata: { origin: 'env' },
            };
        case 'kafka':
            if (!process.env.KAFKA_BROKERS) return null;
            return {
                name,
                type,
                host: process.env.KAFKA_BROKERS,
                username: process.env.KAFKA_USERNAME,
                credentials: {
                    ...(process.env.KAFKA_PASSWORD ? { password: process.env.KAFKA_PASSWORD } : {}),
                    ...(process.env.KAFKA_SASL_MECHANISM ? { saslMechanism: process.env.KAFKA_SASL_MECHANISM } : {}),
                    ...(process.env.KAFKA_SSL ? { ssl: process.env.KAFKA_SSL } : {}),
                },
                metadata: { origin: 'env' },
            };
        case 'redshift':
            if (!process.env.REDSHIFT_HOST) return null;
            return {
                name,
                type,
                host: process.env.REDSHIFT_HOST,
                port: process.env.REDSHIFT_PORT ? Number(process.env.REDSHIFT_PORT) : 5439,
                databaseName: process.env.REDSHIFT_DATABASE,
                username: process.env.REDSHIFT_USER,
                credentials: {
                    ...(process.env.REDSHIFT_PASSWORD ? { password: process.env.REDSHIFT_PASSWORD } : {}),
                },
                metadata: { origin: 'env' },
            };
        case 'postgres':
            if (!process.env.POSTGRES_HOST && !process.env.POSTGRES_CONNECTOR_URL) return null;
            return {
                name,
                type,
                host: process.env.POSTGRES_HOST,
                port: process.env.POSTGRES_PORT ? Number(process.env.POSTGRES_PORT) : 5432,
                databaseName: process.env.POSTGRES_DB,
                username: process.env.POSTGRES_USER,
                credentials: {
                    ...(process.env.POSTGRES_CONNECTOR_URL ? { connectionString: process.env.POSTGRES_CONNECTOR_URL } : {}),
                    ...(process.env.POSTGRES_PASSWORD ? { password: process.env.POSTGRES_PASSWORD } : {}),
                },
                metadata: { origin: 'env' },
            };
        case 'mongodb':
            if (!process.env.MONGODB_URI) return null;
            return {
                name,
                type,
                databaseName: process.env.MONGODB_DATABASE,
                credentials: { connectionString: process.env.MONGODB_URI },
                metadata: { origin: 'env' },
            };
        case 'weaviate':
            if (!process.env.WEAVIATE_URL) return null;
            return {
                name,
                type,
                host: process.env.WEAVIATE_URL,
                credentials: {
                    ...(process.env.WEAVIATE_API_KEY ? { apiKey: process.env.WEAVIATE_API_KEY } : {}),
                },
                metadata: { origin: 'env' },
            };
        default:
            return null;
    }
}

export function rowToResolvedConfig(row: Record<string, any>): ResolvedConnectorConfig | null {
    const type = normalizeConnectorType(row.source_type || row.name);
    if (!type) return null;
    let credentials: Record<string, string> = {};
    try {
        credentials = decryptCredentials(row.encrypted_credentials);
    } catch (err) {
        console.error('[DataFabric] Credential decryption failed:', sanitizeErrorMessage(err));
        credentials = {};
    }

    return {
        id: row.id,
        organizationId: row.organization_id,
        name: row.name,
        type,
        host: row.host || undefined,
        port: typeof row.port === 'number' ? row.port : undefined,
        databaseName: row.database_name || undefined,
        schemaName: row.schema_name || undefined,
        warehouse: row.warehouse || undefined,
        username: row.username || undefined,
        credentials,
        metadata: (row.metadata as Record<string, unknown>) || {},
    };
}

export async function testConnectorConnection(cfg: ResolvedConnectorConfig): Promise<ConnectorTestResult> {
    switch (cfg.type) {
        case 'snowflake':
            return await testSnowflakeConnection(cfg);
        case 'sap':
            return await testSapConnection(cfg);
        case 'azure':
            return await testAzureDataLakeConnection(cfg);
        case 'salesforce':
            return await testSalesforceConnection(cfg);
        case 'osi_pi':
            return await testOsiPiConnection(cfg);
        case 'maximo':
            return await testMaximoConnection(cfg);
        case 'bigquery':
            return await testBigQueryConnection(cfg);
        case 'deltalake':
            return await testDeltaLakeConnection(cfg);
        case 'kafka':
            return await testKafkaConnection(cfg);
        case 'redshift':
        case 'postgres':
            return await testPostgresOrRedshiftConnection(cfg);
        case 'mongodb':
            return await testMongoConnection(cfg);
        case 'weaviate':
            return await testWeaviateConnection(cfg);
    }
}

export async function executeConnectorQuery(
    cfg: ResolvedConnectorConfig,
    query: string
): Promise<ConnectorQueryResult> {
    switch (cfg.type) {
        case 'snowflake':
            return await querySnowflake(cfg, query);
        case 'sap':
            return await querySap(cfg, query);
        case 'azure':
            return await queryAzureDataLake(cfg, query);
        case 'salesforce':
            return await querySalesforce(cfg, query);
        case 'osi_pi':
            return await queryOsiPi(cfg, query);
        case 'maximo':
            return await queryMaximo(cfg, query);
        case 'bigquery':
            return await queryBigQuery(cfg, query);
        case 'deltalake':
            return await queryDeltaLake(cfg, query);
        case 'kafka':
            return await queryKafka(cfg, query);
        case 'redshift':
        case 'postgres':
            return await queryPostgresOrRedshift(cfg, query);
        case 'mongodb':
            return await queryMongo(cfg, query);
        case 'weaviate':
            return await queryWeaviate(cfg, query);
    }
}

export async function resolveOrgConnector(
    organizationId: string,
    type: ConnectorType
): Promise<ResolvedConnectorConfig | null> {
    const entry = getCatalogEntry(type);
    const matchTypes = [type, entry?.name || type];

    const { data } = await supabaseAdmin
        .from('data_source_configs')
        .select('*')
        .eq('organization_id', organizationId)
        .order('updated_at', { ascending: false });

    const matchedRow = (data ?? []).find((row: Record<string, any>) => {
        const normalized = normalizeConnectorType(row.source_type || row.name);
        return normalized === type || matchTypes.includes(String(row.source_type || ''));
    });

    if (matchedRow) {
        return rowToResolvedConfig(matchedRow);
    }

    return resolveEnvConfig(type);
}

export async function listConnectedOrgSources(organizationId: string): Promise<string[]> {
    const { data } = await supabaseAdmin
        .from('data_source_configs')
        .select('name, source_type, status')
        .eq('organization_id', organizationId)
        .eq('status', 'connected');

    const dbSources = (data ?? [])
        .map((r: { source_type?: string; name?: string }) => normalizeConnectorType(r.source_type || r.name || ''))
        .filter((x): x is ConnectorType => Boolean(x));

    const envSources = CONNECTOR_CATALOG
        .map(c => c.type)
        .filter(t => resolveEnvConfig(t) !== null);

    return Array.from(new Set([...dbSources, ...envSources]));
}

export async function fetchFromDataFabric(
    source: DataSourceType,
    query: string,
    organizationId?: string
): Promise<ConnectorQueryResult> {
    const normalized = normalizeConnectorType(source);
    if (!normalized) {
        return {
            connected: false,
            retrieved: false,
            status: 'Not Configured',
            source: String(source || 'unconfigured'),
            protocol: 'None',
            latencyMs: 0,
            rows: [],
            rowCount: 0,
            summary: `Connector '${source}' is not a configured live integration. Configure a real enterprise connector in Data Integrations to retrieve actual records.`,
            missingRequirements: ['Configured enterprise connector credentials in Data Integrations'],
        };
    }

    const entry = getCatalogEntry(normalized);
    const resolved = organizationId
        ? await resolveOrgConnector(organizationId, normalized).catch(() => resolveEnvConfig(normalized))
        : resolveEnvConfig(normalized);

    if (!resolved) {
        const reqs = entry?.requiredConfigFields.map(f => f.key) ?? [];
        return {
            connected: false,
            retrieved: false,
            status: 'Not Configured',
            source: entry?.name ?? normalized,
            protocol: entry?.protocol ?? 'Unknown',
            latencyMs: 0,
            rows: [],
            rowCount: 0,
            missingRequirements: reqs,
            summary: `${entry?.name ?? normalized} is Not Configured for this workspace. Required configuration: ${reqs.join(', ')}. No simulated or fabricated data was generated.`,
        };
    }

    return await executeConnectorQuery(resolved, query);
}
