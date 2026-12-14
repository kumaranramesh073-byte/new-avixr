/* ═══════════════════════════════════════════════════════════════════════════
   Q-SIMUTRON — Stage 6: Evidence & Data Provenance Engineering
   Provides deterministic provenance normalization, URL sanitization, explicit
   data freshness evaluation, and claim-to-evidence traceability.
   - Never fabricates URLs, timestamps, or retrieval statuses.
   - Never stores secrets, API keys, or auth tokens in provenance records.
   - Distinguishes provider metadata from independently verified evidence.
   ═══════════════════════════════════════════════════════════════════════════ */

import crypto from 'node:crypto';
import { assertFinite } from './math.js';

export type EvidenceType =
    | 'web_citation'
    | 'financial_filing'
    | 'connector_record'
    | 'user_document'
    | 'deterministic_calculation'
    | 'unknown';

export type RetrievalStatus =
    | 'retrieved'
    | 'not_retrieved'
    | 'inaccessible'
    | 'failed';

export type FreshnessStatus = 'fresh' | 'stale' | 'unknown';

export type VerificationOrigin =
    | 'provider_metadata'
    | 'independently_verified'
    | 'unverified';

export interface FreshnessEvaluation {
    status: FreshnessStatus;
    ageMs: number | null;
    maxAgeMs: number | null;
    evaluatedAt: string | null;
    reason: string;
}

export interface EvidenceProvenanceRecord {
    evidenceId: string;
    sourceUrl: string | null;
    normalizedUrl: string | null;
    providerName: string;
    title: string | null;
    retrievalTimestamp: string | null;
    dataTimestamp: string | null;
    evidenceType: EvidenceType;
    metricKey: string | null;
    unit: string | null;
    scope: string | null;
    timePeriod: string | null;
    retrievalStatus: RetrievalStatus;
    verificationOrigin: VerificationOrigin;
    freshness: FreshnessEvaluation;
    limitations: string[];
}

export interface ProvenanceInput {
    evidenceId?: unknown;
    sourceUrl?: unknown;
    providerName?: unknown;
    title?: unknown;
    retrievalTimestamp?: unknown;
    dataTimestamp?: unknown;
    evidenceType?: unknown;
    metricKey?: unknown;
    unit?: unknown;
    scope?: unknown;
    timePeriod?: unknown;
    retrievalStatus?: unknown;
    verificationOrigin?: unknown;
    maxAgeMs?: unknown;
}

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

/**
 * Explicit, documented freshness thresholds by evidence type.
 * `null` indicates no universal freshness threshold should be assumed.
 */
export const DEFAULT_FRESHNESS_THRESHOLDS_MS: Record<EvidenceType, number | null> = {
    web_citation: 7 * DAY_MS,
    financial_filing: 90 * DAY_MS,
    connector_record: 24 * HOUR_MS,
    user_document: 30 * DAY_MS,
    deterministic_calculation: null,
    unknown: null,
};

const SENSITIVE_QUERY_KEYS = new Set([
    'api_key',
    'apikey',
    'key',
    'token',
    'access_token',
    'refresh_token',
    'secret',
    'password',
    'auth',
    'authorization',
    'signature',
    'sig',
]);

/**
 * Validates and sanitizes an HTTP/HTTPS URL, stripping fragments and sensitive query parameters.
 * Returns `{ sanitizedUrl, normalizedUrl }` or `{ sanitizedUrl: null, normalizedUrl: null }` if invalid/unsafe.
 */
export function sanitizeProvenanceUrl(rawUrl: unknown): {
    sanitizedUrl: string | null;
    normalizedUrl: string | null;
    error?: string;
} {
    if (typeof rawUrl !== 'string' || !rawUrl.trim()) {
        return { sanitizedUrl: null, normalizedUrl: null };
    }
    try {
        const parsed = new URL(rawUrl.trim());
        if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
            return {
                sanitizedUrl: null,
                normalizedUrl: null,
                error: `Unsupported URL protocol: ${parsed.protocol}`,
            };
        }
        // Strip credentials and fragment
        parsed.username = '';
        parsed.password = '';
        parsed.hash = '';

        for (const key of Array.from(parsed.searchParams.keys())) {
            if (SENSITIVE_QUERY_KEYS.has(key.toLowerCase())) {
                parsed.searchParams.delete(key);
            }
        }

        const sanitizedUrl = parsed.toString();
        const normalizedUrl = sanitizedUrl.replace(/\/+$/, '').toLowerCase();
        return { sanitizedUrl, normalizedUrl };
    } catch {
        return {
            sanitizedUrl: null,
            normalizedUrl: null,
            error: 'Malformed URL',
        };
    }
}

