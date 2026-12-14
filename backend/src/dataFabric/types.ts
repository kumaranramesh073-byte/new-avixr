/* ═══════════════════════════════════════════════════════════════════════════
   Q-Simutron — Enterprise Connector Types, Catalog & Validation
   Defines every supported integration, exact credential requirements, and
   honest connection state machine (no simulated/fake connection states).
   ═══════════════════════════════════════════════════════════════════════════ */

export type ConnectorType =
    | 'snowflake'
    | 'sap'
    | 'azure'
    | 'salesforce'
    | 'osi_pi'
    | 'maximo'
    | 'bigquery'
    | 'deltalake'
    | 'kafka'
    | 'redshift'
    | 'postgres'
    | 'mongodb'
    | 'weaviate';

// Legacy aliases preserved only to translate step metadata cleanly (never simulated)
export type DataSourceType = ConnectorType | string;

export type ConnectorStatus =
    | 'Not Configured'
    | 'Not Connected'
    | 'Connected'
    | 'Authentication Failed'
    | 'Connection Failed'
    | 'Query Failed';

export interface ResolvedConnectorConfig {
    id?: string;
    organizationId?: string;
    name: string;
    type: ConnectorType;
    host?: string;
    port?: number;
    databaseName?: string;
    schemaName?: string;
    warehouse?: string;
    username?: string;
    credentials: Record<string, string>;
    metadata: Record<string, unknown>;
}

export interface ConnectorTestResult {
    connected: boolean;
    status: ConnectorStatus;
    source: string;
    protocol: string;
    latencyMs: number;
    serverInfo?: Record<string, unknown>;
    recordCount?: number;
    missingRequirements?: string[];
    error?: string;
}

export interface ConnectorQueryResult {
    connected: boolean;
    retrieved: boolean;
    status: ConnectorStatus;
    source: string;
    protocol: string;
    latencyMs: number;
    columns?: string[];
    rows: Record<string, unknown>[];
    rowCount: number;
    summary: string;
    missingRequirements?: string[];
    error?: string;
}

export interface ConnectorCatalogEntry {
    type: ConnectorType;
    name: string;
    category: string;
    protocol: string;
    sdkOrApi: string;
    authMethods: string[];
    defaultPort?: number;
    requiredConfigFields: Array<{
        key: string;
        label: string;
        target: 'host' | 'port' | 'databaseName' | 'schemaName' | 'warehouse' | 'username' | 'credential';
        secret?: boolean;
        placeholder?: string;
    }>;
    envVars: string[];
}

