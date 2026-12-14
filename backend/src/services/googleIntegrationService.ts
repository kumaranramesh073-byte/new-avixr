/* ═══════════════════════════════════════════════════════════════════════════
   Q-Simutron — Genuine Google Drive & Google Sheets OAuth 2.0 Service
   Uses official `googleapis` SDK, HMAC-signed OAuth state, AES-256-GCM
   token vault, automatic refresh, resource selection, and Google OAuth
   revocation. Never simulates connections when credentials are missing.
   ═══════════════════════════════════════════════════════════════════════════ */

import crypto from 'node:crypto';
import { google } from 'googleapis';
import { supabaseAdmin } from '../middleware/auth.js';
import {
    decryptCredentials,
    encryptCredentials,
    sanitizeErrorMessage,
} from './credentialVault.js';
import { isConsentGranted, setConsentPreference } from './consentService.js';

export type GoogleProvider = 'google_drive' | 'google_sheets';

const PROVIDER_SCOPES: Record<GoogleProvider, string[]> = {
    google_drive: [
        'https://www.googleapis.com/auth/drive.readonly',
        'https://www.googleapis.com/auth/userinfo.email',
    ],
    google_sheets: [
        'https://www.googleapis.com/auth/spreadsheets.readonly',
        'https://www.googleapis.com/auth/drive.metadata.readonly',
        'https://www.googleapis.com/auth/userinfo.email',
    ],
};

export interface GoogleIntegrationStatus {
    provider: GoogleProvider;
    configuredOnServer: boolean;
    status: 'connected' | 'disconnected' | 'revoked' | 'error' | 'not_configured';
    accountEmail: string | null;
    scopes: string[];
    selectedResources: Array<{ id: string; name: string; mimeType?: string }>;
    tokenExpiresAt: string | null;
    revokedAt: string | null;
    lastError: string | null;
    updatedAt: string | null;
}

export function isGoogleOAuthConfigured(): boolean {
    return Boolean(
        process.env.GOOGLE_CLIENT_ID?.trim() &&
        process.env.GOOGLE_CLIENT_SECRET?.trim() &&
        process.env.GOOGLE_REDIRECT_URI?.trim()
    );
}

function createOAuth2Client() {
    if (!isGoogleOAuthConfigured()) {
        throw new Error(
            'Google OAuth is not configured on the server (missing GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET, or GOOGLE_REDIRECT_URI).'
        );
    }
    return new google.auth.OAuth2(
        process.env.GOOGLE_CLIENT_ID!.trim(),
        process.env.GOOGLE_CLIENT_SECRET!.trim(),
        process.env.GOOGLE_REDIRECT_URI!.trim()
    );
}

function getStateHmacSecret(): string {
    const key = (process.env.CONNECTOR_ENCRYPTION_KEY || '').trim();
    if (!key || key.length < 32) {
        throw new Error('CONNECTOR_ENCRYPTION_KEY (min 32 chars) is required to sign OAuth state.');
    }
    return key;
}

export function signOAuthState(payload: {
    organizationId: string;
    userId: string;
    provider: GoogleProvider;
}): string {
    const body = Buffer.from(
        JSON.stringify({
            ...payload,
            nonce: crypto.randomBytes(12).toString('hex'),
            exp: Date.now() + 10 * 60 * 1000,
        }),
        'utf8'
    ).toString('base64url');

    const sig = crypto
        .createHmac('sha256', getStateHmacSecret())
        .update(body)
        .digest('base64url');
    return `${body}.${sig}`;
}

