import crypto from 'node:crypto';
import { v4 as uuidv4 } from 'uuid';
import type {
  MetadataStatus,
  ProcessingStatus,
  ScrobbleMetadataPatch,
  SourceType,
} from '../../../shared/types.ts';
import { assertRawArchiveUpdateAllowed } from '../rawArchivePolicy.ts';
import type {
  DbQueryable,
  IngestionBatchRow,
  NormalizedScrobbleRow,
  RawOperationalStatus,
  RawScrobbleRow,
} from '../types.ts';
import { MetadataRepository } from './metadataRepository.ts';
import { MusicEntityRepository } from './musicEntityRepository.ts';

function canonicalizeJson(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalizeJson);
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value as Record<string, unknown>).sort()) {
      out[key] = canonicalizeJson((value as Record<string, unknown>)[key]);
    }
    return out;
  }
  return value;
}

export function computePayloadSha256(payload: unknown): string {
  const canonical = JSON.stringify(canonicalizeJson(payload));
  return crypto.createHash('sha256').update(canonical, 'utf-8').digest('hex');
}

export interface InsertRawScrobbleInput {
  id?: string;
  ingestionBatchId?: string | null;
  sourceId: SourceType;
  sourceEventId: string | null;
  payloadHash?: string | null;
  rawPayload: Record<string, unknown>;
  receivedAt?: string;
  listenedAtHint?: string | null;
}

export interface UpsertNormalizedScrobbleInput {
  id?: string;
  rawScrobbleId: string;
  sourceId: SourceType;
  artistId: string | null;
  albumId: string | null;
  trackId: string | null;
  artistName: string;
  albumName: string | null;
  trackName: string;
  listenedAtUtc: string;
  originalTimestamp: string;
  normalizedAt?: string;
  normalizationVersion?: string;
  processingStatus: ProcessingStatus;
  metadataStatus: MetadataStatus;
  releaseYear?: number | null;
  mainGenreId?: string | null;
  subGenreId?: string | null;
  areaId?: string | null;
  mainGenreName?: string | null;
  subGenreName?: string | null;
  areaName?: string | null;
  tags?: string[];
  coverArtUrl?: string | null;
  errorMessage?: string | null;
}

export class ListeningRepository {
  public async createIngestionBatch(
    db: DbQueryable,
    input: {
      id?: string;
      sourceId: SourceType;
      batchType: string;
      sourceLabel?: string | null;
      submittedCount: number;
      metadata?: Record<string, unknown>;
    }
  ): Promise<IngestionBatchRow> {
    const id = input.id || uuidv4();
    const res = await db.query<IngestionBatchRow>(
      `INSERT INTO ingestion_batches (
         id, source_id, batch_type, source_label, status, submitted_count,
         inserted_count, duplicate_count, error_count, started_at, metadata
       ) VALUES ($1, $2, $3, $4, 'running', $5, 0, 0, 0, NOW(), $6::jsonb)
       RETURNING *;`,
      [
        id,
        input.sourceId,
        input.batchType,
        input.sourceLabel ?? null,
        input.submittedCount,
        JSON.stringify(input.metadata ?? {}),
      ]
    );
    return res.rows[0];
  }

  public async completeIngestionBatch(
    db: DbQueryable,
    batchId: string,
    stats: {
      status: 'completed' | 'partial' | 'failed';
      insertedCount: number;
      duplicateCount: number;
      errorCount: number;
    }
  ): Promise<void> {
    await db.query(
      `UPDATE ingestion_batches
       SET status = $2,
           inserted_count = $3,
           duplicate_count = $4,
           error_count = $5,
           completed_at = NOW()
       WHERE id = $1;`,
      [batchId, stats.status, stats.insertedCount, stats.duplicateCount, stats.errorCount]
    );
  }