export const CONNECTOR_CATALOG: ConnectorCatalogEntry[] = [
    {
        type: 'snowflake',
        name: 'Snowflake',
        category: 'Data Warehouse',
        protocol: 'Snowflake SQL Wire / REST',
        sdkOrApi: 'snowflake-sdk (Official Node.js Driver)',
        authMethods: ['Username + Password', 'Key-Pair JWT (SNOWFLAKE_JWT)', 'OAuth Bearer Token'],
        requiredConfigFields: [
            { key: 'host', label: 'Account Identifier / Host', target: 'host', placeholder: 'xy12345.us-east-1.snowflakecomputing.com' },
            { key: 'username', label: 'Username', target: 'username', placeholder: 'SVC_QSIMUTRON' },
            { key: 'databaseName', label: 'Database', target: 'databaseName', placeholder: 'ANALYTICS_DB' },
            { key: 'schemaName', label: 'Schema', target: 'schemaName', placeholder: 'PUBLIC' },
            { key: 'warehouse', label: 'Warehouse', target: 'warehouse', placeholder: 'COMPUTE_WH' },
            { key: 'password', label: 'Password (or use Private Key / OAuth)', target: 'credential', secret: true, placeholder: 'Optional if privateKey or token set' },
            { key: 'privateKey', label: 'RSA Private Key PEM (Key-Pair Auth)', target: 'credential', secret: true, placeholder: '-----BEGIN PRIVATE KEY-----...' },
        ],
        envVars: ['SNOWFLAKE_ACCOUNT', 'SNOWFLAKE_USERNAME', 'SNOWFLAKE_PASSWORD', 'SNOWFLAKE_PRIVATE_KEY', 'SNOWFLAKE_DATABASE', 'SNOWFLAKE_WAREHOUSE'],
    },
    {
        type: 'sap',
        name: 'SAP S/4HANA',
        category: 'ERP System',
        protocol: 'SAP OData v2/v4 REST',
        sdkOrApi: 'Official SAP Gateway OData REST API',
        authMethods: ['Basic Auth (Username + Password)', 'OAuth2 Client Credentials'],
        requiredConfigFields: [
            { key: 'host', label: 'SAP Base URL', target: 'host', placeholder: 'https://sap-s4.company.com:44300' },
            { key: 'schemaName', label: 'OData Service Path', target: 'schemaName', placeholder: '/sap/opu/odata/sap/API_BUSINESS_PARTNER' },
            { key: 'databaseName', label: 'SAP Client (optional)', target: 'databaseName', placeholder: '100' },
            { key: 'username', label: 'Username (Basic Auth)', target: 'username', placeholder: 'SAP_RFC_USER' },
            { key: 'password', label: 'Password / Secret', target: 'credential', secret: true, placeholder: 'SAP password or clientSecret' },
        ],
        envVars: ['SAP_BASE_URL', 'SAP_SERVICE_PATH', 'SAP_USERNAME', 'SAP_PASSWORD', 'SAP_CLIENT', 'SAP_TOKEN_URL', 'SAP_CLIENT_ID', 'SAP_CLIENT_SECRET'],
    },
    {
        type: 'azure',
        name: 'Azure Data Lake',
        category: 'Cloud Storage',
        protocol: 'ADLS Gen2 DFS REST API',
        sdkOrApi: '@azure/storage-file-datalake + @azure/identity',
        authMethods: ['Microsoft Entra ID ClientSecretCredential', 'SAS URL / SAS Token'],
        requiredConfigFields: [
            { key: 'host', label: 'Account URL or Account Name', target: 'host', placeholder: 'https://mystorage.dfs.core.windows.net' },
            { key: 'databaseName', label: 'Filesystem / Container', target: 'databaseName', placeholder: 'enterprise-lake' },
            { key: 'tenantId', label: 'Entra Tenant ID', target: 'credential', placeholder: 'xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx' },
            { key: 'clientId', label: 'Client / App ID', target: 'credential', placeholder: 'xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx' },
            { key: 'clientSecret', label: 'Client Secret (or SAS Token)', target: 'credential', secret: true, placeholder: 'Azure App Client Secret' },
        ],
        envVars: ['AZURE_STORAGE_ACCOUNT_URL', 'AZURE_STORAGE_FILESYSTEM', 'AZURE_TENANT_ID', 'AZURE_CLIENT_ID', 'AZURE_CLIENT_SECRET', 'AZURE_STORAGE_SAS_TOKEN'],
    },
    {
        type: 'salesforce',
        name: 'Salesforce CRM',
        category: 'CRM Platform',
        protocol: 'Salesforce OAuth2 + REST SOQL API v61.0',
        sdkOrApi: 'Official Salesforce REST & SOQL API',
        authMethods: ['OAuth2 Client Credentials', 'OAuth2 Password + Security Token', 'Instance URL + Access Token'],
        requiredConfigFields: [
            { key: 'host', label: 'Login / Instance URL', target: 'host', placeholder: 'https://your-domain.my.salesforce.com' },
            { key: 'clientId', label: 'Connected App Client ID', target: 'credential', placeholder: '3MVG9...' },
            { key: 'clientSecret', label: 'Connected App Client Secret', target: 'credential', secret: true },
            { key: 'username', label: 'Salesforce Username (for Password grant)', target: 'username', placeholder: 'integration@company.com' },
            { key: 'password', label: 'Password + Security Token (or Access Token)', target: 'credential', secret: true },
        ],
        envVars: ['SALESFORCE_LOGIN_URL', 'SALESFORCE_CLIENT_ID', 'SALESFORCE_CLIENT_SECRET', 'SALESFORCE_USERNAME', 'SALESFORCE_PASSWORD', 'SALESFORCE_ACCESS_TOKEN'],
    },
    {
        type: 'osi_pi',
        name: 'OSI PI Historian',
        category: 'Time Series',
        protocol: 'AVEVA PI Web API REST',
        sdkOrApi: 'Official AVEVA PI Web API REST',
        authMethods: ['Basic Auth', 'Bearer Token'],
        requiredConfigFields: [
            { key: 'host', label: 'PI Web API Base URL', target: 'host', placeholder: 'https://piwebapi.plant.local/piwebapi' },
            { key: 'username', label: 'Username (Basic Auth)', target: 'username' },
            { key: 'password', label: 'Password or Bearer Token', target: 'credential', secret: true },
        ],
        envVars: ['OSI_PI_BASE_URL', 'OSI_PI_USERNAME', 'OSI_PI_PASSWORD', 'OSI_PI_BEARER_TOKEN'],
    },
    {
        type: 'maximo',
        name: 'IBM Maximo',
        category: 'Asset Mgmt',
        protocol: 'Maximo OSLC / REST API',
        sdkOrApi: 'Official IBM Maximo REST API',
        authMethods: ['API Key (apikey header)', 'MAXAUTH Basic Credentials'],
        requiredConfigFields: [
            { key: 'host', label: 'Maximo Base URL', target: 'host', placeholder: 'https://maximo.company.com/maximo' },
            { key: 'apiKey', label: 'Maximo API Key', target: 'credential', secret: true },
            { key: 'username', label: 'Username (if using MAXAUTH)', target: 'username' },
            { key: 'password', label: 'Password (if using MAXAUTH)', target: 'credential', secret: true },
        ],
        envVars: ['MAXIMO_BASE_URL', 'MAXIMO_API_KEY', 'MAXIMO_USERNAME', 'MAXIMO_PASSWORD'],
    },
    {
        type: 'bigquery',
        name: 'Google BigQuery',
        category: 'Analytics',
        protocol: 'BigQuery API v2',
        sdkOrApi: '@google-cloud/bigquery (Official Google Cloud SDK)',
        authMethods: ['GCP Service Account JSON Key'],
        requiredConfigFields: [
            { key: 'databaseName', label: 'GCP Project ID', target: 'databaseName', placeholder: 'my-gcp-project-id' },
            { key: 'serviceAccountJson', label: 'Service Account JSON Key', target: 'credential', secret: true, placeholder: '{"type":"service_account",...}' },
        ],
        envVars: ['BIGQUERY_PROJECT_ID', 'GOOGLE_APPLICATION_CREDENTIALS_JSON'],
    },
    {
        type: 'deltalake',
        name: 'Delta Lake',
        category: 'Data Lakehouse',
        protocol: 'Databricks SQL Statement Execution API 2.0',
        sdkOrApi: 'Official Databricks SQL & Unity Catalog REST API',
        authMethods: ['Databricks Personal Access Token (PAT) / OAuth Bearer'],
        requiredConfigFields: [
            { key: 'host', label: 'Databricks Workspace URL', target: 'host', placeholder: 'https://adb-1234567890.12.azuredatabricks.net' },
            { key: 'warehouse', label: 'SQL Warehouse ID', target: 'warehouse', placeholder: '1a2b3c4d5e6f7890' },
            { key: 'databaseName', label: 'Catalog (optional)', target: 'databaseName', placeholder: 'main' },
            { key: 'schemaName', label: 'Schema (optional)', target: 'schemaName', placeholder: 'default' },
            { key: 'token', label: 'Personal Access Token / OAuth Token', target: 'credential', secret: true, placeholder: 'dapi...' },
        ],
        envVars: ['DATABRICKS_HOST', 'DATABRICKS_WAREHOUSE_ID', 'DATABRICKS_TOKEN', 'DATABRICKS_CATALOG', 'DATABRICKS_SCHEMA'],
    },
    {
        type: 'kafka',
        name: 'Apache Kafka',
        category: 'Event Streaming',
        protocol: 'Kafka Binary Wire Protocol',
        sdkOrApi: 'kafkajs (Official Kafka Node Client)',
        authMethods: ['Plaintext / TLS', 'SASL PLAIN / SCRAM-SHA-256 / SCRAM-SHA-512'],
        defaultPort: 9092,
        requiredConfigFields: [
            { key: 'host', label: 'Bootstrap Brokers (comma-separated host:port)', target: 'host', placeholder: 'broker1.example.com:9092,broker2.example.com:9092' },
            { key: 'username', label: 'SASL Username (optional)', target: 'username' },
            { key: 'password', label: 'SASL Password (optional)', target: 'credential', secret: true },
            { key: 'saslMechanism', label: 'SASL Mechanism (plain / scram-sha-256 / scram-sha-512)', target: 'credential', placeholder: 'plain' },
        ],
        envVars: ['KAFKA_BROKERS', 'KAFKA_USERNAME', 'KAFKA_PASSWORD', 'KAFKA_SASL_MECHANISM', 'KAFKA_SSL'],
    },
    {
        type: 'redshift',
        name: 'AWS Redshift',
        category: 'Data Warehouse',
        protocol: 'PostgreSQL Wire Protocol (TLS)',
        sdkOrApi: 'pg (Official PostgreSQL Wire Driver for Redshift)',
        authMethods: ['Database Username + Password'],
        defaultPort: 5439,
        requiredConfigFields: [
            { key: 'host', label: 'Redshift Cluster Endpoint', target: 'host', placeholder: 'cluster.xxxx.us-east-1.redshift.amazonaws.com' },
            { key: 'port', label: 'Port', target: 'port', placeholder: '5439' },
            { key: 'databaseName', label: 'Database Name', target: 'databaseName', placeholder: 'dev' },
            { key: 'username', label: 'Username', target: 'username', placeholder: 'awsuser' },
            { key: 'password', label: 'Password', target: 'credential', secret: true },
        ],
        envVars: ['REDSHIFT_HOST', 'REDSHIFT_PORT', 'REDSHIFT_DATABASE', 'REDSHIFT_USER', 'REDSHIFT_PASSWORD'],
    },
    {
        type: 'postgres',
        name: 'PostgreSQL',
        category: 'SQL Database',
        protocol: 'PostgreSQL Wire Protocol',
        sdkOrApi: 'pg (Official Node PostgreSQL Driver)',
        authMethods: ['Connection String / Username + Password'],
        defaultPort: 5432,
        requiredConfigFields: [
            { key: 'host', label: 'Host (or Connection URI)', target: 'host', placeholder: 'db.company.com' },
            { key: 'port', label: 'Port', target: 'port', placeholder: '5432' },
            { key: 'databaseName', label: 'Database', target: 'databaseName', placeholder: 'postgres' },
            { key: 'username', label: 'Username', target: 'username', placeholder: 'postgres' },
            { key: 'password', label: 'Password (or connectionString credential)', target: 'credential', secret: true },
        ],
        envVars: ['DATABASE_URL', 'POSTGRES_HOST', 'POSTGRES_PORT', 'POSTGRES_DB', 'POSTGRES_USER', 'POSTGRES_PASSWORD'],
    },
    {
        type: 'mongodb',
        name: 'MongoDB Atlas',
        category: 'Document Store',
        protocol: 'MongoDB Wire Protocol',
        sdkOrApi: 'mongodb (Official Node.js Driver)',
        authMethods: ['MongoDB Connection URI (SCRAM / TLS / X.509)'],
        defaultPort: 27017,
        requiredConfigFields: [
            { key: 'connectionString', label: 'MongoDB Connection URI', target: 'credential', secret: true, placeholder: 'mongodb+srv://user:pass@cluster.mongodb.net/db' },
            { key: 'databaseName', label: 'Database Name', target: 'databaseName', placeholder: 'enterprise' },
        ],
        envVars: ['MONGODB_URI', 'MONGODB_DATABASE'],
    },
    {
        type: 'weaviate',
        name: 'Weaviate',
        category: 'Vector Database',
        protocol: 'Weaviate REST & GraphQL v1',
        sdkOrApi: 'Official Weaviate v1 REST & GraphQL API',
        authMethods: ['Bearer API Key', 'Anonymous / Open Endpoint'],
        requiredConfigFields: [
            { key: 'host', label: 'Weaviate Cluster URL', target: 'host', placeholder: 'https://my-cluster.weaviate.network' },
            { key: 'apiKey', label: 'API Key (if auth enabled)', target: 'credential', secret: true },
        ],
        envVars: ['WEAVIATE_URL', 'WEAVIATE_API_KEY'],
    },
];

