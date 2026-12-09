/* ═══════════════════════════════════════════════════════════════════════════
   Enterprise GenAI Platform — API Client
   Routes all calls through the backend. Falls back to direct Anthropic if
   VITE_API_BASE is not set (dev without backend).
   ═══════════════════════════════════════════════════════════════════════════ */

import { getAuthHeaders } from '../lib/authHeaders';

const API_BASE =
    import.meta.env.VITE_API_BASE ||
    (import.meta.env.PROD ? 'https://new-avixr.onrender.com/api' : 'http://localhost:3100/api');
const WS_BASE =
    import.meta.env.VITE_WS_BASE ||
    (import.meta.env.PROD ? 'wss://new-avixr.onrender.com/ws' : 'ws://localhost:3100/ws');

export { WS_BASE };

// All callers use getAuthHeaders() from the shared lib (returns the Supabase JWT)
const getHeaders = getAuthHeaders;

// ─── Types (local to client, mirrors backend responses) ───────────────────────

interface PlanStep {
    id: number;
    title: string;
    description: string;
    type: 'chart' | 'table' | 'map' | 'text';
    dataSource: string;
}

interface CreateSessionResponse {
    sessionId: string;
    status: string;
}

// ─── Sessions API ─────────────────────────────────────────────────────────────

/**
 * Creates a new session on the backend and triggers async plan generation.
 * The backend broadcasts `plan_ready` over WebSocket when the plan is ready.
 */
export async function createSession(
    query: string,
    agentMode: string = 'All Agents'
): Promise<CreateSessionResponse> {
    const res = await fetch(`${API_BASE}/sessions`, {
        method: 'POST',
        headers: await getHeaders(),
        body: JSON.stringify({ query, agentMode }),
    });
    if (!res.ok) throw new Error(`Create session failed: ${res.status}`);
    return res.json();
}

/**
 * Triggers execution of all plan steps for a session.
 * Results are streamed over WebSocket.
 */
export async function executeSessionPlan(sessionId: string): Promise<void> {
    const res = await fetch(`${API_BASE}/sessions/${sessionId}/execute`, {
        method: 'POST',
        headers: await getHeaders(),
    });
    if (!res.ok) throw new Error(`Execute failed: ${res.status}`);
}

/**
 * Returns a full session object including executed step results.
 */
export async function getSession(sessionId: string): Promise<Record<string, unknown>> {
    const res = await fetch(`${API_BASE}/sessions/${sessionId}`, { headers: await getHeaders() });
    if (!res.ok) throw new Error(`Get session failed: ${res.status}`);
    return res.json();
}

export async function listSessions(): Promise<Record<string, unknown>[]> {
    const res = await fetch(`${API_BASE}/sessions`, { headers: await getHeaders() });
    if (!res.ok) throw new Error(`List sessions failed: ${res.status}`);
    return res.json();
}

export async function deleteSession(sessionId: string): Promise<void> {
    const res = await fetch(`${API_BASE}/sessions/${sessionId}`, { method: 'DELETE', headers: await getHeaders() });
    if (!res.ok) throw new Error(`Delete session failed: ${res.status}`);
}

export async function updateSession(
    sessionId: string,
    patch: { query?: string; agentMode?: string; status?: string }
): Promise<Record<string, unknown>> {
    const res = await fetch(`${API_BASE}/sessions/${sessionId}`, {
        method: 'PATCH',
        headers: await getHeaders(),
        body: JSON.stringify(patch),
    });
    if (!res.ok) throw new Error(`Update session failed: ${res.status}`);
    return res.json();
}

// ─── Resource APIs ────────────────────────────────────────────────────────────

