/* ═══════════════════════════════════════════════════════════════════════════
   Q-Simutron — Genuine Competitor Intelligence & Early-Warning Radar Service
   - Persists strictly to Supabase `public.competitor_intelligence` (org-scoped)
   - Uses SSRF-safe website scraping + official arXiv / DuckDuckGo / Tavily APIs
   - Deduplicates weak signals via SHA-256 hash; tracks historical diffs
   - Feeds verified intelligence + Business DNA into real `runSimulation()`
   - ZERO fabricated competitors, fake prices, or invented signals
   ═══════════════════════════════════════════════════════════════════════════ */

import crypto from 'node:crypto';
import { supabaseAdmin } from '../middleware/auth.js';
import { config } from '../config.js';
import { callClaude, callGroq } from '../groq.js';
import { loadActiveBusinessDNA, formatDnaSummary } from './userContext.js';
import { isConsentGranted } from './consentService.js';
import { arithmeticMean, clampRange, roundTo } from '../utils/math.js';
import {
    scrapeWebsiteSafe,
    validateAndResolveTargetUrl,
    type DiscoveryOptions,
} from './websiteDiscovery.js';
import { decodeHtmlEntitiesAndStripTags, normalizeArticleUrl } from './newsValidator.js';
import { parallelDDGSearch } from '../engines/deepResearch/duckDuckGoClient.js';
import { parallelTavilySearch } from '../engines/deepResearch/tavilyClient.js';
import { runSimulation, type SimulationResult } from '../engines/simulationEngine.js';
import { scoreDecision, type DecisionScore } from '../engines/decisionScoring.js';
import { SupabaseMarketIntelligenceStore } from './marketIntelligence/index.js';

export type CompetitorClassification = 'direct' | 'indirect' | 'substitute';
export type DiscoveryOrigin = 'manual' | 'discovered';

export interface PricingPlanInfo {
    planName: string;
    priceText: string;
    billingCycle?: string;
    sourceUrl: string;
}

export interface CompetitorWebsiteAnalysis {
    websiteUrl: string;
    finalUrl: string | null;
    scrapeStatus: string;
    lastVerifiedAt: string | null;
    companyDescription: string | null;
    products: string[];
    services: string[];
    pricingStatus: 'Verified' | 'Not Publicly Available' | 'Not Verified';
    pricingPlans: PricingPlanInfo[];
    features: string[];
    targetCustomers: string[];
    geographicMarkets: string[];
    businessModel: string | null;
    positioning: string | null;
    announcements: string[];
    promotions: string[];
    sourceUrls: string[];
    warnings: string[];
}

export interface CompetitorHistoryEntry {
    timestamp: string;
    field: string;
    previousValue: string;
    newValue: string;
    source: string;
}

export interface WeakSignal {
    id: string;
    signalHash: string;
    title: string;
    competitorName: string;
    category:
        | 'patent_filing'
        | 'research_paper'
        | 'hiring_trend'
        | 'company_announcement'
        | 'product_launch'
        | 'press_release'
        | 'market_news'
        | 'pricing_change'
        | 'website_change';
    sourceUrl: string;
    sourceName: string;
    publishedAt: string | null;
    detectedAt: string;
    evidence: string;
    extractedInfo: string;
    strategicImplication: string;
    confidenceLevel: 'high' | 'medium' | 'low';
    signalStrength: number; // 0-100
    verificationStatus: 'verified' | 'unverified';
}

export interface ProbabilisticForecast {
    id: string;
    predictedEvent: string;
    /** Deterministic mean signal-strength score (0-100); retained under `probability` for API compatibility. */
    probability: number; // 0-100
    signalStrengthScore?: number; // 0-100 transparent mean of supporting signalStrength values
    isHeuristicScore?: boolean;
    confidenceLabel: 'high' | 'medium' | 'low';
    supportingSignalIds: string[];
    sourceReferences: string[];
    reasoning: string;
    alternativeExplanations: string[];
    limitations: string;
    timeHorizon: string;
    disclaimer: string;
    generatedAt: string;
}

export interface ComparisonSectionItem {
    dimension: string;
    ourBusiness: string;
    competitor: string;
    status: 'Verified' | 'Inferred' | 'Unavailable' | 'Outdated';
    evidenceUrl?: string;
}

export interface CompetitorComparisonReport {
    generatedAt: string;
    competitorName: string;
    ourCompanyName: string;
    sections: ComparisonSectionItem[];
    strengths: string[];
    weaknesses: string[];
    differentiationOpportunities: string[];
    competitiveGaps: string[];
    potentialThreats: string[];
    limitations: string[];
}

export interface CompetitorRecord {
    id: string;
    organizationId: string;
    userId: string;
    competitorName: string;
    industry: string;
    threatLevel: string;
    marketVelocity: number;
    discoverySource: DiscoveryOrigin;
    competitorType: CompetitorClassification;
    websiteUrl: string | null;
    websiteAnalysis: CompetitorWebsiteAnalysis | null;
    comparisonReport: CompetitorComparisonReport | null;
    signals: WeakSignal[];
    forecasts: ProbabilisticForecast[];
    history: CompetitorHistoryEntry[];
    lastDetectedAt: string | null;
    createdAt: string;
}

function emptyAnalysis(websiteUrl: string, warnings: string[] = []): CompetitorWebsiteAnalysis {
    return {
        websiteUrl,
        finalUrl: null,
        scrapeStatus: 'not_analyzed',
        lastVerifiedAt: null,
        companyDescription: null,
        products: [],
        services: [],
        pricingStatus: 'Not Verified',
        pricingPlans: [],
        features: [],
        targetCustomers: [],
        geographicMarkets: [],
        businessModel: null,
        positioning: null,
        announcements: [],
        promotions: [],
        sourceUrls: websiteUrl ? [websiteUrl] : [],
        warnings,
    };
}

