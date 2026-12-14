/* ═══════════════════════════════════════════════════════════════════════════
   Q-Simutron — Smart Business DNA Website Discovery Service
   SSRF-protected website fetcher, HTML sanitizer, deterministic metadata &
   JSON-LD extractor, and strictly grounded AI Business DNA analyzer.
   NEVER fabricates business details when scraping fails or info is missing.
   ═══════════════════════════════════════════════════════════════════════════ */

import dns from 'node:dns/promises';
import net from 'node:net';
import { config } from '../config.js';
import { callClaude } from '../groq.js';
import { decodeHtmlEntitiesAndStripTags } from './newsValidator.js';

export type ScrapeStatus =
    | 'success'
    | 'minimal_content'
    | 'blocked'
    | 'unreachable'
    | 'invalid_url';

export interface DiscoveredBusinessDNA {
    discovered: boolean;
    scrapeStatus: ScrapeStatus;
    websiteUrl: string;
    finalUrl: string | null;
    httpStatus: number | null;
    pageTitle: string | null;
    extractedTextLength: number;
    aiExtractionUsed: boolean;
    businessName: string | null;
    industry: string | null;
    subIndustry: string | null;
    companyDescription: string | null;
    products: string[];
    services: string[];
    targetCustomers: string[];
    businessModel: string | null;
    revenueModel: string | null;
    geographicMarkets: string[];
    competitors: string[];
    strengthsAndPositioning: string[];
    suggestedTeamSize: string | null;
    suggestedGoals: string[];
    provenance: {
        extractedFields: string[];
        inferredFields: string[];
        unknownFields: string[];
        evidenceByField: Record<string, string>;
    };
    confidenceScore?: number;
    confidenceLevel?: 'high' | 'medium' | 'low';
    needsUserConfirmation?: boolean;
    confirmationPrompt?: string;
    warnings: string[];
    error?: string;
}

function evaluateDiscoveryConfidence(params: {
    scrapeStatus: ScrapeStatus;
    businessName: string | null;
    industry: string | null;
    companyDescription: string | null;
    extractedFields: string[];
    inferredFields: string[];
}): {
    confidenceScore: number;
    confidenceLevel: 'high' | 'medium' | 'low';
    needsUserConfirmation: boolean;
    confirmationPrompt?: string;
} {
    if (params.scrapeStatus === 'blocked' || params.scrapeStatus === 'unreachable' || params.scrapeStatus === 'invalid_url') {
        return {
            confidenceScore: 0,
            confidenceLevel: 'low',
            needsUserConfirmation: true,
            confirmationPrompt: 'Website could not be reliably read; please confirm and enter your company name and industry manually.',
        };
    }

    let score = 0;
    if (params.businessName) score += 25;
    if (params.industry) score += 25;
    if (params.companyDescription) score += 15;
    score += Math.min(25, params.extractedFields.length * 5);
    score += Math.min(10, params.inferredFields.length * 3);
    if (params.scrapeStatus === 'minimal_content') score = Math.min(score, 45);
    const confidenceScore = Math.max(0, Math.min(100, score));
    const confidenceLevel: 'high' | 'medium' | 'low' =
        confidenceScore >= 75 ? 'high' : confidenceScore >= 45 ? 'medium' : 'low';
    const missingCore = !params.businessName || !params.industry;
    const needsUserConfirmation =
        missingCore || params.scrapeStatus === 'minimal_content' || confidenceScore < 60;

    return {
        confidenceScore,
        confidenceLevel,
        needsUserConfirmation,
        ...(needsUserConfirmation
            ? {
                  confirmationPrompt: missingCore
                      ? 'Could not verify both company name and industry from the website; please confirm these fields before saving.'
                      : 'Website evidence was partial or inferred; please review and confirm the prefilled Business DNA fields.',
              }
            : {}),
    };
}

