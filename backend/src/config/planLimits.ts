/* ═══════════════════════════════════════════════════════════════════════════
   Centralized Subscription Plan Limits (Single Trusted Backend Source)
   ═══════════════════════════════════════════════════════════════════════════ */

export type PlanTier = 'Free' | 'Basic' | 'Plus' | 'Pro' | 'Enterprise';
export type DigitalTwinAccess = 'none' | 'standard' | 'advanced';
export type SupportLevel = 'Community' | 'Standard' | 'Priority' | 'Dedicated';

export interface PlanLimits {
    plan: PlanTier;
    monthlyPriceInr: number;
    annualPriceInr: number;
    octSimulationsPerDay: number;
    reportsPerMonth: number;
    historyRetentionDays: number;
    supportLevel: SupportLevel;
    digitalTwinAccess: DigitalTwinAccess;
}

export const PLAN_LIMITS: Record<PlanTier, PlanLimits> = {
    Free: {
        plan: 'Free',
        monthlyPriceInr: 0,
        annualPriceInr: 0,
        octSimulationsPerDay: 2,
        reportsPerMonth: 5,
        historyRetentionDays: 7,
        supportLevel: 'Community',
        digitalTwinAccess: 'none',
    },
    Basic: {
        plan: 'Basic',
        monthlyPriceInr: 1499,
        annualPriceInr: 14990,
        octSimulationsPerDay: 5,
        reportsPerMonth: 20,
        historyRetentionDays: 30,
        supportLevel: 'Standard',
        digitalTwinAccess: 'none',
    },
    Plus: {
        plan: 'Plus',
        monthlyPriceInr: 1999,
        annualPriceInr: 19990,
        octSimulationsPerDay: 15,
        reportsPerMonth: 75,
        historyRetentionDays: 90,
        supportLevel: 'Priority',
        digitalTwinAccess: 'standard',
    },
    Pro: {
        plan: 'Pro',
        monthlyPriceInr: 3999,
        annualPriceInr: 39990,
        octSimulationsPerDay: 30,
        reportsPerMonth: 200,
        historyRetentionDays: 365,
        supportLevel: 'Dedicated',
        digitalTwinAccess: 'advanced',
    },
    Enterprise: {
        plan: 'Enterprise',
        monthlyPriceInr: 0,
        annualPriceInr: 0,
        octSimulationsPerDay: 1000,
        reportsPerMonth: 5000,
        historyRetentionDays: 3650,
        supportLevel: 'Dedicated',
        digitalTwinAccess: 'advanced',
    },
};

export function resolvePlanLimits(planName?: string | null): PlanLimits {
    const normalized = String(planName || 'Free').trim().toLowerCase();
    if (normalized === 'basic') return PLAN_LIMITS.Basic;
    if (normalized === 'plus') return PLAN_LIMITS.Plus;
    if (normalized === 'pro') return PLAN_LIMITS.Pro;
    if (normalized === 'enterprise') return PLAN_LIMITS.Enterprise;
    return PLAN_LIMITS.Free;
}
