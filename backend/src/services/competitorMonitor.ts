import { randomUUID } from 'node:crypto';
import { supabaseAdmin } from '../middleware/auth.js';
import {
  collectWeakSignalsForCompetitor,
  listCompetitors,
  type CompetitorRecord,
} from './competitorIntelligence.js';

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

const DEFAULT_INTERVAL_MINS = 60;

function getIntervalMinutes(): number {
  const parsed = Number(process.env.COMPETITOR_MONITOR_INTERVAL_MINS);
  if (!Number.isFinite(parsed) || parsed < 5) {
    return DEFAULT_INTERVAL_MINS;
  }
  return Math.floor(parsed);
}

function isMonitorEnabled(): boolean {
  return process.env.COMPETITOR_MONITOR_ENABLED === 'true';
}

const monitorState: CompetitorMonitorStatus = {
  enabled: isMonitorEnabled(),
  status: isMonitorEnabled() ? 'Scheduled' : 'Not Scheduled',
  intervalMinutes: getIntervalMinutes(),
  lastRunAt: null,
  lastSuccessAt: null,
  lastError: null,
  lastSweepSummary: null,
  sourcesChecked: {},
};

let timerHandle: NodeJS.Timeout | null = null;
let sweepInFlightFlag = false;

export interface CompetitorMonitorLeaseStore {
  acquireLease(leaseKey: string, holderId: string, ttlMs: number): Promise<boolean>;
  releaseLease(leaseKey: string, holderId: string): Promise<void>;
}

export interface SweepExecutionResult {
  executed: boolean;
  skippedReason?: 'disabled' | 'in_flight' | 'lease_held' | 'no_db';
  organizationsChecked: number;
  competitorsChecked: number;
  signalsAdded: number;
  attempts: number;
  error?: string;
}

export class InMemoryCompetitorMonitorLeaseStore implements CompetitorMonitorLeaseStore {
  private readonly leases = new Map<string, { holderId: string; expiresAt: number }>();

  async acquireLease(leaseKey: string, holderId: string, ttlMs: number): Promise<boolean> {
    const now = Date.now();
    const existing = this.leases.get(leaseKey);
    if (existing && existing.expiresAt > now && existing.holderId !== holderId) {
      return false;
    }
    this.leases.set(leaseKey, { holderId, expiresAt: now + ttlMs });
    return true;
  }

  async releaseLease(leaseKey: string, holderId: string): Promise<void> {
    const existing = this.leases.get(leaseKey);
    if (existing && existing.holderId === holderId) {
      this.leases.delete(leaseKey);
    }
  }
}

export class SupabaseCompetitorMonitorLeaseStore implements CompetitorMonitorLeaseStore {
  async acquireLease(leaseKey: string, holderId: string, ttlMs: number): Promise<boolean> {
    if (!supabaseAdmin) return false;
    const now = new Date();
    const expiresAt = new Date(now.getTime() + ttlMs).toISOString();

    const { data: existing } = await supabaseAdmin
      .from('market_intel_worker_leases')
      .select('holder_id, expires_at')
      .eq('lease_key', leaseKey)
      .maybeSingle();

    if (
      existing &&
      existing.holder_id !== holderId &&
      new Date(existing.expires_at).getTime() > now.getTime()
    ) {
      return false;
    }

    const { error } = await supabaseAdmin
      .from('market_intel_worker_leases')
      .upsert(
        {
          lease_key: leaseKey,
          holder_id: holderId,
          expires_at: expiresAt,
          updated_at: now.toISOString(),
        },
        { onConflict: 'lease_key' }
      );

    return !error;
  }

  async releaseLease(leaseKey: string, holderId: string): Promise<void> {
    if (!supabaseAdmin) return;
    await supabaseAdmin
      .from('market_intel_worker_leases')
      .delete()
      .eq('lease_key', leaseKey)
      .eq('holder_id', holderId);
  }
}

export function getMonitorStatus(): CompetitorMonitorStatus {
  return {
    ...monitorState,
    enabled: isMonitorEnabled(),
    intervalMinutes: getIntervalMinutes(),
    status:
      monitorState.status === 'Running'
        ? 'Running'
        : monitorState.lastError && isMonitorEnabled()
          ? 'Error'
          : isMonitorEnabled()
            ? 'Scheduled'
            : 'Not Scheduled',
  };
}

export async function runMonitoringSweepForOrg(organizationId: string): Promise<{
  competitorsChecked: number;
  signalsAdded: number;
  sourcesChecked: Record<string, string>;
  competitors: CompetitorRecord[];
}> {
  const previousStatus = monitorState.status;
  monitorState.status = 'Running';
  monitorState.lastRunAt = new Date().toISOString();
  monitorState.lastError = null;

  try {
    const competitors = await listCompetitors(organizationId);
    let signalsAdded = 0;
    const aggregatedSources: Record<string, string> = {};
    const updatedCompetitors: CompetitorRecord[] = [];

    for (const comp of competitors.slice(0, 10)) {
      const result = await collectWeakSignalsForCompetitor(organizationId, comp.id);
      signalsAdded += result.signalsAdded;
      Object.assign(aggregatedSources, result.sourcesChecked);
      updatedCompetitors.push(result.competitor);
    }

    monitorState.lastSuccessAt = new Date().toISOString();
    monitorState.sourcesChecked = aggregatedSources;
    monitorState.lastSweepSummary = {
      organizationsChecked: 1,
      competitorsChecked: updatedCompetitors.length,
      signalsAdded,
    };
    monitorState.status = isMonitorEnabled() ? 'Scheduled' : 'Not Scheduled';

    return {
      competitorsChecked: updatedCompetitors.length,
      signalsAdded,
      sourcesChecked: aggregatedSources,
      competitors: updatedCompetitors,
    };
  } catch (err) {
    monitorState.lastError = err instanceof Error ? err.message : String(err);
    monitorState.status = isMonitorEnabled() ? 'Error' : previousStatus;
    throw err;
  }
}

