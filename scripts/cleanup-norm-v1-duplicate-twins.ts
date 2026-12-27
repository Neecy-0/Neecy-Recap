/**
 * Targeted, bounded cleanup script for redundant legacy `norm-v1` normalized_scrobbles
 * rows whose `track_id` is NULL and that have a proven linked twin (`track_id IS NOT NULL`)
 * at the exact same second, track name, and artist name.
 *
 * - Defaults to read-only dry-run (zero writes, zero deletes).
 * - Requires explicit `--apply` to delete matching rows from `normalized_scrobbles` only.
 * - Uses `ListeningRepository.deleteNormalizedScrobblesByIds()` inside a transaction so
 *   `metadata_provenance` keyed to deleted normalized rows is also cleaned up.
 * - NEVER touches `raw_scrobbles` (the immutable raw archive stays intact).
 * - NEVER touches `norm-v2.0`, `legacy-migrated-v1`, empty-version rows, or any
 *   `norm-v1` row that does NOT have a linked `track_id IS NOT NULL` twin.
 *
 * Usage:
 *   npx tsx scripts/cleanup-norm-v1-duplicate-twins.ts [--limit=1000]         # dry-run preview
 *   npx tsx scripts/cleanup-norm-v1-duplicate-twins.ts --apply [--limit=1000] # delete matched twins
 */
import { pathToFileURL } from 'node:url';
import { DatabaseConnection } from '../src/server/db/connection.ts';
import { ListeningRepository } from '../src/server/db/repositories/listeningRepository.ts';
import type { DbQueryResultRow } from '../src/server/db/types.ts';

export interface CleanupNormV1TwinsOptions {
  apply?: boolean;
  limit?: number;
}

export interface CleanupNormV1TwinsReport {
  mode: 'dry_run' | 'apply';
  limit: number;
  totalMatchingTwins: number;
  totalUnlinkedWithoutTwin: number;
  selected: number;
  deleted: number;
  remainingEstimate: number;
  samples: Array<{
    normId: string;
    rawScrobbleId: string;
    trackName: string;
    artistName: string;
    listenedAtUtc: string;
    metadataStatus: string;
  }>;
}

interface TwinCandidateRow extends DbQueryResultRow {
  id: string;
  raw_scrobble_id: string;
  track_name: string;
  artist_name: string;
  listened_at_utc: string | Date;
  metadata_status: string;
}

const MATCHING_TWIN_PREDICATE = `
  n.normalization_version = 'norm-v1'
  AND n.track_id IS NULL
  AND EXISTS (
    SELECT 1
    FROM normalized_scrobbles t
    WHERE t.raw_scrobble_id <> n.raw_scrobble_id
      AND t.listened_at_utc = n.listened_at_utc
      AND LOWER(t.track_name) = LOWER(n.track_name)
      AND LOWER(t.artist_name) = LOWER(n.artist_name)
      AND t.track_id IS NOT NULL
  )
`;

