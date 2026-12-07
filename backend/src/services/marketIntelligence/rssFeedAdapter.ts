/* ═══════════════════════════════════════════════════════════════════════════
   Q-SIMUTRON — Free Public RSS/Atom Fallback Adapter
   - Zero external XML parser dependencies; safe bounded parsing
   - Supports RSS 2.0 (<item>) and Atom (<entry>) feeds
   - SSRF protection: blocks private/loopback/link-local IPs & non-HTTPS feeds
   - Per-feed error isolation, timeouts, polite retries, and size limits
   ═══════════════════════════════════════════════════════════════════════════ */

import dns from 'node:dns/promises';
import net from 'node:net';
import type { NewsAdapterOptions, NewsFetchRequest, NewsProviderAdapter } from './newsIngestion.js';
import type { RawIngestedArticle } from './types.js';

export interface RssFeedSource {
    id: string;
    name: string;
    url: string;
    category: string;
    domain: string;
}

export const DEFAULT_RSS_FEEDS: readonly RssFeedSource[] = [
    {
        id: 'arstechnica-tech',
        name: 'Ars Technica',
        url: 'https://feeds.arstechnica.com/arstechnica/technology-lab',
        category: 'enterprise_technology',
        domain: 'arstechnica.com',
    },
    {
        id: 'techcrunch-enterprise',
        name: 'TechCrunch Enterprise',
        url: 'https://techcrunch.com/category/enterprise/feed/',
        category: 'enterprise_technology',
        domain: 'techcrunch.com',
    },
    {
        id: 'supplychaindive',
        name: 'Supply Chain Dive',
        url: 'https://www.supplychaindive.com/feeds/news/',
        category: 'supply_chain',
        domain: 'supplychaindive.com',
    },
    {
        id: 'cnbc-finance',
        name: 'CNBC Finance',
        url: 'https://search.cnbc.com/rs/search/combinedcms/view.xml?partnerId=wrss01&id=10000664',
        category: 'financial_markets',
        domain: 'cnbc.com',
    },
    {
        id: 'fed-monetary',
        name: 'Federal Reserve Press',
        url: 'https://www.federalreserve.gov/feeds/press_monetary.xml',
        category: 'financial_markets',
        domain: 'federalreserve.gov',
    },
    {
        id: 'theregister-atom',
        name: 'The Register',
        url: 'https://www.theregister.com/headlines.atom',
        category: 'enterprise_technology',
        domain: 'theregister.com',
    },
];

const MAX_FEED_RESPONSE_BYTES = 1_048_576; // 1 MB hard cap
const MAX_ITEMS_PER_FEED = 15;

export function isPrivateOrReservedIp(ip: string): boolean {
    const normalized = ip.replace(/^::ffff:/i, '').toLowerCase();
    if (net.isIPv4(normalized)) {
        const parts = normalized.split('.').map(Number);
        const [a, b] = parts;
        if (a === 0 || a === 10 || a === 127) return true;
        if (a === 169 && b === 254) return true;
        if (a === 172 && b >= 16 && b <= 31) return true;
        if (a === 192 && b === 168) return true;
        if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT
        if (a >= 224) return true; // Multicast / reserved
        return false;
    }
    if (net.isIPv6(normalized)) {
        if (normalized === '::' || normalized === '::1') return true;
        if (normalized.startsWith('fc') || normalized.startsWith('fd')) return true; // ULA
        if (normalized.startsWith('fe8') || normalized.startsWith('fe9') || normalized.startsWith('fea') || normalized.startsWith('feb')) {
            return true; // Link-local
        }
        return false;
    }
    return true;
}

export async function validatePublicFeedUrl(
    rawUrl: string,
    options: { allowHttp?: boolean; checkDns?: boolean } = {}
): Promise<URL> {
    let parsed: URL;
    try {
        parsed = new URL(rawUrl.trim());
    } catch {
        throw new Error(`Invalid feed URL: ${rawUrl}`);
    }

    const allowedProtocols = options.allowHttp ? ['https:', 'http:'] : ['https:'];
    if (!allowedProtocols.includes(parsed.protocol)) {
        throw new Error(`Blocked unsafe URL protocol "${parsed.protocol}" for ${rawUrl}`);
    }
    if (parsed.username || parsed.password) {
        throw new Error(`Blocked URL with embedded credentials: ${rawUrl}`);
    }

    const host = parsed.hostname.toLowerCase();
    if (
        !host ||
        host === 'localhost' ||
        host.endsWith('.localhost') ||
        host.endsWith('.local') ||
        host.endsWith('.internal') ||
        host.endsWith('.arpa')
    ) {
        throw new Error(`Blocked internal/local hostname "${host}"`);
    }

    if (net.isIP(host) && isPrivateOrReservedIp(host)) {
        throw new Error(`Blocked private/reserved IP address "${host}"`);
    }

    if (options.checkDns && !net.isIP(host)) {
        const records = await dns.lookup(host, { all: true });
        if (!records.length) {
            throw new Error(`DNS resolution returned no records for "${host}"`);
        }
        for (const rec of records) {
            if (isPrivateOrReservedIp(rec.address)) {
                throw new Error(`Blocked DNS resolution to private IP "${rec.address}" for "${host}"`);
            }
        }
    }

    return parsed;
}

