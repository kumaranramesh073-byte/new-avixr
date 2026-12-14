/* ═══════════════════════════════════════════════════════════════════════════
   Q-Simutron — Genuine Apache Kafka Connector
   Uses official `kafkajs` client for broker verification, TLS/SASL auth, and
   topic/partition metadata retrieval. Zero simulated streams.
   ═══════════════════════════════════════════════════════════════════════════ */

import { Kafka, logLevel, type SASLOptions } from 'kafkajs';
import { sanitizeErrorMessage } from '../services/credentialVault.js';
import type {
    ConnectorQueryResult,
    ConnectorTestResult,
    ResolvedConnectorConfig,
} from './types.js';

const PROTOCOL = 'Apache Kafka Wire Protocol (kafkajs)';
const TIMEOUT_MS = 8_000;

function parseBrokers(cfg: ResolvedConnectorConfig): string[] {
    return (cfg.host || '')
        .split(',')
        .map(s => s.trim())
        .filter(Boolean);
}

function validateKafkaConfig(cfg: ResolvedConnectorConfig): string[] {
    if (parseBrokers(cfg).length === 0) {
        return ['host (comma-separated broker list, e.g. broker:9092)'];
    }
    return [];
}

function buildKafkaClient(cfg: ResolvedConnectorConfig): Kafka {
    const brokers = parseBrokers(cfg);
    let sasl: SASLOptions | undefined;
    if (cfg.username && cfg.credentials.password) {
        const mech = (cfg.credentials.saslMechanism || 'plain').toLowerCase();
        if (mech === 'scram-sha-256') {
            sasl = { mechanism: 'scram-sha-256', username: cfg.username, password: cfg.credentials.password };
        } else if (mech === 'scram-sha-512') {
            sasl = { mechanism: 'scram-sha-512', username: cfg.username, password: cfg.credentials.password };
        } else {
            sasl = { mechanism: 'plain', username: cfg.username, password: cfg.credentials.password };
        }
    }

    const useSsl = cfg.credentials.ssl === 'true' || Boolean(sasl && cfg.credentials.ssl !== 'false');

    return new Kafka({
        clientId: 'qsimutron-connector',
        brokers,
        ssl: useSsl,
        sasl,
        connectionTimeout: TIMEOUT_MS,
        requestTimeout: TIMEOUT_MS,
        retry: { retries: 0 },
        logLevel: logLevel.NOTHING,
    });
}

function classifyKafkaError(err: unknown): 'Authentication Failed' | 'Connection Failed' {
    const msg = sanitizeErrorMessage(err).toLowerCase();
    if (msg.includes('sasl') || msg.includes('authentication') || msg.includes('authorization')) {
        return 'Authentication Failed';
    }
    return 'Connection Failed';
}

export async function testKafkaConnection(cfg: ResolvedConnectorConfig): Promise<ConnectorTestResult> {
    const start = Date.now();
    const missing = validateKafkaConfig(cfg);
    if (missing.length > 0) {
        return {
            connected: false,
            status: 'Not Configured',
            source: cfg.name,
            protocol: PROTOCOL,
            latencyMs: Date.now() - start,
            missingRequirements: missing,
            error: `Missing Kafka configuration: ${missing.join(', ')}`,
        };
    }

    const kafka = buildKafkaClient(cfg);
    const admin = kafka.admin();
    try {
        await admin.connect();
        const cluster = await admin.describeCluster();
        const topics = await admin.listTopics();
        return {
            connected: true,
            status: 'Connected',
            source: cfg.name,
            protocol: PROTOCOL,
            latencyMs: Date.now() - start,
            recordCount: topics.length,
            serverInfo: {
                clusterId: cluster.clusterId,
                brokers: cluster.brokers.map(b => `${b.host}:${b.port}`),
                topicCount: topics.length,
                topics: topics.slice(0, 15),
            },
        };
    } catch (err) {
        return {
            connected: false,
            status: classifyKafkaError(err),
            source: cfg.name,
            protocol: PROTOCOL,
            latencyMs: Date.now() - start,
            error: sanitizeErrorMessage(err),
        };
    } finally {
        await admin.disconnect().catch(() => {});
    }
}

export async function queryKafka(
    cfg: ResolvedConnectorConfig,
    rawQuery: string
): Promise<ConnectorQueryResult> {
    const start = Date.now();
    const missing = validateKafkaConfig(cfg);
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
            summary: `Apache Kafka is Not Configured. Missing: ${missing.join(', ')}.`,
            error: `Missing Kafka configuration: ${missing.join(', ')}`,
        };
    }

    const kafka = buildKafkaClient(cfg);
    const admin = kafka.admin();
    try {
        await admin.connect();
        const allTopics = await admin.listTopics();
        const filter = rawQuery.trim();
        const targetTopics = filter && !/^topics$/i.test(filter)
            ? allTopics.filter(t => t.toLowerCase().includes(filter.toLowerCase())).slice(0, 25)
            : allTopics.slice(0, 25);

        const meta = targetTopics.length > 0
            ? await admin.fetchTopicMetadata({ topics: targetTopics })
            : { topics: [] };

        const rows = meta.topics.map(t => ({
            topic: t.name,
            partitions: t.partitions.length,
            replicas: t.partitions[0]?.replicas?.length ?? 0,
        }));

        return {
            connected: true,
            retrieved: true,
            status: 'Connected',
            source: cfg.name,
            protocol: PROTOCOL,
            latencyMs: Date.now() - start,
            columns: ['topic', 'partitions', 'replicas'],
            rows,
            rowCount: rows.length,
            summary: `Retrieved metadata for ${rows.length} Kafka topic(s).`,
        };
    } catch (err) {
        const msg = sanitizeErrorMessage(err);
        return {
            connected: false,
            retrieved: false,
            status: classifyKafkaError(err),
            source: cfg.name,
            protocol: PROTOCOL,
            latencyMs: Date.now() - start,
            rows: [],
            rowCount: 0,
            summary: `Kafka query failed: ${msg}`,
            error: msg,
        };
    } finally {
        await admin.disconnect().catch(() => {});
    }
}