const MAX_REDIRECTS = 4;
const FETCH_TIMEOUT_MS = 10_000;
const MAX_HTML_BYTES = 512 * 1024; // 512 KB cap
const MAX_TEXT_CHARS = 8_000;

export interface DiscoveryOptions {
    allowLocalTestHost?: boolean;
}

const BLOCKED_HOSTNAMES = new Set([
    'localhost',
    'localhost.localdomain',
    'ip6-localhost',
    'ip6-loopback',
    'metadata.google.internal',
    'metadata',
]);

export function isPrivateOrRestrictedIp(ip: string): boolean {
    const clean = ip.replace(/^\[|\]$/g, '').toLowerCase();
    if (clean.startsWith('::ffff:')) {
        return isPrivateOrRestrictedIp(clean.slice(7));
    }

    const version = net.isIP(clean);
    if (version === 4) {
        const parts = clean.split('.').map(Number);
        if (parts.length !== 4 || parts.some(n => Number.isNaN(n) || n < 0 || n > 255)) return true;
        const [a, b] = parts;
        if (a === 0) return true; // 0.0.0.0/8
        if (a === 10) return true; // 10.0.0.0/8
        if (a === 127) return true; // 127.0.0.0/8 loopback
        if (a === 169 && b === 254) return true; // 169.254.0.0/16 link-local & cloud metadata
        if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12
        if (a === 192 && b === 168) return true; // 192.168.0.0/16
        if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 CGNAT
        if (a >= 224) return true; // Multicast & reserved
        return false;
    }

    if (version === 6) {
        if (clean === '::' || clean === '::1') return true;
        if (clean.startsWith('fc') || clean.startsWith('fd')) return true; // Unique local fc00::/7
        if (/^fe[89ab]/.test(clean)) return true; // Link-local fe80::/10
        if (clean.startsWith('ff')) return true; // Multicast
        return false;
    }

    return true;
}

export async function validateAndResolveTargetUrl(
    rawUrl: string,
    opts: DiscoveryOptions = {}
): Promise<URL> {
    const trimmed = (rawUrl || '').trim();
    if (!trimmed) {
        throw new Error('Website URL is required');
    }

    const withScheme = /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(trimmed)
        ? trimmed
        : `https://${trimmed}`;

    let parsed: URL;
    try {
        parsed = new URL(withScheme);
    } catch {
        throw new Error('Invalid website URL format');
    }

    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        throw new Error('Only http:// and https:// website URLs are allowed');
    }
    if (parsed.username || parsed.password) {
        throw new Error('URLs containing embedded credentials are not permitted');
    }

    const host = parsed.hostname.toLowerCase();
    if (!host) {
        throw new Error('Website hostname is missing');
    }

    if (!opts.allowLocalTestHost) {
        if (
            BLOCKED_HOSTNAMES.has(host) ||
            host.endsWith('.local') ||
            host.endsWith('.internal') ||
            host.endsWith('.localhost')
        ) {
            throw new Error(`Access to internal or restricted host '${host}' is blocked`);
        }

        if (net.isIP(host)) {
            if (isPrivateOrRestrictedIp(host)) {
                throw new Error(`Access to private or restricted IP '${host}' is blocked`);
            }
        } else {
            if (!host.includes('.')) {
                throw new Error('Website URL must include a valid public domain');
            }
            const resolved = await dns.lookup(host, { all: true }).catch(() => []);
            if (resolved.length === 0) {
                throw new Error(`Could not resolve DNS for domain '${host}'`);
            }
            for (const entry of resolved) {
                if (isPrivateOrRestrictedIp(entry.address)) {
                    throw new Error(`Domain '${host}' resolves to a private or restricted IP address`);
                }
            }
        }
    }

    return parsed;
}

