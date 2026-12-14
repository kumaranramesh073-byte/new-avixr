/* ═══════════════════════════════════════════════════════════════════════════
   Q-Simutron — Genuine MongoDB Atlas / MongoDB Connector
   Uses official `mongodb` Node.js driver. Zero fake documents.
   ═══════════════════════════════════════════════════════════════════════════ */

import { MongoClient } from 'mongodb';
import { sanitizeErrorMessage } from '../services/credentialVault.js';
import type {
    ConnectorQueryResult,
    ConnectorTestResult,
    ResolvedConnectorConfig,
} from './types.js';

const PROTOCOL = 'MongoDB Wire Protocol (mongodb)';
const TIMEOUT_MS = 8_000;

function resolveMongoUri(cfg: ResolvedConnectorConfig): string | null {
    if (cfg.credentials.connectionString) return cfg.credentials.connectionString.trim();
    if (cfg.host?.trim()) {
        const rawHost = cfg.host.trim();
        if (/^mongodb(\+srv)?:\/\//i.test(rawHost)) return rawHost;
        const user = cfg.username ? encodeURIComponent(cfg.username) : '';
        const pass = cfg.credentials.password ? `:${encodeURIComponent(cfg.credentials.password)}` : '';
        const auth = user ? `${user}${pass}@` : '';
        const port = cfg.port ? `:${cfg.port}` : '';
        const db = cfg.databaseName ? `/${encodeURIComponent(cfg.databaseName)}` : '';
        return `mongodb://${auth}${rawHost}${port}${db}`;
    }
    return null;
}

function validateMongoConfig(cfg: ResolvedConnectorConfig): string[] {
    const uri = resolveMongoUri(cfg);
    if (!uri) return ['connectionString (mongodb+srv://...) or host'];
    return [];
}

function classifyMongoError(err: unknown): 'Authentication Failed' | 'Connection Failed' {
    const msg = sanitizeErrorMessage(err).toLowerCase();
    if (msg.includes('authentication failed') || msg.includes('auth') || msg.includes('bad auth')) {
        return 'Authentication Failed';
    }
    return 'Connection Failed';
}

export async function testMongoConnection(cfg: ResolvedConnectorConfig): Promise<ConnectorTestResult> {
    const start = Date.now();
    const missing = validateMongoConfig(cfg);
    if (missing.length > 0) {
        return {
            connected: false,
            status: 'Not Configured',
            source: cfg.name,
            protocol: PROTOCOL,
            latencyMs: Date.now() - start,
            missingRequirements: missing,
            error: `Missing MongoDB configuration: ${missing.join(', ')}`,
        };
    }

    const uri = resolveMongoUri(cfg)!;
    const client = new MongoClient(uri, {
        serverSelectionTimeoutMS: TIMEOUT_MS,
        connectTimeoutMS: TIMEOUT_MS,
    });

    try {
        await client.connect();
        const db = client.db(cfg.databaseName || undefined);
        await db.command({ ping: 1 });
        const collections = await db.listCollections().toArray();
        return {
            connected: true,
            status: 'Connected',
            source: cfg.name,
            protocol: PROTOCOL,
            latencyMs: Date.now() - start,
            recordCount: collections.length,
            serverInfo: {
                database: db.databaseName,
                collections: collections.slice(0, 15).map(c => c.name),
            },
        };
    } catch (err) {
        return {
            connected: false,
            status: classifyMongoError(err),
            source: cfg.name,
            protocol: PROTOCOL,
            latencyMs: Date.now() - start,
            error: sanitizeErrorMessage(err),
        };
    } finally {
        await client.close().catch(() => {});
    }
}

export async function queryMongo(
    cfg: ResolvedConnectorConfig,
    rawQuery: string
): Promise<ConnectorQueryResult> {
    const start = Date.now();
    const missing = validateMongoConfig(cfg);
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
            summary: `MongoDB is Not Configured. Missing: ${missing.join(', ')}.`,
            error: `Missing MongoDB configuration: ${missing.join(', ')}`,
        };
    }

    const uri = resolveMongoUri(cfg)!;
    const client = new MongoClient(uri, {
        serverSelectionTimeoutMS: TIMEOUT_MS,
        connectTimeoutMS: TIMEOUT_MS,
    });

    try {
        await client.connect();
        const db = client.db(cfg.databaseName || undefined);
        const trimmed = rawQuery.trim();

        // If no JSON/collection spec provided or 'collections' requested, list actual collections
        if (!trimmed || /^collections$/i.test(trimmed)) {
            const cols = await db.listCollections().toArray();
            const rows = cols.map(c => ({ collection: c.name, type: c.type || 'collection' }));
            return {
                connected: true,
                retrieved: true,
                status: 'Connected',
                source: cfg.name,
                protocol: PROTOCOL,
                latencyMs: Date.now() - start,
                columns: ['collection', 'type'],
                rows,
                rowCount: rows.length,
                summary: `Listed ${rows.length} collection(s) in MongoDB database '${db.databaseName}'.`,
            };
        }

        let collectionName = trimmed;
        let filter: Record<string, unknown> = {};
        let limit = 25;

        if (trimmed.startsWith('{')) {
            const parsed = JSON.parse(trimmed) as {
                collection?: string;
                filter?: Record<string, unknown>;
                limit?: number;
            };
            if (!parsed.collection) {
                throw new Error('JSON MongoDB query must specify "collection"');
            }
            collectionName = parsed.collection;
            filter = parsed.filter ?? {};
            limit = Math.min(100, Math.max(1, Number(parsed.limit) || 25));
        }

        const docs = await db.collection(collectionName).find(filter).limit(limit).toArray();
        const rows = docs.map(d => ({ ...d, _id: String(d._id) }));
        const columns = rows.length > 0 ? Object.keys(rows[0]) : [];
        return {
            connected: true,
            retrieved: true,
            status: 'Connected',
            source: cfg.name,
            protocol: PROTOCOL,
            latencyMs: Date.now() - start,
            columns,
            rows,
            rowCount: rows.length,
            summary: `Retrieved ${rows.length} document(s) from MongoDB '${db.databaseName}.${collectionName}'.`,
        };
    } catch (err) {
        const msg = sanitizeErrorMessage(err);
        const isSyntax = err instanceof SyntaxError || msg.includes('must specify "collection"');
        const status = isSyntax ? 'Query Failed' : classifyMongoError(err);
        return {
            connected: isSyntax,
            retrieved: false,
            status,
            source: cfg.name,
            protocol: PROTOCOL,
            latencyMs: Date.now() - start,
            rows: [],
            rowCount: 0,
            summary: `MongoDB query failed (${status}): ${msg}`,
            error: msg,
        };
    } finally {
        await client.close().catch(() => {});
    }
}