function parseValidIsoTimestamp(raw: unknown): string | null {
    if (typeof raw !== 'string' || !raw.trim()) return null;
    const ms = Date.parse(raw.trim());
    if (!Number.isFinite(ms)) return null;
    return new Date(ms).toISOString();
}

function cleanString(raw: unknown): string | null {
    if (typeof raw !== 'string') return null;
    const t = raw.trim();
    return t.length > 0 ? t : null;
}

/**
 * Deterministic freshness evaluation.
 * - Never backfills missing timestamps with the current time.
 * - Returns `unknown` when timestamps or applicable thresholds are missing.
 */
export function evaluateFreshness(params: {
    evidenceType: EvidenceType;
    dataTimestamp: string | null;
    retrievalTimestamp: string | null;
    maxAgeMs?: number | null;
    referenceNowMs?: number;
}): FreshnessEvaluation {
    const timestampStr = params.dataTimestamp ?? params.retrievalTimestamp;
    if (!timestampStr) {
        return {
            status: 'unknown',
            ageMs: null,
            maxAgeMs: params.maxAgeMs ?? DEFAULT_FRESHNESS_THRESHOLDS_MS[params.evidenceType],
            evaluatedAt: null,
            reason: 'No data or retrieval timestamp available; freshness cannot be determined.',
        };
    }

    const threshold =
        params.maxAgeMs !== undefined
            ? params.maxAgeMs
            : DEFAULT_FRESHNESS_THRESHOLDS_MS[params.evidenceType];

    if (threshold === null) {
        return {
            status: 'unknown',
            ageMs: null,
            maxAgeMs: null,
            evaluatedAt: null,
            reason: `No applicable freshness threshold for evidenceType '${params.evidenceType}'.`,
        };
    }

    assertFinite(threshold, 'maxAgeMs');
    if (threshold <= 0) {
        throw new RangeError(`maxAgeMs must be > 0 (received ${threshold})`);
    }

    const nowMs = params.referenceNowMs ?? Date.now();
    assertFinite(nowMs, 'referenceNowMs');

    const tsMs = Date.parse(timestampStr);
    const ageMs = nowMs - tsMs;
    const evaluatedAt = new Date(nowMs).toISOString();

    if (ageMs < 0) {
        return {
            status: 'unknown',
            ageMs,
            maxAgeMs: threshold,
            evaluatedAt,
            reason: 'Timestamp is in the future relative to reference evaluation time.',
        };
    }

    if (ageMs > threshold) {
        return {
            status: 'stale',
            ageMs,
            maxAgeMs: threshold,
            evaluatedAt,
            reason: `Age (${Math.round(ageMs / HOUR_MS)}h) exceeds maxAgeMs (${Math.round(threshold / HOUR_MS)}h).`,
        };
    }

    return {
        status: 'fresh',
        ageMs,
        maxAgeMs: threshold,
        evaluatedAt,
        reason: `Within freshness threshold (${Math.round(threshold / HOUR_MS)}h).`,
    };
}

const VALID_EVIDENCE_TYPES = new Set<EvidenceType>([
    'web_citation',
    'financial_filing',
    'connector_record',
    'user_document',
    'deterministic_calculation',
    'unknown',
]);

const VALID_RETRIEVAL_STATUSES = new Set<RetrievalStatus>([
    'retrieved',
    'not_retrieved',
    'inaccessible',
    'failed',
]);

const VALID_VERIFICATION_ORIGINS = new Set<VerificationOrigin>([
    'provider_metadata',
    'independently_verified',
    'unverified',
]);

/**
 * Builds a validated, sanitized EvidenceProvenanceRecord from untrusted input.
 */