async function readBodyCapped(res: Response, maxBytes: number): Promise<string> {
    if (!res.body) return '';
    const reader = res.body.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;

    while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (!value) continue;
        const remaining = maxBytes - total;
        if (remaining <= 0) {
            await reader.cancel().catch(() => {});
            break;
        }
        if (value.byteLength > remaining) {
            chunks.push(value.subarray(0, remaining));
            total += remaining;
            await reader.cancel().catch(() => {});
            break;
        }
        chunks.push(value);
        total += value.byteLength;
    }

    return Buffer.concat(chunks).toString('utf8');
}

function extractMetaTag(html: string, attrName: string, attrValue: string): string | null {
    const escaped = attrValue.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const patterns = [
        new RegExp(`<meta[^>]*${attrName}\\s*=\\s*["']${escaped}["'][^>]*content\\s*=\\s*["']([^"']*)["'][^>]*>`, 'i'),
        new RegExp(`<meta[^>]*content\\s*=\\s*["']([^"']*)["'][^>]*${attrName}\\s*=\\s*["']${escaped}["'][^>]*>`, 'i'),
    ];
    for (const re of patterns) {
        const match = html.match(re);
        if (match?.[1]) {
            const clean = decodeHtmlEntitiesAndStripTags(match[1]);
            if (clean) return clean;
        }
    }
    return null;
}

function extractTagTexts(html: string, tag: string, limit = 12): string[] {
    const re = new RegExp(`<${tag}\\b[^>]*>([\\s\\S]*?)<\\/${tag}>`, 'gi');
    const out: string[] = [];
    let m: RegExpExecArray | null;
    while ((m = re.exec(html)) !== null && out.length < limit) {
        const clean = decodeHtmlEntitiesAndStripTags(m[1]);
        if (clean && clean.length >= 2 && clean.length <= 180) {
            out.push(clean);
        }
    }
    return Array.from(new Set(out));
}

function extractJsonLdObjects(html: string): Record<string, unknown>[] {
    const re = /<script[^>]*type\s*=\s*["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi;
    const objects: Record<string, unknown>[] = [];
    let m: RegExpExecArray | null;
    while ((m = re.exec(html)) !== null) {
        try {
            const parsed = JSON.parse(m[1].trim());
            if (Array.isArray(parsed)) {
                for (const item of parsed) {
                    if (item && typeof item === 'object') objects.push(item as Record<string, unknown>);
                }
            } else if (parsed && typeof parsed === 'object') {
                const obj = parsed as Record<string, unknown>;
                if (Array.isArray(obj['@graph'])) {
                    for (const g of obj['@graph']) {
                        if (g && typeof g === 'object') objects.push(g as Record<string, unknown>);
                    }
                } else {
                    objects.push(obj);
                }
            }
        } catch {
            /* ignore malformed JSON-LD blocks */
        }
    }
    return objects;
}

function sanitizeHtmlToText(html: string): string {
    const stripped = html
        .replace(/<!--[\s\S]*?-->/g, ' ')
        .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, ' ')
        .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, ' ')
        .replace(/<noscript\b[^>]*>[\s\S]*?<\/noscript>/gi, ' ')
        .replace(/<svg\b[^>]*>[\s\S]*?<\/svg>/gi, ' ');
    return decodeHtmlEntitiesAndStripTags(stripped).slice(0, MAX_TEXT_CHARS);
}

function isBotOrAccessBlocked(status: number, html: string): boolean {
    if (status === 401 || status === 403 || status === 429) return true;
    const lower = html.toLowerCase();
    return (
        lower.includes('cf-browser-verification') ||
        lower.includes('just a moment...') ||
        lower.includes('attention required! | cloudflare') ||
        lower.includes('access denied') && lower.includes('edgesuite')
    );
}

export interface ScrapedWebsiteContent {
    ok: boolean;
    scrapeStatus: ScrapeStatus;
    websiteUrl: string;
    finalUrl: string | null;
    httpStatus: number | null;
    title: string | null;
    metaDescription: string | null;
    ogSiteName: string | null;
    ogTitle: string | null;
    ogDescription: string | null;
    headings: string[];
    jsonLd: Record<string, unknown>[];
    visibleText: string;
    error?: string;
}

