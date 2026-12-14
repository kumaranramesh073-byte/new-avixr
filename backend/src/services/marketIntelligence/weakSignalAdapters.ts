/* ═══════════════════════════════════════════════════════════════════════════
   Q-SIMUTRON — Weak-Signal Monitoring Adapters (Patents, Research, Hiring)
   Uses legitimate public APIs with timeouts and rate-limit safety.
   Never fabricates patents, papers, or job listings when unavailable.
   Never describes weak signals as confirmed strategic decisions.
   ═══════════════════════════════════════════════════════════════════════════ */

import crypto from 'node:crypto';
import { createProvenanceRecord } from '../../utils/provenance.js';
import type { FetchLike } from './newsIngestion.js';
import type { MarketIntelligenceStore } from './store.js';
import type { MarketWeakSignal, WeakSignalType } from './types.js';

const WEAK_SIGNAL_DISCLAIMER =
    'Weak signal only — indicative external activity, not a confirmed strategic decision.';

function makeSignalHash(orgId: string, type: WeakSignalType, entity: string, title: string, url: string | null): string {
    return crypto
        .createHash('sha256')
        .update(`${orgId}:${type}:${entity.toLowerCase()}:${title.toLowerCase()}:${url ?? ''}`)
        .digest('hex');
}

export interface WeakSignalCollectionResult {
    signals: MarketWeakSignal[];
    sourceStatus: 'retrieved' | 'unconfigured' | 'unavailable';
    sourceName: string;
    limitations: string[];
}

export class PatentWeakSignalAdapter {
    private readonly apiKey: string;
    private readonly fetchFn: FetchLike;
    private readonly timeoutMs: number;

    constructor(opts: { apiKey?: string; fetchFn?: FetchLike; timeoutMs?: number } = {}) {
        this.apiKey = (opts.apiKey ?? process.env.PATENTSVIEW_API_KEY ?? '').trim();
        this.fetchFn = opts.fetchFn ?? fetch;
        this.timeoutMs = opts.timeoutMs ?? 12_000;
    }

    async collect(organizationId: string, entity: string): Promise<WeakSignalCollectionResult> {
        if (!this.apiKey) {
            return {
                signals: [],
                sourceStatus: 'unconfigured',
                sourceName: 'uspto_patentsview',
                limitations: [
                    'PATENTSVIEW_API_KEY is not configured; patent monitoring skipped without fabricating patent filings.',
                ],
            };
        }

        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), this.timeoutMs);
        try {
            const q = JSON.stringify({ _text_any: { patent_title: entity } });
            const url = `https://search.patentsview.org/api/v1/patent/?q=${encodeURIComponent(q)}&o=${encodeURIComponent(JSON.stringify({ size: 10 }))}`;
            const res = await this.fetchFn(url, {
                method: 'GET',
                headers: { 'X-Api-Key': this.apiKey, Accept: 'application/json' },
                signal: controller.signal,
            });
            clearTimeout(timer);

            if (!res.ok) {
                return {
                    signals: [],
                    sourceStatus: 'unavailable',
                    sourceName: 'uspto_patentsview',
                    limitations: [`PatentsView API returned HTTP ${res.status}.`],
                };
            }

            const payload = (await res.json()) as {
                patents?: Array<{
                    patent_id?: string;
                    patent_title?: string;
                    patent_date?: string;
                    assignees?: Array<{ assignee_organization?: string }>;
                    cpc_current?: Array<{ cpc_group_title?: string }>;
                }>;
            };

            const nowIso = new Date().toISOString();
            const patents = Array.isArray(payload?.patents) ? payload.patents : [];
            const signals: MarketWeakSignal[] = patents
                .filter((p) => p?.patent_id && p?.patent_title)
                .map((p) => {
                    const owners = (p.assignees ?? [])
                        .map((a) => a.assignee_organization)
                        .filter(Boolean)
                        .join(', ');
                    const categories = (p.cpc_current ?? [])
                        .map((c) => c.cpc_group_title)
                        .filter(Boolean)
                        .slice(0, 3)
                        .join('; ');
                    const sourceUrl = `https://patents.google.com/patent/US${p.patent_id}/en`;
                    return {
                        id: crypto.randomUUID(),
                        organizationId,
                        signalType: 'patent',
                        source: 'uspto_patentsview',
                        timestamp: p.patent_date ? `${p.patent_date}T00:00:00.000Z` : null,
                        detectedAt: nowIso,
                        entity,
                        title: p.patent_title!,
                        evidence: `Patent US${p.patent_id} | Assignee(s): ${owners || 'Unlisted'} | Categories: ${categories || 'Unclassified'}`,
                        sourceUrl,
                        relevance: owners.toLowerCase().includes(entity.toLowerCase()) ? 85 : 55,
                        signalStrength: 68,
                        explanation: `Patent publication/application activity matched '${entity}' in USPTO PatentsView.`,
                        limitations: ['Patent filings indicate R&D direction, not guaranteed commercial product launch.'],
                        signalHash: makeSignalHash(organizationId, 'patent', entity, p.patent_title!, sourceUrl),
                        provenance: createProvenanceRecord({
                            evidenceId: `patent_${p.patent_id}`,
                            sourceUrl,
                            providerName: 'uspto_patentsview',
                            title: p.patent_title!,
                            retrievalTimestamp: nowIso,
                            dataTimestamp: p.patent_date ? `${p.patent_date}T00:00:00.000Z` : null,
                            evidenceType: 'web_citation',
                            retrievalStatus: 'retrieved',
                            verificationOrigin: 'provider_metadata',
                        }),
                        disclaimer: WEAK_SIGNAL_DISCLAIMER,
                    };
                });

            return {
                signals,
                sourceStatus: 'retrieved',
                sourceName: 'uspto_patentsview',
                limitations: [],
            };
        } catch (err: any) {
            clearTimeout(timer);
            return {
                signals: [],
                sourceStatus: 'unavailable',
                sourceName: 'uspto_patentsview',
                limitations: [`PatentsView lookup failed safely: ${err?.message || 'unknown error'}`],
            };
        }
    }
}

