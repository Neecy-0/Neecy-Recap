/**
 * Standalone entry point: independent RAW -> NORMALIZED processing worker.
 *
 * - Runs directly against Neon PostgreSQL (DATABASE_URL). No Express server, no auto-migrations.
 * - Uses the shared NormalizationService (atomic per-row FOR UPDATE SKIP LOCKED claim inside
 *   transactions, idempotent normalized_scrobbles upsert, immutable raw_scrobbles archive).
 * - Bounded per invocation (NORMALIZE_BATCH_LIMIT / --limit, default 500, max 5000).
 * - Runs independently of scripts/scrobble-sync.ts (RAW ingestion) and scripts/metadata-enrichment.ts.
 *
 * Usage: npx tsx scripts/normalize-raw.ts [--limit=500] [--reprocess-all]
 *        [--statuses=Unprocessed,Error] [--normalization-version=norm-v2.0]
 */
import type { RawOperationalStatus } from '../src/server/db/types.ts';
import { store } from '../src/server/persistence/store.ts';

const VALID_STATUSES: RawOperationalStatus[] = ['Unprocessed', 'Normalized', 'Error'];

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

function parseStatuses(raw?: string): RawOperationalStatus[] | undefined {
  if (!raw) return undefined;
  const out = raw
    .split(',')
    .map((s) => s.trim())
    .filter((s): s is RawOperationalStatus => VALID_STATUSES.includes(s as RawOperationalStatus));
  return out.length > 0 ? out : undefined;
}

async function main(): Promise<number> {
  const args = parseArgs(process.argv.slice(2));

  await store.ensureInitialized();
  const health = store.getDbHealthStatus();
  if (!health.configured) {
    console.error('[normalize-raw] DATABASE_URL is not configured. Neon PostgreSQL is required.');
    return 1;
  }
  if (!health.connected) {
    console.error(
      `[normalize-raw] Neon PostgreSQL is not ready: ${health.error ?? 'connection/verification failed'}. ` +
        'Schema verification/migrations must be applied manually; this script never auto-migrates.'
    );
    return 1;
  }

  const limit = intArg(args, 'limit', 'NORMALIZE_BATCH_LIMIT', 500, 1, 5000);
  const reprocessAll = boolArg(args, 'reprocess-all', 'NORMALIZE_REPROCESS_ALL');
  const statuses = parseStatuses(stringArg(args, 'statuses') ?? process.env.NORMALIZE_STATUSES);
  const envNormVersion = process.env.NORMALIZATION_VERSION?.trim();
  const normalizationVersion =
    stringArg(args, 'normalization-version') ?? (envNormVersion || undefined);

  const result = await store.reprocessRawScrobblesAsync({
    reprocessAll,
    statuses,
    limit,
    normalizationVersion,
  });

  console.log(
    JSON.stringify(
      {
        event: 'normalize_raw_completed',
        limit,
        reprocessAll,
        statuses: statuses ?? (reprocessAll ? ['ALL'] : ['Unprocessed', 'Error']),
        normalizationVersion: normalizationVersion ?? null,
        processed: result.processed,
        normalized: result.normalized,
        failed: result.failed,
        errorCount: result.errors.length,
        errors: result.errors.slice(0, 20),
      },
      null,
      2
    )
  );
  return 0;
}

let exitCode = 1;
try {
  exitCode = await main();
} catch (err) {
  console.error('[normalize-raw] Fatal error:', err instanceof Error ? err.message : err);
  exitCode = 1;
} finally {
  try {
    await store.close();
  } catch {
    // ignore close errors
  }
}
process.exit(exitCode);