function decodeXmlEntities(input: string): string {
    return input
        .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
        .replace(/&#(\d+);/g, (_m, dec) => {
            const code = Number.parseInt(dec, 10);
            return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '';
        })
        .replace(/&#x([0-9a-f]+);/gi, (_m, hex) => {
            const code = Number.parseInt(hex, 16);
            return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '';
        })
        .replace(/&amp;/g, '&')
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .replace(/&quot;/g, '"')
        .replace(/&apos;/g, "'")
        .replace(/&nbsp;/g, ' ');
}

function sanitizeText(raw: string, maxLen = 500): string {
    const decoded = decodeXmlEntities(raw);
    const noScripts = decoded
        .replace(/<script[\s\S]*?>[\s\S]*?<\/script>/gi, ' ')
        .replace(/<style[\s\S]*?>[\s\S]*?<\/style>/gi, ' ')
        .replace(/<[^>]+>/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
    return noScripts.slice(0, maxLen);
}

function extractTagContent(block: string, tagNames: string[]): string | null {
    for (const tag of tagNames) {
        const escaped = tag.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        const match = block.match(new RegExp(`<${escaped}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${escaped}>`, 'i'));
        if (match && match[1]) {
            return match[1];
        }
    }
    return null;
}

function extractAtomLink(block: string): string | null {
    const linkMatches = block.match(/<link\b[^>]*>/gi) ?? [];
    for (const tag of linkMatches) {
        const relMatch = tag.match(/\brel\s*=\s*["']([^"']+)["']/i);
        const hrefMatch = tag.match(/\bhref\s*=\s*["']([^"']+)["']/i);
        if (hrefMatch?.[1]) {
            const rel = relMatch?.[1]?.toLowerCase() ?? 'alternate';
            if (rel === 'alternate' || rel === '') {
                return decodeXmlEntities(hrefMatch[1]).trim();
            }
        }
    }
    const textLink = extractTagContent(block, ['link']);
    return textLink ? decodeXmlEntities(textLink).trim() : null;
}

function toIsoDateOrNull(raw: string | null): string | null {
    if (!raw) return null;
    const cleaned = sanitizeText(raw, 80);
    if (!cleaned) return null;
    const ms = Date.parse(cleaned);
    return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}

export function parseRssOrAtomFeed(
    xmlText: string,
    source: RssFeedSource,
    options: { maxItems?: number } = {}
): RawIngestedArticle[] {
    if (!xmlText || typeof xmlText !== 'string') {
        throw new Error(`Empty feed body from ${source.name}`);
    }
    if (xmlText.length > MAX_FEED_RESPONSE_BYTES * 2) {
        throw new Error(`Feed payload from ${source.name} exceeds size limit`);
    }

    // Strip DOCTYPE / ENTITY declarations to prevent any DTD/XXE artifacts
    const safeXml = xmlText.replace(/<!DOCTYPE[\s\S]*?>/gi, '').replace(/<!ENTITY[\s\S]*?>/gi, '');
    const isRss = /<rss[\s>]|<channel[\s>]/i.test(safeXml);
    const isAtom = /<feed[\s>]/i.test(safeXml);
    if (!isRss && !isAtom) {
        throw new Error(`Malformed RSS/Atom XML from ${source.name}`);
    }

    const maxItems = Math.min(MAX_ITEMS_PER_FEED, Math.max(1, options.maxItems ?? MAX_ITEMS_PER_FEED));
    const blocks = isAtom
        ? safeXml.match(/<entry\b[^>]*>[\s\S]*?<\/entry>/gi) ?? []
        : safeXml.match(/<item\b[^>]*>[\s\S]*?<\/item>/gi) ?? [];

    const articles: RawIngestedArticle[] = [];
    for (const block of blocks) {
        if (articles.length >= maxItems) break;

        const rawTitle = extractTagContent(block, ['title']);
        const rawUrl = isAtom
            ? extractAtomLink(block)
            : extractTagContent(block, ['link']) ?? extractAtomLink(block);
        if (!rawTitle || !rawUrl) continue;

        const title = sanitizeText(rawTitle, 280);
        const urlStr = decodeXmlEntities(rawUrl).trim();
        if (!title || !urlStr) continue;

        let parsedArticleUrl: URL;
        try {
            parsedArticleUrl = new URL(urlStr);
            if (parsedArticleUrl.protocol !== 'https:' && parsedArticleUrl.protocol !== 'http:') {
                continue;
            }
            if (isPrivateOrReservedIp(parsedArticleUrl.hostname) && net.isIP(parsedArticleUrl.hostname)) {
                continue;
            }
        } catch {
            continue;
        }

        const rawSummary = extractTagContent(block, ['description', 'summary', 'content:encoded', 'content']);
        const summary = rawSummary ? sanitizeText(rawSummary, 600) || title : title;
        const rawDate = extractTagContent(block, ['pubDate', 'published', 'updated', 'dc:date']);
        const publishedAt = toIsoDateOrNull(rawDate);
        const rawGuid = extractTagContent(block, ['guid', 'id']);
        const providerItemId = rawGuid ? sanitizeText(rawGuid, 300) || parsedArticleUrl.toString() : parsedArticleUrl.toString();

        articles.push({
            providerName: 'rss',
            providerItemId,
            title,
            summary,
            url: parsedArticleUrl.toString(),
            sourceDomain: parsedArticleUrl.hostname.replace(/^www\./, '') || source.domain,
            publishedAt,
            category: source.category,
            rawLanguage: 'English',
        });
    }

    return articles;
}

export interface RssAdapterOptions extends NewsAdapterOptions {
    feeds?: readonly RssFeedSource[];
    interFeedDelayMs?: number;
    maxItemsPerFeed?: number;
    checkDns?: boolean;
}

function sleep(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

export class RssFeedAdapter implements NewsProviderAdapter {
    readonly sourceName = 'rss' as const;
    private readonly feeds: readonly RssFeedSource[];
    private readonly fetchFn: NonNullable<NewsAdapterOptions['fetchFn']>;
    private readonly sleepFn: (ms: number) => Promise<void>;
    private readonly timeoutMs: number;
    private readonly maxRetries: number;
    private readonly interFeedDelayMs: number;
    private readonly maxItemsPerFeed: number;
    private readonly checkDns: boolean;

    constructor(opts: RssAdapterOptions = {}) {
        const envFeedUrls = (process.env.MARKET_INTEL_RSS_FEEDS ?? '')
            .split(',')
            .map((s) => s.trim())
            .filter(Boolean);

        this.feeds =
            opts.feeds ??
            (envFeedUrls.length > 0
                ? envFeedUrls.map((url, idx) => {
                      let domain = 'rss';
                      try {
                          domain = new URL(url).hostname.replace(/^www\./, '');
                      } catch {
                          // validatePublicFeedUrl will reject invalid URLs during fetch
                      }
                      return {
                          id: `custom-rss-${idx + 1}`,
                          name: domain,
                          url,
                          category: 'market_news',
                          domain,
                      };
                  })
                : DEFAULT_RSS_FEEDS);
        this.fetchFn = opts.fetchFn ?? fetch;
        this.sleepFn = opts.sleepFn ?? sleep;
        this.timeoutMs = opts.timeoutMs ?? 15_000;
        this.maxRetries = opts.maxRetries ?? 1;
        this.interFeedDelayMs = opts.interFeedDelayMs ?? 400;
        this.maxItemsPerFeed = opts.maxItemsPerFeed ?? 10;
        this.checkDns = opts.checkDns ?? opts.fetchFn === undefined;
    }

    isConfigured(): boolean {
        return this.feeds.length > 0;
    }

    private async fetchSingleFeed(source: RssFeedSource): Promise<RawIngestedArticle[]> {
        let currentUrl = (await validatePublicFeedUrl(source.url, { checkDns: this.checkDns })).toString();

        let lastErr: unknown;
        for (let attempt = 0; attempt <= this.maxRetries; attempt += 1) {
            if (attempt > 0) {
                const jitter = Math.floor(Math.random() * 500);
                await this.sleepFn(2_000 + jitter);
            }

            const controller = new AbortController();
            const timer = setTimeout(() => controller.abort(), this.timeoutMs);
            try {
                let res: Response | null = null;
                let urlToFetch = currentUrl;
                for (let hops = 0; hops <= 2; hops += 1) {
                    res = await this.fetchFn(urlToFetch, {
                        method: 'GET',
                        redirect: 'manual',
                        headers: {
                            'User-Agent': 'Q-Simutron-MarketIntel/1.0',
                            Accept: 'application/rss+xml, application/atom+xml, application/xml, text/xml;q=0.9',
                        },
                        signal: controller.signal,
                    });

                    if (res.status >= 300 && res.status < 400) {
                        const location = res.headers.get('location');
                        if (!location) throw new Error(`Redirect without location from ${source.name}`);
                        const resolvedRedirect = new URL(location, urlToFetch).toString();
                        const validatedRedirect = await validatePublicFeedUrl(resolvedRedirect, {
                            checkDns: this.checkDns,
                        });
                        urlToFetch = validatedRedirect.toString();
                        currentUrl = urlToFetch;
                        if (hops === 2) {
                            throw new Error(`Too many redirects (${res.status}) from ${source.name}`);
                        }
                        continue;
                    }
                    break;
                }
                clearTimeout(timer);
                if (!res) throw new Error(`No response from ${source.name}`);

                if (res.status === 429 || res.status >= 500) {
                    lastErr = new Error(`HTTP ${res.status} from ${source.name}`);
                    if (attempt < this.maxRetries) continue;
                    throw lastErr;
                }

                if (!res.ok) {
                    throw new Error(`HTTP ${res.status} from ${source.name}`);
                }

                const contentLength = Number(res.headers.get('content-length') || '0');
                if (Number.isFinite(contentLength) && contentLength > MAX_FEED_RESPONSE_BYTES) {
                    throw new Error(`Feed ${source.name} exceeded 1 MB Content-Length limit`);
                }

                const text = await res.text();
                if (Buffer.byteLength(text, 'utf8') > MAX_FEED_RESPONSE_BYTES) {
                    throw new Error(`Feed ${source.name} body exceeded 1 MB limit`);
                }

                return parseRssOrAtomFeed(text, source, { maxItems: this.maxItemsPerFeed });
            } catch (err) {
                clearTimeout(timer);
                lastErr = err;
                if (attempt >= this.maxRetries) throw lastErr;
            }
        }
        throw lastErr instanceof Error ? lastErr : new Error(`RSS fetch failed for ${source.name}`);
    }

    async fetchArticles(req: NewsFetchRequest): Promise<{
        articles: RawIngestedArticle[];
        nextCursor?: Record<string, unknown>;
    }> {
        const allArticles: RawIngestedArticle[] = [];
        const feedErrors: Array<{ id: string; error: string }> = [];
        let succeededFeeds = 0;

        for (let i = 0; i < this.feeds.length; i += 1) {
            if (i > 0 && this.interFeedDelayMs > 0) {
                await this.sleepFn(this.interFeedDelayMs);
            }
            const feed = this.feeds[i];
            try {
                const items = await this.fetchSingleFeed(feed);
                succeededFeeds += 1;
                allArticles.push(...items);
            } catch (err) {
                feedErrors.push({
                    id: feed.id,
                    error: err instanceof Error ? err.message : 'Feed fetch failed',
                });
            }
        }

        if (succeededFeeds === 0 && feedErrors.length > 0) {
            throw new Error(
                `All ${feedErrors.length} RSS/Atom feeds failed: ${feedErrors
                    .map((f) => `${f.id} (${f.error})`)
                    .join('; ')}`
            );
        }

        const sinceMs = req.sinceIso ? Date.parse(req.sinceIso) : Number.NaN;
        const filtered = Number.isFinite(sinceMs)
            ? allArticles.filter((a) => {
                  if (!a.publishedAt) return true;
                  const pubMs = Date.parse(a.publishedAt);
                  return !Number.isFinite(pubMs) || pubMs >= sinceMs - 60 * 60 * 1000;
              })
            : allArticles;

        const maxTotal = Math.min(50, Math.max(1, req.pageSize ?? 25));
        const articles = (filtered.length > 0 ? filtered : allArticles).slice(0, maxTotal);

        return {
            articles,
            nextCursor: {
                lastFetchedAt: new Date().toISOString(),
                lastCount: articles.length,
                succeededFeeds,
                failedFeeds: feedErrors.length,
                feedErrors: feedErrors.slice(0, 10),
            },
        };
    }
}
