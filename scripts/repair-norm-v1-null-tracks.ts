/**
 * Targeted, bounded recovery script for legacy `norm-v1` normalized_scrobbles rows
 * whose `track_id` is NULL.
 *
 * - Defaults to read-only dry-run (zero writes, zero locks).
 * - Requires explicit `--apply` to re-normalize matching rows from immutable `raw_scrobbles`
 *   using `NormalizationService.normalizeSingleRawScrobble()` (with advisory locks & conflict
 *   handling from Prioritas 1-2).
 * - Strictly scoped to `normalization_version = 'norm-v1' AND track_id IS NULL`.
 *   Never touches `norm-v2.0`, `legacy-migrated-v1`, or empty-version rows.
 * - Never auto-migrates and never modifies `raw_scrobbles.raw_payload`.
 * - Reports twin skips accurately when `normalizeSingleRawScrobble()` matches an existing twin row.
 *
 * Usage:
 *   npx tsx scripts/repair-norm-v1-null-tracks.ts [--limit=500]           # dry-run preview
 *   npx tsx scripts/repair-norm-v1-null-tracks.ts --apply [--limit=500]   # apply one bounded batch
 */
import { pathToFileURL } from 'node:url';
import { DatabaseConnection } from '../src/server/db/connection.ts';
import {
  CURRENT_NORMALIZATION_VERSION,
  NormalizationService,
} from '../src/server/db/services/normalizationService.ts';
import type { DbQueryResultRow, RawScrobbleRow } from '../src/server/db/types.ts';

export interface RepairNormV1Options {
  apply?: boolean;
  limit?: number;
}

export interface RepairNormV1Report {
  mode: 'dry_run' | 'apply';
  normalizationVersion: string;
  limit: number;
  totalMatching: number;
  selected: number;
  hasRecordingMbid: number;
  missingTrackName: number;
  repaired: number;
  skippedTwin: number;
  failed: number;
  remainingEstimate: number;
  twins: Array<{ rawScrobbleId: string; twinNormalizedId: string }>;
  errors: Array<{ rawScrobbleId: string; reason: string }>;
  samples: Array<{
    normId: string;
    rawScrobbleId: string;
    trackName: string;
    artistName: string;
    listenedAtUtc: string;
    metadataStatus: string;
    hasRecordingMbid: boolean;
  }>;
}

interface CandidateRow extends DbQueryResultRow {
  norm_id: string;
  norm_track_name: string;
  norm_artist_name: string;
  norm_listened_at_utc: string | Date;
  norm_metadata_status: string;
  raw_id: string;
  ingestion_batch_id: string | null;
  source_id: RawScrobbleRow['source_id'];
  source_event_id: string | null;
  payload_hash: string;
  raw_payload: Record<string, unknown>;
  received_at: string;
  listened_at_hint: string | null;
  processing_status: RawScrobbleRow['processing_status'];
  normalization_attempts: number;
  last_normalized_at: string | null;
  last_error: string | null;
}

function extractRecordingMbid(rawPayload: Record<string, unknown> | null | undefined): string | null {
  const trackMeta = rawPayload?.track_metadata as Record<string, unknown> | undefined;
  const mbidMapping = trackMeta?.mbid_mapping as Record<string, unknown> | undefined;
  const additionalInfo = trackMeta?.additional_info as Record<string, unknown> | undefined;
  if (typeof mbidMapping?.recording_mbid === 'string' && mbidMapping.recording_mbid.trim()) {
    return mbidMapping.recording_mbid.trim();
  }
  if (typeof additionalInfo?.recording_mbid === 'string' && additionalInfo.recording_mbid.trim()) {
    return additionalInfo.recording_mbid.trim();
  }
  return null;
}

function hasTrackName(rawPayload: Record<string, unknown> | null | undefined): boolean {
  const trackMeta = rawPayload?.track_metadata as Record<string, unknown> | undefined;
  const candidates = [
    trackMeta?.track_name,
    rawPayload?.track,
    rawPayload?.track_name,
    rawPayload?.trackName,
  ];
  return candidates.some((v) => typeof v === 'string' && v.trim().length > 0);
}

function toRawRow(row: CandidateRow): RawScrobbleRow {
  return {
    id: row.raw_id,
    ingestion_batch_id: row.ingestion_batch_id,
    source_id: row.source_id,
    source_event_id: row.source_event_id,
    payload_hash: row.payload_hash,
    raw_payload: row.raw_payload,
    received_at: row.received_at,
    listened_at_hint: row.listened_at_hint,
    processing_status: row.processing_status,
    normalization_attempts: row.normalization_attempts,
    last_normalized_at: row.last_normalized_at,
    last_error: row.last_error,
  };
}