function mapRowToCompetitor(row: Record<string, any>): CompetitorRecord {
    const src = (row.source_data && typeof row.source_data === 'object' ? row.source_data : {}) as Record<string, any>;
    const sigs = Array.isArray(row.signals) ? (row.signals as WeakSignal[]) : [];
    return {
        id: row.id,
        organizationId: row.organization_id,
        userId: row.user_id,
        competitorName: row.competitor_name,
        industry: row.industry || 'Unknown',
        threatLevel: row.threat_level || 'unassessed',
        marketVelocity: Number(row.market_velocity ?? 0),
        discoverySource: src.discoverySource === 'discovered' ? 'discovered' : 'manual',
        competitorType: src.competitorType === 'indirect' || src.competitorType === 'substitute'
            ? src.competitorType
            : 'direct',
        websiteUrl: src.websiteUrl || null,
        websiteAnalysis: src.websiteAnalysis || null,
        comparisonReport: src.comparisonReport || null,
        signals: sigs,
        forecasts: Array.isArray(src.forecasts) ? src.forecasts : [],
        history: Array.isArray(src.history) ? src.history : [],
        lastDetectedAt: row.last_detected_at || null,
        createdAt: row.created_at,
    };
}

function normalizeDomain(rawUrl: string | null | undefined): string {
    if (!rawUrl) return '';
    try {
        const u = new URL(rawUrl.startsWith('http') ? rawUrl : `https://${rawUrl}`);
        return u.hostname.toLowerCase().replace(/^www\./, '');
    } catch {
        return '';
    }
}

export async function listCompetitors(organizationId: string): Promise<CompetitorRecord[]> {
    const { data, error } = await supabaseAdmin
        .from('competitor_intelligence')
        .select('*')
        .eq('organization_id', organizationId)
        .order('created_at', { ascending: false });

    if (error) throw new Error(`Failed to load competitors: ${error.message}`);
    return (data ?? []).map(mapRowToCompetitor);
}

export async function getCompetitorById(organizationId: string, id: string): Promise<CompetitorRecord | null> {
    const { data, error } = await supabaseAdmin
        .from('competitor_intelligence')
        .select('*')
        .eq('id', id)
        .eq('organization_id', organizationId)
        .maybeSingle();

    if (error) throw new Error(`Failed to load competitor: ${error.message}`);
    return data ? mapRowToCompetitor(data) : null;
}

export async function upsertCompetitor(
    organizationId: string,
    userId: string,
    input: {
        competitorName: string;
        websiteUrl?: string;
        industry?: string;
        competitorType?: CompetitorClassification;
        discoverySource?: DiscoveryOrigin;
        analyzeNow?: boolean;
    },
    opts: DiscoveryOptions = {}
): Promise<CompetitorRecord> {
    const cleanName = input.competitorName.trim();
    if (!cleanName) throw new Error('competitorName is required');

    let normalizedWebsite: string | null = null;
    if (input.websiteUrl?.trim()) {
        const parsed = await validateAndResolveTargetUrl(input.websiteUrl.trim(), opts);
        normalizedWebsite = parsed.toString();
    }

    const existingList = await listCompetitors(organizationId);
    const targetDomain = normalizeDomain(normalizedWebsite);
    const existing = existingList.find(c =>
        c.competitorName.toLowerCase() === cleanName.toLowerCase() ||
        (targetDomain && normalizeDomain(c.websiteUrl) === targetDomain)
    );

    const now = new Date().toISOString();
    let websiteAnalysis: CompetitorWebsiteAnalysis | null = existing?.websiteAnalysis ?? null;
    const history: CompetitorHistoryEntry[] = [...(existing?.history ?? [])];

    if (normalizedWebsite && input.analyzeNow !== false) {
        websiteAnalysis = await analyzeCompetitorWebsite(normalizedWebsite, opts);
        if (existing?.websiteAnalysis?.companyDescription &&
            websiteAnalysis.companyDescription &&
            existing.websiteAnalysis.companyDescription !== websiteAnalysis.companyDescription) {
            history.unshift({
                timestamp: now,
                field: 'companyDescription',
                previousValue: existing.websiteAnalysis.companyDescription,
                newValue: websiteAnalysis.companyDescription,
                source: normalizedWebsite,
            });
        }
    }

    const nextSourceData = {
        discoverySource: existing?.discoverySource ?? input.discoverySource ?? 'manual',
        competitorType: input.competitorType ?? existing?.competitorType ?? 'direct',
        websiteUrl: normalizedWebsite ?? existing?.websiteUrl ?? null,
        websiteAnalysis,
        comparisonReport: existing?.comparisonReport ?? null,
        forecasts: existing?.forecasts ?? [],
        history: history.slice(0, 50),
    };

    const nextIndustry = input.industry?.trim() || existing?.industry || 'Unverified';

    if (existing) {
        if (existing.industry !== nextIndustry) {
            history.unshift({
                timestamp: now,
                field: 'industry',
                previousValue: existing.industry,
                newValue: nextIndustry,
                source: 'profile_update',
            });
            nextSourceData.history = history.slice(0, 50);
        }
        const { data, error } = await supabaseAdmin
            .from('competitor_intelligence')
            .update({
                competitor_name: cleanName,
                industry: nextIndustry,
                source_data: nextSourceData,
                last_detected_at: websiteAnalysis?.lastVerifiedAt || existing.lastDetectedAt,
            })
            .eq('id', existing.id)
            .eq('organization_id', organizationId)
            .select('*')
            .single();

        if (error || !data) throw new Error(`Failed to update competitor: ${error?.message}`);
        return mapRowToCompetitor(data);
    }

    const { data, error } = await supabaseAdmin
        .from('competitor_intelligence')
        .insert({
            organization_id: organizationId,
            user_id: userId,
            competitor_name: cleanName,
            industry: nextIndustry,
            threat_level: null,
            market_velocity: 0,
            signals: [],
            source_data: nextSourceData,
            last_detected_at: websiteAnalysis?.lastVerifiedAt ?? now,
        })
        .select('*')
        .single();

    if (error || !data) throw new Error(`Failed to create competitor: ${error?.message}`);
    return mapRowToCompetitor(data);
}