export interface DiscoveredBusinessDNA {
    discovered: boolean;
    scrapeStatus: 'success' | 'minimal_content' | 'blocked' | 'unreachable' | 'invalid_url';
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

export async function discoverBusinessDNA(websiteUrl: string): Promise<DiscoveredBusinessDNA> {
    const res = await fetch(`${API_BASE}/dna/discover`, {
        method: 'POST',
        headers: await getHeaders(),
        body: JSON.stringify({ websiteUrl }),
    });
    const json = await res.json().catch(() => ({}));
    if (!res.ok && json.scrapeStatus === undefined) {
        throw new Error(json.error || `Website discovery failed (${res.status})`);
    }
    return json as DiscoveredBusinessDNA;
}

export async function fetchDataSourceCatalog(): Promise<import('../types').ConnectorCatalogEntry[]> {
    const res = await fetch(`${API_BASE}/data-sources/catalog`, { headers: await getHeaders() });
    if (!res.ok) throw new Error('Failed to fetch connector catalog');
    return res.json();
}

export async function fetchDataSources(): Promise<Record<string, unknown>[]> {
    const res = await fetch(`${API_BASE}/data-sources`, { headers: await getHeaders() });
    if (!res.ok) throw new Error('Failed to fetch data sources');
    return res.json();
}

export async function createDataSource(payload: {
    name: string;
    type: string;
    sourceType?: string;
    region?: string;
    host?: string;
    port?: number;
    databaseName?: string;
    schemaName?: string;
    warehouse?: string;
    username?: string;
    credentials?: Record<string, string>;
    testOnSave?: boolean;
}): Promise<Record<string, unknown>> {
    const res = await fetch(`${API_BASE}/data-sources`, {
        method: 'POST',
        headers: await getHeaders(),
        body: JSON.stringify(payload),
    });
    if (!res.ok) {
        const err = await res.json().catch(() => ({ error: 'Failed to save data source' }));
        throw new Error(err.error || 'Failed to save data source');
    }
    return res.json();
}

export async function testDataSource(id: string): Promise<import('../types').ConnectorTestResult> {
    const res = await fetch(`${API_BASE}/data-sources/${encodeURIComponent(id)}/test`, {
        method: 'POST',
        headers: await getHeaders(),
    });
    const json = await res.json().catch(() => ({}));
    if (!res.ok && !json.status) {
        throw new Error(json.error || 'Failed to test data source connection');
    }
    return json;
}

export async function queryDataSource(
    id: string,
    query: string
): Promise<import('../types').ConnectorQueryResult> {
    const res = await fetch(`${API_BASE}/data-sources/${encodeURIComponent(id)}/query`, {
        method: 'POST',
        headers: await getHeaders(),
        body: JSON.stringify({ query }),
    });
    const json = await res.json().catch(() => ({}));
    if (!res.ok && json.retrieved === undefined) {
        throw new Error(json.error || 'Failed to execute connector query');
    }
    return json;
}

export async function deleteDataSource(id: string): Promise<void> {
    const res = await fetch(`${API_BASE}/data-sources/${encodeURIComponent(id)}`, {
        method: 'DELETE',
        headers: await getHeaders(),
    });
    if (!res.ok) throw new Error('Failed to delete data source');
}

export async function fetchModels(): Promise<Record<string, unknown>[]> {
    const res = await fetch(`${API_BASE}/models`, { headers: await getHeaders() });
    if (!res.ok) throw new Error('Failed to fetch models');
    return res.json();
}

export async function fetchSuites(): Promise<Record<string, unknown>[]> {
    const res = await fetch(`${API_BASE}/suites`, { headers: await getHeaders() });
    if (!res.ok) throw new Error('Failed to fetch suites');
    return res.json();
}

// ─── Legacy direct-Claude shims (kept for backward-compat) ───────────────────
// These are no longer called by the app — session creation now goes via backend.
// Kept here so nothing breaks during the transition.

const _LEGACY_API_KEY = import.meta.env.VITE_ANTHROPIC_API_KEY || '';
const _LEGACY_API_URL = import.meta.env.VITE_API_URL || 'https://api.anthropic.com/v1/messages';
const _LEGACY_MODEL = import.meta.env.VITE_MODEL || 'claude-sonnet-4-20250514';

export async function callClaude(
    system: string,
    user: string,
    maxTokens: number = 1200
): Promise<string> {
    const res = await fetch(_LEGACY_API_URL, {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            'x-api-key': _LEGACY_API_KEY,
            'anthropic-version': '2023-06-01',
            'anthropic-dangerous-direct-browser-access': 'true',
        },
        body: JSON.stringify({
            model: _LEGACY_MODEL,
            max_tokens: maxTokens,
            system,
            messages: [{ role: 'user', content: user }],
        }),
    });
    if (!res.ok) throw new Error(`API Error: ${res.status}`);
    const data = await res.json();
    return data.content?.map((b: { text?: string }) => b.text || '').join('') || '';
}

export async function generatePlan(query: string): Promise<{ steps: PlanStep[] }> {
    // Delegate to backend — this shim is kept for the useSession hook's existing imports
    await createSession(query);
    // Return empty plan — the real plan arrives via WebSocket
    return { steps: [] };
}

export async function executeStep(
    _query: string,
    _step: { title: string; description: string; type: string }
): Promise<Record<string, unknown>> {
    // No longer called directly — backend handles all step execution
    return { summary: 'Execution handled by backend.' };
}

// ─── Competitor Intelligence & Early-Warning Radar API ────────────────────────

export interface PricingPlan {
    planName: string;
    price: string;
    billingCycle?: string;
    features?: string[];
    sourceUrl?: string;
    status: 'Verified' | 'Not Publicly Available';
}

export interface CompetitorWebsiteAnalysis {
    sourceUrl: string;
    checkedUrls: string[];
    companyName: string | null;
    description: string | null;
    products: string[];
    services: string[];
    pricingPlans: PricingPlan[];
    pricingStatus: 'Verified' | 'Not Publicly Available';
    features: string[];
    targetCustomers: string[];
    geographicMarkets: string[];
    businessModel: string | null;
    positioning: string | null;
    announcements: Array<{ title: string; url: string; snippet?: string }>;
    promotions: string[];
    extractedAt: string;
    extractionMethod: 'scrape+ai' | 'scrape-only';
    warnings: string[];
}

