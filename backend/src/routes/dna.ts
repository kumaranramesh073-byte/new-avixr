import { Router, type Request, type Response } from 'express';
import {
    loadActiveBusinessDNA,
    loadBusinessDNAHistory,
    saveActiveBusinessDNA,
    deactivateActiveBusinessDNA,
    type BusinessDNA,
} from '../services/userContext.js';
import { discoverBusinessDnaFromWebsite } from '../services/websiteDiscovery.js';

export const dnaRouter = Router();

// Per-user rate limiter for website discovery (max 10 requests / 60s)
const discoveryHits = new Map<string, number[]>();
const DISCOVER_WINDOW_MS = 60_000;
const DISCOVER_MAX_REQUESTS = 10;

function checkDiscoveryRateLimit(userId: string): boolean {
    const now = Date.now();
    if (discoveryHits.size > 5_000) {
        for (const [k, hits] of discoveryHits) {
            const active = hits.filter(ts => now - ts < DISCOVER_WINDOW_MS);
            if (active.length === 0) discoveryHits.delete(k);
            else discoveryHits.set(k, active);
        }
    }
    const recent = (discoveryHits.get(userId) ?? []).filter(ts => now - ts < DISCOVER_WINDOW_MS);
    if (recent.length >= DISCOVER_MAX_REQUESTS) {
        discoveryHits.set(userId, recent);
        return false;
    }
    recent.push(now);
    discoveryHits.set(userId, recent);
    return true;
}

// POST /api/dna/discover — SSRF-safe website scrape + grounded Business DNA extraction
dnaRouter.post('/discover', async (req: Request, res: Response) => {
    const userId = req.userId!;
    if (!checkDiscoveryRateLimit(userId)) {
        return res.status(429).json({
            discovered: false,
            error: 'Rate limit exceeded: please wait a minute before running another website discovery.',
        });
    }

    const { websiteUrl } = (req.body ?? {}) as { websiteUrl?: string };
    if (typeof websiteUrl !== 'string' || !websiteUrl.trim()) {
        return res.status(400).json({
            discovered: false,
            scrapeStatus: 'invalid_url',
            error: 'websiteUrl is required',
        });
    }

    try {
        const result = await discoverBusinessDnaFromWebsite(websiteUrl);
        if (result.scrapeStatus === 'invalid_url') {
            return res.status(400).json(result);
        }
        if (result.scrapeStatus === 'blocked' || result.scrapeStatus === 'unreachable') {
            return res.status(422).json(result);
        }
        return res.json(result);
    } catch (err: any) {
        console.error('[DNA] Discover failed:', err.message);
        return res.status(500).json({
            discovered: false,
            error: 'Website discovery failed unexpectedly',
        });
    }
});

// GET /api/dna — returns active Business DNA profile for current user
dnaRouter.get('/', async (req: Request, res: Response) => {
    try {
        const dna = await loadActiveBusinessDNA(req.userId!);
        return res.json({
            dna,
            onboardingComplete: !!dna,
        });
    } catch (err: any) {
        console.error('[DNA] GET failed:', err.message);
        return res.status(500).json({ error: 'Failed to load Business DNA' });
    }
});

// PUT /api/dna — creates or replaces active Business DNA profile (enforces 1 active row per user)
dnaRouter.put('/', async (req: Request, res: Response) => {
    try {
        const body = req.body as Partial<BusinessDNA>;
        if (!body || typeof body.companyName !== 'string' || !body.companyName.trim() || typeof body.industry !== 'string' || !body.industry.trim()) {
            return res.status(400).json({ error: 'companyName and industry are required' });
        }

        const saved = await saveActiveBusinessDNA(req.userId!, body);
        return res.json({
            dna: saved,
            onboardingComplete: true,
        });
    } catch (err: any) {
        console.error('[DNA] PUT failed:', err.message);
        return res.status(500).json({ error: 'Failed to save Business DNA' });
    }
});

// GET /api/dna/history — returns Business DNA version history for current user
dnaRouter.get('/history', async (req: Request, res: Response) => {
    try {
        const rawLimit = Number(req.query.limit ?? 20);
        const versions = await loadBusinessDNAHistory(
            req.userId!,
            Number.isFinite(rawLimit) ? rawLimit : 20
        );
        return res.json({
            versions,
            count: versions.length,
        });
    } catch (err: any) {
        console.error('[DNA] GET /history failed:', err.message);
        return res.status(500).json({ error: 'Failed to load Business DNA history' });
    }
});

// DELETE /api/dna — deactivates active DNA profile (preserves historical rows)
dnaRouter.delete('/', async (req: Request, res: Response) => {
    try {
        await deactivateActiveBusinessDNA(req.userId!);
        return res.json({ success: true, onboardingComplete: false });
    } catch (err: any) {
        console.error('[DNA] DELETE failed:', err.message);
        return res.status(500).json({ error: 'Failed to reset Business DNA' });
    }
});