export function verifyOAuthState(state: string): {
    organizationId: string;
    userId: string;
    provider: GoogleProvider;
} {
    const parts = String(state || '').split('.');
    if (parts.length !== 2) {
        throw new Error('Invalid OAuth state format.');
    }
    const [body, sig] = parts;
    const expectedSig = crypto
        .createHmac('sha256', getStateHmacSecret())
        .update(body)
        .digest('base64url');

    const sigBuf = Buffer.from(sig);
    const expBuf = Buffer.from(expectedSig);
    if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
        throw new Error('OAuth state signature verification failed.');
    }

    const parsed = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as {
        organizationId?: string;
        userId?: string;
        provider?: GoogleProvider;
        exp?: number;
    };
    if (!parsed.exp || Date.now() > parsed.exp) {
        throw new Error('OAuth state expired. Please restart authentication.');
    }
    if (
        !parsed.organizationId ||
        !parsed.userId ||
        (parsed.provider !== 'google_drive' && parsed.provider !== 'google_sheets')
    ) {
        throw new Error('OAuth state payload is invalid.');
    }
    return {
        organizationId: parsed.organizationId,
        userId: parsed.userId,
        provider: parsed.provider,
    };
}

export function buildGoogleAuthUrl(
    organizationId: string,
    userId: string,
    provider: GoogleProvider
): string {
    const client = createOAuth2Client();
    const state = signOAuthState({ organizationId, userId, provider });
    return client.generateAuthUrl({
        access_type: 'offline',
        prompt: 'consent',
        include_granted_scopes: false,
        scope: PROVIDER_SCOPES[provider],
        state,
    });
}

export async function handleGoogleOAuthCallback(params: {
    code: string;
    state: string;
}): Promise<{ organizationId: string; userId: string; provider: GoogleProvider; accountEmail: string | null }> {
    const verified = verifyOAuthState(params.state);
    const client = createOAuth2Client();

    const { tokens } = await client.getToken(params.code);
    if (!tokens.access_token) {
        throw new Error('Google OAuth did not return an access_token.');
    }
    client.setCredentials(tokens);

    let accountEmail: string | null = null;
    try {
        const oauth2 = google.oauth2({ version: 'v2', auth: client });
        const userInfo = await oauth2.userinfo.get();
        accountEmail = userInfo.data.email ?? null;
    } catch {
        accountEmail = null;
    }

    const encryptedTokens = encryptCredentials({
        access_token: tokens.access_token,
        ...(tokens.refresh_token ? { refresh_token: tokens.refresh_token } : {}),
        ...(tokens.expiry_date ? { expiry_date: String(tokens.expiry_date) } : {}),
        ...(tokens.token_type ? { token_type: tokens.token_type } : {}),
        ...(tokens.scope ? { scope: tokens.scope } : {}),
    });

    const now = new Date().toISOString();
    const tokenExpiresAt = tokens.expiry_date ? new Date(tokens.expiry_date).toISOString() : null;

    const { error } = await supabaseAdmin
        .from('oauth_integrations')
        .upsert(
            {
                organization_id: verified.organizationId,
                user_id: verified.userId,
                provider: verified.provider,
                status: 'connected',
                scopes: PROVIDER_SCOPES[verified.provider],
                account_email: accountEmail,
                encrypted_tokens: encryptedTokens,
                token_expires_at: tokenExpiresAt,
                revoked_at: null,
                last_error: null,
                updated_at: now,
            },
            { onConflict: 'organization_id,user_id,provider' }
        );

    if (error) {
        throw new Error(`Failed to persist encrypted OAuth tokens: ${error.message}`);
    }

    return { ...verified, accountEmail };
}