export async function repairNormV1NullTracks(
  connection: DatabaseConnection,
  options: RepairNormV1Options = {}
): Promise<RepairNormV1Report> {
  const apply = Boolean(options.apply);
  const limit = Math.min(Math.max(Math.floor(options.limit ?? 500), 1), 5000);

  const countRes = await connection.query<{ cnt: string | number }>(
    `SELECT COUNT(*) AS cnt
     FROM normalized_scrobbles n
     WHERE n.normalization_version = 'norm-v1'
       AND n.track_id IS NULL;`
  );
  const totalMatching = Number(countRes.rows[0]?.cnt ?? 0);

  const rowsRes = await connection.query<CandidateRow>(
    `SELECT n.id AS norm_id,
            n.track_name AS norm_track_name,
            n.artist_name AS norm_artist_name,
            n.listened_at_utc AS norm_listened_at_utc,
            n.metadata_status AS norm_metadata_status,
            r.id AS raw_id,
            r.ingestion_batch_id,
            r.source_id,
            r.source_event_id,
            r.payload_hash,
            r.raw_payload,
            r.received_at,
            r.listened_at_hint,
            r.processing_status,
            r.normalization_attempts,
            r.last_normalized_at,
            r.last_error
     FROM normalized_scrobbles n
     INNER JOIN raw_scrobbles r ON r.id = n.raw_scrobble_id
     WHERE n.normalization_version = 'norm-v1'
       AND n.track_id IS NULL
     ORDER BY n.listened_at_utc ASC, n.id ASC
     LIMIT $1;`,
    [limit]
  );

  const rows = rowsRes.rows;
  let hasRecordingMbid = 0;
  let missingTrackName = 0;
  const samples: RepairNormV1Report['samples'] = [];

  for (const row of rows) {
    const recMbid = extractRecordingMbid(row.raw_payload);
    if (recMbid) hasRecordingMbid++;
    if (!hasTrackName(row.raw_payload)) missingTrackName++;
    if (samples.length < 5) {
      samples.push({
        normId: row.norm_id,
        rawScrobbleId: row.raw_id,
        trackName: row.norm_track_name,
        artistName: row.norm_artist_name,
        listenedAtUtc:
          row.norm_listened_at_utc instanceof Date
            ? row.norm_listened_at_utc.toISOString()
            : String(row.norm_listened_at_utc),
        metadataStatus: row.norm_metadata_status,
        hasRecordingMbid: Boolean(recMbid),
      });
    }
  }

  if (!apply) {
    return {
      mode: 'dry_run',
      normalizationVersion: CURRENT_NORMALIZATION_VERSION,
      limit,
      totalMatching,
      selected: rows.length,
      hasRecordingMbid,
      missingTrackName,
      repaired: 0,
      skippedTwin: 0,
      failed: 0,
      remainingEstimate: totalMatching,
      twins: [],
      errors: [],
      samples,
    };
  }

  const normService = new NormalizationService(connection);
  let repaired = 0;
  let skippedTwin = 0;
  let failed = 0;
  const twins: RepairNormV1Report['twins'] = [];
  const errors: RepairNormV1Report['errors'] = [];

  for (const row of rows) {
    const raw = toRawRow(row);
    try {
      const outcome = await connection.withTransaction((tx) =>
        normService.normalizeSingleRawScrobble(tx, raw, {
          normalizationVersion: CURRENT_NORMALIZATION_VERSION,
          useSavepoint: true,
        })
      );
      if (!outcome.ok) {
        failed++;
        errors.push({ rawScrobbleId: raw.id, reason: outcome.error });
        continue;
      }
      if (outcome.normalized.raw_scrobble_id !== raw.id) {
        skippedTwin++;
        twins.push({ rawScrobbleId: raw.id, twinNormalizedId: outcome.normalized.id });
        continue;
      }
      if (!outcome.normalized.track_id) {
        failed++;
        errors.push({
          rawScrobbleId: raw.id,
          reason: 'Re-normalization completed with track_id still NULL.',
        });
        continue;
      }
      repaired++;
    } catch (err) {
      failed++;
      errors.push({
        rawScrobbleId: raw.id,
        reason: err instanceof Error ? err.message : String(err),
      });
    }
  }

  return {
    mode: 'apply',
    normalizationVersion: CURRENT_NORMALIZATION_VERSION,
    limit,
    totalMatching,
    selected: rows.length,
    hasRecordingMbid,
    missingTrackName,
    repaired,
    skippedTwin,
    failed,
    remainingEstimate: Math.max(0, totalMatching - repaired),
    twins: twins.slice(0, 50),
    errors: errors.slice(0, 50),
    samples,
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
  const rawLimit = typeof args.limit === 'string' ? Number(args.limit) : 500;
  const limit = Number.isFinite(rawLimit) ? rawLimit : 500;

  const connection = new DatabaseConnection();
  if (!connection.isConfigured()) {
    console.error(
      '[repair-norm-v1-null-tracks] DATABASE_URL is not configured. Neon PostgreSQL is required.'
    );
    return 1;
  }

  try {
    const ok = await connection.connect();
    if (!ok) {
      console.error('[repair-norm-v1-null-tracks] Failed to connect to Neon PostgreSQL.');
      return 1;
    }
    const report = await repairNormV1NullTracks(connection, { apply, limit });
    console.log(JSON.stringify({ event: 'repair_norm_v1_null_tracks', ...report }, null, 2));
    return report.failed > 0 ? 1 : 0;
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
      '[repair-norm-v1-null-tracks] Fatal error:',
      err instanceof Error ? err.message : err
    );
    exitCode = 1;
  }
  process.exit(exitCode);
}
