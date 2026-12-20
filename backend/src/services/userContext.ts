/* ═══════════════════════════════════════════════════════════════════════════
   Q-SIMUTRON — User Context, Business DNA & Telemetry Service
   Canonical persistence for business_dna_profiles, agent_outputs, agent_logs,
   and subscription plan lookup (never hardcoded).
   ═══════════════════════════════════════════════════════════════════════════ */

import { supabaseAdmin } from '../middleware/auth.js';

export interface BusinessDNA {
    id?: string;
    userId?: string;
    companyName: string;
    companyWebsite: string;
    companyDescription: string;
    industry: string;
    teamSize: string;
    goals: string[];
    annualRevenue?: string;
    riskTolerance?: string;
    targetRegion?: string;
    customerType?: string;
    monthlyRevenue?: string;
    monthlyBurn?: string;
    growthRate?: string;
    aiFocus?: string;
    isActive?: boolean;
    createdAt?: string;
    updatedAt?: string;
}

const BASE_DNA_COLS = 'id, user_id, company_name, company_website, company_description, industry, team_size, goals, is_active, created_at, updated_at';
const FULL_DNA_COLS = `${BASE_DNA_COLS}, annual_revenue, risk_tolerance, target_region, customer_type, monthly_revenue, monthly_burn, growth_rate, ai_focus`;

function isMissingColumnError(err: { code?: string; message?: string } | null | undefined): boolean {
    return Boolean(err && (err.code === 'PGRST204' || err.code === '42703' || /column .* does not exist/i.test(err.message || '')));
}

function asStringArray(v: unknown): string[] {
    if (Array.isArray(v)) return v.map(x => String(x)).filter(Boolean);
    return [];
}

function asString(v: unknown, fallback = ''): string {
    if (v === null || v === undefined) return fallback;
    return String(v);
}