export async function getGoogleIntegrationStatuses(
    organizationId: string,
    userId: string
): Promise<GoogleIntegrationStatus[]> {
    const configured = isGoogleOAuthConfigured();
    const { data, error } = await supabaseAdmin
        .from('oauth_integrations')
        .select('provider, status, account_email, scopes, selected_resources, token_expires_at, revoked_at, last_error, updated_at')
        .eq('organization_id', organizationId)
        .eq('user_id', userId);

    const byProvider = new Map<string, Record<string, any>>();
    if (!error && Array.isArray(data)) {
        for (const row of data) {
            byProvider.set(String(row.provider), row);
        }
    }

    return (['google_drive', 'google_sheets'] as GoogleProvider[]).map((provider) => {
        const row = byProvider.get(provider);
        if (!row) {
            return {
                provider,
                configuredOnServer: configured,
                status: configured ? 'disconnected' : 'not_configured',
                accountEmail: null,
                scopes: PROVIDER_SCOPES[provider],
                selectedResources: [],
                tokenExpiresAt: null,
                revokedAt: null,
                lastError: configured ? null : 'Google OAuth credentials are not configured on the backend.',
                updatedAt: null,
            };
        }

        return {
            provider,
            configuredOnServer: configured,
            status: row.status,
            accountEmail: row.account_email ?? null,
            scopes: Array.isArray(row.scopes) ? row.scopes : PROVIDER_SCOPES[provider],
            selectedResources: Array.isArray(row.selected_resources) ? row.selected_resources : [],
            tokenExpiresAt: row.token_expires_at ?? null,
            revokedAt: row.revoked_at ?? null,
            lastError: row.last_error ?? null,
            updatedAt: row.updated_at ?? null,
        };
    });
}

async function getAuthorizedGoogleClient(
    organizationId: string,
    userId: string,
    provider: GoogleProvider,
    requireConsent = true
) {
    if (requireConsent) {
        const consentOk = await isConsentGranted(organizationId, userId, provider);
        if (!consentOk) {
            throw new Error(`Consent denied: ${provider} data sharing is not enabled.`);
        }
    }

    const { data: row, error } = await supabaseAdmin
        .from('oauth_integrations')
        .select('*')
        .eq('organization_id', organizationId)
        .eq('user_id', userId)
        .eq('provider', provider)
        .maybeSingle();

    if (error) {
        throw new Error(`Failed to load ${provider} integration: ${error.message}`);
    }
    if (!row || row.status !== 'connected') {
        throw new Error(`${provider} is not connected (status: ${row?.status || 'disconnected'}).`);
    }

    const tokens = decryptCredentials(row.encrypted_tokens);
    if (!tokens.access_token && !tokens.refresh_token) {
        throw new Error(`${provider} has no valid credentials stored.`);
    }

    const client = createOAuth2Client();
    const expiryDate = tokens.expiry_date ? Number(tokens.expiry_date) : undefined;
    client.setCredentials({
        access_token: tokens.access_token,
        refresh_token: tokens.refresh_token,
        expiry_date: expiryDate,
        token_type: tokens.token_type || 'Bearer',
    });

    // Refresh proactively if expired or within 60 seconds of expiry
    const isExpired = expiryDate ? Date.now() >= expiryDate - 60_000 : false;
    if (isExpired) {
        if (!tokens.refresh_token) {
            await supabaseAdmin
                .from('oauth_integrations')
                .update({
                    status: 'error',
                    last_error: 'Access token expired and no refresh token is available.',
                    updated_at: new Date().toISOString(),
                })
                .eq('id', row.id);
            throw new Error('Google access token expired. Please reconnect your account.');
        }

        try {
            const refreshed = await client.refreshAccessToken();
            const newCreds = refreshed.credentials;
            client.setCredentials(newCreds);

            const updatedEnvelope = encryptCredentials({
                access_token: newCreds.access_token || tokens.access_token,
                refresh_token: newCreds.refresh_token || tokens.refresh_token,
                ...(newCreds.expiry_date ? { expiry_date: String(newCreds.expiry_date) } : {}),
                ...(newCreds.token_type ? { token_type: newCreds.token_type } : {}),
            });

            await supabaseAdmin
                .from('oauth_integrations')
                .update({
                    encrypted_tokens: updatedEnvelope,
                    token_expires_at: newCreds.expiry_date
                        ? new Date(newCreds.expiry_date).toISOString()
                        : row.token_expires_at,
                    last_error: null,
                    updated_at: new Date().toISOString(),
                })
                .eq('id', row.id);
        } catch (refreshErr) {
            const msg = sanitizeErrorMessage(refreshErr);
            await supabaseAdmin
                .from('oauth_integrations')
                .update({
                    status: msg.toLowerCase().includes('invalid_grant') ? 'revoked' : 'error',
                    last_error: msg,
                    updated_at: new Date().toISOString(),
                })
                .eq('id', row.id);
            throw new Error(`Google token refresh failed: ${msg}`);
        }
    }

    return {
        client,
        row,
        selectedResources: (Array.isArray(row.selected_resources) ? row.selected_resources : []) as Array<{
            id: string;
            name: string;
            mimeType?: string;
        }>,
    };
}