export async function scrapeWebsiteSafe(
    rawUrl: string,
    opts: DiscoveryOptions = {}
): Promise<ScrapedWebsiteContent> {
    let currentUrl: URL;
    try {
        currentUrl = await validateAndResolveTargetUrl(rawUrl, opts);
    } catch (err: any) {
        const msg = err?.message || 'Invalid URL';
        const isDnsFail = msg.includes('Could not resolve DNS');
        return {
            ok: false,
            scrapeStatus: isDnsFail ? 'unreachable' : 'invalid_url',
            websiteUrl: rawUrl,
            finalUrl: null,
            httpStatus: null,
            title: null,
            metaDescription: null,
            ogSiteName: null,
            ogTitle: null,
            ogDescription: null,
            headings: [],
            jsonLd: [],
            visibleText: '',
            error: msg,
        };
    }

    const originalUrl = currentUrl.toString();

    for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
        try {
            const res = await fetch(currentUrl.toString(), {
                method: 'GET',
                redirect: 'manual',
                headers: {
                    'User-Agent': 'Q-Simutron-DNA-Discovery/1.0 (+https://avixr.com)',
                    Accept: 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.8',
                    'Accept-Language': 'en-US,en;q=0.9',
                },
                signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
            });

            if (res.status >= 300 && res.status < 400) {
                const location = res.headers.get('location');
                if (!location) {
                    return {
                        ok: false,
                        scrapeStatus: 'unreachable',
                        websiteUrl: originalUrl,
                        finalUrl: currentUrl.toString(),
                        httpStatus: res.status,
                        title: null,
                        metaDescription: null,
                        ogSiteName: null,
                        ogTitle: null,
                        ogDescription: null,
                        headings: [],
                        jsonLd: [],
                        visibleText: '',
                        error: `Redirect response (${res.status}) missing Location header`,
                    };
                }
                const nextUrl = new URL(location, currentUrl);
                currentUrl = await validateAndResolveTargetUrl(nextUrl.toString(), opts);
                continue;
            }

            const html = await readBodyCapped(res, MAX_HTML_BYTES);

            if (isBotOrAccessBlocked(res.status, html)) {
                return {
                    ok: false,
                    scrapeStatus: 'blocked',
                    websiteUrl: originalUrl,
                    finalUrl: currentUrl.toString(),
                    httpStatus: res.status,
                    title: null,
                    metaDescription: null,
                    ogSiteName: null,
                    ogTitle: null,
                    ogDescription: null,
                    headings: [],
                    jsonLd: [],
                    visibleText: '',
                    error: `Website blocked automated access (HTTP ${res.status})`,
                };
            }

            if (!res.ok) {
                return {
                    ok: false,
                    scrapeStatus: 'unreachable',
                    websiteUrl: originalUrl,
                    finalUrl: currentUrl.toString(),
                    httpStatus: res.status,
                    title: null,
                    metaDescription: null,
                    ogSiteName: null,
                    ogTitle: null,
                    ogDescription: null,
                    headings: [],
                    jsonLd: [],
                    visibleText: '',
                    error: `Website returned HTTP ${res.status}`,
                };
            }

            const title = extractTagTexts(html, 'title', 1)[0] ?? null;
            const metaDescription = extractMetaTag(html, 'name', 'description');
            const ogSiteName = extractMetaTag(html, 'property', 'og:site_name');
            const ogTitle = extractMetaTag(html, 'property', 'og:title');
            const ogDescription = extractMetaTag(html, 'property', 'og:description');
            const headings = [
                ...extractTagTexts(html, 'h1', 5),
                ...extractTagTexts(html, 'h2', 8),
                ...extractTagTexts(html, 'h3', 6),
            ];
            const jsonLd = extractJsonLdObjects(html);
            const visibleText = sanitizeHtmlToText(html);

            const hasEnoughContent =
                visibleText.length >= 60 ||
                Boolean(metaDescription) ||
                Boolean(ogDescription) ||
                jsonLd.length > 0;

            return {
                ok: true,
                scrapeStatus: hasEnoughContent ? 'success' : 'minimal_content',
                websiteUrl: originalUrl,
                finalUrl: currentUrl.toString(),
                httpStatus: res.status,
                title,
                metaDescription,
                ogSiteName,
                ogTitle,
                ogDescription,
                headings: Array.from(new Set(headings)),
                jsonLd,
                visibleText,
            };
        } catch (err: any) {
            const msg = err?.message || 'Connection failed';
            const isBlocked = msg.includes('blocked') || msg.includes('private or restricted');
            return {
                ok: false,
                scrapeStatus: isBlocked ? 'invalid_url' : 'unreachable',
                websiteUrl: originalUrl,
                finalUrl: currentUrl.toString(),
                httpStatus: null,
                title: null,
                metaDescription: null,
                ogSiteName: null,
                ogTitle: null,
                ogDescription: null,
                headings: [],
                jsonLd: [],
                visibleText: '',
                error: msg,
            };
        }
    }

    return {
        ok: false,
        scrapeStatus: 'unreachable',
        websiteUrl: originalUrl,
        finalUrl: currentUrl.toString(),
        httpStatus: null,
        title: null,
        metaDescription: null,
        ogSiteName: null,
        ogTitle: null,
        ogDescription: null,
        headings: [],
        jsonLd: [],
        visibleText: '',
        error: `Exceeded maximum redirect limit (${MAX_REDIRECTS})`,
    };
}

