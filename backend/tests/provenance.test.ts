import test from 'node:test';
import assert from 'node:assert/strict';

import {
    buildProvenanceFromCitations,
    createProvenanceRecord,
    DEFAULT_FRESHNESS_THRESHOLDS_MS,
    evaluateFreshness,
    mapClaimsToProvenance,
    sanitizeProvenanceUrl,
} from '../src/utils/provenance.js';
import { verifyClaims } from '../src/services/criticVerifier.js';

test('sanitizeProvenanceUrl strips sensitive query params/credentials and rejects unsafe or malformed URLs', () => {
    const clean = sanitizeProvenanceUrl('https://user:pass@Example.COM/reports/q3/?api_key=secret123&token=abc&page=2#sec');
    assert.equal(clean.sanitizedUrl, 'https://example.com/reports/q3/?page=2');
    assert.equal(clean.normalizedUrl, 'https://example.com/reports/q3/?page=2');

    const trailing = sanitizeProvenanceUrl('https://example.com/reports/q3/');
    assert.equal(trailing.normalizedUrl, 'https://example.com/reports/q3');

    for (const bad of ['javascript:alert(1)', 'data:text/html,hi', 'not-a-url', '', null, undefined]) {
        const res = sanitizeProvenanceUrl(bad);
        assert.equal(res.sanitizedUrl, null);
        assert.equal(res.normalizedUrl, null);
    }
});

test('evaluateFreshness distinguishes fresh, stale, and unknown without inventing timestamps', () => {
    const refNow = Date.parse('2026-12-02T12:00:00.000Z');
    const twoDaysAgo = new Date(refNow - 2 * 24 * 60 * 60 * 1000).toISOString();
    const tenDaysAgo = new Date(refNow - 10 * 24 * 60 * 60 * 1000).toISOString();
    const futureTs = new Date(refNow + 60 * 60 * 1000).toISOString();

    assert.equal(DEFAULT_FRESHNESS_THRESHOLDS_MS.web_citation, 7 * 24 * 60 * 60 * 1000);
    assert.equal(DEFAULT_FRESHNESS_THRESHOLDS_MS.unknown, null);

    const fresh = evaluateFreshness({
        evidenceType: 'web_citation',
        dataTimestamp: twoDaysAgo,
        retrievalTimestamp: twoDaysAgo,
        referenceNowMs: refNow,
    });
    assert.equal(fresh.status, 'fresh');

    const stale = evaluateFreshness({
        evidenceType: 'web_citation',
        dataTimestamp: tenDaysAgo,
        retrievalTimestamp: twoDaysAgo,
        referenceNowMs: refNow,
    });
    assert.equal(stale.status, 'stale');

    const missingTs = evaluateFreshness({
        evidenceType: 'web_citation',
        dataTimestamp: null,
        retrievalTimestamp: null,
        referenceNowMs: refNow,
    });
    assert.equal(missingTs.status, 'unknown');
    assert.equal(missingTs.ageMs, null);

    const noThreshold = evaluateFreshness({
        evidenceType: 'unknown',
        dataTimestamp: twoDaysAgo,
        retrievalTimestamp: twoDaysAgo,
        referenceNowMs: refNow,
    });
    assert.equal(noThreshold.status, 'unknown');

    const future = evaluateFreshness({
        evidenceType: 'web_citation',
        dataTimestamp: futureTs,
        retrievalTimestamp: futureTs,
        referenceNowMs: refNow,
    });
    assert.equal(future.status, 'unknown');

    assert.throws(
        () =>
            evaluateFreshness({
                evidenceType: 'web_citation',
                dataTimestamp: twoDaysAgo,
                retrievalTimestamp: twoDaysAgo,
                maxAgeMs: 0,
                referenceNowMs: refNow,
            }),
        /maxAgeMs must be > 0/
    );
});

test('createProvenanceRecord handles valid, missing, and malformed metadata safely', () => {
    const refNow = Date.parse('2026-12-02T12:00:00.000Z');
    const valid = createProvenanceRecord(
        {
            sourceUrl: 'https://news.example.org/item?token=secret',
            providerName: 'perplexity',
            title: 'Market Update',
            retrievalTimestamp: '2026-12-02T10:00:00.000Z',
            dataTimestamp: '2026-12-01T10:00:00.000Z',
            evidenceType: 'web_citation',
            metricKey: 'revenue_growth',
            unit: '%',
            scope: 'Global',
            timePeriod: 'Q4 2026',
            retrievalStatus: 'retrieved',
            verificationOrigin: 'provider_metadata',
        },
        refNow
    );

    assert.equal(valid.sourceUrl, 'https://news.example.org/item');
    assert.equal(valid.freshness.status, 'fresh');
    assert.equal(valid.retrievalStatus, 'retrieved');
    assert.equal(valid.verificationOrigin, 'provider_metadata');
    assert.equal(valid.limitations.length, 0);

    const malformed = createProvenanceRecord(
        {
            sourceUrl: 'javascript:bad()',
            retrievalTimestamp: 'not-a-date',
            dataTimestamp: 'also-bad',
            maxAgeMs: -5,
        },
        refNow
    );
    assert.equal(malformed.sourceUrl, null);
    assert.equal(malformed.retrievalTimestamp, null);
    assert.equal(malformed.dataTimestamp, null);
    assert.equal(malformed.retrievalStatus, 'not_retrieved');
    assert.equal(malformed.freshness.status, 'unknown');
    assert.ok(malformed.limitations.length >= 3);

    const emptyNull = createProvenanceRecord(null, refNow);
    assert.equal(emptyNull.providerName, 'unknown');
    assert.equal(emptyNull.freshness.status, 'unknown');
});