export function createProvenanceRecord(
    input: ProvenanceInput | null | undefined,
    referenceNowMs?: number
): EvidenceProvenanceRecord {
    const safeInput: ProvenanceInput = input && typeof input === 'object' ? input : {};
    const limitations: string[] = [];

    const urlInfo = sanitizeProvenanceUrl(safeInput.sourceUrl);
    if (safeInput.sourceUrl !== undefined && safeInput.sourceUrl !== null && urlInfo.error) {
        limitations.push(`Invalid sourceUrl (${urlInfo.error}).`);
    }

    const providerName = cleanString(safeInput.providerName) ?? 'unknown';
    if (providerName === 'unknown') {
        limitations.push('Missing providerName.');
    }

    const retrievalTimestamp = parseValidIsoTimestamp(safeInput.retrievalTimestamp);
    if (safeInput.retrievalTimestamp !== undefined && safeInput.retrievalTimestamp !== null && !retrievalTimestamp) {
        limitations.push('Malformed retrievalTimestamp ignored.');
    } else if (!retrievalTimestamp) {
        limitations.push('Missing retrievalTimestamp.');
    }

    const dataTimestamp = parseValidIsoTimestamp(safeInput.dataTimestamp);
    if (safeInput.dataTimestamp !== undefined && safeInput.dataTimestamp !== null && !dataTimestamp) {
        limitations.push('Malformed dataTimestamp ignored.');
    }

    const rawType = cleanString(safeInput.evidenceType) as EvidenceType | null;
    const evidenceType: EvidenceType =
        rawType && VALID_EVIDENCE_TYPES.has(rawType) ? rawType : 'unknown';

    const rawStatus = cleanString(safeInput.retrievalStatus) as RetrievalStatus | null;
    const retrievalStatus: RetrievalStatus =
        rawStatus && VALID_RETRIEVAL_STATUSES.has(rawStatus)
            ? rawStatus
            : 'not_retrieved';

    const rawOrigin = cleanString(safeInput.verificationOrigin) as VerificationOrigin | null;
    const verificationOrigin: VerificationOrigin =
        rawOrigin && VALID_VERIFICATION_ORIGINS.has(rawOrigin)
            ? rawOrigin
            : 'unverified';

    let maxAgeOverride: number | null | undefined;
    if (typeof safeInput.maxAgeMs === 'number' && Number.isFinite(safeInput.maxAgeMs) && safeInput.maxAgeMs > 0) {
        maxAgeOverride = safeInput.maxAgeMs;
    } else if (safeInput.maxAgeMs !== undefined && safeInput.maxAgeMs !== null) {
        limitations.push('Invalid maxAgeMs override ignored.');
    }

    const freshness = evaluateFreshness({
        evidenceType,
        dataTimestamp,
        retrievalTimestamp,
        maxAgeMs: maxAgeOverride,
        referenceNowMs,
    });

    const explicitId = cleanString(safeInput.evidenceId);
    const evidenceId =
        explicitId ??
        `ev_${crypto
            .createHash('sha256')
            .update(`${providerName}|${urlInfo.normalizedUrl ?? 'no-url'}|${retrievalTimestamp ?? 'no-ts'}`)
            .digest('hex')
            .slice(0, 12)}`;

    return {
        evidenceId,
        sourceUrl: urlInfo.sanitizedUrl,
        normalizedUrl: urlInfo.normalizedUrl,
        providerName,
        title: cleanString(safeInput.title),
        retrievalTimestamp,
        dataTimestamp,
        evidenceType,
        metricKey: cleanString(safeInput.metricKey),
        unit: cleanString(safeInput.unit),
        scope: cleanString(safeInput.scope),
        timePeriod: cleanString(safeInput.timePeriod),
        retrievalStatus,
        verificationOrigin,
        freshness,
        limitations,
    };
}

export interface ClaimProvenanceQuery {
    claimId: string;
    metricKey?: string;
    unit?: string;
    scope?: string;
    timePeriod?: string;
    sourceUrls?: string[];
}

export interface ClaimProvenanceMapping {
    claimId: string;
    matchedEvidenceIds: string[];
    matchedUrls: string[];
    mismatchedEvidence: Array<{ evidenceId: string; reason: string }>;
    missingEvidence: boolean;
}

/**
 * Maps claims to supporting provenance records by normalized URL or matching metricKey,
 * rejecting records whose unit, scope, or timePeriod conflict with the claim.
 */