export async function cleanupNormV1DuplicateTwins(
  connection: DatabaseConnection,
  options: CleanupNormV1TwinsOptions = {}
): Promise<CleanupNormV1TwinsReport> {
  const apply = Boolean(options.apply);
  const limit = Math.min(Math.max(Math.floor(options.limit ?? 1000), 1), 5000);
  const listeningRepo = new ListeningRepository();

  const countRes = await connection.query<{
    matching_twins: string | number;
    without_twin: string | number;
  }>(
    `SELECT
       COUNT(*) FILTER (WHERE EXISTS (
         SELECT 1
         FROM normalized_scrobbles t
         WHERE t.raw_scrobble_id <> n.raw_scrobble_id
           AND t.listened_at_utc = n.listened_at_utc
           AND LOWER(t.track_name) = LOWER(n.track_name)
           AND LOWER(t.artist_name) = LOWER(n.artist_name)
           AND t.track_id IS NOT NULL
       )) AS matching_twins,
       COUNT(*) FILTER (WHERE NOT EXISTS (
         SELECT 1
         FROM normalized_scrobbles t
         WHERE t.raw_scrobble_id <> n.raw_scrobble_id
           AND t.listened_at_utc = n.listened_at_utc
           AND LOWER(t.track_name) = LOWER(n.track_name)
           AND LOWER(t.artist_name) = LOWER(n.artist_name)
           AND t.track_id IS NOT NULL
       )) AS without_twin
     FROM normalized_scrobbles n
     WHERE n.normalization_version = 'norm-v1'
       AND n.track_id IS NULL;`
  );
  const totalMatchingTwins = Number(countRes.rows[0]?.matching_twins ?? 0);
  const totalUnlinkedWithoutTwin = Number(countRes.rows[0]?.without_twin ?? 0);

  if (!apply) {
    const previewRes = await connection.query<TwinCandidateRow>(
      `SELECT n.id,
              n.raw_scrobble_id,
              n.track_name,
              n.artist_name,
              n.listened_at_utc,
              n.metadata_status
       FROM normalized_scrobbles n
       WHERE ${MATCHING_TWIN_PREDICATE}
       ORDER BY n.listened_at_utc ASC, n.id ASC
       LIMIT $1;`,
      [limit]
    );
    const rows = previewRes.rows;
    return {
      mode: 'dry_run',
      limit,
      totalMatchingTwins,
      totalUnlinkedWithoutTwin,
      selected: rows.length,
      deleted: 0,
      remainingEstimate: totalMatchingTwins,
      samples: rows.slice(0, 5).map((r) => ({
        normId: r.id,
        rawScrobbleId: r.raw_scrobble_id,
        trackName: r.track_name,
        artistName: r.artist_name,
        listenedAtUtc:
          r.listened_at_utc instanceof Date
            ? r.listened_at_utc.toISOString()
            : String(r.listened_at_utc),
        metadataStatus: r.metadata_status,
      })),
    };
  }

  const outcome = await connection.withTransaction(async (tx) => {
    const targetRes = await tx.query<TwinCandidateRow>(
      `SELECT n.id,
              n.raw_scrobble_id,
              n.track_name,
              n.artist_name,
              n.listened_at_utc,
              n.metadata_status
       FROM normalized_scrobbles n
       WHERE ${MATCHING_TWIN_PREDICATE}
       ORDER BY n.listened_at_utc ASC, n.id ASC
       LIMIT $1
       FOR UPDATE;`,
      [limit]
    );
    const rows = targetRes.rows;
    const ids = rows.map((r) => r.id);
    const deleted = ids.length > 0 ? await listeningRepo.deleteNormalizedScrobblesByIds(tx, ids) : 0;
    return { rows, deleted };
  });

  return {
    mode: 'apply',
    limit,
    totalMatchingTwins,
    totalUnlinkedWithoutTwin,
    selected: outcome.rows.length,
    deleted: outcome.deleted,
    remainingEstimate: Math.max(0, totalMatchingTwins - outcome.deleted),
    samples: outcome.rows.slice(0, 5).map((r) => ({
      normId: r.id,
      rawScrobbleId: r.raw_scrobble_id,
      trackName: r.track_name,
      artistName: r.artist_name,
      listenedAtUtc:
        r.listened_at_utc instanceof Date
          ? r.listened_at_utc.toISOString()
          : String(r.listened_at_utc),
      metadataStatus: r.metadata_status,
    })),
  };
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

async function main(): Promise<number> {
  const args = parseArgs(process.argv.slice(2));
  const apply = args.apply === true || args.apply === 'true';
  const rawLimit = typeof args.limit === 'string' ? Number(args.limit) : 1000;
  const limit = Number.isFinite(rawLimit) ? rawLimit : 1000;

  const connection = new DatabaseConnection();
  if (!connection.isConfigured()) {
    console.error(
      '[cleanup-norm-v1-duplicate-twins] DATABASE_URL is not configured. Neon PostgreSQL is required.'
    );
    return 1;
  }

  try {
    const ok = await connection.connect();
    if (!ok) {
      console.error('[cleanup-norm-v1-duplicate-twins] Failed to connect to Neon PostgreSQL.');
      return 1;
    }
    const report = await cleanupNormV1DuplicateTwins(connection, { apply, limit });
    console.log(JSON.stringify({ event: 'cleanup_norm_v1_duplicate_twins', ...report }, null, 2));
    return 0;
  } finally {
    try {
      await connection.close();
    } catch {
      // ignore close errors
    }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  let exitCode = 1;
  try {
    exitCode = await main();
  } catch (err) {
    console.error(
      '[cleanup-norm-v1-duplicate-twins] Fatal error:',
      err instanceof Error ? err.message : err
    );
    exitCode = 1;
  }
  process.exit(exitCode);
}
