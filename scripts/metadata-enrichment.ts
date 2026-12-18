/**
 * Scheduled entry point: independent metadata enrichment automation.
 *
 * - Runs directly against Neon PostgreSQL (DATABASE_URL). No Express server, no auto-migrations.
 * - Seeds the persistent enrichment_jobs queue from the normalized backlog (idempotent, bounded,
 *   keyset batches, one job per unique entity + relevant provider). Never resets dead-lettered jobs.
 * - Drains a bounded batch of queued jobs using the shared queue worker logic
 *   (FOR UPDATE SKIP LOCKED, lease-expiry recovery, claim-ownership validation, exponential
 *   backoff on transient errors, dead-letter on permanent/exhausted failures).
 * - Dead-lettered jobs are only requeued when explicitly requested (--requeue-dead-letter or
 *   ENRICHMENT_REQUEUE_DEAD_LETTER=true); cron never resets them silently.
 * - Wall-clock watchdog (ENRICHMENT_MAX_RUN_MS, default 20 min). When it fires, the job is recorded as
 *   a completed partial run and the process exits 0. Jobs claimed by this run are not lost: their
 *   leases expire and the next run recovers them through lease-expiry recovery.
 * - Runs in Node, outside any Worker subrequest budget scope (the budget helpers are no-ops here).
 *
 * Usage: npx tsx scripts/metadata-enrichment.ts [--skip-seed] [--requeue-dead-letter]
 *        [--requeue-limit=100] [--max-jobs=25] [--batch-size=5] [--max-duration-ms=120000]
 *        [--lease-seconds=120] [--worker-id=...]
 */
import { appendFileSync } from 'node:fs';
import {
  assessEnrichmentWorkerOutcome,
  type EnrichmentBacklogSeedOptions,
  type EnrichmentWorkerSummary,
} from '../src/server/db/services/index.ts';
import { store } from '../src/server/persistence/store.ts';

function appendStepSummary(markdown: string): void {
  const summaryPath = process.env.GITHUB_STEP_SUMMARY;
  if (!summaryPath) return;
  try {
    appendFileSync(summaryPath, markdown);
  } catch {
    // Best-effort only; never fail the run because the summary could not be written.
  }
}

function parseArgs(argv: string[]): Record<string, string | true> {
  const out: Record<string, string | true> = {};
  for (const arg of argv) {
    if (!arg.startsWith('--')) continue;
    const eq = arg.indexOf('=');
    if (eq === -1) out[arg.slice(2)] = true;
    else out[arg.slice(2, eq)] = arg.slice(eq + 1);
  }
  return out;
}

function stringArg(args: Record<string, string | true>, key: string): string | undefined {
  const v = args[key];
  return typeof v === 'string' && v.trim() !== '' ? v.trim() : undefined;
}

function boolArg(args: Record<string, string | true>, key: string, envName: string): boolean {
  if (args[key] === true || args[key] === 'true' || args[key] === '1') return true;
  const env = process.env[envName]?.trim().toLowerCase();
  return env === 'true' || env === '1' || env === 'yes';
}

function intArg(
  args: Record<string, string | true>,
  key: string,
  envName: string,
  fallback: number,
  min: number,
  max: number
): number {
  const raw = stringArg(args, key) ?? process.env[envName];
  if (raw === undefined || raw.trim() === '') return fallback;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(max, Math.max(min, Math.floor(parsed)));
}