export async function deleteCompetitor(organizationId: string, id: string): Promise<boolean> {
    const { data, error } = await supabaseAdmin
        .from('competitor_intelligence')
        .delete()
        .eq('id', id)
        .eq('organization_id', organizationId)
        .select('id');

    if (error) throw new Error(`Failed to delete competitor: ${error.message}`);
    return (data?.length ?? 0) > 0;
}

// ─── 2. Genuine Competitor Website & Pricing Analysis ────────────────────────

function extractPricingFromText(text: string, sourceUrl: string): PricingPlanInfo[] {
    const plans: PricingPlanInfo[] = [];
    const seen = new Set<string>();
    const tierPriceRe = /\b(Free|Starter|Basic|Pro|Plus|Growth|Team|Business|Enterprise)\b[^.\n]{0,45}?([$₹€£]\s?\d[\d,]*(?:\.\d{1,2})?(?:\s*\/\s*(?:mo|month|yr|year|user))?)/gi;
    let m: RegExpExecArray | null;
    while ((m = tierPriceRe.exec(text)) !== null && plans.length < 8) {
        const planName = m[1].trim();
        const priceText = m[2].replace(/\s+/g, ' ').trim();
        const key = `${planName.toLowerCase()}::${priceText.toLowerCase()}`;
        if (!seen.has(key)) {
            seen.add(key);
            plans.push({
                planName,
                priceText,
                billingCycle: /yr|year/i.test(priceText) ? 'annual' : /mo|month/i.test(priceText) ? 'monthly' : undefined,
                sourceUrl,
            });
        }
    }
    return plans;
}

export async function analyzeCompetitorWebsite(
    rawUrl: string,
    opts: DiscoveryOptions = {}
): Promise<CompetitorWebsiteAnalysis> {
    const scraped = await scrapeWebsiteSafe(rawUrl, opts);
    if (!scraped.ok) {
        return {
            ...emptyAnalysis(rawUrl, [scraped.error || `Scraping failed (${scraped.scrapeStatus})`]),
            scrapeStatus: scraped.scrapeStatus,
            finalUrl: scraped.finalUrl,
            pricingStatus: 'Not Verified',
        };
    }

    const now = new Date().toISOString();
    const targetUrl = scraped.finalUrl || scraped.websiteUrl;
    const sourceUrls = [targetUrl];
    const warnings: string[] = [];

    // Probe /pricing on the same validated origin if not already on /pricing
    let pricingText = scraped.visibleText;
    let pricingUrl = targetUrl;
    try {
        const u = new URL(targetUrl);
        if (!u.pathname.toLowerCase().includes('pricing')) {
            const candidate = `${u.origin}/pricing`;
            const pricingScrape = await scrapeWebsiteSafe(candidate, opts);
            if (pricingScrape.ok && pricingScrape.visibleText.length >= 40) {
                pricingText = `${pricingText}\n${pricingScrape.visibleText}`;
                pricingUrl = pricingScrape.finalUrl || candidate;
                sourceUrls.push(pricingUrl);
            }
        }
    } catch {
        /* ignore subpage probe error */
    }

    const deterministicPlans = extractPricingFromText(pricingText, pricingUrl);
    let companyDescription = scraped.metaDescription || scraped.ogDescription || null;
    const products: string[] = [];
    const services: string[] = [];
    for (const obj of scraped.jsonLd) {
        const t = String(obj['@type'] || '').toLowerCase();
        if (t.includes('product') && typeof obj.name === 'string') products.push(obj.name.trim());
        if (t.includes('service') && typeof obj.name === 'string') services.push(obj.name.trim());
    }

    let features = scraped.headings.slice(0, 8);
    let targetCustomers: string[] = [];
    let geographicMarkets: string[] = [];
    let businessModel: string | null = null;
    let positioning: string | null = scraped.headings[0] ?? null;
    let announcements: string[] = [];
    let promotions: string[] = [];
    let finalPlans = deterministicPlans;

    if (config.llmApiKey && scraped.visibleText.length >= 60) {
        try {
            const raw = await callClaude(
                `Extract ONLY verified public competitor facts from the scraped website text below.
NEVER invent pricing, features, customers, or announcements not explicitly present.
Return ONLY valid JSON:
{
  "companyDescription": string|null,
  "products": string[],
  "services": string[],
  "pricingPlans": [{"planName":string,"priceText":string,"billingCycle":string}],
  "features": string[],
  "targetCustomers": string[],
  "geographicMarkets": string[],
  "businessModel": string|null,
  "positioning": string|null,
  "announcements": string[],
  "promotions": string[]
}`,
                `URL: ${targetUrl}\nTitle: ${scraped.title}\nHeadings: ${JSON.stringify(scraped.headings)}\nContent:\n${pricingText.slice(0, 6000)}`,
                1000
            );
            const parsed = JSON.parse(raw.replace(/```json|```/g, '').trim()) as Record<string, any>;
            if (typeof parsed.companyDescription === 'string' && parsed.companyDescription.trim()) {
                companyDescription = parsed.companyDescription.trim();
            }
            if (Array.isArray(parsed.products) && parsed.products.length > 0) {
                products.push(...parsed.products.map((x: unknown) => String(x)).filter(Boolean));
            }
            if (Array.isArray(parsed.services) && parsed.services.length > 0) {
                services.push(...parsed.services.map((x: unknown) => String(x)).filter(Boolean));
            }
            if (Array.isArray(parsed.pricingPlans) && parsed.pricingPlans.length > 0) {
                finalPlans = parsed.pricingPlans
                    .filter((p: any) => p?.planName && p?.priceText)
                    .map((p: any) => ({
                        planName: String(p.planName),
                        priceText: String(p.priceText),
                        billingCycle: p.billingCycle ? String(p.billingCycle) : undefined,
                        sourceUrl: pricingUrl,
                    }));
            }
            if (Array.isArray(parsed.features) && parsed.features.length > 0) {
                features = parsed.features.map((x: unknown) => String(x)).filter(Boolean);
            }
            if (Array.isArray(parsed.targetCustomers)) {
                targetCustomers = parsed.targetCustomers.map((x: unknown) => String(x)).filter(Boolean);
            }
            if (Array.isArray(parsed.geographicMarkets)) {
                geographicMarkets = parsed.geographicMarkets.map((x: unknown) => String(x)).filter(Boolean);
            }
            if (typeof parsed.businessModel === 'string' && parsed.businessModel.trim()) {
                businessModel = parsed.businessModel.trim();
            }
            if (typeof parsed.positioning === 'string' && parsed.positioning.trim()) {
                positioning = parsed.positioning.trim();
            }
            if (Array.isArray(parsed.announcements)) {
                announcements = parsed.announcements.map((x: unknown) => String(x)).filter(Boolean);
            }
            if (Array.isArray(parsed.promotions)) {
                promotions = parsed.promotions.map((x: unknown) => String(x)).filter(Boolean);
            }
        } catch {
            warnings.push('AI summarization unavailable; showing deterministic website extraction.');
        }
    } else if (!config.llmApiKey) {
        warnings.push('LLM API key not configured; showing deterministic HTML/pricing extraction only.');
    }

    return {
        websiteUrl: scraped.websiteUrl,
        finalUrl: targetUrl,
        scrapeStatus: scraped.scrapeStatus,
        lastVerifiedAt: now,
        companyDescription,
        products: Array.from(new Set(products)).slice(0, 12),
        services: Array.from(new Set(services)).slice(0, 12),
        pricingStatus: finalPlans.length > 0 ? 'Verified' : 'Not Publicly Available',
        pricingPlans: finalPlans,
        features: Array.from(new Set(features)).slice(0, 12),
        targetCustomers: Array.from(new Set(targetCustomers)).slice(0, 10),
        geographicMarkets: Array.from(new Set(geographicMarkets)).slice(0, 10),
        businessModel,
        positioning,
        announcements: Array.from(new Set(announcements)).slice(0, 8),
        promotions: Array.from(new Set(promotions)).slice(0, 8),
        sourceUrls,
        warnings,
    };
}

