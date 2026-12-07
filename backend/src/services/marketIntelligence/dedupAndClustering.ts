/* ═══════════════════════════════════════════════════════════════════════════
   Q-SIMUTRON — Market Intelligence Normalization, Deduplication & Clustering
   Reuses Stage 1 `newsValidator.ts` for URL validation & HTML stripping.
   - URL hash, provider ID, SHA-256 content fingerprint, and Jaccard near-dup
   - Preserves independent corroborating sources on canonical records
   - Clusters related articles into canonical MarketEventClusters without
     merging unrelated events
   ═══════════════════════════════════════════════════════════════════════════ */

import crypto from 'node:crypto';
import { createProvenanceRecord } from '../../utils/provenance.js';
import {
    decodeHtmlEntitiesAndStripTags,
    validateNewsArticle,
} from '../newsValidator.js';
import type { MarketIntelligenceStore } from './store.js';
import type {
    MarketEventCluster,
    NormalizedNewsItem,
    RawIngestedArticle,
} from './types.js';

const STOP_WORDS = new Set([
    'about', 'after', 'against', 'among', 'announced', 'announces', 'between',
    'company', 'could', 'during', 'first', 'from', 'have', 'into', 'market',
    'million', 'billion', 'more', 'most', 'news', 'other', 'over', 'report',
    'reports', 'said', 'says', 'than', 'that', 'their', 'there', 'these',
    'this', 'those', 'through', 'under', 'using', 'which', 'while', 'with',
    'would', 'year', 'years',
]);

export function tokenizeForSimilarity(text: string): Set<string> {
    const cleaned = text
        .toLowerCase()
        .replace(/[^a-z0-9\s]/g, ' ')
        .split(/\s+/)
        .filter((t) => t.length >= 3 && !STOP_WORDS.has(t));
    return new Set(cleaned);
}

export function jaccardSimilarity(a: Set<string>, b: Set<string>): number {
    if (a.size === 0 || b.size === 0) return 0;
    let intersection = 0;
    for (const item of a) {
        if (b.has(item)) intersection += 1;
    }
    const union = a.size + b.size - intersection;
    return union > 0 ? intersection / union : 0;
}

function extractCandidateEntities(title: string, explicitEntities?: string[]): string[] {
    const entities = new Set<string>();
    for (const e of explicitEntities ?? []) {
        const trimmed = e.trim();
        if (trimmed.length >= 2) entities.add(trimmed);
    }
    // Extract capitalized multi-word or proper-noun tokens from title
    const matches = title.match(/\b[A-Z][a-zA-Z0-9&.-]{2,}(?:\s+[A-Z][a-zA-Z0-9&.-]{2,})?\b/g) ?? [];
    for (const m of matches) {
        if (!['The', 'This', 'That', 'New', 'Global', 'Breaking', 'Update'].includes(m)) {
            entities.add(m.trim());
        }
    }
    return Array.from(entities).slice(0, 12);
}

export function normalizeRawArticle(
    raw: RawIngestedArticle,
    options: { nowIso?: string; retentionDays?: number } = {}
): NormalizedNewsItem | null {
    const nowIso = options.nowIso ?? new Date().toISOString();
    const retentionDays = Math.max(1, options.retentionDays ?? 90);
    const cleanTitle = decodeHtmlEntitiesAndStripTags(raw.title).trim();
    const cleanSummary = decodeHtmlEntitiesAndStripTags(raw.summary || '').trim();

    const validated = validateNewsArticle({
        title: cleanTitle,
        summary: cleanSummary,
        url: raw.url,
        source: raw.providerName,
        published_at: raw.publishedAt ?? nowIso,
        retrieved_at: nowIso,
    });

    if (!validated.isValid || !validated.normalizedUrl || !validated.urlHash) {
        return null;
    }

    const contentSha256 = crypto
        .createHash('sha256')
        .update(`${cleanTitle.toLowerCase()}\n${cleanSummary.toLowerCase()}`)
        .digest('hex');

    const expiresAt = new Date(
        Date.parse(nowIso) + retentionDays * 24 * 60 * 60 * 1000
    ).toISOString();

    const entities = extractCandidateEntities(cleanTitle, raw.entities);

    return {
        id: crypto.randomUUID(),
        providerName: raw.providerName,
        providerItemId: raw.providerItemId ?? null,
        url: raw.url,
        normalizedUrl: validated.normalizedUrl,
        urlHash: validated.urlHash,
        contentSha256,
        title: validated.cleanTitle || cleanTitle,
        summary: validated.cleanSummary || cleanSummary || cleanTitle,
        sourceDomain: validated.sourceDomain ?? raw.sourceDomain ?? null,
        category: (raw.category || 'market_news').trim(),
        entities,
        publishedAt: raw.publishedAt ?? null,
        ingestedAt: nowIso,
        canonicalEventId: null,
        duplicateOfId: null,
        corroboratingSources: [
            {
                providerName: raw.providerName,
                url: validated.normalizedUrl,
                sourceDomain: validated.sourceDomain ?? raw.sourceDomain ?? null,
                publishedAt: raw.publishedAt ?? null,
            },
        ],
        verificationStatus: validated.verificationStatus === 'verified' ? 'verified' : 'unverified',
        provenance: createProvenanceRecord({
            evidenceId: `news_${validated.urlHash.slice(0, 16)}`,
            sourceUrl: validated.normalizedUrl,
            providerName: raw.providerName,
            title: validated.cleanTitle || cleanTitle,
            retrievalTimestamp: nowIso,
            dataTimestamp: raw.publishedAt ?? null,
            evidenceType: 'web_citation',
            retrievalStatus: 'retrieved',
            verificationOrigin: 'provider_metadata',
        }),
        retentionExpiresAt: expiresAt,
    };
}

