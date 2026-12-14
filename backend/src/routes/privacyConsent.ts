import { Router, type Request, type Response } from 'express';
import {
    getConsentPreferences,
    isValidConsentCategory,
    setConsentPreference,
} from '../services/consentService.js';
import { sanitizeErrorMessage } from '../services/credentialVault.js';

export const privacyConsentRouter = Router();

// GET /api/privacy/consent — List explicit consent preferences for authenticated user/org
privacyConsentRouter.get('/consent', async (req: Request, res: Response) => {
    try {
        const preferences = await getConsentPreferences(req.organizationId!, req.userId!);
        return res.json({ preferences });
    } catch (err) {
        return res.status(500).json({ error: sanitizeErrorMessage(err) });
    }
});

// PUT /api/privacy/consent — Explicitly grant or revoke consent for a single category
privacyConsentRouter.put('/consent', async (req: Request, res: Response) => {
    const category = typeof req.body?.category === 'string' ? req.body.category.trim() : '';
    const granted = req.body?.granted;

    if (!isValidConsentCategory(category)) {
        return res.status(400).json({ error: 'Invalid consent category.' });
    }
    if (typeof granted !== 'boolean') {
        return res.status(400).json({ error: 'granted must be a boolean.' });
    }

    try {
        const preference = await setConsentPreference(
            req.organizationId!,
            req.userId!,
            category,
            granted
        );
        return res.json({ preference });
    } catch (err) {
        return res.status(500).json({ error: sanitizeErrorMessage(err) });
    }
});