export function mapClaimsToProvenance(
    claims: readonly ClaimProvenanceQuery[],
    records: readonly EvidenceProvenanceRecord[]
): ClaimProvenanceMapping[] {
    const byUrl = new Map<string, EvidenceProvenanceRecord>();
    for (const r of records) {
        if (r.normalizedUrl) {
            byUrl.set(r.normalizedUrl, r);
        }
    }

    return claims.map((claim) => {
        const matchedIds = new Set<string>();
        const matchedUrls = new Set<string>();
        const mismatchedEvidence: Array<{ evidenceId: string; reason: string }> = [];

        const checkCompat = (rec: EvidenceProvenanceRecord): string | null => {
            if (claim.unit && rec.unit && claim.unit !== rec.unit) {
                return `Unit mismatch (claim '${claim.unit}' vs evidence '${rec.unit}')`;
            }
            if (claim.scope && rec.scope && claim.scope !== rec.scope) {
                return `Scope mismatch (claim '${claim.scope}' vs evidence '${rec.scope}')`;
            }
            if (claim.timePeriod && rec.timePeriod && claim.timePeriod !== rec.timePeriod) {
                return `Time period mismatch (claim '${claim.timePeriod}' vs evidence '${rec.timePeriod}')`;
            }
            return null;
        };

        for (const rawUrl of claim.sourceUrls ?? []) {
            const { normalizedUrl } = sanitizeProvenanceUrl(rawUrl);
            if (!normalizedUrl) continue;
            const rec = byUrl.get(normalizedUrl);
            if (!rec) continue;
            if (rec.retrievalStatus === 'inaccessible' || rec.retrievalStatus === 'failed' || rec.retrievalStatus === 'not_retrieved') {
                mismatchedEvidence.push({
                    evidenceId: rec.evidenceId,
                    reason: `Evidence retrievalStatus is '${rec.retrievalStatus}'`,
                });
                continue;
            }
            const mismatch = checkCompat(rec);
            if (mismatch) {
                mismatchedEvidence.push({ evidenceId: rec.evidenceId, reason: mismatch });
            } else {
                matchedIds.add(rec.evidenceId);
                if (rec.sourceUrl) matchedUrls.add(rec.sourceUrl);
            }
        }

        if (claim.metricKey) {
            for (const rec of records) {
                if (rec.metricKey !== claim.metricKey) continue;
                if (matchedIds.has(rec.evidenceId)) continue;
                if (rec.retrievalStatus !== 'retrieved') continue;
                const mismatch = checkCompat(rec);
                if (mismatch) {
                    mismatchedEvidence.push({ evidenceId: rec.evidenceId, reason: mismatch });
                } else {
                    matchedIds.add(rec.evidenceId);
                    if (rec.sourceUrl) matchedUrls.add(rec.sourceUrl);
                }
            }
        }

        return {
            claimId: claim.claimId,
            matchedEvidenceIds: Array.from(matchedIds),
            matchedUrls: Array.from(matchedUrls),
            mismatchedEvidence,
            missingEvidence: matchedIds.size === 0,
        };
    });
}

/**
 * Converts retrieved search citations into validated EvidenceProvenanceRecords.
 */
export function buildProvenanceFromCitations(
    citations: ReadonlyArray<{ url?: string; title?: string; publishedAt?: string }>,
    providerName: string,
    retrievalTimestamp: string,
    referenceNowMs?: number
): EvidenceProvenanceRecord[] {
    if (!Array.isArray(citations)) return [];
    const seen = new Set<string>();
    const out: EvidenceProvenanceRecord[] = [];
    for (const c of citations) {
        const rec = createProvenanceRecord(
            {
                sourceUrl: c?.url,
                title: c?.title,
                providerName,
                retrievalTimestamp,
                dataTimestamp: c?.publishedAt ?? null,
                evidenceType: 'web_citation',
                retrievalStatus: 'retrieved',
                verificationOrigin: 'provider_metadata',
            },
            referenceNowMs
        );
        if (rec.normalizedUrl) {
            if (seen.has(rec.normalizedUrl)) continue;
            seen.add(rec.normalizedUrl);
        }
        out.push(rec);
    }
    return out;
}
