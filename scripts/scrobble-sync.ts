/**
 * Scheduled entry point: ListenBrainz scrobble sync (fetch -> Raw -> Normalize -> checkpoint).
 *
 * - Runs directly against Neon PostgreSQL (DATABASE_URL). No Express server, no auto-migrations.
 * - Does NOT perform metadata enrichment; that runs independently in scripts/metadata-enrichment.ts.
 * - Bounded per invocation (SYNC_MAX_PAGES / SYNC_MODE) so a cron tick cannot run unbounded.
 *
 * Usage: npx tsx scripts/scrobble-sync.ts [--username=NAME] [--mode=smart|older_batch|full_history|new_only]
 *                                          [--page-size=200] [--max-pages=3]
 */
import type { ListenBrainzSyncMode } from '../src/shared/types.ts';
import { runScrobbleSync, type ScrobbleSyncProgress } from '../src/server/domain/scrobbleSyncService.ts';
import { store } from '../src/server/persistence/store.ts';

const VALID_MODES: ListenBrainzSyncMode[] = ['smart', 'older_batch', 'full_history', 'new_only'];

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
    console.error('[scrobble-sync] DATABASE_URL is not configured. Neon PostgreSQL is required.');
    return 1;
  }
  if (!health.connected) {
    console.error(
      `[scrobble-sync] Neon PostgreSQL is not ready: ${health.error ?? 'connection/verification failed'}. ` +
        'Schema verification/migrations must be applied manually; this script never auto-migrates.'
    );
    return 1;
  }

  const username =
    stringArg(args, 'username') ||
    process.env.LISTENBRAINZ_USERNAME?.trim() ||
    process.env.LISTENBRAINZ_USER?.trim() ||
    store.getSettings().listenbrainzUsername?.trim() ||
    '';
  if (!username) {
    console.error(
      '[scrobble-sync] ListenBrainz username is required (LISTENBRAINZ_USERNAME, LISTENBRAINZ_USER or app_preferences settings).'
    );
    return 1;
  }

  const rawMode = (stringArg(args, 'mode') ?? process.env.SYNC_MODE ?? 'smart') as ListenBrainzSyncMode;
  const mode: ListenBrainzSyncMode = VALID_MODES.includes(rawMode) ? rawMode : 'smart';
  const pageSize = intArg(args, 'page-size', 'SYNC_PAGE_SIZE', 200, 50, 500);
  const defaultMaxPages = mode === 'full_history' ? 40 : mode === 'older_batch' ? 5 : mode === 'new_only' ? 1 : 3;
  const maxPages = intArg(args, 'max-pages', 'SYNC_MAX_PAGES', defaultMaxPages, 1, 50);
  const maxForwardPages = intArg(args, 'max-forward-pages', 'SYNC_MAX_FORWARD_PAGES', 10, 1, 50);

  const job = await store.createJobAsync(
    'listenbrainz_sync',
    `[automation] Starting ${mode.replace('_', ' ')} sync for ${username}...`
  );

  let latest: ScrobbleSyncProgress | null = null;
  try {
    const result = await runScrobbleSync(store, {
      username,
      mode,
      pageSize,
      maxPages,
      maxForwardPages,
      jobId: job.id,
      onPage: async (progress) => {
        latest = progress;
        console.log(
          `[scrobble-sync] ${progress.phase} page ${progress.page}: processed=${progress.processed} inserted=${progress.inserted} duplicates=${progress.duplicates} errors=${progress.errors}`
        );
      },
    });

    await store.updateJobAsync(job.id, {
      status: 'completed',
      progress: 100,
      processedCount: result.totalProcessed,
      insertedCount: result.totalInserted,
      duplicateCount: result.totalDuplicates,
      errorCount: result.totalErrors,
      message: result.message,
      completedAt: result.completedAt,
    });

    console.log(
      JSON.stringify(
        {
          event: 'scrobble_sync_completed',
          jobId: job.id,
          ...result,
          maxPages,
          pageSize,
        },
        null,
        2
      )
    );
    return 0;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const last = latest as ScrobbleSyncProgress | null;
    await store.updateJobAsync(job.id, {
      status: 'failed',
      progress: 100,
      processedCount: last?.processed ?? 0,
      insertedCount: last?.inserted ?? 0,
      duplicateCount: last?.duplicates ?? 0,
      errorCount: (last?.errors ?? 0) + 1,
      message,
      completedAt: new Date().toISOString(),
    });
    console.error(
      JSON.stringify({ event: 'scrobble_sync_failed', jobId: job.id, username, error: message }, null, 2)
    );
    return 1;
  }
}

let exitCode = 1;
try {
  exitCode = await main();
} catch (err) {
  console.error('[scrobble-sync] Fatal error:', err instanceof Error ? err.message : err);
  exitCode = 1;
} finally {
  try {
    await store.close();
  } catch {
    // ignore close errors
  }
}
process.exit(exitCode);