test('mapClaimsToProvenance supports multiple sources and rejects unit/scope/period mismatches & inaccessible records', () => {
    const refNow = Date.parse('2026-12-02T12:00:00.000Z');
    const ts = '2026-12-02T10:00:00.000Z';

    const records = [
        createProvenanceRecord({
            evidenceId: 'ev-1',
            sourceUrl: 'https://example.com/a',
            providerName: 'perplexity',
            retrievalTimestamp: ts,
            evidenceType: 'web_citation',
            metricKey: 'rev_growth',
            unit: '%',
            scope: 'Global',
            timePeriod: 'Q4 2026',
            retrievalStatus: 'retrieved',
        }, refNow),
        createProvenanceRecord({
            evidenceId: 'ev-2',
            sourceUrl: 'https://example.com/b',
            providerName: 'tavily',
            retrievalTimestamp: ts,
            evidenceType: 'web_citation',
            metricKey: 'rev_growth',
            unit: '%',
            scope: 'Global',
            timePeriod: 'Q4 2026',
            retrievalStatus: 'retrieved',
        }, refNow),
        createProvenanceRecord({
            evidenceId: 'ev-mismatch',
            sourceUrl: 'https://example.com/c',
            providerName: 'sec',
            retrievalTimestamp: ts,
            evidenceType: 'financial_filing',
            metricKey: 'rev_growth',
            unit: 'USD',
            scope: 'US',
            timePeriod: 'Q1 2025',
            retrievalStatus: 'retrieved',
        }, refNow),
        createProvenanceRecord({
            evidenceId: 'ev-locked',
            sourceUrl: 'https://example.com/locked',
            providerName: 'sec',
            retrievalTimestamp: ts,
            evidenceType: 'financial_filing',
            retrievalStatus: 'inaccessible',
        }, refNow),
    ];

    const mapped = mapClaimsToProvenance(
        [
            {
                claimId: 'c1',
                metricKey: 'rev_growth',
                unit: '%',
                scope: 'Global',
                timePeriod: 'Q4 2026',
                sourceUrls: ['https://example.com/a/', 'https://example.com/b'],
            },
            {
                claimId: 'c2',
                sourceUrls: ['https://example.com/locked'],
            },
            {
                claimId: 'c3',
                metricKey: 'unknown_metric',
            },
        ],
        records
    );

    assert.deepEqual(mapped[0].matchedEvidenceIds, ['ev-1', 'ev-2']);
    assert.equal(mapped[0].missingEvidence, false);
    assert.equal(mapped[0].mismatchedEvidence.length, 1);

    assert.equal(mapped[1].missingEvidence, true);
    assert.equal(mapped[1].mismatchedEvidence[0].evidenceId, 'ev-locked');

    assert.equal(mapped[2].missingEvidence, true);
});

test('buildProvenanceFromCitations deduplicates and integrates with Stage 5 CriticVerifier', () => {
    const refNow = Date.parse('2026-12-02T12:00:00.000Z');
    const retrievalTs = '2026-12-02T11:00:00.000Z';
    const staleDate = '2026-11-01T00:00:00.000Z';

    const recs = buildProvenanceFromCitations(
        [
            { url: 'https://example.com/news/1/', title: 'News 1', publishedAt: staleDate },
            { url: 'https://example.com/news/1', title: 'Duplicate' },
        ],
        'perplexity',
        retrievalTs,
        refNow
    );
    assert.equal(recs.length, 1);
    assert.equal(recs[0].freshness.status, 'stale');

    const report = verifyClaims({
        sources: [
            {
                url: recs[0].sourceUrl!,
                title: recs[0].title!,
                content: 'Revenue increased 10%.',
                accessible: true,
                provenance: recs[0],
            },
        ],
        claims: [
            {
                id: 'c1',
                agent: 'MarketAgent',
                claim: 'Revenue increased 10%.',
                claimType: 'factual',
                sourceUrls: ['https://example.com/news/1'],
            },
        ],
    });

    assert.equal(report.available, true);
    assert.equal(report.results[0].status, 'VERIFIED');
    assert.equal(report.provenanceSummary?.totalRecords, 1);
    assert.equal(report.provenanceSummary?.staleCount, 1);
    assert.ok(report.limitations.some(l => l.includes('stale')));
});