function cleanString(v: unknown): string | null {
    if (typeof v !== 'string') return null;
    const t = v.trim();
    if (!t || /^(unknown|n\/a|none|null|not specified|not available)$/i.test(t)) return null;
    return t;
}

function cleanStringArray(v: unknown, limit = 10): string[] {
    if (!Array.isArray(v)) return [];
    const items = v
        .map(x => cleanString(x))
        .filter((x): x is string => Boolean(x));
    return Array.from(new Set(items)).slice(0, limit);
}

function buildDeterministicExtraction(scraped: ScrapedWebsiteContent): Omit<
    DiscoveredBusinessDNA,
    'discovered' | 'scrapeStatus' | 'websiteUrl' | 'finalUrl' | 'httpStatus' | 'pageTitle' | 'extractedTextLength' | 'aiExtractionUsed' | 'warnings'
> {
    const evidenceByField: Record<string, string> = {};
    const extractedFields: string[] = [];

    // Extract Organization / Product / Service from JSON-LD if present
    let jsonLdName: string | null = null;
    let jsonLdDesc: string | null = null;
    let jsonLdIndustry: string | null = null;
    const jsonLdProducts: string[] = [];
    const jsonLdServices: string[] = [];
    const jsonLdMarkets: string[] = [];

    for (const obj of scraped.jsonLd) {
        const typ = String(obj['@type'] || '').toLowerCase();
        if (typ.includes('organization') || typ.includes('corporation') || typ.includes('localbusiness')) {
            if (!jsonLdName && typeof obj.name === 'string') jsonLdName = cleanString(obj.name);
            if (!jsonLdDesc && typeof obj.description === 'string') jsonLdDesc = cleanString(obj.description);
            if (!jsonLdIndustry && typeof obj.industry === 'string') jsonLdIndustry = cleanString(obj.industry);
            if (typeof obj.areaServed === 'string') jsonLdMarkets.push(obj.areaServed);
            else if (Array.isArray(obj.areaServed)) {
                for (const a of obj.areaServed) {
                    if (typeof a === 'string') jsonLdMarkets.push(a);
                    else if (a && typeof a === 'object' && typeof (a as any).name === 'string') {
                        jsonLdMarkets.push(String((a as any).name));
                    }
                }
            }
        }
        if (typ.includes('product') && typeof obj.name === 'string') {
            jsonLdProducts.push(obj.name);
        }
        if (typ.includes('service') && typeof obj.name === 'string') {
            jsonLdServices.push(obj.name);
        }
    }

    const titleCandidate = scraped.title ? scraped.title.split(/\s[|\-–—:]\s/)[0]?.trim() || null : null;
    const businessName = jsonLdName || scraped.ogSiteName || titleCandidate;
    if (businessName) {
        extractedFields.push('businessName');
        evidenceByField.businessName = jsonLdName
            ? 'JSON-LD Organization.name'
            : scraped.ogSiteName
                ? 'og:site_name meta tag'
                : 'HTML <title>';
    }

    const companyDescription = jsonLdDesc || scraped.metaDescription || scraped.ogDescription || null;
    if (companyDescription) {
        extractedFields.push('companyDescription');
        evidenceByField.companyDescription = jsonLdDesc
            ? 'JSON-LD Organization.description'
            : scraped.metaDescription
                ? 'meta description'
                : 'og:description meta tag';
    }

    if (jsonLdIndustry) {
        extractedFields.push('industry');
        evidenceByField.industry = 'JSON-LD Organization.industry';
    }

    const products = cleanStringArray(jsonLdProducts);
    if (products.length > 0) {
        extractedFields.push('products');
        evidenceByField.products = 'JSON-LD Product schema';
    }

    const services = cleanStringArray(jsonLdServices);
    if (services.length > 0) {
        extractedFields.push('services');
        evidenceByField.services = 'JSON-LD Service schema';
    }

    const geographicMarkets = cleanStringArray(jsonLdMarkets);
    if (geographicMarkets.length > 0) {
        extractedFields.push('geographicMarkets');
        evidenceByField.geographicMarkets = 'JSON-LD areaServed';
    }

    const allTracked = [
        'businessName',
        'industry',
        'subIndustry',
        'companyDescription',
        'products',
        'services',
        'targetCustomers',
        'businessModel',
        'revenueModel',
        'geographicMarkets',
        'competitors',
        'strengthsAndPositioning',
    ];
    const unknownFields = allTracked.filter(f => !extractedFields.includes(f));

    return {
        businessName,
        industry: jsonLdIndustry,
        subIndustry: null,
        companyDescription,
        products,
        services,
        targetCustomers: [],
        businessModel: null,
        revenueModel: null,
        geographicMarkets,
        competitors: [],
        strengthsAndPositioning: [],
        suggestedTeamSize: null,
        suggestedGoals: [],
        provenance: {
            extractedFields,
            inferredFields: [],
            unknownFields,
            evidenceByField,
        },
    };
}