  /**
   * Inserts a permanent immutable Raw scrobble.
   * Uses source_event_id for idempotency when present, otherwise payload_hash.
   * Never rejects or removes records because of normalization shortfalls.
   */
  public async insertRawScrobble(
    db: DbQueryable,
    input: InsertRawScrobbleInput
  ): Promise<{ inserted: boolean; row: RawScrobbleRow | null }> {
    const id = input.id || uuidv4();
    const payloadHash = input.payloadHash?.trim() || computePayloadSha256(input.rawPayload);
    const receivedAt = input.receivedAt || new Date().toISOString();
    const sourceEventId = input.sourceEventId?.trim() ? input.sourceEventId.trim() : null;

    const sql = sourceEventId
      ? `INSERT INTO raw_scrobbles (
           id, ingestion_batch_id, source_id, source_event_id, payload_hash,
           raw_payload, received_at, listened_at_hint, processing_status
         ) VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7::timestamptz, $8::timestamptz, 'Unprocessed')
         ON CONFLICT (source_id, source_event_id) WHERE source_event_id IS NOT NULL
         DO NOTHING
         RETURNING *;`
      : `INSERT INTO raw_scrobbles (
           id, ingestion_batch_id, source_id, source_event_id, payload_hash,
           raw_payload, received_at, listened_at_hint, processing_status
         ) VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7::timestamptz, $8::timestamptz, 'Unprocessed')
         ON CONFLICT (source_id, payload_hash) WHERE source_event_id IS NULL
         DO NOTHING
         RETURNING *;`;

    const res = await db.query<RawScrobbleRow>(sql, [
      id,
      input.ingestionBatchId ?? null,
      input.sourceId,
      sourceEventId,
      payloadHash,
      JSON.stringify(input.rawPayload),
      receivedAt,
      input.listenedAtHint ?? null,
    ]);

    if (res.rows.length > 0) {
      return { inserted: true, row: res.rows[0] };
    }

    const existing = sourceEventId
      ? await db.query<RawScrobbleRow>(
          `SELECT * FROM raw_scrobbles WHERE source_id = $1 AND source_event_id = $2 LIMIT 1;`,
          [input.sourceId, sourceEventId]
        )
      : await db.query<RawScrobbleRow>(
          `SELECT * FROM raw_scrobbles WHERE source_id = $1 AND source_event_id IS NULL AND payload_hash = $2 LIMIT 1;`,
          [input.sourceId, payloadHash]
        );

    return { inserted: false, row: existing.rows[0] ?? null };
  }

  public async getRawScrobbleById(db: DbQueryable, id: string): Promise<RawScrobbleRow | null> {
    const res = await db.query<RawScrobbleRow>(`SELECT * FROM raw_scrobbles WHERE id = $1 LIMIT 1;`, [
      id,
    ]);
    return res.rows[0] ?? null;
  }

  public async listRawForNormalization(
    db: DbQueryable,
    options: { statuses?: RawOperationalStatus[]; limit?: number; includeAllForReprocess?: boolean } = {}
  ): Promise<RawScrobbleRow[]> {
    const limit = Math.min(Math.max(options.limit ?? 500, 1), 5000);
    if (options.includeAllForReprocess) {
      const res = await db.query<RawScrobbleRow>(
        `SELECT * FROM raw_scrobbles ORDER BY received_at ASC LIMIT $1;`,
        [limit]
      );
      return res.rows;
    }

    const statuses = options.statuses?.length ? options.statuses : ['Unprocessed', 'Error'];
    const res = await db.query<RawScrobbleRow>(
      `SELECT * FROM raw_scrobbles
       WHERE processing_status = ANY($1::text[])
       ORDER BY normalization_attempts ASC, received_at ASC
       LIMIT $2;`,
      [statuses, limit]
    );
    return res.rows;
  }