// ─── 1. Public Competitor Discovery ──────────────────────────────────────────

export interface DiscoveredCompetitorCandidate {
    competitorName: string;
    websiteUrl: string | null;
    competitorType: CompetitorClassification;
    industry: string;
    evidenceSnippet: string;
    sourceUrl: string;
}

export async function discoverPublicCompetitors(
    organizationId: string,
    userId: string,
    customQuery?: string
): Promise<{
    candidates: DiscoveredCompetitorCandidate[];
    provider: string;
    warnings: string[];
}> {
    const dna = await loadActiveBusinessDNA(userId).catch(() => null);
    const seed = customQuery?.trim() || (dna ? `${dna.companyName} ${dna.industry} competitors alternatives` : '');
    if (!seed) {
        return {
            candidates: [],
            provider: 'none',
            warnings: ['Provide a search query or complete Business DNA so public competitors can be searched.'],
        };
    }

    const queries = [
        seed,
        dna?.industry ? `top ${dna.industry} platforms alternatives` : `${seed} alternatives`,
    ];

    const provider = config.tavilyApiKey ? 'tavily' : 'duckduckgo';
    const hits = config.tavilyApiKey
        ? await parallelTavilySearch(queries)
        : await parallelDDGSearch(queries);

    const citations = hits.flatMap(h => h.citations).slice(0, 12);
    if (citations.length === 0) {
        return {
            candidates: [],
            provider,
            warnings: ['Public search returned no verifiable competitor sources. Add competitors manually using their website URL.'],
        };
    }

    const candidates: DiscoveredCompetitorCandidate[] = [];
    const seenDomains = new Set<string>();
    const ownDomain = normalizeDomain(dna?.companyWebsite);

    for (const c of citations) {
        const domain = normalizeDomain(c.url);
        if (!domain || domain === ownDomain || seenDomains.has(domain)) continue;
        seenDomains.add(domain);
        const titlePart = c.title.split(/\s[|\-–—:]\s/)[0]?.trim() || domain;
        candidates.push({
            competitorName: titlePart.slice(0, 80),
            websiteUrl: `https://${domain}`,
            competitorType: /alternative|substitute|vs/i.test(c.title) ? 'indirect' : 'direct',
            industry: dna?.industry || 'Unknown',
            evidenceSnippet: c.snippet.slice(0, 240),
            sourceUrl: c.url,
        });
        if (candidates.length >= 8) break;
    }

    return { candidates, provider, warnings: [] };
}

// ─── 3. Business DNA vs Competitor Comparison ────────────────────────────────

