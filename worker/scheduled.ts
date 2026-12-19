/**
 * Cloudflare Cron Trigger entry for the Workers deployment.
 *
 * Serves jobs that the API queued on Workers (`POST /api/v1/scrobbles/sync` and `/enrich` create
 * `queued` rows). Periodic syncs and the enrichment backlog keep running in GitHub Actions, which
 * has no subrequest limit.
 *
 * One cron invocation has ONE subrequest budget (Free plan: 50). Sync and enrichment share it:
 * - a sync that stops because the budget ran out is set back to `queued` and continues on the next tick
 *   (it stores RAW listens only and its checkpoint already reflects every ingested page; normalization runs independently);
 * - enrichment that finds too little budget is left `queued` untouched.
 */
import { runScrobbleSync } from '../src/server/domain/scrobbleSyncService.ts';
import { SUBREQUEST_PER_JOB_RESERVE } from '../src/server/db/services/enrichmentWorker.ts';
import { store } from '../src/server/persistence/store.ts';
import {
  canSpendSubrequests,
  resolveBudgetLimit,
  runWithSubrequestBudget,
} from '../src/server/platform/subrequestBudget.ts';
import type { SyncJob } from '../src/shared/types.ts';

/** Pages fetched per sync slice. Each page costs up to 3 subrequests (request plus retries). */
export const SLICE_SYNC_MAX_PAGES = 2;
export const SLICE_ENRICH_MAX_JOBS = 25;
/** Wall-clock cap for the enrichment part of one slice. */
export const SLICE_ENRICH_MAX_DURATION_MS = 20_000;

export interface ScheduledSliceReport {
  skipped?: 'database_unavailable';
  sync: 'none' | 'completed' | 'queued' | 'failed';
  enrichment: 'none' | 'completed' | 'failed' | 'skipped_budget';
}

/** Narrow surface used by the runner, so the logic can be tested without Neon. */
export interface ScheduledDeps {
  ensureInitialized(): Promise<void>;
  databaseReady(): boolean;
  listQueuedSyncJobs(limit: number): Promise<SyncJob[]>;
  updateJob(id: string, patch: Partial<SyncJob>): Promise<unknown>;
  listenbrainzUsername(): string;
  runSync(job: SyncJob, username: string): Promise<{ budgetStopped: boolean; message: string; completedAt: string }>;
  runEnrichment(): Promise<{ message: string }>;
}

const defaultDeps: ScheduledDeps = {
  ensureInitialized: () => store.ensureInitialized(),
  databaseReady: () => store.getDbHealthStatus().connected,
  listQueuedSyncJobs: (limit) => store.listQueuedSyncJobs(limit),
  updateJob: (id, patch) => store.updateJobAsync(id, patch),
  listenbrainzUsername: () =>
    process.env.LISTENBRAINZ_USERNAME?.trim() || store.getSettings().listenbrainzUsername?.trim() || '',
  runSync: (job, username) =>
    runScrobbleSync(store, {
      username,
      mode: 'smart',
      pageSize: 200,
      maxPages: SLICE_SYNC_MAX_PAGES,
      maxForwardPages: 2,
      jobId: job.id,
    }),
  runEnrichment: async () => {
    const cycle = await store.runEnrichmentCycle({
      skipSeed: false,
      seed: { batchSize: 200, maxBatches: 2, maxJobs: 100 },
      worker: {
        maxJobs: SLICE_ENRICH_MAX_JOBS,
        batchSize: 5,
        maxDurationMs: SLICE_ENRICH_MAX_DURATION_MS,
        leaseSeconds: 120,
      },
    });
    if (!cycle) throw new Error('Persistent enrichment queue is unavailable.');
    const w = cycle.worker;
    return {
      message:
        `[scheduled] Enrichment slice: ${w.completed} available, ${w.unavailable} unavailable, ` +
        `${w.deadLettered} dead-lettered, ${w.deferred} deferred (stopped: ${w.stoppedReason}).`,
    };
  },
};

async function runQueuedSync(job: SyncJob, deps: ScheduledDeps): Promise<'completed' | 'queued' | 'failed'> {
  const username = deps.listenbrainzUsername();
  if (!username) {
    await deps.updateJob(job.id, {
      status: 'failed',
      progress: 100,
      message: 'ListenBrainz username is not configured.',
      completedAt: new Date().toISOString(),
    });
    return 'failed';
  }
  await deps.updateJob(job.id, { status: 'running', progress: 5, message: `[scheduled] Syncing ${username}...` });
  try {
    const result = await deps.runSync(job, username);
    if (result.budgetStopped) {
      // Not finished: keep it queued so the next tick resumes from the checkpoint.
      await deps.updateJob(job.id, { status: 'queued', message: `[partial] ${result.message}` });
      return 'queued';
    }
    await deps.updateJob(job.id, {
      status: 'completed',
      progress: 100,
      message: result.message,
      completedAt: result.completedAt,
    });
    return 'completed';
  } catch (err) {
    await deps.updateJob(job.id, {
      status: 'failed',
      progress: 100,
      message: err instanceof Error ? err.message : 'Scheduled sync failed.',
      completedAt: new Date().toISOString(),
    });
    return 'failed';
  }
}

async function runQueuedEnrichment(job: SyncJob, deps: ScheduledDeps): Promise<'completed' | 'failed'> {
  await deps.updateJob(job.id, { status: 'running', progress: 5, message: '[scheduled] Processing enrichment queue...' });
  try {
    const result = await deps.runEnrichment();
    await deps.updateJob(job.id, {
      status: 'completed',
      progress: 100,
      message: result.message,
      completedAt: new Date().toISOString(),
    });
    return 'completed';
  } catch (err) {
    await deps.updateJob(job.id, {
      status: 'failed',
      progress: 100,
      message: err instanceof Error ? err.message : 'Scheduled enrichment failed.',
      completedAt: new Date().toISOString(),
    });
    return 'failed';
  }
}

/** Runs one scheduled slice inside a single subrequest budget scope. */
export async function runScheduledSlice(
  budgetLimit: number,
  deps: ScheduledDeps = defaultDeps
): Promise<ScheduledSliceReport> {
  return runWithSubrequestBudget(async () => {
    await deps.ensureInitialized();
    if (!deps.databaseReady()) {
      return { skipped: 'database_unavailable', sync: 'none', enrichment: 'none' };
    }

    const report: ScheduledSliceReport = { sync: 'none', enrichment: 'none' };
    const queued = await deps.listQueuedSyncJobs(20);

    const syncJob = queued.find((j) => j.type === 'listenbrainz_sync');
    if (syncJob) report.sync = await runQueuedSync(syncJob, deps);

    const enrichJob = queued.find((j) => j.type === 'metadata_enrichment');
    if (enrichJob) {
      report.enrichment = canSpendSubrequests(SUBREQUEST_PER_JOB_RESERVE)
        ? await runQueuedEnrichment(enrichJob, deps)
        : 'skipped_budget';
    }
    return report;
  }, budgetLimit);
}

/** Cron handler: never throws, so a failing slice cannot crash the scheduled invocation. */
export async function handleScheduled(env: { SUBREQUEST_BUDGET?: string }): Promise<void> {
  try {
    const report = await runScheduledSlice(resolveBudgetLimit(env.SUBREQUEST_BUDGET));
    console.log(JSON.stringify({ event: 'scheduled_slice', ...report }));
  } catch (err) {
    console.error(
      JSON.stringify({
        event: 'scheduled_slice_failed',
        error: err instanceof Error ? err.message : String(err),
      })
    );
  }
}