export async function updateSelectedResources(
    organizationId: string,
    userId: string,
    provider: GoogleProvider,
    resources: Array<{ id: string; name: string; mimeType?: string }>
) {
    const sanitized = resources
        .filter(r => r && typeof r.id === 'string' && r.id.trim().length > 0)
        .slice(0, 100)
        .map(r => ({
            id: r.id.trim(),
            name: String(r.name || r.id).trim().slice(0, 200),
            ...(r.mimeType ? { mimeType: String(r.mimeType).trim() } : {}),
        }));

    const { error } = await supabaseAdmin
        .from('oauth_integrations')
        .update({
            selected_resources: sanitized,
            updated_at: new Date().toISOString(),
        })
        .eq('organization_id', organizationId)
        .eq('user_id', userId)
        .eq('provider', provider);

    if (error) {
        throw new Error(`Failed to save selected resources: ${error.message}`);
    }
    return sanitized;
}

export async function listGoogleDriveFiles(
    organizationId: string,
    userId: string
) {
    const { client } = await getAuthorizedGoogleClient(organizationId, userId, 'google_drive', false);
    const drive = google.drive({ version: 'v3', auth: client });
    const res = await drive.files.list({
        pageSize: 50,
        q: 'trashed = false',
        fields: 'files(id, name, mimeType, size, modifiedTime)',
    });
    return res.data.files || [];
}

export async function readGoogleDriveFileContent(
    organizationId: string,
    userId: string,
    fileId: string
) {
    const { client, selectedResources } = await getAuthorizedGoogleClient(
        organizationId,
        userId,
        'google_drive',
        true
    );

    if (selectedResources.length > 0 && !selectedResources.some(r => r.id === fileId)) {
        throw new Error('Access denied: file is not in your authorized Google Drive selection.');
    }

    const drive = google.drive({ version: 'v3', auth: client });
    const meta = await drive.files.get({
        fileId,
        fields: 'id, name, mimeType, size, modifiedTime',
    });

    const mimeType = meta.data.mimeType || '';
    let content = '';
    if (mimeType === 'application/vnd.google-apps.document') {
        const exp = await drive.files.export({ fileId, mimeType: 'text/plain' }, { responseType: 'text' });
        content = String(exp.data || '');
    } else if (mimeType === 'application/vnd.google-apps.spreadsheet') {
        const exp = await drive.files.export({ fileId, mimeType: 'text/csv' }, { responseType: 'text' });
        content = String(exp.data || '');
    } else if (mimeType.startsWith('text/') || mimeType === 'application/json' || mimeType === 'application/csv') {
        const dl = await drive.files.get({ fileId, alt: 'media' }, { responseType: 'text' });
        content = String(dl.data || '');
    } else {
        content = `[Binary file (${mimeType || 'unknown'}) — metadata verified, inline text extraction not supported for this MIME type.]`;
    }

    return {
        file: meta.data,
        contentPreview: content.slice(0, 20_000),
    };
}

export async function listGoogleSpreadsheets(
    organizationId: string,
    userId: string
) {
    const { client } = await getAuthorizedGoogleClient(organizationId, userId, 'google_sheets', false);
    const drive = google.drive({ version: 'v3', auth: client });
    const res = await drive.files.list({
        pageSize: 50,
        q: "mimeType='application/vnd.google-apps.spreadsheet' and trashed = false",
        fields: 'files(id, name, mimeType, modifiedTime)',
    });
    return res.data.files || [];
}