export class ResearchWeakSignalAdapter {
    private readonly fetchFn: FetchLike;
    private readonly timeoutMs: number;

    constructor(opts: { fetchFn?: FetchLike; timeoutMs?: number } = {}) {
        this.fetchFn = opts.fetchFn ?? fetch;
        this.timeoutMs = opts.timeoutMs ?? 12_000;
    }

    async collect(organizationId: string, entityOrTopic: string): Promise<WeakSignalCollectionResult> {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), this.timeoutMs);
        try {
            const url = `https://api.openalex.org/works?search=${encodeURIComponent(entityOrTopic)}&per-page=10&sort=publication_date:desc`;
            const res = await this.fetchFn(url, {
                method: 'GET',
                headers: { Accept: 'application/json' },
                signal: controller.signal,
            });
            clearTimeout(timer);

            if (!res.ok) {
                return {
                    signals: [],
                    sourceStatus: 'unavailable',
                    sourceName: 'openalex',
                    limitations: [`OpenAlex API returned HTTP ${res.status}.`],
                };
            }

            const payload = (await res.json()) as {
                results?: Array<{
                    id?: string;
                    title?: string;
                    publication_date?: string;
                    doi?: string;
                    authorships?: Array<{
                        author?: { display_name?: string };
                        institutions?: Array<{ display_name?: string }>;
                    }>;
                    concepts?: Array<{ display_name?: string }>;
                }>;
            };

            const nowIso = new Date().toISOString();
            const works = Array.isArray(payload?.results) ? payload.results : [];
            const signals: MarketWeakSignal[] = works
                .filter((w) => w?.title)
                .map((w) => {
                    const authors = (w.authorships ?? [])
                        .map((a) => a.author?.display_name)
                        .filter(Boolean)
                        .slice(0, 3)
                        .join(', ');
                    const institutions = (w.authorships ?? [])
                        .flatMap((a) => (a.institutions ?? []).map((i) => i.display_name))
                        .filter(Boolean)
                        .slice(0, 3)
                        .join(', ');
                    const topics = (w.concepts ?? [])
                        .map((c) => c.display_name)
                        .filter(Boolean)
                        .slice(0, 3)
                        .join(', ');
                    const sourceUrl = w.doi || w.id || null;
                    const ts = w.publication_date ? `${w.publication_date}T00:00:00.000Z` : null;

                    return {
                        id: crypto.randomUUID(),
                        organizationId,
                        signalType: 'research',
                        source: 'openalex',
                        timestamp: ts,
                        detectedAt: nowIso,
                        entity: entityOrTopic,
                        title: w.title!,
                        evidence: `Authors: ${authors || 'Unlisted'} | Institutions: ${institutions || 'Unlisted'} | Topics: ${topics || 'General'}`,
                        sourceUrl,
                        relevance: institutions.toLowerCase().includes(entityOrTopic.toLowerCase()) ? 82 : 60,
                        signalStrength: 62,
                        explanation: `Published research activity linked to '${entityOrTopic}' in OpenAlex.`,
                        limitations: ['Academic publications reflect early research exploration rather than immediate product release.'],
                        signalHash: makeSignalHash(organizationId, 'research', entityOrTopic, w.title!, sourceUrl),
                        provenance: createProvenanceRecord({
                            evidenceId: `research_${crypto.createHash('sha1').update(w.id || w.title!).digest('hex').slice(0, 12)}`,
                            sourceUrl,
                            providerName: 'openalex',
                            title: w.title!,
                            retrievalTimestamp: nowIso,
                            dataTimestamp: ts,
                            evidenceType: 'web_citation',
                            retrievalStatus: 'retrieved',
                            verificationOrigin: 'provider_metadata',
                        }),
                        disclaimer: WEAK_SIGNAL_DISCLAIMER,
                    };
                });

            return {
                signals,
                sourceStatus: 'retrieved',
                sourceName: 'openalex',
                limitations: [],
            };
        } catch (err: any) {
            clearTimeout(timer);
            return {
                signals: [],
                sourceStatus: 'unavailable',
                sourceName: 'openalex',
                limitations: [`OpenAlex research lookup failed safely: ${err?.message || 'unknown error'}`],
            };
        }
    }
}

