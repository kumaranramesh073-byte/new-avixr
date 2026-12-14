import { Router, type Request, type Response } from 'express';
import { config } from '../config.js';
import { sanitizeErrorMessage } from '../services/credentialVault.js';
import {
    buildGoogleAuthUrl,
    disconnectGoogleIntegration,
    getGoogleIntegrationStatuses,
    handleGoogleOAuthCallback,
    isGoogleOAuthConfigured,
    listGoogleDriveFiles,
    listGoogleSpreadsheets,
    readGoogleDriveFileContent,
    readGoogleSpreadsheetData,
    updateSelectedResources,
    type GoogleProvider,
} from '../services/googleIntegrationService.js';

export const googleIntegrationsRouter = Router();

function parseProvider(raw: string): GoogleProvider | null {
    if (raw === 'google_drive' || raw === 'google_sheets') return raw;
    return null;
}

// GET /api/integrations/google/status — Status of Google Drive & Google Sheets
googleIntegrationsRouter.get('/status', async (req: Request, res: Response) => {
    try {
        const integrations = await getGoogleIntegrationStatuses(req.organizationId!, req.userId!);
        return res.json({
            configuredOnServer: isGoogleOAuthConfigured(),
            integrations,
        });
    } catch (err) {
        return res.status(500).json({ error: sanitizeErrorMessage(err) });
    }
});

// POST /api/integrations/google/:provider/auth-url — Generate OAuth 2.0 consent URL
googleIntegrationsRouter.post('/:provider/auth-url', (req: Request, res: Response) => {
    const provider = parseProvider(req.params.provider);
    if (!provider) {
        return res.status(400).json({ error: 'Invalid provider. Must be google_drive or google_sheets.' });
    }
    if (!isGoogleOAuthConfigured()) {
        return res.status(503).json({
            error: 'Google OAuth is not configured on this server (missing GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET, or GOOGLE_REDIRECT_URI).',
            configuredOnServer: false,
        });
    }

    try {
        const authUrl = buildGoogleAuthUrl(req.organizationId!, req.userId!, provider);
        return res.json({ authUrl, provider });
    } catch (err) {
        return res.status(500).json({ error: sanitizeErrorMessage(err) });
    }
});

// GET /api/integrations/google/callback — Public OAuth callback (verified via HMAC state)
export async function googleOAuthCallbackHandler(req: Request, res: Response) {
    const code = typeof req.query.code === 'string' ? req.query.code : '';
    const state = typeof req.query.state === 'string' ? req.query.state : '';
    const oauthError = typeof req.query.error === 'string' ? req.query.error : '';

    const redirectBase = `${config.corsOrigin.replace(/\/$/, '')}/data`;

    if (oauthError) {
        return res.redirect(`${redirectBase}?oauth_error=${encodeURIComponent(oauthError)}`);
    }
    if (!code || !state) {
        return res.status(400).json({ error: 'Missing OAuth code or state parameter.' });
    }

    try {
        const result = await handleGoogleOAuthCallback({ code, state });
        return res.redirect(
            `${redirectBase}?oauth_connected=${encodeURIComponent(result.provider)}`
        );
    } catch (err) {
        return res.redirect(
            `${redirectBase}?oauth_error=${encodeURIComponent(sanitizeErrorMessage(err))}`
        );
    }
}

// POST /api/integrations/google/:provider/select — Save customer-selected Drive files or Sheets
googleIntegrationsRouter.post('/:provider/select', async (req: Request, res: Response) => {
    const provider = parseProvider(req.params.provider);
    if (!provider) {
        return res.status(400).json({ error: 'Invalid provider.' });
    }
    const resources = Array.isArray(req.body?.resources) ? req.body.resources : null;
    if (!resources) {
        return res.status(400).json({ error: 'resources array is required.' });
    }

    try {
        const saved = await updateSelectedResources(req.organizationId!, req.userId!, provider, resources);
        return res.json({ selectedResources: saved });
    } catch (err) {
        return res.status(500).json({ error: sanitizeErrorMessage(err) });
    }
});

// GET /api/integrations/google/drive/files — List authorized Drive files
googleIntegrationsRouter.get('/drive/files', async (req: Request, res: Response) => {
    try {
        const files = await listGoogleDriveFiles(req.organizationId!, req.userId!);
        return res.json({ files });
    } catch (err) {
        const msg = sanitizeErrorMessage(err);
        const status = msg.includes('not connected') || msg.includes('expired') ? 401 : 502;
        return res.status(status).json({ error: msg });
    }
});

// GET /api/integrations/google/drive/files/:fileId — Read authorized Drive file content
googleIntegrationsRouter.get('/drive/files/:fileId', async (req: Request, res: Response) => {
    try {
        const result = await readGoogleDriveFileContent(
            req.organizationId!,
            req.userId!,
            req.params.fileId
        );
        return res.json(result);
    } catch (err) {
        const msg = sanitizeErrorMessage(err);
        const status = msg.includes('Consent denied') || msg.includes('Access denied')
            ? 403
            : msg.includes('not connected')
                ? 401
                : 502;
        return res.status(status).json({ error: msg });
    }
});

// GET /api/integrations/google/sheets/spreadsheets — List authorized Google Spreadsheets
googleIntegrationsRouter.get('/sheets/spreadsheets', async (req: Request, res: Response) => {
    try {
        const spreadsheets = await listGoogleSpreadsheets(req.organizationId!, req.userId!);
        return res.json({ spreadsheets });
    } catch (err) {
        const msg = sanitizeErrorMessage(err);
        const status = msg.includes('not connected') || msg.includes('expired') ? 401 : 502;
        return res.status(status).json({ error: msg });
    }
});

// POST /api/integrations/google/sheets/read — Read spreadsheet metadata, sheets, headers & range
googleIntegrationsRouter.post('/sheets/read', async (req: Request, res: Response) => {
    const spreadsheetId = typeof req.body?.spreadsheetId === 'string' ? req.body.spreadsheetId.trim() : '';
    const range = typeof req.body?.range === 'string' ? req.body.range.trim() : undefined;
    if (!spreadsheetId) {
        return res.status(400).json({ error: 'spreadsheetId is required.' });
    }

    try {
        const data = await readGoogleSpreadsheetData(
            req.organizationId!,
            req.userId!,
            spreadsheetId,
            range
        );
        return res.json(data);
    } catch (err) {
        const msg = sanitizeErrorMessage(err);
        const status = msg.includes('Consent denied') || msg.includes('Access denied')
            ? 403
            : msg.includes('Invalid')
                ? 400
                : msg.includes('not connected')
                    ? 401
                    : 502;
        return res.status(status).json({ error: msg });
    }
});

// POST /api/integrations/google/:provider/disconnect — Revoke OAuth token & purge stored credentials
googleIntegrationsRouter.post('/:provider/disconnect', async (req: Request, res: Response) => {
    const provider = parseProvider(req.params.provider);
    if (!provider) {
        return res.status(400).json({ error: 'Invalid provider.' });
    }
    try {
        const result = await disconnectGoogleIntegration(req.organizationId!, req.userId!, provider);
        return res.json(result);
    } catch (err) {
        return res.status(500).json({ error: sanitizeErrorMessage(err) });
    }
});