export async function discoverBusinessDnaFromWebsite(
    rawUrl: string,
    opts: DiscoveryOptions = {}
): Promise<DiscoveredBusinessDNA> {
    const scraped = await scrapeWebsiteSafe(rawUrl, opts);

    if (!scraped.ok) {
        return {
            discovered: false,
            scrapeStatus: scraped.scrapeStatus,
            websiteUrl: scraped.websiteUrl,
            finalUrl: scraped.finalUrl,
            httpStatus: scraped.httpStatus,
            pageTitle: scraped.title,
            extractedTextLength: 0,
            aiExtractionUsed: false,
            businessName: null,
            industry: null,
            subIndustry: null,
            companyDescription: null,
            products: [],
            services: [],
            targetCustomers: [],
            businessModel: null,
            revenueModel: null,
            geographicMarkets: [],
            competitors: [],
            strengthsAndPositioning: [],
            suggestedTeamSize: null,
            suggestedGoals: [],
            provenance: {
                extractedFields: [],
                inferredFields: [],
                unknownFields: [
                    'businessName', 'industry', 'subIndustry', 'companyDescription',
                    'products', 'services', 'targetCustomers', 'businessModel',
                    'revenueModel', 'geographicMarkets', 'competitors', 'strengthsAndPositioning',
                ],
                evidenceByField: {},
            },
            warnings: [scraped.error || 'Website discovery failed'],
            error: scraped.error,
            ...evaluateDiscoveryConfidence({
                scrapeStatus: scraped.scrapeStatus,
                businessName: null,
                industry: null,
                companyDescription: null,
                extractedFields: [],
                inferredFields: [],
            }),
        };
    }

    const warnings: string[] = [];
    if (scraped.scrapeStatus === 'minimal_content') {
        warnings.push('Website returned minimal readable text; unverified fields remain unknown for manual review.');
    }

    const deterministic = buildDeterministicExtraction(scraped);

    // If no LLM credential is configured, return deterministic metadata/JSON-LD extraction only
    if (!config.llmApiKey) {
        warnings.push('AI extraction skipped (no LLM API key configured on backend); showing deterministic metadata only.');
        return {
            discovered: Boolean(deterministic.businessName || deterministic.companyDescription || scraped.visibleText.length >= 60),
            scrapeStatus: scraped.scrapeStatus,
            websiteUrl: scraped.websiteUrl,
            finalUrl: scraped.finalUrl,
            httpStatus: scraped.httpStatus,
            pageTitle: scraped.title,
            extractedTextLength: scraped.visibleText.length,
            aiExtractionUsed: false,
            ...deterministic,
            ...evaluateDiscoveryConfidence({
                scrapeStatus: scraped.scrapeStatus,
                businessName: deterministic.businessName,
                industry: deterministic.industry,
                companyDescription: deterministic.companyDescription,
                extractedFields: deterministic.provenance.extractedFields,
                inferredFields: deterministic.provenance.inferredFields,
            }),
            warnings,
        };
    }

    const scrapeBundle = {
        url: scraped.finalUrl || scraped.websiteUrl,
        title: scraped.title,
        ogSiteName: scraped.ogSiteName,
        metaDescription: scraped.metaDescription,
        ogDescription: scraped.ogDescription,
        headings: scraped.headings.slice(0, 15),
        jsonLd: scraped.jsonLd.slice(0, 5),
        visibleText: scraped.visibleText.slice(0, 5500),
    };

    try {
        const rawAi = await callClaude(
            `You are a strict Business DNA extraction engine for Q-Simutron.
Analyze ONLY the scraped website content provided below.
CRITICAL GROUNDING RULES:
1. NEVER invent, guess, or hallucinate any business detail not supported by the scraped content.
2. If a field is NOT clearly evidenced on the website, return null (for string fields) or [] (for array fields).
3. Only list competitors if the website itself explicitly names competitors; otherwise return [].
4. Only set suggestedTeamSize (one of: "1–10", "10–50", "50–500", "500–5000", "5000+") if team/employee headcount is explicitly stated; otherwise null.
5. Separate directly stated facts ("extractedFields") from cautious classifications ("inferredFields", e.g., classifying stated offerings into an industry or B2B/B2C model) and missing fields ("unknownFields").

Return ONLY valid JSON matching this schema:
{
  "businessName": string | null,
  "industry": string | null,
  "subIndustry": string | null,
  "companyDescription": string | null,
  "products": string[],
  "services": string[],
  "targetCustomers": string[],
  "businessModel": string | null,
  "revenueModel": string | null,
  "geographicMarkets": string[],
  "competitors": string[],
  "strengthsAndPositioning": string[],
  "suggestedTeamSize": string | null,
  "suggestedGoals": string[],
  "extractedFields": string[],
  "inferredFields": string[],
  "unknownFields": string[],
  "evidenceByField": { "<field>": "<brief quote or source tag from scraped content>" }
}`,
            `Scraped Website Content:\n${JSON.stringify(scrapeBundle)}`,
            1200
        );

        const parsed = JSON.parse(rawAi.replace(/```json|```/g, '').trim()) as Record<string, unknown>;
        const businessName = cleanString(parsed.businessName) ?? deterministic.businessName;
        const companyDescription = cleanString(parsed.companyDescription) ?? deterministic.companyDescription;
        const industry = cleanString(parsed.industry) ?? deterministic.industry;
        const subIndustry = cleanString(parsed.subIndustry);
        const products = cleanStringArray(parsed.products).length > 0
            ? cleanStringArray(parsed.products)
            : deterministic.products;
        const services = cleanStringArray(parsed.services).length > 0
            ? cleanStringArray(parsed.services)
            : deterministic.services;
        const targetCustomers = cleanStringArray(parsed.targetCustomers);
        const businessModel = cleanString(parsed.businessModel);
        const revenueModel = cleanString(parsed.revenueModel);
        const geographicMarkets = cleanStringArray(parsed.geographicMarkets).length > 0
            ? cleanStringArray(parsed.geographicMarkets)
            : deterministic.geographicMarkets;
        const competitors = cleanStringArray(parsed.competitors);
        const strengthsAndPositioning = cleanStringArray(parsed.strengthsAndPositioning);
        const suggestedTeamSize = cleanString(parsed.suggestedTeamSize);
        const suggestedGoals = cleanStringArray(parsed.suggestedGoals, 6);

        const extractedFields = cleanStringArray(parsed.extractedFields, 20);
        const inferredFields = cleanStringArray(parsed.inferredFields, 20);
        const unknownFields = cleanStringArray(parsed.unknownFields, 20);
        const evidenceByField: Record<string, string> = { ...deterministic.provenance.evidenceByField };
        if (parsed.evidenceByField && typeof parsed.evidenceByField === 'object') {
            for (const [k, v] of Object.entries(parsed.evidenceByField as Record<string, unknown>)) {
                const s = cleanString(v);
                if (s) evidenceByField[k] = s;
            }
        }

        return {
            discovered: Boolean(businessName || companyDescription || products.length > 0 || services.length > 0),
            scrapeStatus: scraped.scrapeStatus,
            websiteUrl: scraped.websiteUrl,
            finalUrl: scraped.finalUrl,
            httpStatus: scraped.httpStatus,
            pageTitle: scraped.title,
            extractedTextLength: scraped.visibleText.length,
            aiExtractionUsed: true,
            businessName,
            industry,
            subIndustry,
            companyDescription,
            products,
            services,
            targetCustomers,
            businessModel,
            revenueModel,
            geographicMarkets,
            competitors,
            strengthsAndPositioning,
            suggestedTeamSize,
            suggestedGoals,
            provenance: {
                extractedFields,
                inferredFields,
                unknownFields,
                evidenceByField,
            },
            ...evaluateDiscoveryConfidence({
                scrapeStatus: scraped.scrapeStatus,
                businessName,
                industry,
                companyDescription,
                extractedFields,
                inferredFields,
            }),
            warnings,
        };
    } catch {
        warnings.push('AI extraction response could not be parsed; showing deterministic metadata extraction only.');
        return {
            discovered: Boolean(deterministic.businessName || deterministic.companyDescription),
            scrapeStatus: scraped.scrapeStatus,
            websiteUrl: scraped.websiteUrl,
            finalUrl: scraped.finalUrl,
            httpStatus: scraped.httpStatus,
            pageTitle: scraped.title,
            extractedTextLength: scraped.visibleText.length,
            aiExtractionUsed: false,
            ...deterministic,
            ...evaluateDiscoveryConfidence({
                scrapeStatus: scraped.scrapeStatus,
                businessName: deterministic.businessName,
                industry: deterministic.industry,
                companyDescription: deterministic.companyDescription,
                extractedFields: deterministic.provenance.extractedFields,
                inferredFields: deterministic.provenance.inferredFields,
            }),
            warnings,
        };
    }
}