export class HiringWeakSignalAdapter {
    private readonly fetchFn: FetchLike;
    private readonly timeoutMs: number;

    constructor(opts: { fetchFn?: FetchLike; timeoutMs?: number } = {}) {
        this.fetchFn = opts.fetchFn ?? fetch;
        this.timeoutMs = opts.timeoutMs ?? 12_000;
    }

    async collect(
        organizationId: string,
        entity: string,
        options: { greenhouseBoardToken?: string } = {}
    ): Promise<WeakSignalCollectionResult> {
        const board = options.greenhouseBoardToken?.trim();
        if (!board) {
            return {
                signals: [],
                sourceStatus: 'unconfigured',
                sourceName: 'greenhouse_public_jobs',
                limitations: [
                    'No public ATS board token (e.g. greenhouseBoardToken) supplied; hiring monitoring skipped without fabricating job listings.',
                ],
            };
        }

        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), this.timeoutMs);
        try {
            const url = `https://boards-api.greenhouse.io/v1/boards/${encodeURIComponent(board)}/jobs`;
            const res = await this.fetchFn(url, {
                method: 'GET',
                headers: { Accept: 'application/json' },
                signal: controller.signal,
            });
            clearTimeout(timer);

            if (!res.ok) {
                return {
                    signals: [],
                    sourceStatus: 'unavailable',
                    sourceName: 'greenhouse_public_jobs',
                    limitations: [`Greenhouse job board returned HTTP ${res.status}.`],
                };
            }

            const payload = (await res.json()) as {
                jobs?: Array<{
                    id?: number;
                    title?: string;
                    absolute_url?: string;
                    updated_at?: string;
                    location?: { name?: string };
                    departments?: Array<{ name?: string }>;
                }>;
            };

            const nowIso = new Date().toISOString();
            const jobs = Array.isArray(payload?.jobs) ? payload.jobs.slice(0, 20) : [];
            if (jobs.length === 0) {
                return {
                    signals: [],
                    sourceStatus: 'retrieved',
                    sourceName: 'greenhouse_public_jobs',
                    limitations: ['Public job board returned 0 active openings.'],
                };
            }

            const deptCounts = new Map<string, number>();
            const locations = new Set<string>();
            const strategicRoles: string[] = [];

            for (const j of jobs) {
                const dept = j.departments?.[0]?.name || 'General';
                deptCounts.set(dept, (deptCounts.get(dept) ?? 0) + 1);
                if (j.location?.name) locations.add(j.location.name);
                if (j.title && /\b(ai|ml|machine learning|cloud|security|platform|principal|vp|head)\b/i.test(j.title)) {
                    strategicRoles.push(j.title);
                }
            }

            const deptSummary = Array.from(deptCounts.entries())
                .map(([d, c]) => `${d}: ${c}`)
                .join(', ');
            const boardUrl = `https://boards.greenhouse.io/${encodeURIComponent(board)}`;
            const title = `${entity} public hiring snapshot (${jobs.length} active roles)`;

            const signal: MarketWeakSignal = {
                id: crypto.randomUUID(),
                organizationId,
                signalType: 'hiring',
                source: 'greenhouse_public_jobs',
                timestamp: jobs[0]?.updated_at ?? nowIso,
                detectedAt: nowIso,
                entity,
                title,
                evidence: `Departments: ${deptSummary} | Locations: ${Array.from(locations).slice(0, 5).join(', ') || 'Unlisted'} | Strategic tech roles: ${strategicRoles.slice(0, 4).join('; ') || 'None highlighted'}`,
                sourceUrl: boardUrl,
                relevance: 75,
                signalStrength: Math.min(85, 40 + jobs.length * 2 + strategicRoles.length * 4),
                explanation: `Aggregated ${jobs.length} public job openings from Greenhouse board '${board}'.`,
                limitations: ['Job postings show hiring intent only and may include evergreen or backfilled roles.'],
                signalHash: makeSignalHash(organizationId, 'hiring', entity, title, boardUrl),
                provenance: createProvenanceRecord({
                    evidenceId: `hiring_${board}`,
                    sourceUrl: boardUrl,
                    providerName: 'greenhouse_public_jobs',
                    title,
                    retrievalTimestamp: nowIso,
                    dataTimestamp: jobs[0]?.updated_at ?? null,
                    evidenceType: 'web_citation',
                    retrievalStatus: 'retrieved',
                    verificationOrigin: 'provider_metadata',
                }),
                disclaimer: WEAK_SIGNAL_DISCLAIMER,
            };

            return {
                signals: [signal],
                sourceStatus: 'retrieved',
                sourceName: 'greenhouse_public_jobs',
                limitations: [],
            };
        } catch (err: any) {
            clearTimeout(timer);
            return {
                signals: [],
                sourceStatus: 'unavailable',
                sourceName: 'greenhouse_public_jobs',
                limitations: [`Hiring board lookup failed safely: ${err?.message || 'unknown error'}`],
            };
        }
    }
}

