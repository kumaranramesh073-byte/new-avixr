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

async function runGlobalMonitoringSweep(): Promise<void> {
  if (!supabaseAdmin) return;
  monitorState.status = 'Running';
  monitorState.lastRunAt = new Date().toISOString();
  monitorState.lastError = null;

  try {
    const { data, error } = await supabaseAdmin
      .from('competitor_intelligence')
      .select('organization_id');

    if (error) {
      throw new Error(error.message);
    }

    const orgIds = Array.from(
      new Set((data || []).map((row: { organization_id: string }) => row.organization_id).filter(Boolean))
    );

    let totalCompetitors = 0;
    let totalSignalsAdded = 0;
    const aggregatedSources: Record<string, string> = {};

    for (const orgId of orgIds) {
      const res = await runMonitoringSweepForOrg(orgId);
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
  } catch (err) {
    monitorState.lastError = err instanceof Error ? err.message : String(err);
    monitorState.status = 'Error';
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