export async function runGlobalMonitoringSweep(options?: {
  leaseStore?: CompetitorMonitorLeaseStore;
  holderId?: string;
  leaseTtlMs?: number;
  maxRetries?: number;
  retryDelayMs?: number;
  force?: boolean;
  orgIdsOverride?: string[];
  sweepOrgFn?: (orgId: string) => Promise<{ competitorsChecked: number; signalsAdded: number; sourcesChecked: Record<string, string> }>;
}): Promise<SweepExecutionResult> {
  if (!options?.force && !isMonitorEnabled()) {
    return {
      executed: false,
      skippedReason: 'disabled',
      organizationsChecked: 0,
      competitorsChecked: 0,
      signalsAdded: 0,
      attempts: 0,
    };
  }

  if (sweepInFlightFlag) {
    return {
      executed: false,
      skippedReason: 'in_flight',
      organizationsChecked: 0,
      competitorsChecked: 0,
      signalsAdded: 0,
      attempts: 0,
    };
  }

  sweepInFlightFlag = true;
  try {
    const leaseStore = options?.leaseStore ?? new SupabaseCompetitorMonitorLeaseStore();
    const holderId = options?.holderId ?? `cm-${randomUUID()}`;
    const leaseKey = 'competitor_monitor_global_sweep';
    const leaseTtlMs = options?.leaseTtlMs ?? 5 * 60 * 1000;
    const maxRetries = Math.max(0, options?.maxRetries ?? 2);
    const retryDelayMs = Math.max(0, options?.retryDelayMs ?? 250);

    const acquired = await leaseStore.acquireLease(leaseKey, holderId, leaseTtlMs);
    if (!acquired) {
      return {
        executed: false,
        skippedReason: 'lease_held',
        organizationsChecked: 0,
        competitorsChecked: 0,
        signalsAdded: 0,
        attempts: 0,
      };
    }

    monitorState.status = 'Running';
    monitorState.lastRunAt = new Date().toISOString();
    monitorState.lastError = null;

    let attempts = 0;
    let lastErrMsg = '';

    try {
      while (attempts <= maxRetries) {
        attempts += 1;
        try {
          let orgIds: string[] = [];
          if (options?.orgIdsOverride) {
            orgIds = Array.from(new Set(options.orgIdsOverride.filter(Boolean)));
          } else {
            if (!supabaseAdmin) {
              return {
                executed: false,
                skippedReason: 'no_db',
                organizationsChecked: 0,
                competitorsChecked: 0,
                signalsAdded: 0,
                attempts,
              };
            }
            const { data, error } = await supabaseAdmin
              .from('competitor_intelligence')
              .select('organization_id');
            if (error) throw new Error(error.message);
            orgIds = Array.from(
              new Set((data || []).map((row: { organization_id: string }) => row.organization_id).filter(Boolean))
            );
          }

          let totalCompetitors = 0;
          let totalSignalsAdded = 0;
          const aggregatedSources: Record<string, string> = {};
          const sweepFn = options?.sweepOrgFn ?? runMonitoringSweepForOrg;

          for (const orgId of orgIds) {
            const res = await sweepFn(orgId);
            totalCompetitors += res.competitorsChecked;
            totalSignalsAdded += res.signalsAdded;
            Object.assign(aggregatedSources, res.sourcesChecked);
          }

          monitorState.lastSuccessAt = new Date().toISOString();
          monitorState.sourcesChecked = aggregatedSources;
          monitorState.lastSweepSummary = {
            organizationsChecked: orgIds.length,
            competitorsChecked: totalCompetitors,
            signalsAdded: totalSignalsAdded,
          };
          monitorState.status = isMonitorEnabled() ? 'Scheduled' : 'Not Scheduled';

          return {
            executed: true,
            organizationsChecked: orgIds.length,
            competitorsChecked: totalCompetitors,
            signalsAdded: totalSignalsAdded,
            attempts,
          };
        } catch (err) {
          lastErrMsg = err instanceof Error ? err.message : String(err);
          if (attempts <= maxRetries && retryDelayMs > 0) {
            await new Promise((r) => setTimeout(r, retryDelayMs * attempts));
          }
        }
      }

      monitorState.lastError = lastErrMsg;
      monitorState.status = 'Error';
      return {
        executed: false,
        organizationsChecked: 0,
        competitorsChecked: 0,
        signalsAdded: 0,
        attempts,
        error: lastErrMsg,
      };
    } finally {
      await leaseStore.releaseLease(leaseKey, holderId);
    }
  } finally {
    sweepInFlightFlag = false;
  }
}

export function startCompetitorMonitor(): void {
  if (!isMonitorEnabled()) {
    monitorState.enabled = false;
    monitorState.status = 'Not Scheduled';
    return;
  }

  if (timerHandle) {
    return;
  }

  const intervalMs = getIntervalMinutes() * 60 * 1000;
  monitorState.enabled = true;
  monitorState.status = 'Scheduled';
  timerHandle = setInterval(() => {
    void runGlobalMonitoringSweep();
  }, intervalMs);
  timerHandle.unref();
}

export function stopCompetitorMonitor(): void {
  if (timerHandle) {
    clearInterval(timerHandle);
    timerHandle = null;
  }
  monitorState.status = isMonitorEnabled() ? 'Scheduled' : 'Not Scheduled';
}