  /**
   * Atomically selects and row-locks the next eligible Raw scrobble for normalization
   * inside the caller's transaction using FOR UPDATE SKIP LOCKED.
   *
   * Two concurrent normalizer invocations therefore never process the same row at the same time.
   * If a worker fails/crashes before COMMIT, PostgreSQL releases the lock and leaves the row in
   * its prior status ('Unprocessed' or 'Error') — no schema migration or 'Processing' status needed.
   */
  public async claimNextRawForNormalization(
    db: DbQueryable,
    options: {
      statuses?: RawOperationalStatus[];
      includeAllForReprocess?: boolean;
      excludeIds?: string[];
    } = {}
  ): Promise<RawScrobbleRow | null> {
    const excludeIds = options.excludeIds ?? [];
    if (options.includeAllForReprocess) {
      if (excludeIds.length > 0) {
        const res = await db.query<RawScrobbleRow>(
          `SELECT * FROM raw_scrobbles
           WHERE NOT (id = ANY($1::uuid[]))
           ORDER BY received_at ASC
           LIMIT 1
           FOR UPDATE SKIP LOCKED;`,
          [excludeIds]
        );
        return res.rows[0] ?? null;
      }
      const res = await db.query<RawScrobbleRow>(
        `SELECT * FROM raw_scrobbles
         ORDER BY received_at ASC
         LIMIT 1
         FOR UPDATE SKIP LOCKED;`
      );
      return res.rows[0] ?? null;
    }

    const statuses = options.statuses?.length ? options.statuses : ['Unprocessed', 'Error'];
    if (excludeIds.length > 0) {
      const res = await db.query<RawScrobbleRow>(
        `SELECT * FROM raw_scrobbles
         WHERE processing_status = ANY($1::text[])
           AND NOT (id = ANY($2::uuid[]))
         ORDER BY normalization_attempts ASC, received_at ASC
         LIMIT 1
         FOR UPDATE SKIP LOCKED;`,
        [statuses, excludeIds]
      );
      return res.rows[0] ?? null;
    }
    const res = await db.query<RawScrobbleRow>(
      `SELECT * FROM raw_scrobbles
       WHERE processing_status = ANY($1::text[])
       ORDER BY normalization_attempts ASC, received_at ASC
       LIMIT 1
       FOR UPDATE SKIP LOCKED;`,
      [statuses]
    );
    return res.rows[0] ?? null;
  }

  /**
   * Updates ONLY operational processing metadata on raw_scrobbles.
   * Immutable id, raw_payload, source_id, source_event_id, payload_hash, and received_at are untouched.
   * There is intentionally no delete method: Raw is a permanent archive and deduplication never removes it.
   */
  public async updateRawOperationalStatus(
    db: DbQueryable,
    rawId: string,
    status: RawOperationalStatus,
    errorMessage?: string | null
  ): Promise<void> {
    assertRawArchiveUpdateAllowed([
      'processing_status',
      'normalization_attempts',
      'last_error',
      'last_normalized_at',
    ]);
    await db.query(
      `UPDATE raw_scrobbles
       SET processing_status = $2,
           normalization_attempts = normalization_attempts + 1,
           last_error = $3,
           last_normalized_at = CASE WHEN $2 = 'Normalized' THEN NOW() ELSE last_normalized_at END
       WHERE id = $1;`,
      [rawId, status, errorMessage ?? null]
    );
  }