export interface WeakSignal {
    id: string;
    signalHash: string;
    source: 'arxiv' | 'web_search' | 'website_announcement';
    title: string;
    summary: string;
    url: string;
    publishedAt: string | null;
    detectedAt: string;
    category: string;
    confidence: 'Verified' | 'Inferred';
}

export interface ProbabilisticForecast {
    id: string;
    predictedEvent: string;
    probability: number;
    confidenceLabel?: string;
    timeHorizon: string;
    supportingSignalIds: string[];
    sourceReferences: string[];
    reasoning: string;
    alternativeExplanations: string[];
    limitations: string;
    disclaimer: string;
}

export interface CompetitorHistoryEntry {
    recordedAt: string;
    summary: string;
    changes: string[];
    sourceUrl: string;
}

export interface CompetitorRecord {
    id: string;
    organizationId: string;
    userId: string;
    competitorName: string;
    industry: string | null;
    websiteUrl: string | null;
    competitorType: 'direct' | 'indirect' | 'substitute';
    discoverySource: 'discovered' | 'manual';
    threatLevel: number | null;
    marketVelocity: number | null;
    analysis: CompetitorWebsiteAnalysis | null;
    signals: WeakSignal[];
    history: CompetitorHistoryEntry[];
    lastVerifiedAt: string | null;
    createdAt: string;
}

export interface DiscoveredCompetitorCandidate {
    competitorName: string;
    websiteUrl: string;
    snippet: string;
    competitorType: 'direct' | 'indirect' | 'substitute';
    discoverySource: 'discovered';
    sourceProvider: string;
    evidenceUrl: string;
}

export interface CompetitorComparisonReport {
    generatedAt: string;
    competitorName: string;
    ourCompanyName: string;
    sections: Array<{
        dimension: string;
        ourBusiness: string;
        competitor: string;
        status: 'Verified' | 'Inferred' | 'Unavailable' | 'Outdated';
        evidenceUrl?: string;
    }>;
    strengths: string[];
    weaknesses: string[];
    differentiationOpportunities: string[];
    competitiveGaps: string[];
    potentialThreats: string[];
    limitations: string[];
}

export interface CompetitorMonitorStatus {
    enabled: boolean;
    status: 'Not Scheduled' | 'Scheduled' | 'Running' | 'Error';
    intervalMinutes: number;
    lastRunAt: string | null;
    lastSuccessAt: string | null;
    lastError: string | null;
    lastSweepSummary: {
        organizationsChecked: number;
        competitorsChecked: number;
        signalsAdded: number;
    } | null;
    sourcesChecked: Record<string, string>;
}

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

export interface CompetitiveSimulationResult {
    simulationId: string | null;
    scenarioTitle: string;
    assumptions: string[];
    simulation: {
        is_simulated?: boolean;
        data_classification?: string;
        executive_summary?: string;
        market_score?: number;
        risk_level?: string;
        degraded?: boolean;
        message?: string;
        [key: string]: unknown;
    };
    decisionScore: Record<string, unknown>;
}