async function main(): Promise<number> {
  const args = parseArgs(process.argv.slice(2));

  await store.ensureInitialized();
  const health = store.getDbHealthStatus();
  if (!health.configured) {
    console.error('[metadata-enrichment] DATABASE_URL is not configured. Neon PostgreSQL is required.');
    return 2;
  }
  if (!health.connected) {
    console.error(
      `[metadata-enrichment] Neon PostgreSQL is not ready: ${health.error ?? 'connection/verification failed'}. ` +
        'Schema verification/migrations must be applied manually; this script never auto-migrates.'
    );
    return 2;
  }

  const skipSeed = boolArg(args, 'skip-seed', 'ENRICHMENT_SKIP_SEED');
  const requeueDeadLetter = boolArg(args, 'requeue-dead-letter', 'ENRICHMENT_REQUEUE_DEAD_LETTER');
  const requeueLimit = intArg(args, 'requeue-limit', 'ENRICHMENT_REQUEUE_LIMIT', 100, 1, 1000);

  const seedOptions: EnrichmentBacklogSeedOptions = {
    batchSize: intArg(args, 'seed-batch-size', 'ENRICHMENT_SEED_BATCH_SIZE', 500, 1, 2000),
    maxBatches: intArg(args, 'seed-max-batches', 'ENRICHMENT_SEED_MAX_BATCHES', 20, 1, 500),
    maxJobs: intArg(args, 'seed-max-jobs', 'ENRICHMENT_SEED_MAX_JOBS', 200, 1, 5000),
  };

  const workerOptions = {
    workerId:
      stringArg(args, 'worker-id') ||
      process.env.ENRICHMENT_WORKER_ID?.trim() ||
      `gh-enrichment-${process.env.GITHUB_RUN_ID ?? Date.now()}`,
    maxJobs: intArg(args, 'max-jobs', 'ENRICHMENT_MAX_JOBS', 25, 1, 500),
    batchSize: intArg(args, 'batch-size', 'ENRICHMENT_BATCH_SIZE', 5, 1, 50),
    maxDurationMs: intArg(args, 'max-duration-ms', 'ENRICHMENT_MAX_DURATION_MS', 120_000, 1_000, 900_000),
    leaseSeconds: intArg(args, 'lease-seconds', 'ENRICHMENT_LEASE_SECONDS', 120, 30, 3600),
  };

  const maxRunMs = intArg(args, 'max-run-ms', 'ENRICHMENT_MAX_RUN_MS', 20 * 60_000, 60_000, 40 * 60_000);

  const job = await store.createJobAsync(
    'metadata_enrichment',
    '[automation] Seeding enrichment backlog and processing queued metadata & artwork jobs...'
  );

  const deadline = setTimeout(() => {
    void stopAtDeadline(job.id, maxRunMs);
  }, maxRunMs);

  try {
    let requeuedIds: string[] = [];
    if (requeueDeadLetter) {
      requeuedIds = await store.requeueDeadLetterEnrichment({ limit: requeueLimit });
      console.log(
        `[metadata-enrichment] Explicit dead-letter requeue: ${requeuedIds.length} job(s) moved back to 'queued'.`
      );
    }

    const cycle = await store.runEnrichmentCycle({
      skipSeed,
      seed: seedOptions,
      worker: {
        ...workerOptions,
        onProgress: async (summary: EnrichmentWorkerSummary) => {
          const applied = summary.completed + summary.unavailable;
          console.log(
            `[metadata-enrichment] claimed=${summary.claimed} available=${summary.completed} unavailable=${summary.unavailable} retried=${summary.retried} deadLettered=${summary.deadLettered} lostClaims=${summary.lostClaims} skipped=${summary.skipped} stateUpdateErrors=${summary.stateUpdateErrors}`
          );
          const errors = summary.deadLettered + summary.lostClaims + summary.stateUpdateErrors;
          await store.updateJobAsync(job.id, {
            progress: Math.min(95, summary.claimed * 3),
            processedCount: summary.claimed,
            insertedCount: applied,
            errorCount: errors,
            message: `Processing enrichment queue (${summary.claimed} claimed, ${applied} applied, ${summary.deadLettered} dead-lettered)...`,
          });
        },
      },
    });

    if (!cycle) {
      throw new Error('Persistent enrichment queue is unavailable.');
    }

    const { seed, worker } = cycle;
    const applied = worker.completed + worker.unavailable;
    const outcome = assessEnrichmentWorkerOutcome(worker);
    const errorCount = worker.deadLettered + worker.lostClaims + worker.stateUpdateErrors;
    const seedNote = seed
      ? ` Backlog scan seeded ${seed.jobsEnqueued} job(s) across ${seed.batchesScanned} batch(es) (${seed.stoppedReason}).`
      : '';

    await store.updateJobAsync(job.id, {
      status: 'completed',
      progress: 100,
      processedCount: worker.claimed,
      insertedCount: applied,
      errorCount,
      message:
        `Enrichment run finished: ${worker.completed} available, ${worker.unavailable} unavailable, ` +
        `${worker.retried} retried, ${worker.deadLettered} dead-lettered, ${worker.lostClaims} lost claims, ` +
        `${worker.skipped} skipped, ${worker.stateUpdateErrors} state update errors ` +
        `(${worker.durationMs}ms, stopped: ${worker.stoppedReason}).${seedNote}`,
      completedAt: new Date().toISOString(),
    });

    console.log(
      JSON.stringify(
        {
          event: 'metadata_enrichment_completed',
          jobId: job.id,
          requeuedDeadLetterIds: requeuedIds,
          exitCode: outcome.exitCode,
          operationalFailures: outcome.operationalFailures,
          seed,
          worker,
          options: { skipSeed, requeueDeadLetter, requeueLimit, ...seedOptions, ...workerOptions },
        },
        null,
        2
      )
    );

    appendStepSummary(
      [
        '## Metadata enrichment run',
        '',
        '| Metric | Value |',
        '| --- | --- |',
        `| Exit code | ${outcome.exitCode} |`,
        `| Claimed | ${worker.claimed} |`,
        `| Succeeded (Available) | ${worker.completed} |`,
        `| Unavailable | ${worker.unavailable} |`,
        `| Retried | ${worker.retried} |`,
        `| Dead-lettered | ${worker.deadLettered} |`,
        `| Lost claims | ${worker.lostClaims} |`,
        `| Skipped/deferred | ${worker.skipped} |`,
        `| State update errors | ${worker.stateUpdateErrors} |`,
        `| Duration (ms) | ${worker.durationMs} |`,
        `| Stopped reason | ${worker.stoppedReason} |`,
        outcome.operationalFailures.length > 0
          ? `\n**Operational failures:** ${outcome.operationalFailures.join(', ')}\n`
          : '',
      ].join('\n')
    );

    if (outcome.exitCode !== 0) {
      console.error(
        `[metadata-enrichment] Job-level operational failures detected: ${outcome.operationalFailures.join(', ')}`
      );
    }
    return outcome.exitCode;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    try {
      await store.updateJobAsync(job.id, {
        status: 'failed',
        progress: 100,
        errorCount: 1,
        message,
        completedAt: new Date().toISOString(),
      });
    } catch {
      // ignore bookkeeping failures while reporting the fatal error
    }
    console.error(
      JSON.stringify({ event: 'metadata_enrichment_failed', jobId: job.id, exitCode: 2, error: message }, null, 2)
    );
    return 2;
  } finally {
    clearTimeout(deadline);
  }
}

/** Records a partial run and exits. Called by the watchdog; unclaimed and expired-lease jobs stay queued. */
async function stopAtDeadline(jobId: string, maxRunMs: number): Promise<never> {
  console.warn(`[metadata-enrichment] Deadline ${maxRunMs} ms reached; stopping this run.`);
  try {
    await store.updateJobAsync(jobId, {
      status: 'completed',
      progress: 100,
      message: `[partial] Stopped at the ${maxRunMs} ms deadline. Remaining jobs stay queued; leases of claimed jobs expire and are recovered by the next run.`,
      completedAt: new Date().toISOString(),
    });
  } catch {
    // Best-effort bookkeeping; the exit below must still happen.
  }
  try {
    await store.close();
  } catch {
    // ignore close errors
  }
  process.exit(0);
}

let exitCode = 2;
try {
  exitCode = await main();
} catch (err) {
  console.error('[metadata-enrichment] Fatal error:', err instanceof Error ? err.message : err);
  exitCode = 2;
} finally {
  try {
    await store.close();
  } catch {
    // ignore close errors
  }
}
process.exit(exitCode);