function normalizeWebsite(v: unknown): string | null {
    const raw = asString(v).trim();
    if (!raw) return null;
    if (/^https?:\/\//i.test(raw)) return raw;
    return `https://${raw}`;
}

function rowToDNA(row: Record<string, any>): BusinessDNA {
    return {
        id: row.id,
        userId: row.user_id,
        companyName: asString(row.company_name),
        companyWebsite: asString(row.company_website),
        companyDescription: asString(row.company_description),
        industry: asString(row.industry),
        teamSize: asString(row.team_size),
        goals: asStringArray(row.goals),
        annualRevenue: asString(row.annual_revenue),
        riskTolerance: asString(row.risk_tolerance),
        targetRegion: asString(row.target_region),
        customerType: asString(row.customer_type),
        monthlyRevenue: asString(row.monthly_revenue),
        monthlyBurn: asString(row.monthly_burn),
        growthRate: asString(row.growth_rate),
        aiFocus: asString(row.ai_focus),
        isActive: typeof row.is_active === 'boolean' ? row.is_active : undefined,
        createdAt: row.created_at,
        updatedAt: row.updated_at,
    };
}

export async function loadActiveBusinessDNA(userId: string): Promise<BusinessDNA | null> {
    let { data, error } = await supabaseAdmin
        .from('business_dna_profiles')
        .select(FULL_DNA_COLS)
        .eq('user_id', userId)
        .eq('is_active', true)
        .order('updated_at', { ascending: false })
        .limit(1)
        .maybeSingle();

    if (isMissingColumnError(error)) {
        const fb = await supabaseAdmin
            .from('business_dna_profiles')
            .select(BASE_DNA_COLS)
            .eq('user_id', userId)
            .eq('is_active', true)
            .order('updated_at', { ascending: false })
            .limit(1)
            .maybeSingle();
        data = fb.data as typeof data;
        error = fb.error;
    }

    if (error) {
        console.error('[DNA] Failed to load active DNA:', error.message);
        throw new Error(`Failed to load Business DNA: ${error.message}`);
    }

    return data ? rowToDNA(data) : null;
}

export async function saveActiveBusinessDNA(
    userId: string,
    input: Partial<BusinessDNA>
): Promise<BusinessDNA> {
    const now = new Date().toISOString();
    const companyName = asString(input.companyName).trim();
    const industry = asString(input.industry).trim();
    if (!companyName || !industry) {
        throw new Error('companyName and industry are required');
    }

    const goals = asStringArray(input.goals);

    // Inspect existing active DNA profile(s) for this user so saving
    // UPDATES the active profile in place instead of creating duplicate profiles.
    const { data: existingRows, error: listErr } = await supabaseAdmin
        .from('business_dna_profiles')
        .select('id')
        .eq('user_id', userId)
        .eq('is_active', true)
        .order('updated_at', { ascending: false });

    if (listErr) {
        throw new Error(`Failed to inspect existing Business DNA: ${listErr.message}`);
    }

    const activeList = existingRows ?? [];

    // Archive all prior active Business DNA profile(s) to preserve version history
    if (activeList.length > 0) {
        const activeIds = activeList.map((r: { id: string }) => r.id);
        const { error: deactErr } = await supabaseAdmin
            .from('business_dna_profiles')
            .update({ is_active: false, updated_at: now })
            .in('id', activeIds);
        if (deactErr) {
            throw new Error(`Failed to archive previous Business DNA version: ${deactErr.message}`);
        }
    }

    const basePayload = {
        user_id: userId,
        company_name: companyName,
        company_website: normalizeWebsite(input.companyWebsite),
        company_description: asString(input.companyDescription).trim() || null,
        industry,
        team_size: asString(input.teamSize).trim() || null,
        goals,
        is_active: true,
        updated_at: now,
    };

    const fullPayload = {
        ...basePayload,
        annual_revenue: asString(input.annualRevenue).trim() || null,
        risk_tolerance: asString(input.riskTolerance).trim() || null,
        target_region: asString(input.targetRegion).trim() || null,
        customer_type: asString(input.customerType).trim() || null,
        monthly_revenue: asString(input.monthlyRevenue).trim() || null,
        monthly_burn: asString(input.monthlyBurn).trim() || null,
        growth_rate: asString(input.growthRate).trim() || null,
        ai_focus: asString(input.aiFocus).trim() || null,
    };

    let { data, error } = await supabaseAdmin
        .from('business_dna_profiles')
        .insert(fullPayload)
        .select(FULL_DNA_COLS)
        .single();

    if (isMissingColumnError(error)) {
        const fb = await supabaseAdmin
            .from('business_dna_profiles')
            .insert(basePayload)
            .select(BASE_DNA_COLS)
            .single();
        data = fb.data as typeof data;
        error = fb.error;
    }

    if (error || !data) {
        throw new Error(`Failed to save Business DNA: ${error?.message ?? 'unknown error'}`);
    }

    return rowToDNA(data);
}

export async function loadBusinessDNAHistory(
    userId: string,
    limit = 20
): Promise<BusinessDNA[]> {
    const safeLimit = Math.min(50, Math.max(1, limit));
    let { data, error } = await supabaseAdmin
        .from('business_dna_profiles')
        .select(FULL_DNA_COLS)
        .eq('user_id', userId)
        .order('updated_at', { ascending: false })
        .limit(safeLimit);

    if (isMissingColumnError(error)) {
        const fb = await supabaseAdmin
            .from('business_dna_profiles')
            .select(BASE_DNA_COLS)
            .eq('user_id', userId)
            .order('updated_at', { ascending: false })
            .limit(safeLimit);
        data = fb.data as typeof data;
        error = fb.error;
    }

    if (error) {
        throw new Error(`Failed to load Business DNA history: ${error.message}`);
    }

    return (data ?? []).map(rowToDNA);
}

export async function deactivateActiveBusinessDNA(userId: string): Promise<void> {
    const { error } = await supabaseAdmin
        .from('business_dna_profiles')
        .update({ is_active: false, updated_at: new Date().toISOString() })
        .eq('user_id', userId)
        .eq('is_active', true);

    if (error) {
        throw new Error(`Failed to reset Business DNA: ${error.message}`);
    }
}

export function formatDnaSummary(dna: BusinessDNA | null): string {
    if (!dna) return '';
    return [
        `Company: ${dna.companyName} (${dna.industry})`,
        dna.companyWebsite ? `Website: ${dna.companyWebsite}` : '',
        dna.companyDescription ? `Description: ${dna.companyDescription}` : '',
        dna.teamSize ? `Team Size: ${dna.teamSize}` : '',
        dna.annualRevenue ? `Annual Revenue: ${dna.annualRevenue}` : '',
        dna.goals?.length ? `Goals: ${dna.goals.join(', ')}` : '',
        dna.riskTolerance ? `Risk: ${dna.riskTolerance}` : '',
        dna.targetRegion ? `Region: ${dna.targetRegion}` : '',
        dna.customerType ? `Customer: ${dna.customerType}` : '',
        dna.monthlyRevenue ? `Monthly Rev: ${dna.monthlyRevenue}` : '',
        dna.monthlyBurn ? `Monthly Burn: ${dna.monthlyBurn}` : '',
        dna.growthRate ? `Growth Rate: ${dna.growthRate}` : '',
        dna.aiFocus ? `AI Focus: ${dna.aiFocus}` : '',
    ].filter(Boolean).join(' | ');
}

/**
 * Formats persisted Business DNA into clean agent prompt parameters.
 */
export function dnaToUserParams(dna: BusinessDNA | null, overrides?: Record<string, string>): Record<string, string> {
    const base: Record<string, string> = dna ? {
        companyName: dna.companyName,
        companyWebsite: dna.companyWebsite,
        companyDescription: dna.companyDescription,
        industry: dna.industry,
        companySize: dna.teamSize,
        teamSize: dna.teamSize,
        geography: dna.targetRegion || 'Global',
        priority: dna.goals[0] || 'Growth & Resilience',
        goals: dna.goals.join(', '),
        ...(dna.annualRevenue ? { annualRevenue: dna.annualRevenue } : {}),
        ...(dna.riskTolerance ? { riskTolerance: dna.riskTolerance } : {}),
        ...(dna.targetRegion ? { targetRegion: dna.targetRegion } : {}),
        ...(dna.customerType ? { customerType: dna.customerType } : {}),
        ...(dna.monthlyRevenue ? { monthlyRevenue: dna.monthlyRevenue } : {}),
        ...(dna.monthlyBurn ? { monthlyBurn: dna.monthlyBurn } : {}),
        ...(dna.growthRate ? { growthRate: dna.growthRate } : {}),
        ...(dna.aiFocus ? { aiFocus: dna.aiFocus } : {}),
    } : {};

    return { ...base, ...(overrides ?? {}) };
}

export async function getOrganizationPlan(organizationId?: string): Promise<string> {
    if (!organizationId) return 'Free';
    const { data, error } = await supabaseAdmin
        .from('billing_subscriptions')
        .select('plan, status, current_period_end')
        .eq('organization_id', organizationId)
        .eq('status', 'active')
        .order('updated_at', { ascending: false })
        .limit(1)
        .maybeSingle();

    if (error) {
        console.warn('[Billing] Failed to read billing_subscriptions:', error.message);
        return 'Free';
    }
    if (!data?.plan) return 'Free';
    if (data.current_period_end && new Date(data.current_period_end).getTime() <= Date.now()) {
        return 'Free';
    }
    return data.plan;
}

export async function logAgentActivity(params: {
    agentType: string;
    action: string;
    status: 'success' | 'error' | 'started';
    organizationId?: string;
    userId?: string;
    sessionId?: string;
    metadata?: Record<string, unknown>;
}): Promise<void> {
    const basePayload: Record<string, unknown> = {
        agent_type: params.agentType,
        action: params.action,
        status: params.status,
    };

    const fullPayload: Record<string, unknown> = {
        ...basePayload,
        ...(params.organizationId ? { organization_id: params.organizationId } : {}),
        ...(params.userId ? { user_id: params.userId } : {}),
        ...(params.sessionId ? { session_id: params.sessionId } : {}),
        ...(params.metadata ? { metadata: params.metadata } : {}),
    };

    const { error } = await supabaseAdmin.from('agent_logs').insert(fullPayload);
    if (error && (error.code === 'PGRST204' || /column .* does not exist/i.test(error.message))) {
        const { error: fbErr } = await supabaseAdmin.from('agent_logs').insert(basePayload);
        if (fbErr) {
            console.warn('[AgentLogs] Failed to insert log:', fbErr.message);
        }
        return;
    }
    if (error) {
        console.warn('[AgentLogs] Failed to insert log:', error.message);
    }
}

export async function saveAgentOutput(params: {
    organizationId: string;
    userId: string;
    sessionId?: string | null;
    agentName: string;
    moduleName?: string | null;
    query: string;
    outputData: Record<string, unknown>;
    kpis?: unknown;
    confidenceScore?: number | null;
    executionTimeMs?: number;
}): Promise<void> {
    const { error } = await supabaseAdmin.from('agent_outputs').insert({
        organization_id: params.organizationId,
        user_id: params.userId,
        session_id: params.sessionId ?? null,
        agent_name: params.agentName,
        module_name: params.moduleName ?? null,
        query: params.query,
        output_data: params.outputData,
        kpis: params.kpis ?? null,
        confidence_score: params.confidenceScore ?? null,
        execution_time_ms: params.executionTimeMs ?? 0,
    });

    if (error) {
        console.warn('[AgentOutputs] Failed to persist output:', error.message);
    }
}