async function competitorFetch<T>(path: string, init?: RequestInit): Promise<T> {
    const headers = await getHeaders();
    const res = await fetch(`${API_BASE}/competitors${path}`, {
        ...init,
        headers: {
            ...headers,
            ...(init?.headers || {}),
        },
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) {
        throw new Error(body?.error || `Request failed (${res.status})`);
    }
    return body as T;
}

export async function listCompetitorsApi(): Promise<{
    competitors: CompetitorRecord[];
    count: number;
    monitorStatus: CompetitorMonitorStatus;
}> {
    return competitorFetch('/');
}

export async function discoverCompetitorsApi(query?: string): Promise<{
    candidates: DiscoveredCompetitorCandidate[];
    provider: string;
    warnings: string[];
}> {
    return competitorFetch('/discover', {
        method: 'POST',
        body: JSON.stringify({ query }),
    });
}

export async function saveCompetitorApi(payload: {
    competitorName: string;
    websiteUrl?: string;
    industry?: string;
    competitorType?: 'direct' | 'indirect' | 'substitute';
    discoverySource?: 'discovered' | 'manual';
    analyzeNow?: boolean;
}): Promise<{ competitor: CompetitorRecord }> {
    return competitorFetch('/', {
        method: 'POST',
        body: JSON.stringify(payload),
    });
}

export async function updateCompetitorApi(
    id: string,
    payload: {
        competitorName?: string;
        websiteUrl?: string;
        industry?: string;
        competitorType?: 'direct' | 'indirect' | 'substitute';
        analyzeNow?: boolean;
    }
): Promise<{ competitor: CompetitorRecord }> {
    return competitorFetch(`/${id}`, {
        method: 'PATCH',
        body: JSON.stringify(payload),
    });
}

export async function deleteCompetitorApi(id: string): Promise<{ deleted: boolean; id: string }> {
    return competitorFetch(`/${id}`, { method: 'DELETE' });
}

export async function analyzeCompetitorWebsiteApi(
    id: string,
    websiteUrl?: string
): Promise<{ competitor: CompetitorRecord }> {
    return competitorFetch(`/${id}/analyze`, {
        method: 'POST',
        body: JSON.stringify({ websiteUrl }),
    });
}

export async function compareCompetitorApi(
    id: string
): Promise<{ comparison: CompetitorComparisonReport }> {
    return competitorFetch(`/${id}/compare`, { method: 'POST' });
}

export async function collectCompetitorSignalsApi(id: string): Promise<{
    competitor: CompetitorRecord;
    signalsAdded: number;
    sourcesChecked: Record<string, string>;
    forecasts: ProbabilisticForecast[];
}> {
    return competitorFetch(`/${id}/signals`, { method: 'POST' });
}

export async function runCompetitiveSimulationApi(
    id: string,
    scenarioType: CompetitiveScenarioType,
    customDetails?: string
): Promise<{ simulation: CompetitiveSimulationResult }> {
    return competitorFetch(`/${id}/simulate`, {
        method: 'POST',
        body: JSON.stringify({ scenarioType, customDetails }),
    });
}

export async function listCompetitiveSimulationsApi(): Promise<{
    simulations: Array<Record<string, unknown>>;
    count: number;
}> {
    return competitorFetch('/simulations');
}

export async function runCompetitorMonitorSweepApi(): Promise<{
    competitorsChecked: number;
    signalsAdded: number;
    sourcesChecked: Record<string, string>;
    monitorStatus: CompetitorMonitorStatus;
}> {
    return competitorFetch('/monitor/run', { method: 'POST' });
}

// ─── Private Customer Uploads, Google Drive/Sheets & Consent / Deletion API ───

export interface UploadedFileItem {
    id: string;
    organizationId: string;
    userId: string;
    fileName: string;
    fileSizeBytes: number;
    mimeType: string;
    storagePath: string;
    parsedStatus: string;
    columns: string[];
    rowCount: number;
    sheetNames: string[];
    previewRows: Record<string, unknown>[];
    validationWarnings: string[];
    createdAt: string;
}

export type GoogleProvider = 'google_drive' | 'google_sheets';

export interface GoogleIntegrationStatusItem {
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

export type ConsentCategory =
    | 'uploaded_files'
    | 'google_drive'
    | 'google_sheets'
    | 'business_dna'
    | 'competitor_intelligence'
    | 'financial_data'
    | 'enterprise_connectors';

export interface ConsentPreferenceItem {
    category: ConsentCategory;
    label: string;
    description: string;
    granted: boolean;
    consentVersion?: string;
    policyVersion?: string;
    grantedAt: string | null;
    revokedAt: string | null;
    updatedAt: string | null;
}

async function authedJson<T>(path: string, init?: RequestInit): Promise<T> {
    const headers = await getHeaders();
    const res = await fetch(`${API_BASE}${path}`, {
        ...init,
        headers: {
            ...headers,
            ...(init?.headers || {}),
        },
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) {
        throw new Error(body?.error || `Request failed (${res.status})`);
    }
    return body as T;
}

export async function listUploadedFilesApi(): Promise<{ files: UploadedFileItem[]; count: number }> {
    return authedJson('/uploads');
}

export async function uploadCustomerFileApi(file: File): Promise<{ file: UploadedFileItem }> {
    const headers = await getHeaders();
    const cleanHeaders: Record<string, string> = {};
    if ('Authorization' in headers && typeof (headers as Record<string, string>).Authorization === 'string') {
        cleanHeaders.Authorization = (headers as Record<string, string>).Authorization;
    }
    const form = new FormData();
    form.append('file', file);
    const res = await fetch(`${API_BASE}/uploads`, {
        method: 'POST',
        headers: cleanHeaders,
        body: form,
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) {
        throw new Error(body?.error || `Upload failed (${res.status})`);
    }
    return body as { file: UploadedFileItem };
}

export async function getUploadedFileSignedUrlApi(
    id: string
): Promise<{ signedUrl: string; expiresInSeconds: number }> {
    return authedJson(`/uploads/${id}/download`);
}

export async function deleteUploadedFileApi(id: string): Promise<{ deleted: boolean; id: string }> {
    return authedJson(`/uploads/${id}`, { method: 'DELETE' });
}

export async function getGoogleIntegrationsStatusApi(): Promise<{
    configuredOnServer: boolean;
    integrations: GoogleIntegrationStatusItem[];
}> {
    return authedJson('/integrations/google/status');
}

export async function startGoogleOAuthApi(provider: GoogleProvider): Promise<{ authUrl: string; provider: GoogleProvider }> {
    return authedJson(`/integrations/google/${provider}/auth-url`, { method: 'POST' });
}

export async function selectGoogleResourcesApi(
    provider: GoogleProvider,
    resources: Array<{ id: string; name: string; mimeType?: string }>
): Promise<{ selectedResources: Array<{ id: string; name: string; mimeType?: string }> }> {
    return authedJson(`/integrations/google/${provider}/select`, {
        method: 'POST',
        body: JSON.stringify({ resources }),
    });
}

export async function listGoogleDriveFilesApi(): Promise<{
    files: Array<{ id: string; name: string; mimeType: string; size?: string; modifiedTime?: string }>;
}> {
    return authedJson('/integrations/google/drive/files');
}

export async function readGoogleDriveFileApi(fileId: string): Promise<{
    file: { id: string; name: string; mimeType: string };
    contentPreview: string;
}> {
    return authedJson(`/integrations/google/drive/files/${encodeURIComponent(fileId)}`);
}

export async function listGoogleSpreadsheetsApi(): Promise<{
    spreadsheets: Array<{ id: string; name: string; mimeType: string; modifiedTime?: string }>;
}> {
    return authedJson('/integrations/google/sheets/spreadsheets');
}

export async function readGoogleSpreadsheetApi(
    spreadsheetId: string,
    range?: string
): Promise<{
    spreadsheetId: string;
    title: string;
    sheets: string[];
    range: string;
    headers: string[];
    rows: unknown[][];
    rowCount: number;
}> {
    return authedJson('/integrations/google/sheets/read', {
        method: 'POST',
        body: JSON.stringify({ spreadsheetId, range }),
    });
}

export async function disconnectGoogleIntegrationApi(provider: GoogleProvider): Promise<{
    provider: GoogleProvider;
    disconnected: boolean;
    providerRevoked: boolean;
    message: string;
}> {
    return authedJson(`/integrations/google/${provider}/disconnect`, { method: 'POST' });
}

export async function getConsentPreferencesApi(): Promise<{ preferences: ConsentPreferenceItem[] }> {
    return authedJson('/privacy/consent');
}

export async function setConsentPreferenceApi(
    category: ConsentCategory,
    granted: boolean
): Promise<{ preference: ConsentPreferenceItem }> {
    return authedJson('/privacy/consent', {
        method: 'PUT',
        body: JSON.stringify({ category, granted }),
    });
}

export async function deleteAllCustomerDataApi(confirmation: string): Promise<{
    status: string;
    request?: DeletionRequestItem;
    details?: Record<string, { deleted: boolean; error?: string }>;
    message: string;
}> {
    return authedJson('/account/data', {
        method: 'DELETE',
        body: JSON.stringify({ confirmation }),
    });
}


export interface LegalDocumentStatusItem {
    documentType: 'terms_of_service' | 'privacy_policy';
    currentVersion: string;
    title: string;
    effectiveAt: string;
    acceptedVersion: string | null;
    acceptedAt: string | null;
    accepted: boolean;
    reacceptanceRequired: boolean;
}

export interface LegalAcceptanceStatusResponse {
    documents: LegalDocumentStatusItem[];
    allCurrentAccepted: boolean;
    reacceptanceRequired: boolean;
    note: string;
}

export interface PrivacyExportItem {
    id: string;
    organizationId: string;
    userId: string;
    status: 'requested' | 'processing' | 'completed' | 'failed' | 'expired';
    scope: 'personal' | 'personal_and_org';
    downloadExpiresAt: string | null;
    downloadedAt: string | null;
    recordCounts: Record<string, number>;
    truncatedTables: string[];
    createdAt: string;
    completedAt: string | null;
}

export interface DeletionRequestItem {
    id: string;
    organizationId: string;
    userId: string;
    scope: 'user_only' | 'user_and_org';
    status: 'requested' | 'pending_review' | 'processing' | 'completed' | 'rejected';
    reason: string | null;
    retentionExceptions: Array<{ category: string; tables: string[]; reason: string }>;
    requestedAt: string;
    completedAt: string | null;
}

export async function getLegalAcceptanceStatusApi(): Promise<LegalAcceptanceStatusResponse> {
    return authedJson('/privacy/legal/status');
}

export async function acceptLegalDocumentApi(
    documentType: 'terms_of_service' | 'privacy_policy',
    documentVersion: string
): Promise<{ status: LegalAcceptanceStatusResponse }> {
    return authedJson('/privacy/legal/accept', {
        method: 'POST',
        body: JSON.stringify({ documentType, documentVersion, acceptanceSource: 'settings_ui' }),
    });
}

export async function listDataExportsApi(): Promise<{ exports: PrivacyExportItem[]; count: number }> {
    return authedJson('/privacy/exports');
}

export async function requestDataExportApi(scope: 'personal' | 'personal_and_org' = 'personal'): Promise<{
    exportRequest: PrivacyExportItem;
    downloadToken: string;
    downloadEndpoint: string;
}> {
    return authedJson('/privacy/exports', {
        method: 'POST',
        body: JSON.stringify({ scope }),
    });
}

export async function downloadDataExportApi(exportId: string, downloadToken: string): Promise<Blob> {
    const headers = await getHeaders();
    const res = await fetch(`${API_BASE}/privacy/exports/${encodeURIComponent(exportId)}/download`, {
        headers: {
            ...headers,
            'x-export-token': downloadToken,
        },
    });
    if (!res.ok) {
        const err = await res.json().catch(() => ({ error: `Download failed (${res.status})` }));
        throw new Error(err?.error || `Download failed (${res.status})`);
    }
    return await res.blob();
}

export async function listDeletionRequestsApi(): Promise<{ requests: DeletionRequestItem[]; count: number }> {
    return authedJson('/privacy/deletion-requests');
}

// ─── Payments & Subscription Entitlement API ──────────────────────────────────

export interface PaymentPlanItem {
    code:
        | 'basic_monthly'
        | 'plus_monthly'
        | 'pro_monthly'
        | 'basic_yearly'
        | 'plus_yearly'
        | 'pro_yearly'
        | 'test_1_inr';
    name: string;
    tier: 'basic' | 'plus' | 'pro' | string;
    subscriptionPlan: 'Basic' | 'Plus' | 'Pro' | string;
    billingCycle: 'monthly' | 'yearly';
    periodDays: number;
    currency: string;
    totalAmountPaise: number;
    displayTotalInr: number;
    maxSeats: number;
    monthlyTokenQuota: number;
    simulationLimit: number | null;
    active: boolean;
}

export interface OrganizationEntitlement {
    plan: string;
    isPaidPlan: boolean;
    status: string;
    currentPeriodEnd: string | null;
    freeLimit: number;
    freeCompletedCount: number;
    freeRemaining: number;
}

export interface CreateOrderResponse {
    idempotentReplay: boolean;
    order: {
        id?: string;
        internalOrderId?: string;
        razorpayOrderId: string;
        keyId?: string;
        razorpayKeyId?: string;
        amountPaise: number;
        amount: number;
        currency: string;
        planCode: string;
        planName: string;
        tier: string;
        billingCycle: string;
        status: string;
    };
}

export interface VerifyPaymentResponse {
    verified: boolean;
    alreadyProcessed: boolean;
    status: string;
    subscriptionId?: string | null;
    message?: string;
}

export async function getPaymentPlansApi(): Promise<{
    freePlan: {
        code: string;
        name: string;
        displayTotalInr: number;
        simulationLimit: number;
    };
    plans: PaymentPlanItem[];
}> {
    return authedJson('/payments/plans');
}

export async function getPaymentEntitlementApi(): Promise<{
    entitlement: OrganizationEntitlement;
}> {
    return authedJson('/payments/entitlement');
}

export async function createPaymentOrderApi(params: {
    planCode: string;
    expectedAmountPaise?: number;
    currency?: string;
    idempotencyKey?: string;
}): Promise<CreateOrderResponse> {
    return authedJson('/payments/create-order', {
        method: 'POST',
        headers: params.idempotencyKey
            ? { 'Idempotency-Key': params.idempotencyKey }
            : undefined,
        body: JSON.stringify({
            planCode: params.planCode,
            expectedAmountPaise: params.expectedAmountPaise,
            currency: params.currency ?? 'INR',
            idempotencyKey: params.idempotencyKey,
        }),
    });
}

export async function verifyPaymentApi(params: {
    razorpay_order_id: string;
    razorpay_payment_id: string;
    razorpay_signature: string;
}): Promise<VerifyPaymentResponse> {
    return authedJson('/payments/verify', {
        method: 'POST',
        body: JSON.stringify(params),
    });
}

// ─── Market Intelligence & Brain API ─────────────────────────────────────────

export interface MarketIntelSourceStatus {
    sourceName: 'gdelt' | 'newsapi' | 'rss';
    enabled: boolean;
    intervalMinutes: number;
    retentionDays: number;
    status: 'idle' | 'running' | 'healthy' | 'degraded' | 'error';
    lastRunAt: string | null;
    lastSuccessAt: string | null;
    lastError: string | null;
}

export async function getDnaHistoryApi(limit = 20): Promise<{
    versions: Array<{
        id?: string;
        userId?: string;
        companyName: string;
        companyWebsite: string;
        companyDescription: string;
        industry: string;
        teamSize: string;
        goals: string[];
        isActive?: boolean;
        createdAt?: string;
        updatedAt?: string;
    }>;
    count: number;
}> {
    return authedJson(`/dna/history?limit=${limit}`);
}

export interface MarketIntelStatusResponse {
    schedulerEnabled: boolean;
    continuous24x7Guaranteed: boolean;
    intervalMinutes: number;
    retentionDays: number;
    sources: MarketIntelSourceStatus[];
    recentRuns: Array<{
        id: string;
        sourceName: string;
        status: string;
        startedAt: string;
        articlesFetched: number;
        eventsCreated: number;
        errorMessage: string | null;
    }>;
}

export interface MarketNewsArticleItem {
    id: string;
    providerName: string;
    title: string;
    summary: string;
    url: string;
    sourceDomain: string | null;
    publishedAt: string | null;
    ingestedAt: string;
    corroboratingSources: Array<{ providerName: string; url: string; sourceDomain: string | null }>;
}

export interface MarketEventItem {
    id: string;
    canonicalTitle: string;
    summary: string;
    category: string;
    entities: string[];
    eventDate: string;
    sourceCount: number;
    evidenceConfidence: number;
    sourceCitations: Array<{ url: string; sourceDomain: string | null; providerName: string }>;
    dnaRelevance?: {
        relevanceScore: number;
        explanation: string;
        matchedAttributes: Array<{ attribute: string; matchedTerms: string[]; weight: number }>;
        opportunities: string[];
        threats: string[];
        estimatedBusinessImpact: string;
    };
}

export interface MarketWeakSignalItem {
    id: string;
    signalType: 'patent' | 'research' | 'hiring';
    source: string;
    timestamp: string | null;
    entity: string;
    title: string;
    evidence: string;
    sourceUrl: string | null;
    relevance: number;
    signalStrength: number;
    explanation: string;
    limitations: string[];
    disclaimer: string;
}

export interface CompetitorForecastItem {
    id: string;
    competitorEntity: string;
    predictedAction: string;
    probabilityEstimate: number | null;
    historicalBaseRate: number | null;
    forecastHorizon: string;
    version: number;
    insufficientEvidence: boolean;
    observedFacts: string[];
    assumptions: string[];
    alternativeExplanations: string[];
    uncertaintyNotes: string;
    actualOutcome: boolean | null;
    brierScore: number | null;
}

export async function getMarketIntelStatusApi(): Promise<MarketIntelStatusResponse> {
    return authedJson('/market-intelligence/status');
}

export async function triggerMarketIntelIngestApi(query: string, pageSize = 20) {
    return authedJson('/market-intelligence/ingest', {
        method: 'POST',
        body: JSON.stringify({ query, pageSize }),
    });
}

export async function listMarketNewsApi(limit = 30): Promise<{ articles: MarketNewsArticleItem[]; count: number }> {
    return authedJson(`/market-intelligence/news?limit=${limit}`);
}

export async function listMarketEventsApi(
    includeDnaRelevance = true,
    limit = 30
): Promise<{ events: MarketEventItem[]; count: number }> {
    return authedJson(
        `/market-intelligence/events?includeDnaRelevance=${includeDnaRelevance}&limit=${limit}`
    );
}

export async function simulateMarketEventApi(eventId: string): Promise<{ simulation: Record<string, any> }> {
    return authedJson(`/market-intelligence/events/${encodeURIComponent(eventId)}/simulate`, {
        method: 'POST',
        body: JSON.stringify({}),
    });
}

export async function listMarketWeakSignalsApi(
    type?: 'patent' | 'research' | 'hiring'
): Promise<{ signals: MarketWeakSignalItem[]; count: number }> {
    const q = type ? `?type=${encodeURIComponent(type)}` : '';
    return authedJson(`/market-intelligence/weak-signals${q}`);
}

export async function collectMarketWeakSignalsApi(entity: string, greenhouseBoardToken?: string) {
    return authedJson('/market-intelligence/weak-signals/collect', {
        method: 'POST',
        body: JSON.stringify({ entity, greenhouseBoardToken }),
    });
}

export async function listCompetitorForecastsApi(competitor?: string): Promise<{
    forecasts: CompetitorForecastItem[];
    count: number;
    calibration: { totalForecasts: number; resolvedCount: number; meanBrierScore: number | null };
}> {
    const q = competitor ? `?competitor=${encodeURIComponent(competitor)}` : '';
    return authedJson(`/market-intelligence/forecasts${q}`);
}

// ═══════════════════════════════════════════════════════════════════════════
// Stage 4: Enterprise Data Connectors (Snowflake, BigQuery, Delta Lake)
// ═══════════════════════════════════════════════════════════════════════════

export type EnterpriseConnectorType = 'snowflake' | 'bigquery' | 'delta_lake';

export interface EnterpriseConnectorItem {
    connectorId: string;
    type: EnterpriseConnectorType;
    name: string;
    host?: string;
    databaseName?: string;
    schemaName?: string;
    warehouse?: string;
    status: 'configured' | 'connected' | 'disconnected' | 'error';
    updatedAt: string;
}

export async function listEnterpriseConnectorsApi(): Promise<{ connectors: EnterpriseConnectorItem[] }> {
    return authedJson('/enterprise-connectors');
}

export async function createEnterpriseConnectorApi(payload: {
    type: EnterpriseConnectorType;
    name: string;
    host?: string;
    databaseName?: string;
    schemaName?: string;
    warehouse?: string;
    credentials: Record<string, unknown>;
}): Promise<{ connector: EnterpriseConnectorItem }> {
    return authedJson('/enterprise-connectors', {
        method: 'POST',
        body: JSON.stringify(payload),
    });
}

export async function connectEnterpriseConnectorApi(connectorId: string): Promise<{ status: string }> {
    return authedJson(`/enterprise-connectors/${encodeURIComponent(connectorId)}/connect`, {
        method: 'POST',
    });
}

export async function checkEnterpriseConnectorHealthApi(connectorId: string): Promise<{
    healthy: boolean;
    status: string;
    latencyMs: number;
    errorMessage?: string;
}> {
    return authedJson(`/enterprise-connectors/${encodeURIComponent(connectorId)}/health`);
}

export async function discoverEnterpriseConnectorSchemaApi(connectorId: string): Promise<{
    tables: Array<{ tableName: string; schemaName?: string; columns: Array<{ name: string; dataType: string }> }>;
}> {
    return authedJson(`/enterprise-connectors/${encodeURIComponent(connectorId)}/schema`);
}

export async function queryEnterpriseConnectorApi(
    connectorId: string,
    sql: string,
    maxRows = 50
): Promise<{
    columns: string[];
    rows: Record<string, unknown>[];
    rowCount: number;
    truncated: boolean;
}> {
    return authedJson(`/enterprise-connectors/${encodeURIComponent(connectorId)}/query`, {
        method: 'POST',
        body: JSON.stringify({ sql, maxRows, origin: 'user' }),
    });
}

export async function deleteEnterpriseConnectorApi(connectorId: string): Promise<void> {
    await authedJson(`/enterprise-connectors/${encodeURIComponent(connectorId)}`, {
        method: 'DELETE',
    });
}

// ═══════════════════════════════════════════════════════════════════════════
// Stage 7: AVIXR Intelligence (Memory, Voice STT/TTS, NL Actions)
// ═══════════════════════════════════════════════════════════════════════════

export interface AvixrMemoryItem {
    id: string;
    category: 'user' | 'organization' | 'decision' | 'session';
    content: string;
    sourceType: string;
    confidence: number;
    verificationStatus: 'user_confirmed' | 'org_approved' | 'ai_inferred' | 'unverified';
    updatedAt: string;
}

export async function listMemoriesApi(category?: string): Promise<{ memories: AvixrMemoryItem[] }> {
    const q = category ? `?category=${encodeURIComponent(category)}` : '';
    return authedJson(`/memory${q}`);
}

export async function createMemoryApi(payload: { category: string; content: string }): Promise<{ memory: AvixrMemoryItem }> {
    return authedJson('/memory', { method: 'POST', body: JSON.stringify(payload) });
}

export async function confirmMemoryApi(id: string): Promise<{ memory: AvixrMemoryItem }> {
    return authedJson(`/memory/${encodeURIComponent(id)}/confirm`, { method: 'POST' });
}

export async function deleteMemoryApi(id: string): Promise<void> {
    await authedJson(`/memory/${encodeURIComponent(id)}`, { method: 'DELETE' });
}

export async function interpretActionApi(text: string): Promise<{
    actionId: string;
    description: string;
    riskLevel: 'read_only' | 'low_risk' | 'high_impact';
    requiresConfirmation: boolean;
    parameters: Record<string, unknown>;
    confirmationId?: string;
    executionResult?: Record<string, unknown>;
    memoryContextCount: number;
}> {
    return authedJson('/intelligence/interpret', { method: 'POST', body: JSON.stringify({ text }) });
}

export async function confirmActionApi(
    confirmationId: string,
    expectedActionId: string,
    expectedParameters: Record<string, unknown>
): Promise<{ confirmationId: string; actionId: string; result: Record<string, unknown> }> {
    return authedJson('/intelligence/confirm', {
        method: 'POST',
        body: JSON.stringify({ confirmationId, expectedActionId, expectedParameters }),
    });
}

export async function cancelActionApi(confirmationId: string): Promise<{ status: string }> {
    return authedJson('/intelligence/cancel', { method: 'POST', body: JSON.stringify({ confirmationId }) });
}

export async function synthesizeSpeechApi(text: string): Promise<{ audioBase64: string; mimeType: string }> {
    return authedJson('/voice/tts', { method: 'POST', body: JSON.stringify({ text }) });
}

export async function transcribeAudioApi(blob: Blob): Promise<{ transcript: string; confidence: number }> {
    const form = new FormData();
    form.append('audio', blob, 'recording.webm');
    const headers = await getAuthHeaders();
    const res = await fetch(`${API_BASE}/voice/stt`, {
        method: 'POST',
        headers,
        body: form,
    });
    if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.error || `STT failed (${res.status})`);
    }
    return res.json();
}


// ─── Notifications & Early-Warning Alerts API ────────────────────────────────

export interface NotificationAlertItem {
    id: string;
    organizationId?: string;
    severity: 'critical_sos' | 'critical' | 'high' | 'medium' | 'low';
    targetRole?: string;
    title: string;
    message: string;
    acknowledged?: boolean;
    acknowledgedAt?: string | null;
    createdAt: string;
    metadata?: Record<string, unknown>;
}

export interface NotificationChannelStatusItem {
    channel: 'web_push' | 'email' | 'sms' | 'whatsapp';
    configured: boolean;
    reason?: string;
}

export async function listNotificationsApi(limit = 20): Promise<{
    alerts: NotificationAlertItem[];
    count: number;
}> {
    return authedJson(`/notifications/alerts?limit=${limit}`);
}

export async function getNotificationChannelsApi(): Promise<{
    channels: NotificationChannelStatusItem[];
}> {
    return authedJson('/notifications/channels');
}

export async function acknowledgeNotificationApi(alertId: string): Promise<{
    acknowledged: boolean;
    alert?: NotificationAlertItem;
}> {
    return authedJson(`/notifications/alerts/${encodeURIComponent(alertId)}/acknowledge`, {
        method: 'POST',
    });
}