export async function collectAllWeakSignals(params: {
    store: MarketIntelligenceStore;
    organizationId: string;
    entity: string;
    greenhouseBoardToken?: string;
    patentAdapter?: PatentWeakSignalAdapter;
    researchAdapter?: ResearchWeakSignalAdapter;
    hiringAdapter?: HiringWeakSignalAdapter;
}): Promise<{
    savedCount: number;
    signals: MarketWeakSignal[];
    sourceStatuses: Record<string, string>;
    limitations: string[];
}> {
    const patent = params.patentAdapter ?? new PatentWeakSignalAdapter();
    const research = params.researchAdapter ?? new ResearchWeakSignalAdapter();
    const hiring = params.hiringAdapter ?? new HiringWeakSignalAdapter();

    const [pRes, rRes, hRes] = await Promise.all([
        patent.collect(params.organizationId, params.entity),
        research.collect(params.organizationId, params.entity),
        hiring.collect(params.organizationId, params.entity, {
            greenhouseBoardToken: params.greenhouseBoardToken,
        }),
    ]);

    const all = [...pRes.signals, ...rRes.signals, ...hRes.signals];
    let savedCount = 0;
    for (const sig of all) {
        if (await params.store.saveWeakSignal(sig)) {
            savedCount += 1;
        }
    }

    return {
        savedCount,
        signals: all,
        sourceStatuses: {
            [pRes.sourceName]: pRes.sourceStatus,
            [rRes.sourceName]: rRes.sourceStatus,
            [hRes.sourceName]: hRes.sourceStatus,
        },
        limitations: [...pRes.limitations, ...rRes.limitations, ...hRes.limitations],
    };
}
