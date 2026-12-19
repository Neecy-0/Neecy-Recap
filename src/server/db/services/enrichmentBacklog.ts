import type { DatabaseConnection } from '../connection.ts';
import { MusicEntityRepository } from '../repositories/musicEntityRepository.ts';
import { SyncRepository } from '../repositories/syncRepository.ts';
import type { DbQueryResultRow, EnrichmentJobRow } from '../types.ts';

const EMPTY_UUID = '00000000-0000-0000-0000-000000000000';

export const ENRICHMENT_BACKLOG_PROVIDERS = {
  track: ['listenbrainz', 'musicbrainz'],
  album: ['musicbrainz', 'theaudiodb'],
  artist: ['theaudiodb'],
} as const;

export interface EnrichmentBacklogCandidateRow extends DbQueryResultRow {
  id: string;
  artist_id: string | null;
  album_id: string | null;
  track_id: string | null;
  metadata_status: string;
  release_year: number | null;
  main_genre_name: string | null;
  area_name: string | null;
  cover_art_url: string | null;
}

export interface EnrichmentBacklogConfig {
  batchSize: number;
  maxBatches: number;
  maxJobs: number;
}

export interface EnrichmentBacklogSeedOptions {
  batchSize?: number;
  maxBatches?: number;
  maxJobs?: number;
}

export interface EnrichmentBacklogSeedSummary {
  batchesScanned: number;
  scrobblesScanned: number;
  uniqueTrackEntities: number;
  uniqueAlbumEntities: number;
  uniqueArtistEntities: number;
  jobsEnqueued: number;
  entitiesSkippedExistingJob: number;
  enqueuedByProvider: Record<string, number>;
  stoppedReason: 'exhausted' | 'max_batches' | 'max_jobs';
  durationMs: number;
}

function clampInt(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.min(max, Math.max(min, Math.floor(value)));
}

function readIntEnv(
  env: NodeJS.ProcessEnv,
  name: string,
  fallback: number,
  min: number,
  max: number
): number {
  const raw = env[name];
  if (raw === undefined || raw.trim() === '') return fallback;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed)) return fallback;
  return clampInt(parsed, min, max);
}

export function resolveEnrichmentBacklogConfig(
  env: NodeJS.ProcessEnv = process.env
): EnrichmentBacklogConfig {
  return {
    batchSize: readIntEnv(env, 'ENRICHMENT_SEED_BATCH_SIZE', 500, 1, 2000),
    maxBatches: readIntEnv(env, 'ENRICHMENT_SEED_MAX_BATCHES', 20, 1, 500),
    maxJobs: readIntEnv(env, 'ENRICHMENT_SEED_MAX_JOBS', 200, 1, 5000),
  };
}

/**
 * Keyset-paginated scan over normalized_scrobbles that only returns rows where at least one
 * referenced entity still needs a provider job and has NO existing job row for the relevant
 * providers. Because covered rows drop out of this query, repeated cron runs advance through
 * the backlog without any cursor state and without being tied to lastSyncAt.
 */
const BACKLOG_CANDIDATE_SQL = `
  SELECT n.id,
         n.artist_id,
         n.album_id,
         n.track_id,
         n.metadata_status,
         n.release_year,
         n.main_genre_name,
         n.area_name,
         n.cover_art_url
  FROM normalized_scrobbles n
  LEFT JOIN artists a ON a.id = n.artist_id
  WHERE n.id > $1::uuid
    AND (
      (
        n.track_id IS NOT NULL
        AND (
          n.metadata_status = 'Pending'
          OR n.release_year IS NULL
          OR n.main_genre_name IS NULL
          OR n.area_name IS NULL
        )
        AND NOT EXISTS (
          SELECT 1 FROM enrichment_jobs j
          WHERE j.entity_type = 'track'
            AND j.entity_id = n.track_id
            AND j.target_provider IN ('listenbrainz', 'musicbrainz')
        )
      )
      OR (
        n.album_id IS NOT NULL
        AND n.cover_art_url IS NULL
        AND NOT EXISTS (
          SELECT 1 FROM enrichment_jobs j
          WHERE j.entity_type = 'album'
            AND j.entity_id = n.album_id
            AND j.target_provider IN ('musicbrainz', 'theaudiodb')
        )
      )
      OR (
        n.artist_id IS NOT NULL
        AND a.image_url IS NULL
        AND a.image_wide_url IS NULL
        AND NOT EXISTS (
          SELECT 1 FROM enrichment_jobs j
          WHERE j.entity_type = 'artist'
            AND j.entity_id = n.artist_id
            AND j.target_provider = 'theaudiodb'
        )
      )
    )
  ORDER BY n.id ASC
  LIMIT $2;
`;

interface ExistingJobRef extends DbQueryResultRow {
  entity_type: string;
  entity_id: string;
  target_provider: string;
  status: string;
}