  public async upsertNormalizedScrobble(
    db: DbQueryable,
    input: UpsertNormalizedScrobbleInput
  ): Promise<NormalizedScrobbleRow> {
    const id = input.id || uuidv4();
    const res = await db.query<NormalizedScrobbleRow>(
      `INSERT INTO normalized_scrobbles (
         id, raw_scrobble_id, source_id, artist_id, album_id, track_id,
         artist_name, album_name, track_name, listened_at_utc, original_timestamp,
         normalized_at, normalization_version, processing_status, metadata_status,
         release_year, main_genre_id, sub_genre_id, area_id,
         main_genre_name, sub_genre_name, area_name, tags, cover_art_url,
         error_message, updated_at
       ) VALUES (
         $1, $2, $3, $4, $5, $6,
         $7, $8, $9, $10::timestamptz, $11,
         COALESCE($12::timestamptz, NOW()), $13, $14, $15,
         $16, $17, $18, $19,
         $20, $21, $22, $23::jsonb, $24,
         $25, NOW()
       )
       ON CONFLICT (raw_scrobble_id) DO UPDATE
         SET artist_id = EXCLUDED.artist_id,
             album_id = EXCLUDED.album_id,
             track_id = EXCLUDED.track_id,
             artist_name = EXCLUDED.artist_name,
             album_name = EXCLUDED.album_name,
             track_name = EXCLUDED.track_name,
             listened_at_utc = EXCLUDED.listened_at_utc,
             original_timestamp = EXCLUDED.original_timestamp,
             normalized_at = EXCLUDED.normalized_at,
             normalization_version = EXCLUDED.normalization_version,
             processing_status = EXCLUDED.processing_status,
             metadata_status = CASE
               WHEN normalized_scrobbles.metadata_status = 'Available' AND EXCLUDED.metadata_status = 'Pending'
                 THEN normalized_scrobbles.metadata_status
               ELSE EXCLUDED.metadata_status
             END,
             release_year = COALESCE(EXCLUDED.release_year, normalized_scrobbles.release_year),
             main_genre_id = COALESCE(EXCLUDED.main_genre_id, normalized_scrobbles.main_genre_id),
             sub_genre_id = COALESCE(EXCLUDED.sub_genre_id, normalized_scrobbles.sub_genre_id),
             area_id = COALESCE(EXCLUDED.area_id, normalized_scrobbles.area_id),
             main_genre_name = COALESCE(EXCLUDED.main_genre_name, normalized_scrobbles.main_genre_name),
             sub_genre_name = COALESCE(EXCLUDED.sub_genre_name, normalized_scrobbles.sub_genre_name),
             area_name = COALESCE(EXCLUDED.area_name, normalized_scrobbles.area_name),
             tags = CASE
               WHEN jsonb_array_length(EXCLUDED.tags) > 0 THEN EXCLUDED.tags
               ELSE normalized_scrobbles.tags
             END,
             cover_art_url = COALESCE(EXCLUDED.cover_art_url, normalized_scrobbles.cover_art_url),
             error_message = EXCLUDED.error_message,
             updated_at = NOW()
       RETURNING *;`,
      [
        id,
        input.rawScrobbleId,
        input.sourceId,
        input.artistId,
        input.albumId,
        input.trackId,
        input.artistName,
        input.albumName,
        input.trackName,
        input.listenedAtUtc,
        input.originalTimestamp,
        input.normalizedAt ?? null,
        input.normalizationVersion ?? 'norm-v1',
        input.processingStatus,
        input.metadataStatus,
        input.releaseYear ?? null,
        input.mainGenreId ?? null,
        input.subGenreId ?? null,
        input.areaId ?? null,
        input.mainGenreName ?? null,
        input.subGenreName ?? null,
        input.areaName ?? null,
        JSON.stringify(input.tags ?? []),
        input.coverArtUrl ?? null,
        input.errorMessage ?? null,
      ]
    );
    return res.rows[0];
  }

  public async updateNormalizedMetadata(
    db: DbQueryable,
    scrobbleId: string,
    patch: {
      metadataStatus: MetadataStatus;
      releaseYear?: number | null;
      mainGenreName?: string | null;
      subGenreName?: string | null;
      areaName?: string | null;
      tags?: string[];
      coverArtUrl?: string | null;
    }
  ): Promise<void> {
    await db.query(
      `UPDATE normalized_scrobbles
       SET metadata_status = $2,
           release_year = COALESCE($3, release_year),
           main_genre_name = COALESCE($4, main_genre_name),
           sub_genre_name = COALESCE($5, sub_genre_name),
           area_name = COALESCE($6, area_name),
           tags = CASE WHEN $7::jsonb IS NOT NULL AND jsonb_array_length($7::jsonb) > 0 THEN $7::jsonb ELSE tags END,
           cover_art_url = COALESCE($8, cover_art_url),
           updated_at = NOW()
       WHERE id = $1;`,
      [
        scrobbleId,
        patch.metadataStatus,
        patch.releaseYear ?? null,
        patch.mainGenreName ?? null,
        patch.subGenreName ?? null,
        patch.areaName ?? null,
        patch.tags ? JSON.stringify(patch.tags) : null,
        patch.coverArtUrl ?? null,
      ]
    );
  }

  /**
   * Deletes normalized scrobbles and any metadata provenance rows keyed to them.
   * Runs inside the caller's transaction. Raw scrobbles stay in the permanent raw archive.
   */
  public async deleteNormalizedScrobblesByIds(db: DbQueryable, ids: string[]): Promise<number> {
    await db.query(
      `DELETE FROM metadata_provenance
       WHERE entity_type = 'normalized_scrobble' AND entity_id = ANY($1::uuid[]);`,
      [ids]
    );
    const res = await db.query<{ id: string }>(
      `DELETE FROM normalized_scrobbles WHERE id = ANY($1::uuid[]) RETURNING id;`,
      [ids]
    );
    return res.rowCount ?? res.rows.length;
  }