export interface IngestionProcessingResult {
    fetchedCount: number;
    acceptedCount: number;
    deduplicatedCount: number;
    eventsCreatedCount: number;
    eventsUpdatedCount: number;
    events: MarketEventCluster[];
}

const NEAR_DUPLICATE_THRESHOLD = 0.80;
const CLUSTER_MERGE_SIMILARITY_THRESHOLD = 0.35;
const CLUSTER_TIME_WINDOW_MS = 72 * 60 * 60 * 1000;

export async function deduplicateAndClusterArticles(
    rawArticles: RawIngestedArticle[],
    store: MarketIntelligenceStore,
    options: {
        organizationId?: string | null;
        nowIso?: string;
        retentionDays?: number;
    } = {}
): Promise<IngestionProcessingResult> {
    const nowIso = options.nowIso ?? new Date().toISOString();
    const orgId = options.organizationId ?? null;
    const recentItems = await store.listRecentNews(300);
    const existingEvents = await store.listEvents(orgId, 150);

    let acceptedCount = 0;
    let deduplicatedCount = 0;
    let eventsCreatedCount = 0;
    let eventsUpdatedCount = 0;
    const touchedEvents = new Map<string, MarketEventCluster>();

    for (const raw of rawArticles) {
        const normalized = normalizeRawArticle(raw, {
            nowIso,
            retentionDays: options.retentionDays,
        });
        if (!normalized) continue;
        acceptedCount += 1;

        // 1. Exact URL hash or provider ID deduplication
        const byUrl = await store.findNewsByUrlHash(normalized.urlHash);
        if (byUrl) {
            deduplicatedCount += 1;
            continue;
        }
        const byProviderId = normalized.providerItemId
            ? recentItems.find(
                  (r) =>
                      r.providerName === normalized.providerName &&
                      r.providerItemId === normalized.providerItemId
              )
            : undefined;
        if (byProviderId) {
            deduplicatedCount += 1;
            continue;
        }

        // 2. Content fingerprint or near-duplicate detection (preserving independent sources!)
        const itemTokens = tokenizeForSimilarity(`${normalized.title} ${normalized.summary}`);
        const nearDup = recentItems.find((existing) => {
            if (existing.contentSha256 === normalized.contentSha256) return true;
            const existingTokens = tokenizeForSimilarity(`${existing.title} ${existing.summary}`);
            return jaccardSimilarity(itemTokens, existingTokens) >= NEAR_DUPLICATE_THRESHOLD;
        });

        if (nearDup) {
            deduplicatedCount += 1;
            // Preserve legitimate independent source reference on the canonical item & its event
            const alreadyCited = nearDup.corroboratingSources.some(
                (s) => s.url === normalized.normalizedUrl
            );
            if (!alreadyCited) {
                nearDup.corroboratingSources.push({
                    providerName: normalized.providerName,
                    url: normalized.normalizedUrl,
                    sourceDomain: normalized.sourceDomain,
                    publishedAt: normalized.publishedAt,
                });
                await store.saveNewsItem(nearDup);

                if (nearDup.canonicalEventId) {
                    const ev =
                        touchedEvents.get(nearDup.canonicalEventId) ??
                        (await store.getEventById(nearDup.canonicalEventId));
                    if (ev && !ev.sourceCitations.some((c) => c.url === normalized.normalizedUrl)) {
                        ev.sourceCitations.push({
                            url: normalized.normalizedUrl,
                            sourceDomain: normalized.sourceDomain,
                            providerName: normalized.providerName,
                            publishedAt: normalized.publishedAt,
                        });
                        ev.sourceCount = ev.sourceCitations.length;
                        ev.evidenceConfidence = Math.min(0.95, 0.45 + ev.sourceCount * 0.15);
                        ev.clusterHistory.push({
                            timestamp: nowIso,
                            action: 'merged_article',
                            articleId: normalized.id,
                        });
                        await store.saveEvent(ev);
                        touchedEvents.set(ev.id, ev);
                    }
                }
            }
            continue;
        }

        // 3. Event Clustering: match existing event only with sufficient entity+topic+time evidence
        const itemTimeMs = Date.parse(normalized.publishedAt || nowIso);
        let matchedEvent: MarketEventCluster | null = null;
        let bestScore = 0;

        for (const ev of existingEvents) {
            const evTimeMs = Date.parse(ev.eventDate);
            if (
                Number.isFinite(itemTimeMs) &&
                Number.isFinite(evTimeMs) &&
                Math.abs(itemTimeMs - evTimeMs) > CLUSTER_TIME_WINDOW_MS
            ) {
                continue;
            }

            const evTokens = tokenizeForSimilarity(`${ev.canonicalTitle} ${ev.summary}`);
            const topicSim = jaccardSimilarity(itemTokens, evTokens);
            const evEntitiesLower = new Set(ev.entities.map((e) => e.toLowerCase()));
            const sharedEntities = normalized.entities.filter((e) =>
                evEntitiesLower.has(e.toLowerCase())
            );
            const combinedScore = topicSim + (sharedEntities.length > 0 ? 0.2 : 0);

            if (
                (topicSim >= CLUSTER_MERGE_SIMILARITY_THRESHOLD ||
                    (sharedEntities.length > 0 && topicSim >= 0.2)) &&
                combinedScore > bestScore
            ) {
                bestScore = combinedScore;
                matchedEvent = ev;
            }
        }

        if (matchedEvent) {
            normalized.canonicalEventId = matchedEvent.id;
            matchedEvent.articleIds.push(normalized.id);
            matchedEvent.sourceCitations.push({
                url: normalized.normalizedUrl,
                sourceDomain: normalized.sourceDomain,
                providerName: normalized.providerName,
                publishedAt: normalized.publishedAt,
            });
            const mergedEntities = new Set([...matchedEvent.entities, ...normalized.entities]);
            matchedEvent.entities = Array.from(mergedEntities).slice(0, 15);
            matchedEvent.sourceCount = matchedEvent.sourceCitations.length;
            matchedEvent.evidenceConfidence = Math.min(
                0.95,
                0.45 + matchedEvent.sourceCount * 0.15
            );
            matchedEvent.clusterHistory.push({
                timestamp: nowIso,
                action: 'merged_article',
                articleId: normalized.id,
            });
            await store.saveEvent(matchedEvent);
            touchedEvents.set(matchedEvent.id, matchedEvent);
            eventsUpdatedCount += 1;
        } else {
            const newEvent: MarketEventCluster = {
                id: crypto.randomUUID(),
                organizationId: orgId,
                canonicalTitle: normalized.title,
                summary: normalized.summary,
                category: normalized.category,
                entities: normalized.entities,
                eventDate: normalized.publishedAt || nowIso,
                ingestedAt: nowIso,
                sourceCount: 1,
                evidenceConfidence: 0.6,
                articleIds: [normalized.id],
                sourceCitations: [
                    {
                        url: normalized.normalizedUrl,
                        sourceDomain: normalized.sourceDomain,
                        providerName: normalized.providerName,
                        publishedAt: normalized.publishedAt,
                    },
                ],
                clusterHistory: [
                    {
                        timestamp: nowIso,
                        action: 'created',
                        articleId: normalized.id,
                    },
                ],
                provenance: normalized.provenance,
            };
            normalized.canonicalEventId = newEvent.id;
            await store.saveEvent(newEvent);
            existingEvents.unshift(newEvent);
            touchedEvents.set(newEvent.id, newEvent);
            eventsCreatedCount += 1;
        }

        await store.saveNewsItem(normalized);
        recentItems.unshift(normalized);
    }

    return {
        fetchedCount: rawArticles.length,
        acceptedCount,
        deduplicatedCount,
        eventsCreatedCount,
        eventsUpdatedCount,
        events: Array.from(touchedEvents.values()),
    };
}
