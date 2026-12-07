import { Router, type Request, type Response } from 'express';
import {
    loadActiveBusinessDNA,
    loadBusinessDNAHistory,
    saveActiveBusinessDNA,
    deactivateActiveBusinessDNA,
    type BusinessDNA,
} from '../services/userContext.js';

export const dnaRouter = Router();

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
        return res.status(500).json({ error: err.message });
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
        return res.status(500).json({ error: err.message });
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
        return res.status(500).json({ error: err.message });
    }
});

// DELETE /api/dna — deactivates active DNA profile (preserves historical rows)
dnaRouter.delete('/', async (req: Request, res: Response) => {
    try {
        await deactivateActiveBusinessDNA(req.userId!);
        return res.json({ success: true, onboardingComplete: false });
    } catch (err: any) {
        console.error('[DNA] DELETE failed:', err.message);
        return res.status(500).json({ error: err.message });
    }
});