  /**
   * Bulk manual metadata update: propagates to all normalized_scrobbles sharing the same
   * `track_id`, keeps genre IDs synced, marks rows Available, and records `manual` (priority 1000)
   * overrides in metadata_provenance + entity_metadata so normalize/enrichment preserve them.
   */
  public async updateNormalizedScrobblesMetadataByIds(
    db: DbQueryable,
    ids: string[],
    patch: ScrobbleMetadataPatch
  ): Promise<number> {
    if (ids.length === 0) return 0;

    const selectedRes = await db.query<{
      id: string;
      raw_scrobble_id: string;
      track_id: string | null;
    }>(
      `SELECT id, raw_scrobble_id, track_id
       FROM normalized_scrobbles
       WHERE id = ANY($1::uuid[]);`,
      [ids]
    );
    const selectedRows = selectedRes.rows;
    if (selectedRows.length === 0) return 0;

    const trackIds = Array.from(
      new Set(selectedRows.map((r) => r.track_id).filter((t): t is string => Boolean(t)))
    );

    const entityRepo = new MusicEntityRepository();
    const metadataRepo = new MetadataRepository();

    const mainGenreId = patch.mainGenre
      ? (await entityRepo.upsertGenre(db, patch.mainGenre, true, null)).id
      : null;
    const subGenreId = patch.subGenre
      ? (await entityRepo.upsertGenre(db, patch.subGenre, false, mainGenreId)).id
      : null;

    const whereClause =
      trackIds.length > 0
        ? `WHERE id = ANY($1::uuid[]) OR track_id = ANY($9::uuid[])`
        : `WHERE id = ANY($1::uuid[])`;
    const params: unknown[] = [
      ids,
      patch.trackName ?? null,
      patch.artistName ?? null,
      patch.albumName ?? null,
      patch.mainGenre ?? null,
      patch.subGenre ?? null,
      mainGenreId,
      subGenreId,
    ];
    if (trackIds.length > 0) params.push(trackIds);

    const res = await db.query(
      `UPDATE normalized_scrobbles
       SET track_name = COALESCE($2, track_name),
           artist_name = COALESCE($3, artist_name),
           album_name = COALESCE($4, album_name),
           main_genre_name = COALESCE($5, main_genre_name),
           sub_genre_name = COALESCE($6, sub_genre_name),
           main_genre_id = COALESCE($7, main_genre_id),
           sub_genre_id = COALESCE($8, sub_genre_id),
           metadata_status = 'Available',
           updated_at = NOW()
       ${whereClause};`,
      params
    );

    await metadataRepo.recordManualScrobbleOverrides(db, selectedRows, patch);
    return res.rowCount ?? 0;
  }

  public async listAllRawScrobbles(db: DbQueryable): Promise<RawScrobbleRow[]> {
    const res = await db.query<RawScrobbleRow>(
      `SELECT * FROM raw_scrobbles ORDER BY received_at DESC;`
    );
    return res.rows;
  }

  public async listAllNormalizedScrobbles(db: DbQueryable): Promise<NormalizedScrobbleRow[]> {
    const res = await db.query<NormalizedScrobbleRow>(
      `SELECT * FROM normalized_scrobbles ORDER BY listened_at_utc DESC;`
    );
    return res.rows;
  }

  public async countListeningTotals(
    db: DbQueryable
  ): Promise<{ rawCount: number; normalizedCount: number }> {
    const res = await db.query<{ raw_count: string | number; norm_count: string | number }>(
      `SELECT
         (SELECT COUNT(*) FROM raw_scrobbles) AS raw_count,
         (SELECT COUNT(*) FROM normalized_scrobbles) AS norm_count;`
    );
    return {
      rawCount: Number(res.rows[0]?.raw_count ?? 0),
      normalizedCount: Number(res.rows[0]?.norm_count ?? 0),
    };
  }
}