export async function generateCompetitorComparison(
    organizationId: string,
    userId: string,
    competitorId: string
): Promise<CompetitorComparisonReport> {
    const [competitor, dnaConsent] = await Promise.all([
        getCompetitorById(organizationId, competitorId),
        isConsentGranted(organizationId, userId, 'business_dna'),
    ]);
    const dna = dnaConsent ? await loadActiveBusinessDNA(userId) : null;
    if (!competitor) throw new Error('Competitor not found');

    const wa = competitor.websiteAnalysis;
    const ourName = dna?.companyName || 'Our Business (DNA Not Configured)';
    const sections: ComparisonSectionItem[] = [
        {
            dimension: 'Products & Services',
            ourBusiness: dna?.companyDescription || 'Not set in Business DNA',
            competitor: wa && (wa.products.length > 0 || wa.services.length > 0)
                ? [...wa.products, ...wa.services].join(', ')
                : 'Not Publicly Available / Not Extracted',
            status: wa && (wa.products.length > 0 || wa.services.length > 0) ? 'Verified' : 'Unavailable',
            evidenceUrl: wa?.sourceUrls[0],
        },
        {
            dimension: 'Pricing & Plans',
            ourBusiness: 'Not stored in minimal Business DNA',
            competitor: wa?.pricingPlans && wa.pricingPlans.length > 0
                ? wa.pricingPlans.map(p => `${p.planName}: ${p.priceText}`).join('; ')
                : 'Not Publicly Available',
            status: wa?.pricingPlans && wa.pricingPlans.length > 0 ? 'Verified' : 'Unavailable',
            evidenceUrl: wa?.pricingPlans[0]?.sourceUrl,
        },
        {
            dimension: 'Features & Capabilities',
            ourBusiness: dna?.goals?.join(', ') || 'Not set',
            competitor: wa?.features && wa.features.length > 0 ? wa.features.slice(0, 6).join(', ') : 'Unavailable',
            status: wa?.features && wa.features.length > 0 ? 'Verified' : 'Unavailable',
            evidenceUrl: wa?.sourceUrls[0],
        },
        {
            dimension: 'Target Customers',
            ourBusiness: dna?.industry || 'Unknown',
            competitor: wa?.targetCustomers && wa.targetCustomers.length > 0 ? wa.targetCustomers.join(', ') : 'Unavailable',
            status: wa?.targetCustomers && wa.targetCustomers.length > 0 ? 'Verified' : 'Unavailable',
            evidenceUrl: wa?.sourceUrls[0],
        },
        {
            dimension: 'Market Positioning',
            ourBusiness: dna?.companyDescription || 'Unknown',
            competitor: wa?.positioning || wa?.companyDescription || 'Unavailable',
            status: wa?.positioning || wa?.companyDescription ? 'Verified' : 'Unavailable',
            evidenceUrl: wa?.sourceUrls[0],
        },
        {
            dimension: 'Geographic Coverage',
            ourBusiness: 'Not specified in minimal Business DNA',
            competitor: wa?.geographicMarkets && wa.geographicMarkets.length > 0 ? wa.geographicMarkets.join(', ') : 'Unavailable',
            status: wa?.geographicMarkets && wa.geographicMarkets.length > 0 ? 'Verified' : 'Unavailable',
            evidenceUrl: wa?.sourceUrls[0],
        },
    ];

    const limitations: string[] = [];
    if (!wa || wa.scrapeStatus !== 'success') {
        limitations.push('Competitor website analysis is incomplete or unavailable.');
    }
    if (!wa?.pricingPlans.length) {
        limitations.push('Competitor pricing is not publicly listed on the analyzed pages.');
    }

    const report: CompetitorComparisonReport = {
        generatedAt: new Date().toISOString(),
        competitorName: competitor.competitorName,
        ourCompanyName: ourName,
        sections,
        strengths: wa?.features?.slice(0, 3).map(f => `Verified capability listed: ${f}`) ?? [],
        weaknesses: wa?.pricingStatus !== 'Verified' ? ['Opaque public pricing may slow self-serve buyer evaluation'] : [],
        differentiationOpportunities: dna?.goals?.map(g => `Align positioning around ${g}`) ?? [],
        competitiveGaps: sections.filter(s => s.status === 'Unavailable').map(s => `${s.dimension} unverified for ${competitor.competitorName}`),
        potentialThreats: competitor.signals.slice(0, 3).map(s => `${s.category}: ${s.title}`),
        limitations,
    };

    await supabaseAdmin
        .from('competitor_intelligence')
        .update({
            source_data: {
                discoverySource: competitor.discoverySource,
                competitorType: competitor.competitorType,
                websiteUrl: competitor.websiteUrl,
                websiteAnalysis: competitor.websiteAnalysis,
                comparisonReport: report,
                forecasts: competitor.forecasts,
                history: competitor.history,
            },
        })
        .eq('id', competitor.id)
        .eq('organization_id', organizationId);

    return report;
}

// ─── 5 & 6. Early-Warning Weak Signals + Probabilistic Forecasting ───────────

async function fetchArxivSignals(competitorName: string): Promise<WeakSignal[]> {
    try {
        const q = encodeURIComponent(`all:"${competitorName}"`);
        const res = await fetch(
            `https://export.arxiv.org/api/query?search_query=${q}&start=0&max_results=3&sortBy=submittedDate&sortOrder=descending`,
            { signal: AbortSignal.timeout(8_000) }
        );
        if (!res.ok) return [];
        const xml = await res.text();
        const entries = xml.match(/<entry>[\s\S]*?<\/entry>/g) ?? [];
        const now = new Date().toISOString();
        const out: WeakSignal[] = [];
        for (const entry of entries) {
            const title = decodeHtmlEntitiesAndStripTags(entry.match(/<title>([\s\S]*?)<\/title>/)?.[1]);
            const idUrl = decodeHtmlEntitiesAndStripTags(entry.match(/<id>([\s\S]*?)<\/id>/)?.[1]);
            const published = decodeHtmlEntitiesAndStripTags(entry.match(/<published>([\s\S]*?)<\/published>/)?.[1]);
            const summary = decodeHtmlEntitiesAndStripTags(entry.match(/<summary>([\s\S]*?)<\/summary>/)?.[1]);
            if (!title || !idUrl) continue;
            const norm = normalizeArticleUrl(idUrl);
            if (!norm) continue;
            out.push({
                id: crypto.randomUUID(),
                signalHash: crypto.createHash('sha256').update(`${competitorName}::${norm.normalized}`).digest('hex'),
                title,
                competitorName,
                category: 'research_paper',
                sourceUrl: norm.normalized,
                sourceName: 'arXiv',
                publishedAt: published || null,
                detectedAt: now,
                evidence: summary.slice(0, 260),
                extractedInfo: summary.slice(0, 200),
                strategicImplication: 'Indicates public R&D publication activity relevant to technical capabilities.',
                confidenceLevel: 'high',
                signalStrength: 70,
                verificationStatus: 'verified',
            });
        }
        return out;
    } catch {
        return [];
    }
}