const TYPE_ALIASES: Record<string, ConnectorType> = {
    snowflake: 'snowflake',
    sap: 'sap',
    'sap s/4hana': 'sap',
    'sap hana': 'sap',
    azure: 'azure',
    'azure data lake': 'azure',
    adls: 'azure',
    salesforce: 'salesforce',
    'salesforce crm': 'salesforce',
    osi_pi: 'osi_pi',
    'osi pi': 'osi_pi',
    'osi pi historian': 'osi_pi',
    maximo: 'maximo',
    'ibm maximo': 'maximo',
    bigquery: 'bigquery',
    'google bigquery': 'bigquery',
    deltalake: 'deltalake',
    'delta lake': 'deltalake',
    databricks: 'deltalake',
    kafka: 'kafka',
    'apache kafka': 'kafka',
    redshift: 'redshift',
    'aws redshift': 'redshift',
    postgres: 'postgres',
    postgresql: 'postgres',
    mongodb: 'mongodb',
    'mongodb atlas': 'mongodb',
    weaviate: 'weaviate',
};

export function normalizeConnectorType(raw: string): ConnectorType | null {
    const key = (raw || '').trim().toLowerCase();
    return TYPE_ALIASES[key] ?? null;
}

export function getCatalogEntry(typeOrName: string): ConnectorCatalogEntry | undefined {
    const normalized = normalizeConnectorType(typeOrName);
    if (!normalized) return undefined;
    return CONNECTOR_CATALOG.find(c => c.type === normalized);
}