export async function readGoogleSpreadsheetData(
    organizationId: string,
    userId: string,
    spreadsheetId: string,
    range?: string
) {
    const { client, selectedResources } = await getAuthorizedGoogleClient(
        organizationId,
        userId,
        'google_sheets',
        true
    );

    if (selectedResources.length > 0 && !selectedResources.some(r => r.id === spreadsheetId)) {
        throw new Error('Access denied: spreadsheet is not in your authorized Google Sheets selection.');
    }

    const sheets = google.sheets({ version: 'v4', auth: client });
    const metaRes = await sheets.spreadsheets.get({
        spreadsheetId,
        fields: 'spreadsheetId,properties.title,sheets.properties(sheetId,title,gridProperties)',
    });

    const sheetTitles = (metaRes.data.sheets || [])
        .map(s => s.properties?.title)
        .filter((t): t is string => Boolean(t));

    if (sheetTitles.length === 0) {
        throw new Error('Spreadsheet contains no readable sheets.');
    }

    const targetRange = range?.trim() || `${sheetTitles[0]}!A1:Z50`;
    if (!/^[A-Za-z0-9_ '!:$]+$/.test(targetRange)) {
        throw new Error('Invalid A1 range notation.');
    }

    const valuesRes = await sheets.spreadsheets.values.get({
        spreadsheetId,
        range: targetRange,
    });

    const rawValues = (valuesRes.data.values || []) as unknown[][];
    const headers = rawValues.length > 0 ? rawValues[0].map(v => String(v ?? '')) : [];
    const rows = rawValues.slice(1);

    return {
        spreadsheetId: metaRes.data.spreadsheetId || spreadsheetId,
        title: metaRes.data.properties?.title || 'Untitled Spreadsheet',
        sheets: sheetTitles,
        range: valuesRes.data.range || targetRange,
        headers,
        rows,
        rowCount: rows.length,
    };
}

export async function disconnectGoogleIntegration(
    organizationId: string,
    userId: string,
    provider: GoogleProvider
): Promise<{
    provider: GoogleProvider;
    disconnected: boolean;
    providerRevoked: boolean;
    message: string;
}> {
    const { data: row } = await supabaseAdmin
        .from('oauth_integrations')
        .select('*')
        .eq('organization_id', organizationId)
        .eq('user_id', userId)
        .eq('provider', provider)
        .maybeSingle();

    let providerRevoked = false;
    if (row && row.encrypted_tokens && typeof row.encrypted_tokens === 'object') {
        try {
            const tokens = decryptCredentials(row.encrypted_tokens);
            const tokenToRevoke = tokens.refresh_token || tokens.access_token;
            if (tokenToRevoke && isGoogleOAuthConfigured()) {
                const client = createOAuth2Client();
                await client.revokeToken(tokenToRevoke);
                providerRevoked = true;
            }
        } catch {
            // Even if upstream token was already expired/revoked, we still purge local tokens
            providerRevoked = false;
        }
    }

    const now = new Date().toISOString();
    await supabaseAdmin
        .from('oauth_integrations')
        .upsert(
            {
                organization_id: organizationId,
                user_id: userId,
                provider,
                status: 'revoked',
                encrypted_tokens: {},
                selected_resources: [],
                token_expires_at: null,
                revoked_at: now,
                last_error: null,
                updated_at: now,
            },
            { onConflict: 'organization_id,user_id,provider' }
        );

    // Immediately revoke corresponding data-sharing consent
    await setConsentPreference(organizationId, userId, provider, false).catch(() => {});

    return {
        provider,
        disconnected: true,
        providerRevoked,
        message: providerRevoked
            ? `${provider} disconnected and OAuth token revoked with Google.`
            : `${provider} disconnected and local encrypted tokens purged.`,
    };
}