/**
 * Idempotent, bounded backlog seeding into the persistent enrichment_jobs queue.
 *
 * - Scans normalized_scrobbles in bounded keyset batches (never loads the whole table).
 * - Creates at most ONE job per unique entity + relevant provider (never one per scrobble row).
 * - Existing jobs (queued/claimed/failed/completed/dead_letter) are never duplicated or reset;
 *   dead-lettered jobs require the explicit requeue path.
 * - Only relevant providers are enqueued:
 *     track with recording MBID -> listenbrainz (bulk metadata)
 *     track without recording MBID -> musicbrainz (name-based fallback)
 *     album with release MBID -> musicbrainz (Cover Art Archive)
 *     album without release MBID -> theaudiodb (artist+album search)
 *     artist -> theaudiodb (artist artwork)
 */
export async function seedEnrichmentBacklog(
  connection: DatabaseConnection,
  options: EnrichmentBacklogSeedOptions = {}
): Promise<EnrichmentBacklogSeedSummary> {
  const cfg = resolveEnrichmentBacklogConfig();
  const batchSize = clampInt(options.batchSize ?? cfg.batchSize, 1, 2000);
  const maxBatches = clampInt(options.maxBatches ?? cfg.maxBatches, 1, 500);
  const maxJobs = clampInt(options.maxJobs ?? cfg.maxJobs, 1, 5000);

  const syncRepo = new SyncRepository();
  const entityRepo = new MusicEntityRepository();
  const startedAt = Date.now();

  const summary: EnrichmentBacklogSeedSummary = {
    batchesScanned: 0,
    scrobblesScanned: 0,
    uniqueTrackEntities: 0,
    uniqueAlbumEntities: 0,
    uniqueArtistEntities: 0,
    jobsEnqueued: 0,
    entitiesSkippedExistingJob: 0,
    enqueuedByProvider: {},
    stoppedReason: 'exhausted',
    durationMs: 0,
  };

  const seenTracks = new Set<string>();
  const seenAlbums = new Set<string>();
  const seenArtists = new Set<string>();
  let cursor = EMPTY_UUID;
  let stop: EnrichmentBacklogSeedSummary['stoppedReason'] | null = null;

  const enqueueOnce = async (
    entityType: EnrichmentJobRow['entity_type'],
    entityId: string,
    targetProvider: string,
    payload: Record<string, unknown>
  ): Promise<void> => {
    await syncRepo.enqueueEnrichmentJob(connection, {
      entityType,
      entityId,
      targetProvider,
      priority: 100,
      payload: { origin: 'backlog', ...payload },
    });
    summary.jobsEnqueued++;
    summary.enqueuedByProvider[targetProvider] = (summary.enqueuedByProvider[targetProvider] ?? 0) + 1;
  };

  while (stop === null && summary.batchesScanned < maxBatches) {
    const res = await connection.query<EnrichmentBacklogCandidateRow>(BACKLOG_CANDIDATE_SQL, [
      cursor,
      batchSize,
    ]);
    const rows = res.rows;
    if (rows.length === 0) {
      stop = 'exhausted';
      break;
    }
    summary.batchesScanned++;
    summary.scrobblesScanned += rows.length;
    cursor = rows[rows.length - 1].id;

    const trackIds = new Set<string>();
    const albumIds = new Set<string>();
    const artistIds = new Set<string>();
    const rowsByTrack = new Map<string, EnrichmentBacklogCandidateRow[]>();
    const rowsByAlbum = new Map<string, EnrichmentBacklogCandidateRow[]>();
    const rowsByArtist = new Map<string, EnrichmentBacklogCandidateRow[]>();

    for (const row of rows) {
      if (row.track_id) {
        trackIds.add(row.track_id);
        const list = rowsByTrack.get(row.track_id) ?? [];
        list.push(row);
        rowsByTrack.set(row.track_id, list);
      }
      if (row.album_id && row.cover_art_url === null) {
        albumIds.add(row.album_id);
        const list = rowsByAlbum.get(row.album_id) ?? [];
        list.push(row);
        rowsByAlbum.set(row.album_id, list);
      }
      if (row.artist_id) {
        artistIds.add(row.artist_id);
        const list = rowsByArtist.get(row.artist_id) ?? [];
        list.push(row);
        rowsByArtist.set(row.artist_id, list);
      }
    }

    const allEntityIds = Array.from(new Set([...trackIds, ...albumIds, ...artistIds]));
    if (allEntityIds.length === 0) continue;

    const artistIdArray = Array.from(artistIds);
    const [externalRes, jobsRes, artistRows] = await Promise.all([
      connection.query<{ entity_type: string; entity_uuid: string; external_id: string }>(
        `SELECT entity_type, entity_uuid, external_id
         FROM external_entity_ids
         WHERE provider = 'musicbrainz' AND entity_uuid = ANY($1::uuid[]);`,
        [allEntityIds]
      ),
      connection.query<ExistingJobRef>(
        `SELECT entity_type, entity_id, target_provider, status
         FROM enrichment_jobs
         WHERE entity_id = ANY($1::uuid[]);`,
        [allEntityIds]
      ),
      artistIdArray.length > 0
        ? entityRepo.listArtistsByIds(connection, artistIdArray)
        : Promise.resolve([]),
    ]);

    const externalByEntity = new Map<string, string>();
    for (const ext of externalRes.rows) {
      externalByEntity.set(`${ext.entity_type}:${ext.entity_uuid}`, ext.external_id);
    }

    const existingJobKeys = new Set<string>();
    for (const j of jobsRes.rows) {
      existingJobKeys.add(`${j.entity_type}:${j.entity_id}:${j.target_provider}`);
    }

    const hasExistingJob = (entityType: string, entityId: string, providers: readonly string[]) =>
      providers.some((provider) => existingJobKeys.has(`${entityType}:${entityId}:${provider}`));

    // Artwork availability (not image_checked_at) decides whether an artist still needs art:
    // an artist whose artwork is missing stays eligible even if a previous check stamped
    // image_checked_at. Duplicate work is prevented by the existing-job check below.
    const artistById = new Map<string, (typeof artistRows)[number]>();
    for (const artist of artistRows) {
      artistById.set(artist.id, artist);
    }
    const artistArtUnknown = new Map<string, boolean>();
    for (const id of artistIdArray) {
      const artist = artistById.get(id);
      artistArtUnknown.set(id, !artist || (!artist.image_url && !artist.image_wide_url));
    }

    // ---- Tracks: one job per unique track entity ----
    for (const [trackId, trackRows] of rowsByTrack) {
      if (seenTracks.has(trackId)) continue;
      seenTracks.add(trackId);
      const needsMetadata = trackRows.some(
        (r) =>
          r.metadata_status === 'Pending' ||
          r.release_year === null ||
          r.main_genre_name === null ||
          r.area_name === null
      );
      if (!needsMetadata) continue;
      if (hasExistingJob('track', trackId, ENRICHMENT_BACKLOG_PROVIDERS.track)) {
        summary.entitiesSkippedExistingJob++;
        continue;
      }
      if (summary.jobsEnqueued >= maxJobs) {
        stop = 'max_jobs';
        break;
      }
      const recordingMbid =
        externalByEntity.get(`recording:${trackId}`) ?? externalByEntity.get(`track:${trackId}`) ?? null;
      summary.uniqueTrackEntities++;
      if (recordingMbid) {
        await enqueueOnce('track', trackId, 'listenbrainz', { recordingMbid });
      } else {
        await enqueueOnce('track', trackId, 'musicbrainz', {});
      }
    }
    if (stop !== null) break;

    // ---- Albums: one job per unique album entity needing cover art ----
    for (const [albumId] of rowsByAlbum) {
      if (seenAlbums.has(albumId)) continue;
      seenAlbums.add(albumId);
      if (hasExistingJob('album', albumId, ENRICHMENT_BACKLOG_PROVIDERS.album)) {
        summary.entitiesSkippedExistingJob++;
        continue;
      }
      if (summary.jobsEnqueued >= maxJobs) {
        stop = 'max_jobs';
        break;
      }
      const releaseMbid =
        externalByEntity.get(`release:${albumId}`) ?? externalByEntity.get(`album:${albumId}`) ?? null;
      summary.uniqueAlbumEntities++;
      if (releaseMbid) {
        await enqueueOnce('album', albumId, 'musicbrainz', { releaseMbid });
      } else {
        await enqueueOnce('album', albumId, 'theaudiodb', {});
      }
    }
    if (stop !== null) break;

    // ---- Artists: one TheAudioDB artwork job per unique artist ----
    for (const [artistId] of rowsByArtist) {
      if (seenArtists.has(artistId)) continue;
      seenArtists.add(artistId);
      if (artistArtUnknown.get(artistId) === false) continue;
      if (hasExistingJob('artist', artistId, ENRICHMENT_BACKLOG_PROVIDERS.artist)) {
        summary.entitiesSkippedExistingJob++;
        continue;
      }
      if (summary.jobsEnqueued >= maxJobs) {
        stop = 'max_jobs';
        break;
      }
      summary.uniqueArtistEntities++;
      await enqueueOnce('artist', artistId, 'theaudiodb', {});
    }

    if (stop === null && summary.batchesScanned >= maxBatches) {
      stop = 'max_batches';
    }
  }

  summary.stoppedReason = stop ?? 'exhausted';
  summary.durationMs = Math.max(0, Date.now() - startedAt);
  return summary;
}