function classifySignalCategory(text: string): WeakSignal['category'] {
    const lower = text.toLowerCase();
    if (/patent|uspto|wipo|epo/.test(lower)) return 'patent_filing';
    if (/hiring|careers|job|recruiting|headcount/.test(lower)) return 'hiring_trend';
    if (/pricing|price|tier|discount|subscription/.test(lower)) return 'pricing_change';
    if (/launch|release|introduces|announces new/.test(lower)) return 'product_launch';
    if (/press release|pr newswire|business wire/.test(lower)) return 'press_release';
    if (/arxiv|research paper|study/.test(lower)) return 'research_paper';
    return 'market_news';
}

export function generateProbabilisticForecastsFromSignals(
    competitorName: string,
    signals: WeakSignal[]
): ProbabilisticForecast[] {
    if (signals.length === 0) return [];
    const now = new Date().toISOString();
    const byCat = new Map<WeakSignal['category'], WeakSignal[]>();
    for (const s of signals) {
        const arr = byCat.get(s.category) ?? [];
        arr.push(s);
        byCat.set(s.category, arr);
    }

    const forecasts: ProbabilisticForecast[] = [];
    for (const [cat, items] of byCat.entries()) {
        const validStrengths = items.map(x =>
            clampRange(roundTo(x.signalStrength, 0), 0, 100, 'signalStrength')
        );
        const signalStrengthScore = roundTo(arithmeticMean(validStrengths), 0);
        const eventMap: Record<WeakSignal['category'], string> = {
            patent_filing: `${competitorName} may commercialize new patented technology`,
            research_paper: `${competitorName} may translate published R&D into upcoming product features`,
            hiring_trend: `${competitorName} may expand capacity or enter new functional areas`,
            product_launch: `${competitorName} may accelerate product rollout or bundle expansion`,
            pricing_change: `${competitorName} may adjust pricing tiers or promotional positioning`,
            press_release: `${competitorName} may pursue partnerships or regional expansion`,
            company_announcement: `${competitorName} may execute announced strategic initiatives`,
            market_news: `${competitorName} may respond to ongoing market coverage and demand shifts`,
            website_change: `${competitorName} has updated public messaging or product positioning`,
        };

        forecasts.push({
            id: crypto.randomUUID(),
            predictedEvent: eventMap[cat],
            probability: signalStrengthScore,
            signalStrengthScore,
            isHeuristicScore: true,
            confidenceLabel: signalStrengthScore >= 65 ? 'high' : signalStrengthScore >= 40 ? 'medium' : 'low',
            supportingSignalIds: items.map(i => i.id),
            sourceReferences: items.map(i => i.sourceUrl).slice(0, 5),
            reasoning: `Mean signal strength (${signalStrengthScore}/100) across ${items.length} public '${cat}' signal(s) referencing ${competitorName}.`,
            alternativeExplanations: [
                'Public announcements or job/research postings may represent exploratory work rather than immediate commercial rollout.',
                'Signal volume is limited to publicly indexed sources and may reflect external commentary rather than confirmed timelines.',
            ],
            limitations: 'Based strictly on public signals; heuristic signal-strength score (0-100), not a calibrated statistical probability.',
            timeHorizon: '30–90 days',
            disclaimer: 'Probabilistic forecast heuristic (mean signal strength) derived from public signals — not a calibrated probability or confirmed fact.',
            generatedAt: now,
        });
    }
    return forecasts.slice(0, 6);
}