/**
 * Ensures ad-hoc or AI-suggested SQL only performs read-only queries against external warehouses.
 */
export function assertReadOnlySql(sql: string): string {
    const trimmed = sql.trim();
    if (!trimmed) {
        throw new Error('SQL query cannot be empty');
    }
    if (trimmed.includes(';') && trimmed.replace(/;\s*$/, '').includes(';')) {
        throw new Error('Multi-statement SQL queries are rejected for security');
    }
    const cleanNoTrailing = trimmed.replace(/;\s*$/, '');
    if (!/^(SELECT|WITH|SHOW|DESCRIBE|DESC|EXPLAIN)\b/i.test(cleanNoTrailing)) {
        throw new Error('Only read-only SQL statements (SELECT, WITH, SHOW, DESCRIBE, EXPLAIN) are permitted');
    }
    if (/\b(INSERT|UPDATE|DELETE|DROP|ALTER|TRUNCATE|CREATE|REPLACE|GRANT|REVOKE|MERGE|CALL|EXEC)\b/i.test(cleanNoTrailing)) {
        throw new Error('Write/DDL SQL keywords are prohibited on enterprise connectors');
    }
    return cleanNoTrailing;
}

export function validateHttpEndpointUrl(rawUrl: string, label: string): URL {
    const normalized = rawUrl.trim().startsWith('http') ? rawUrl.trim() : `https://${rawUrl.trim()}`;
    let parsed: URL;
    try {
        parsed = new URL(normalized);
    } catch {
        throw new Error(`Invalid ${label} URL format`);
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        throw new Error(`${label} must use http:// or https://`);
    }
    return parsed;
}
