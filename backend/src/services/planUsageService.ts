/* ═══════════════════════════════════════════════════════════════════════════
   Subscription Plan Usage & Feature Enforcement Service
   - Atomic per-organization daily OCT simulation & monthly report counters
   - Midnight UTC/configured-timezone daily reset & billing-cycle monthly reset
   - Rollback on failed simulation/report so failed runs never consume quota
   - Simulation history retention filtering & Digital Twin access enforcement
   ═══════════════════════════════════════════════════════════════════════════ */

import { resolvePlanLimits, type DigitalTwinAccess, type PlanLimits } from '../config/planLimits.js';

export class PlanLimitError extends Error {
    readonly statusCode = 403;
    readonly code: string;
    readonly details: Record<string, unknown>;

    constructor(code: string, message: string, details: Record<string, unknown>) {
        super(message);
        this.name = 'PlanLimitError';
        this.code = code;
        this.details = details;
    }
}

interface OrgUsageBucket {
    dayKey: string;
    octUsedToday: number;
    monthKey: string;
    reportsUsedThisMonth: number;
}

export class PlanUsageService {
    private readonly buckets = new Map<string, OrgUsageBucket>();

    private currentDayKey(now = new Date()): string {
        return now.toISOString().slice(0, 10);
    }

    private currentMonthKey(now = new Date(), billingAnchorDay = 1): string {
        const y = now.getUTCFullYear();
        const m = now.getUTCMonth();
        const d = now.getUTCDate();
        if (d < billingAnchorDay) {
            const prev = new Date(Date.UTC(y, m - 1, 1));
            return `${prev.getUTCFullYear()}-${String(prev.getUTCMonth() + 1).padStart(2, '0')}`;
        }
        return `${y}-${String(m + 1).padStart(2, '0')}`;
    }

    private nextMidnightIso(now = new Date()): string {
        const next = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1, 0, 0, 0));
        return next.toISOString();
    }

    private getBucket(orgId: string, now = new Date(), billingAnchorDay = 1): OrgUsageBucket {
        const dayKey = this.currentDayKey(now);
        const monthKey = this.currentMonthKey(now, billingAnchorDay);
        let bucket = this.buckets.get(orgId);
        if (!bucket) {
            bucket = { dayKey, octUsedToday: 0, monthKey, reportsUsedThisMonth: 0 };
            this.buckets.set(orgId, bucket);
        }
        if (bucket.dayKey !== dayKey) {
            bucket.dayKey = dayKey;
            bucket.octUsedToday = 0;
        }
        if (bucket.monthKey !== monthKey) {
            bucket.monthKey = monthKey;
            bucket.reportsUsedThisMonth = 0;
        }
        return bucket;
    }

    getUsageSnapshot(orgId: string, planName?: string | null, now = new Date(), billingAnchorDay = 1) {
        const limits = resolvePlanLimits(planName);
        const bucket = this.getBucket(orgId, now, billingAnchorDay);
        return {
            plan: limits.plan,
            limits,
            octSimulations: {
                usedToday: bucket.octUsedToday,
                dailyLimit: limits.octSimulationsPerDay,
                remainingToday: Math.max(0, limits.octSimulationsPerDay - bucket.octUsedToday),
                nextResetAt: this.nextMidnightIso(now),
            },
            reports: {
                usedThisMonth: bucket.reportsUsedThisMonth,
                monthlyLimit: limits.reportsPerMonth,
                remainingThisMonth: Math.max(0, limits.reportsPerMonth - bucket.reportsUsedThisMonth),
            },
            historyRetentionDays: limits.historyRetentionDays,
            digitalTwinAccess: limits.digitalTwinAccess,
            supportLevel: limits.supportLevel,
        };
    }

    assertAndReserveOctSlot(orgId: string, planName?: string | null, now = new Date()): () => void {
        const limits = resolvePlanLimits(planName);
        const bucket = this.getBucket(orgId, now);
        if (bucket.octUsedToday >= limits.octSimulationsPerDay) {
            throw new PlanLimitError(
                'OCT_DAILY_LIMIT_REACHED',
                `Daily OCT simulation limit reached (${bucket.octUsedToday}/${limits.octSimulationsPerDay}) for ${limits.plan} plan.`,
                {
                    currentPlan: limits.plan,
                    usedToday: bucket.octUsedToday,
                    dailyLimit: limits.octSimulationsPerDay,
                    remaining: 0,
                    nextResetAt: this.nextMidnightIso(now),
                    upgradeRequired: limits.plan !== 'Pro' && limits.plan !== 'Enterprise',
                },
            );
        }
        bucket.octUsedToday += 1;
        let released = false;
        return () => {
            if (!released && bucket.octUsedToday > 0) {
                bucket.octUsedToday -= 1;
                released = true;
            }
        };
    }

    assertAndReserveReportSlot(
        orgId: string,
        planName?: string | null,
        now = new Date(),
        billingAnchorDay = 1,
    ): () => void {
        const limits = resolvePlanLimits(planName);
        const bucket = this.getBucket(orgId, now, billingAnchorDay);
        if (bucket.reportsUsedThisMonth >= limits.reportsPerMonth) {
            throw new PlanLimitError(
                'MONTHLY_REPORT_LIMIT_REACHED',
                `Monthly report limit reached (${bucket.reportsUsedThisMonth}/${limits.reportsPerMonth}) for ${limits.plan} plan.`,
                {
                    currentPlan: limits.plan,
                    usedThisMonth: bucket.reportsUsedThisMonth,
                    monthlyLimit: limits.reportsPerMonth,
                    remaining: 0,
                    upgradeRequired: limits.plan !== 'Pro' && limits.plan !== 'Enterprise',
                },
            );
        }
        bucket.reportsUsedThisMonth += 1;
        let released = false;
        return () => {
            if (!released && bucket.reportsUsedThisMonth > 0) {
                bucket.reportsUsedThisMonth -= 1;
                released = true;
            }
        };
    }

    assertDigitalTwinAccess(planName?: string | null, requiredLevel: 'standard' | 'advanced' = 'standard'): PlanLimits {
        const limits = resolvePlanLimits(planName);
        const rank: Record<DigitalTwinAccess, number> = { none: 0, standard: 1, advanced: 2 };
        if (rank[limits.digitalTwinAccess] < rank[requiredLevel]) {
            throw new PlanLimitError(
                'DIGITAL_TWIN_LOCKED',
                `Digital Twin (${requiredLevel}) is not included in the ${limits.plan} plan. Upgrade to ${requiredLevel === 'advanced' ? 'Pro' : 'Plus or Pro'}.`,
                {
                    currentPlan: limits.plan,
                    currentAccess: limits.digitalTwinAccess,
                    requiredAccess: requiredLevel,
                    upgradeRequired: true,
                },
            );
        }
        return limits;
    }

    filterHistoryByRetention<T extends { created_at?: string; createdAt?: string }>(
        records: T[],
        planName?: string | null,
        now = new Date(),
    ): T[] {
        const limits = resolvePlanLimits(planName);
        const cutoffMs = now.getTime() - limits.historyRetentionDays * 24 * 60 * 60 * 1000;
        return records.filter((item) => {
            const rawDate = item.created_at || item.createdAt;
            if (!rawDate) return true;
            const ts = Date.parse(rawDate);
            return Number.isNaN(ts) || ts >= cutoffMs;
        });
    }
}

export const defaultPlanUsageService = new PlanUsageService();
