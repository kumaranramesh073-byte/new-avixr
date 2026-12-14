/* ═══════════════════════════════════════════════════════════════════════════
   Q-SIMUTRON — Business DNA Relevance Engine (Deterministic & Explainable)
   Scores any MarketEventCluster from 0 to 100 against Business DNA attributes
   without hardcoding industries.
   ═══════════════════════════════════════════════════════════════════════════ */

import type {
    DnaRelevanceAssessment,
    ExtendedBusinessDNAProfile,
    MarketEventCluster,
} from './types.js';

function tokenizeNormalized(text: string): string[] {
    return text
        .toLowerCase()
        .replace(/[^a-z0-9\s-]/g, ' ')
        .split(/\s+/)
        .filter((t) => t.length >= 3);
}

function findMatchedTerms(eventTextLower: string, eventTokens: Set<string>, phrases: string[]): string[] {
    const matched = new Set<string>();
    for (const rawPhrase of phrases) {
        const phrase = rawPhrase.trim().toLowerCase();
        if (!phrase) continue;
        if (phrase.length >= 4 && eventTextLower.includes(phrase)) {
            matched.add(rawPhrase.trim());
            continue;
        }
        for (const tok of tokenizeNormalized(phrase)) {
            if (eventTokens.has(tok)) {
                matched.add(tok);
            }
        }
    }
    return Array.from(matched);
}

const THREAT_KEYWORDS = [
    'lawsuit', 'tariff', 'ban', 'shortage', 'breach', 'outage', 'layoff',
    'price cut', 'discount', 'competitor', 'antitrust', 'fine', 'recall',
    'downturn', 'delay', 'disruption', 'cyberattack', 'sanction',
];

const OPPORTUNITY_KEYWORDS = [
    'partnership', 'expansion', 'funding', 'grant', 'adoption', 'demand',
    'deregulation', 'breakthrough', 'acquisition', 'launch', 'growth',
    'subsidy', 'contract', 'alliance', 'approval',
];

export function scoreEventAgainstBusinessDna(
    event: MarketEventCluster,
    dna: ExtendedBusinessDNAProfile
): DnaRelevanceAssessment {
    const eventText = [
        event.canonicalTitle,
        event.summary,
        event.category,
        ...event.entities,
    ].join(' ');
    const eventTextLower = eventText.toLowerCase();
    const eventTokens = new Set(tokenizeNormalized(eventText));

    const attributeBuckets: Array<{ attribute: string; terms: string[]; weight: number }> = [
        { attribute: 'industry', terms: [dna.industry], weight: 22 },
        {
            attribute: 'companyProfile',
            terms: [dna.companyName, ...(dna.companyDescription ? [dna.companyDescription] : [])],
            weight: 16,
        },
        { attribute: 'productsServices', terms: dna.productsServices ?? [], weight: 16 },
        { attribute: 'goals', terms: dna.goals ?? [], weight: 14 },
        { attribute: 'competitors', terms: dna.competitors ?? [], weight: 14 },
        { attribute: 'strategicInterests', terms: dna.strategicInterests ?? [], weight: 8 },
        { attribute: 'customerSegments', terms: dna.customerSegments ?? [], weight: 5 },
        { attribute: 'geographicMarkets', terms: dna.geographicMarkets ?? [], weight: 5 },
    ];

    const matchedAttributes: DnaRelevanceAssessment['matchedAttributes'] = [];
    let rawScore = 0;

    for (const bucket of attributeBuckets) {
        if (bucket.terms.length === 0) continue;
        const matched = findMatchedTerms(eventTextLower, eventTokens, bucket.terms);
        if (matched.length > 0) {
            // Full weight if >= 2 distinct matches or exact multi-char match, else 65%
            const earned =
                matched.length >= 2 || matched.some((m) => m.length >= 6)
                    ? bucket.weight
                    : Math.round(bucket.weight * 0.65);
            rawScore += earned;
            matchedAttributes.push({
                attribute: bucket.attribute,
                matchedTerms: matched.slice(0, 6),
                weight: earned,
            });
        }
    }

    const relevanceScore = Math.max(0, Math.min(100, Math.round(rawScore)));

    const threats = THREAT_KEYWORDS.filter((k) => eventTextLower.includes(k)).map(
        (k) => `Potential threat indicator '${k}' detected in event '${event.canonicalTitle}'.`
    );
    const opportunities = OPPORTUNITY_KEYWORDS.filter((k) => eventTextLower.includes(k)).map(
        (k) => `Potential opportunity indicator '${k}' detected in event '${event.canonicalTitle}'.`
    );

    const estimatedBusinessImpact: DnaRelevanceAssessment['estimatedBusinessImpact'] =
        relevanceScore >= 65
            ? 'high'
            : relevanceScore >= 40
              ? 'moderate'
              : relevanceScore >= 15
                ? 'low'
                : 'minimal';

    const explanation =
        matchedAttributes.length > 0
            ? `Relevance score ${relevanceScore}/100 derived from ${matchedAttributes.length} matched Business DNA attribute(s): ${matchedAttributes.map((a) => `${a.attribute} (${a.matchedTerms.join(', ')})`).join('; ')}.`
            : `Relevance score 0/100: no direct overlap detected between event entities/topics and Business DNA attributes for ${dna.companyName} (${dna.industry}).`;

    return {
        eventId: event.id,
        relevanceScore,
        explanation,
        matchedAttributes,
        opportunities,
        threats,
        estimatedBusinessImpact,
        supportingEvidence: event.sourceCitations.map((c) => c.url),
    };
}