export async function collectWeakSignalsForCompetitor(
    organizationId: string,
    competitorId: string,
    opts: DiscoveryOptions = {}
): Promise<{
    competitor: CompetitorRecord;
    signalsAdded: number;
    sourcesChecked: Record<string, string>;
}> {
    const competitor = await getCompetitorById(organizationId, competitorId);
    if (!competitor) throw new Error('Competitor not found');

    const now = new Date().toISOString();
    const sourcesChecked: Record<string, string> = {};
    const collected: WeakSignal[] = [];

    // 1. Public arXiv research papers
    const arxivSignals = await fetchArxivSignals(competitor.competitorName);
    sourcesChecked.arxiv = `checked (${arxivSignals.length} hits)`;
    collected.push(...arxivSignals);

    // 2. Public web / patent / hiring / announcement search (Tavily or free DuckDuckGo)
    const queries = [
        `"${competitor.competitorName}" announcement launch pricing`,
        `"${competitor.competitorName}" hiring careers patent`,
    ];
    try {
        const hits = config.tavilyApiKey
            ? await parallelTavilySearch(queries)
            : await parallelDDGSearch(queries);
        const searchProvider = config.tavilyApiKey ? 'tavily' : 'duckduckgo';
        const citations = hits.flatMap(h => h.citations).slice(0, 10);
        sourcesChecked[searchProvider] = citations.length > 0 ? `ok (${citations.length} citations)` : 'ok (0 hits)';

        for (const c of citations) {
            const norm = normalizeArticleUrl(c.url);
            if (!norm || /(^|\.)example\.(com|org|net)$/i.test(norm.domain)) continue;
            const cat = classifySignalCategory(`${c.title} ${c.snippet}`);
            collected.push({
                id: crypto.randomUUID(),
                signalHash: crypto.createHash('sha256').update(`${competitor.competitorName}::${norm.normalized}`).digest('hex'),
                title: decodeHtmlEntitiesAndStripTags(c.title).slice(0, 180),
                competitorName: competitor.competitorName,
                category: cat,
                sourceUrl: norm.normalized,
                sourceName: norm.domain,
                publishedAt: null,
                detectedAt: now,
                evidence: decodeHtmlEntitiesAndStripTags(c.snippet).slice(0, 260),
                extractedInfo: decodeHtmlEntitiesAndStripTags(c.snippet).slice(0, 220),
                strategicImplication: `Public ${cat.replace(/_/g, ' ')} signal mentioning ${competitor.competitorName}.`,
                confidenceLevel: 'medium',
                signalStrength: 55,
                verificationStatus: 'verified',
            });
        }
    } catch (err: any) {
        sourcesChecked.webSearch = `failed: ${err?.message || 'search unavailable'}`;
    }

    // 3. Re-check competitor website if URL exists
    if (competitor.websiteUrl) {
        const refreshed = await analyzeCompetitorWebsite(competitor.websiteUrl, opts);
        sourcesChecked.website = refreshed.scrapeStatus;
        if (refreshed.scrapeStatus === 'success' && refreshed.announcements.length > 0) {
            for (const ann of refreshed.announcements.slice(0, 3)) {
                collected.push({
                    id: crypto.randomUUID(),
                    signalHash: crypto.createHash('sha256').update(`${competitor.competitorName}::web::${ann}`).digest('hex'),
                    title: ann.slice(0, 140),
                    competitorName: competitor.competitorName,
                    category: 'company_announcement',
                    sourceUrl: refreshed.finalUrl || competitor.websiteUrl,
                    sourceName: normalizeDomain(competitor.websiteUrl) || 'website',
                    publishedAt: null,
                    detectedAt: now,
                    evidence: ann,
                    extractedInfo: ann,
                    strategicImplication: 'Direct announcement extracted from competitor public website.',
                    confidenceLevel: 'high',
                    signalStrength: 75,
                    verificationStatus: 'verified',
                });
            }
        }
    }

    // Deduplicate against existing signals by signalHash
    const existingHashes = new Set(competitor.signals.map(s => s.signalHash));
    const newSignals = collected.filter(s => {
        if (existingHashes.has(s.signalHash)) return false;
        existingHashes.add(s.signalHash);
        return true;
    });

    const mergedSignals = [...newSignals, ...competitor.signals].slice(0, 100);
    const forecasts = generateProbabilisticForecastsFromSignals(competitor.competitorName, mergedSignals);
    const velocity = mergedSignals.length > 0
        ? Math.min(100, Math.round(mergedSignals.reduce((s, x) => s + x.signalStrength, 0) / mergedSignals.length))
        : 0;
    const threatLevel = velocity >= 70 ? 'high' : velocity >= 40 ? 'medium' : mergedSignals.length > 0 ? 'low' : null;

    const { data, error } = await supabaseAdmin
        .from('competitor_intelligence')
        .update({
            signals: mergedSignals,
            market_velocity: velocity,
            threat_level: threatLevel,
            last_detected_at: now,
            source_data: {
                discoverySource: competitor.discoverySource,
                competitorType: competitor.competitorType,
                websiteUrl: competitor.websiteUrl,
                websiteAnalysis: competitor.websiteAnalysis,
                comparisonReport: competitor.comparisonReport,
                forecasts,
                history: competitor.history,
            },
        })
        .eq('id', competitor.id)
        .eq('organization_id', organizationId)
        .select('*')
        .single();

    if (error || !data) throw new Error(`Failed to persist signals: ${error?.message}`);
    return {
        competitor: mapRowToCompetitor(data),
        signalsAdded: newSignals.length,
        sourcesChecked,
    };
}

// ─── 7. Integration With Actual Q-Simutron Simulation Engine ─────────────────

export type CompetitiveScenarioType =
    | 'price_cut_10'
    | 'price_cut_20'
    | 'price_cut_30'
    | 'new_product_launch'
    | 'new_market_entry'
    | 'new_features'
    | 'marketing_surge'
    | 'workforce_expansion'
    | 'new_business_model';

const SCENARIO_LABELS: Record<CompetitiveScenarioType, string> = {
    price_cut_10: 'Competitor reduces pricing by 10%',
    price_cut_20: 'Competitor reduces pricing by 20%',
    price_cut_30: 'Competitor reduces pricing by 30%',
    new_product_launch: 'Competitor launches a new product',
    new_market_entry: 'Competitor enters a new geographical market',
    new_features: 'Competitor introduces new core features',
    marketing_surge: 'Competitor increases marketing activity',
    workforce_expansion: 'Competitor expands its strategic workforce',
    new_business_model: 'Competitor introduces a new business model',
};

export async function runCompetitiveScenarioSimulation(
    organizationId: string,
    userId: string,
    competitorId: string,
    scenarioType: CompetitiveScenarioType,
    customDetails?: string,
    prefetchedCompetitor?: CompetitorRecord | null
): Promise<{
    simulationId: string | null;
    scenarioTitle: string;
    assumptions: string[];
    simulation: SimulationResult;
    decisionScore: DecisionScore;
}> {
    const resolvedPrefetched =
        prefetchedCompetitor !== undefined
            ? prefetchedCompetitor &&
              prefetchedCompetitor.organizationId === organizationId &&
              prefetchedCompetitor.id === competitorId
                ? prefetchedCompetitor
                : null
            : undefined;

    const [competitor, dnaConsent, persistedMarketEvents] = await Promise.all([
        resolvedPrefetched !== undefined ? Promise.resolve(resolvedPrefetched) : getCompetitorById(organizationId, competitorId),
        isConsentGranted(organizationId, userId, 'business_dna'),
        new SupabaseMarketIntelligenceStore().listEvents(organizationId, 10).catch(() => []),
    ]);
    const dna = dnaConsent ? await loadActiveBusinessDNA(userId) : null;
    if (!competitor) throw new Error('Competitor not found');

    const compTokens = competitor.competitorName.toLowerCase().split(/\s+/).filter(Boolean);
    const matchingMarketEvents = persistedMarketEvents
        .filter((ev) => {
            const hay = `${ev.canonicalTitle} ${ev.summary} ${ev.entities.join(' ')}`.toLowerCase();
            return compTokens.some((tok) => tok.length >= 3 && hay.includes(tok));
        })
        .slice(0, 5);

    const scenarioDesc = SCENARIO_LABELS[scenarioType] || scenarioType;
    const scenarioTitle = `${competitor.competitorName}: ${scenarioDesc}`;
    const dnaSummary = formatDnaSummary(dna) || 'No Business DNA configured';

    const assumptions = [
        `Hypothetical competitive scenario tested: ${scenarioDesc}${customDetails ? ` (${customDetails})` : ''}`,
        `Competitor baseline: ${competitor.competitorName} (${competitor.industry}), verified signals count=${competitor.signals.length}, matched market events=${matchingMarketEvents.length}`,
        `Pricing baseline: ${competitor.websiteAnalysis?.pricingStatus ?? 'Not Verified'}`,
        'Simulation uses Q-Simutron causal graph & decision scoring engines (AI scenario simulation — not guaranteed outcome).',
    ];

    const engineQuery = `${scenarioTitle}. Business Context: ${dnaSummary}.`;
    const agentOutputs: Record<string, unknown>[] = [
        {
            source: 'competitor_intelligence',
            competitorName: competitor.competitorName,
            industry: competitor.industry,
            threatLevel: competitor.threatLevel,
            websiteAnalysis: competitor.websiteAnalysis,
            verifiedSignals: competitor.signals.slice(0, 8),
            forecasts: competitor.forecasts.slice(0, 4),
        },
        ...(matchingMarketEvents.length > 0
            ? [
                  {
                      source: 'market_intelligence_events',
                      matchedEvents: matchingMarketEvents.map((ev) => ({
                          id: ev.id,
                          title: ev.canonicalTitle,
                          summary: ev.summary,
                          eventDate: ev.eventDate,
                          sourceUrls: ev.sourceCitations.map((c) => c.url),
                      })),
                  },
              ]
            : []),
        {
            source: 'business_dna',
            dna: dna ?? null,
            scenarioAssumptions: assumptions,
        },
    ];

    let simulation: SimulationResult;
    let decisionScore: DecisionScore;

    if (config.llmApiKey) {
        simulation = await runSimulation(engineQuery, agentOutputs);
        decisionScore = await scoreDecision(engineQuery, agentOutputs, simulation.summary);
    } else {
        // Explicit degraded engine execution when no LLM API key is configured
        simulation = {
            causalChain: [],
            rippleEffects: [],
            systemStability: 0.7,
            criticalPaths: ['LLM API key not configured on backend — causal graph inference could not run'],
            summary: `Scenario recorded for ${competitor.competitorName} (${scenarioDesc}) using ${competitor.signals.length} verified signals. Configure GROQ_API_KEY / LLM_API_KEY to execute full LLM causal graph simulation.`,
        };
        decisionScore = {
            confidence: { score: competitor.signals.length > 0 ? 45 : 15, rationale: 'Based on available public competitor signals; LLM scoring unavailable.' },
            impact: { score: 50, rationale: 'Pending full LLM scenario evaluation.' },
            urgency: { score: competitor.threatLevel === 'high' ? 75 : 40, rationale: `Derived from threat_level=${competitor.threatLevel}` },
            feasibility: { score: 60, rationale: 'Assessed against configured Business DNA.' },
            compositeScore: 50,
            recommendation: 'Configure backend LLM credentials to generate full multi-agent strategic recommendations.',
            executiveSummary: simulation.summary,
            rank: 'MONITOR_AND_WAIT',
            strategies: [],
        };
    }

    const { data: simRow, error: simErr } = await supabaseAdmin
        .from('simulations')
        .insert({
            organization_id: organizationId,
            user_id: userId,
            simulation_type: 'competitor_scenario',
            title: scenarioTitle.slice(0, 140),
            user_params: {
                competitorId: competitor.id,
                competitorName: competitor.competitorName,
                scenarioType,
                assumptions,
                companyName: dna?.companyName || null,
                industry: dna?.industry || null,
            },
            competitor_threat: competitor.marketVelocity,
            system_stability: simulation.systemStability,
            composite_score: decisionScore.compositeScore,
            decision_rank: decisionScore.rank,
            summary: simulation.summary,
            is_simulated: true,
            data_classification: 'AI_SIMULATION',
            results: {
                assumptions,
                simulation,
                decisionScore,
                signalCountUsed: competitor.signals.length,
                is_simulated: true,
            },
        })
        .select('id')
        .single();

    if (simErr) {
        console.error('[CompetitorSim] Failed to persist simulation:', simErr.message);
    }

    return {
        simulationId: simRow?.id ?? null,
        scenarioTitle,
        assumptions,
        simulation,
        decisionScore,
    };
}

export async function listCompetitiveSimulations(organizationId: string) {
    const { data, error } = await supabaseAdmin
        .from('simulations')
        .select('id, title, simulation_type, competitor_threat, system_stability, composite_score, decision_rank, summary, user_params, results, created_at')
        .eq('organization_id', organizationId)
        .eq('simulation_type', 'competitor_scenario')
        .order('created_at', { ascending: false })
        .limit(30);

    if (error) throw new Error(`Failed to load competitive simulations: ${error.message}`);
    return data ?? [];
}
