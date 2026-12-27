import type { MetadataStatus, SourceType } from '../../../shared/types.ts';
import { deriveMainAndSubGenre } from '../../domain/genreClassifier.ts';
import type { DatabaseConnection } from '../connection.ts';
import { ListeningRepository } from '../repositories/listeningRepository.ts';
import { MetadataRepository } from '../repositories/metadataRepository.ts';
import { MusicEntityRepository } from '../repositories/musicEntityRepository.ts';
import { TransactionManager } from '../transaction.ts';
import type {
  DbQueryable,
  NormalizedScrobbleRow,
  RawOperationalStatus,
  RawScrobbleRow,
} from '../types.ts';
import { EntityResolutionService } from './entityResolutionService.ts';

export const CURRENT_NORMALIZATION_VERSION = 'norm-v2.0';

export interface NormalizationOverrideHint {
  trackName?: string;
  artistName?: string;
  albumName?: string | null;
  listenedAtUtc?: string;
  originalTimestamp?: string;
  recordingMbid?: string | null;
  artistMbid?: string | null;
  releaseMbid?: string | null;
  metadataStatus?: MetadataStatus;
  releaseYear?: number | null;
  mainGenre?: string | null;
  subGenre?: string | null;
  area?: string | null;
  tags?: string[];
  coverArtUrl?: string | null;
}

export interface ParsedNormalizationFields {
  trackName: string;
  artistName: string;
  albumName: string | null;
  listenedAtUtc: string;
  originalTimestamp: string;
  recordingMbid: string | null;
  artistMbid: string | null;
  releaseMbid: string | null;
  metadataStatus: MetadataStatus;
  releaseYear: number | null;
  mainGenre: string | null;
  subGenre: string | null;
  area: string | null;
  tags: string[];
  coverArtUrl: string | null;
}

export interface NormalizationRunResult {
  processed: number;
  normalized: number;
  failed: number;
  normalizedRows: NormalizedScrobbleRow[];
  errors: Array<{ rawScrobbleId: string; reason: string }>;
}

/**
 * Extracts normalized listening fields deterministically from an immutable Raw payload
 * (supporting ListenBrainz, CSV, JSON, and sample archives) plus optional overrides.
 */
export function extractNormalizationFields(
  sourceId: SourceType,
  rawPayload: Record<string, unknown>,
  hint?: NormalizationOverrideHint
): ParsedNormalizationFields {
  const trackMeta = (rawPayload.track_metadata as Record<string, unknown> | undefined) ?? undefined;
  const additionalInfo =
    (trackMeta?.additional_info as Record<string, unknown> | undefined) ?? undefined;
  const mbidMapping =
    (trackMeta?.mbid_mapping as Record<string, unknown> | undefined) ?? undefined;

  const trackName = (
    hint?.trackName ??
    (typeof trackMeta?.track_name === 'string' ? trackMeta.track_name : undefined) ??
    (typeof rawPayload.track === 'string' ? rawPayload.track : undefined) ??
    (typeof rawPayload.track_name === 'string' ? rawPayload.track_name : undefined) ??
    (typeof rawPayload.trackName === 'string' ? rawPayload.trackName : undefined) ??
    ''
  ).trim();

  const artistName = (
    hint?.artistName ??
    (typeof trackMeta?.artist_name === 'string' ? trackMeta.artist_name : undefined) ??
    (typeof rawPayload.artist === 'string' ? rawPayload.artist : undefined) ??
    (typeof rawPayload.artist_name === 'string' ? rawPayload.artist_name : undefined) ??
    (typeof rawPayload.artistName === 'string' ? rawPayload.artistName : undefined) ??
    ''
  ).trim();

  const rawAlbum =
    hint?.albumName !== undefined
      ? hint.albumName
      : (typeof trackMeta?.release_name === 'string' ? trackMeta.release_name : undefined) ??
        (typeof rawPayload.album === 'string' ? rawPayload.album : undefined) ??
        (typeof rawPayload.release_name === 'string' ? rawPayload.release_name : undefined) ??
        null;
  const albumName = rawAlbum && rawAlbum.trim() ? rawAlbum.trim() : null;

  let listenedAtUtc = hint?.listenedAtUtc || '';
  let originalTimestamp = hint?.originalTimestamp || '';

  if (!listenedAtUtc) {
    const rawTs =
      rawPayload.listened_at ??
      rawPayload.listenedAtUtc ??
      rawPayload.timestamp ??
      rawPayload.date;
    if (typeof rawTs === 'number' && Number.isFinite(rawTs)) {
      const dt = new Date(rawTs > 1e12 ? rawTs : rawTs * 1000);
      if (!Number.isNaN(dt.getTime())) {
        listenedAtUtc = dt.toISOString();
        originalTimestamp = originalTimestamp || String(rawTs);
      }
    } else if (typeof rawTs === 'string' && rawTs.trim()) {
      const num = Number(rawTs);
      const dt =
        /^\d+$/.test(rawTs.trim()) && Number.isFinite(num)
          ? new Date(num > 1e12 ? num : num * 1000)
          : new Date(rawTs.trim());
      if (!Number.isNaN(dt.getTime())) {
        listenedAtUtc = dt.toISOString();
        originalTimestamp = originalTimestamp || rawTs.trim();
      }
    }
  }

  if (!trackName || !artistName || !listenedAtUtc || Number.isNaN(new Date(listenedAtUtc).getTime())) {
    throw new Error(
      `Invalid or incomplete scrobble fields for source=${sourceId}: ` +
        `track="${trackName}", artist="${artistName}", listenedAtUtc="${listenedAtUtc}".`
    );
  }

  const artistMbidsArr = Array.isArray(mbidMapping?.artist_mbids)
    ? (mbidMapping.artist_mbids as unknown[]).filter((v): v is string => typeof v === 'string')
    : Array.isArray(additionalInfo?.artist_mbids)
    ? (additionalInfo.artist_mbids as unknown[]).filter((v): v is string => typeof v === 'string')
    : [];

  const recordingMbid =
    hint?.recordingMbid ??
    (typeof mbidMapping?.recording_mbid === 'string' ? mbidMapping.recording_mbid : null) ??
    (typeof additionalInfo?.recording_mbid === 'string' ? additionalInfo.recording_mbid : null);

  const artistMbid = hint?.artistMbid ?? artistMbidsArr[0] ?? null;

  const releaseMbid =
    hint?.releaseMbid ??
    (typeof mbidMapping?.release_mbid === 'string' ? mbidMapping.release_mbid : null) ??
    (typeof additionalInfo?.release_mbid === 'string' ? additionalInfo.release_mbid : null);

  const tags =
    hint?.tags ??
    (Array.isArray(additionalInfo?.tags)
      ? (additionalInfo.tags as unknown[]).filter((t): t is string => typeof t === 'string')
      : Array.isArray(rawPayload.tags)
      ? (rawPayload.tags as unknown[]).filter((t): t is string => typeof t === 'string')
      : []);

  const derived =
    !hint?.mainGenre && tags.length > 0
      ? deriveMainAndSubGenre(tags.map((name) => ({ name })))
      : null;

  const mainGenre =
    hint?.mainGenre ??
    (typeof rawPayload.mainGenre === 'string' ? rawPayload.mainGenre : null) ??
    derived?.mainGenre ??
    null;

  const subGenre =
    hint?.subGenre ??
    (typeof rawPayload.subGenre === 'string' ? rawPayload.subGenre : null) ??
    derived?.subGenre ??
    null;

  const area =
    hint?.area ?? (typeof rawPayload.area === 'string' ? rawPayload.area : null);

  const releaseYearRaw = hint?.releaseYear ?? rawPayload.releaseYear;
  const releaseYear =
    typeof releaseYearRaw === 'number' && Number.isFinite(releaseYearRaw)
      ? releaseYearRaw
      : null;

  const metadataStatus: MetadataStatus =
    hint?.metadataStatus ??
    (recordingMbid || artistMbid || mainGenre || releaseYear ? 'Available' : 'Pending');

  return {
    trackName,
    artistName,
    albumName,
    listenedAtUtc: new Date(listenedAtUtc).toISOString(),
    originalTimestamp: originalTimestamp || listenedAtUtc,
    recordingMbid,
    artistMbid,
    releaseMbid,
    metadataStatus,
    releaseYear,
    mainGenre,
    subGenre,
    area,
    tags,
    coverArtUrl: hint?.coverArtUrl ?? null,
  };
}

export class NormalizationService {
  private readonly txManager: TransactionManager;

  constructor(
    private readonly connection: DatabaseConnection,
    private readonly listeningRepo = new ListeningRepository(),
    private readonly entityService = new EntityResolutionService(),
    private readonly metadataRepo = new MetadataRepository(),
    private readonly entityRepo = new MusicEntityRepository()
  ) {
    this.txManager = new TransactionManager(connection);
  }

  /**
   * Normalizes a single immutable Raw scrobble inside a savepoint/transaction.
   * Failures mark raw_scrobbles.processing_status = 'Error' while leaving raw_payload immutable.
   */
  public async normalizeSingleRawScrobble(
    db: DbQueryable,
    raw: RawScrobbleRow,
    options: {
      hint?: NormalizationOverrideHint;
      normalizationVersion?: string;
      useSavepoint?: boolean;
    } = {}
  ): Promise<
    | { ok: true; normalized: NormalizedScrobbleRow }
    | { ok: false; error: string }
  > {
    const savepointName = 'sp_norm_raw_row';
    if (options.useSavepoint) {
      await db.query(`SAVEPOINT ${savepointName}`);
    }
    try {
      const effectiveNormVersion =
        options.normalizationVersion?.trim() || CURRENT_NORMALIZATION_VERSION;
      const fields = extractNormalizationFields(raw.source_id, raw.raw_payload, options.hint);

      // Raw menyimpan semua listen (termasuk kembar); hanya satu yang masuk normalized.
      // Kembar = detik, judul, dan artis sama.
      const twin = await db.query<NormalizedScrobbleRow>(
        `SELECT * FROM normalized_scrobbles
          WHERE listened_at_utc = $1::timestamptz AND LOWER(track_name) = LOWER($2)
            AND LOWER(artist_name) = LOWER($3) AND raw_scrobble_id <> $4
          LIMIT 1`,
        [fields.listenedAtUtc, fields.trackName, fields.artistName, raw.id]
      );
      if (twin.rows[0]) {
        await this.listeningRepo.updateRawOperationalStatus(db, raw.id, 'Normalized', null);
        if (options.useSavepoint) {
          await db.query(`RELEASE SAVEPOINT ${savepointName}`);
        }
        return { ok: true, normalized: twin.rows[0] };
      }

      const { artist } = await this.entityService.resolveOrCreateArtist(db, {
        name: fields.artistName,
        mbid: fields.artistMbid,
        metadataStatus: fields.artistMbid ? 'Available' : fields.metadataStatus,
        areaName: fields.area,
        mainGenre: fields.mainGenre,
        subGenre: fields.subGenre,
        tags: fields.tags,
      });

      const albumRes = fields.albumName
        ? await this.entityService.resolveOrCreateAlbum(db, {
            title: fields.albumName,
            artistId: artist.id,
            releaseMbid: fields.releaseMbid,
            metadataStatus: fields.releaseMbid ? 'Available' : fields.metadataStatus,
            releaseYear: fields.releaseYear,
            mainGenre: fields.mainGenre,
            subGenre: fields.subGenre,
            coverArtUrl: fields.coverArtUrl,
          })
        : null;

      const { track } = await this.entityService.resolveOrCreateTrack(db, {
        title: fields.trackName,
        artistId: artist.id,
        albumId: albumRes?.album.id ?? null,
        recordingMbid: fields.recordingMbid,
        metadataStatus: fields.recordingMbid ? 'Available' : fields.metadataStatus,
      });

      if (fields.mainGenre || fields.area || fields.releaseYear || fields.tags.length > 0) {
        await this.metadataRepo.recordWithProvenance(db, {
          entityType: 'artist',
          entityId: artist.id,
          provider: fields.artistMbid ? 'listenbrainz' : 'inferred',
          externalId: fields.artistMbid,
          metadataVersion: effectiveNormVersion,
          enrichmentStatus: fields.metadataStatus,
          attributes: {
            area: fields.area,
            mainGenre: fields.mainGenre,
            subGenre: fields.subGenre,
            tags: fields.tags,
          },
          rawPayloadRef: raw.id,
        });
      }

      // Apply highest-priority manual metadata overrides (per-scrobble + propagated track-level)
      // AFTER resolving canonical entity IDs so renames never spawn duplicate entity rows.
      const manualPatch = await this.metadataRepo.getEffectiveManualPatch(db, {
        rawScrobbleId: raw.id,
        trackId: track.id,
      });

      const manualMainGenreId = manualPatch?.mainGenre
        ? (await this.entityRepo.upsertGenre(db, manualPatch.mainGenre, true, null)).id
        : null;
      const manualSubGenreId = manualPatch?.subGenre
        ? (await this.entityRepo.upsertGenre(db, manualPatch.subGenre, false, manualMainGenreId)).id
        : null;

      const resolvedTrackName = manualPatch?.trackName ?? track.title;
      const resolvedArtistName = manualPatch?.artistName ?? artist.canonical_name;
      const resolvedAlbumName = manualPatch?.albumName ?? albumRes?.album.title ?? null;
      const resolvedMainGenreId =
        manualMainGenreId ?? albumRes?.album.main_genre_id ?? artist.main_genre_id ?? null;
      const resolvedSubGenreId =
        manualSubGenreId ?? albumRes?.album.sub_genre_id ?? artist.sub_genre_id ?? null;
      const resolvedMainGenreName =
        manualPatch?.mainGenre ??
        fields.mainGenre ??
        albumRes?.album.main_genre_name ??
        artist.main_genre_name ??
        null;
      const resolvedSubGenreName =
        manualPatch?.subGenre ??
        fields.subGenre ??
        albumRes?.album.sub_genre_name ??
        artist.sub_genre_name ??
        null;
      const resolvedMetadataStatus: MetadataStatus = manualPatch
        ? 'Available'
        : fields.metadataStatus;

      const normalized = await this.listeningRepo.upsertNormalizedScrobble(db, {
        rawScrobbleId: raw.id,
        sourceId: raw.source_id,
        artistId: artist.id,
        albumId: albumRes?.album.id ?? null,
        trackId: track.id,
        artistName: resolvedArtistName,
        albumName: resolvedAlbumName,
        trackName: resolvedTrackName,
        listenedAtUtc: fields.listenedAtUtc,
        originalTimestamp: fields.originalTimestamp,
        normalizationVersion: effectiveNormVersion,
        processingStatus: 'Normalized',
        metadataStatus: resolvedMetadataStatus,
        releaseYear: fields.releaseYear ?? albumRes?.album.release_year ?? null,
        mainGenreId: resolvedMainGenreId,
        subGenreId: resolvedSubGenreId,
        areaId: artist.area_id ?? null,
        mainGenreName: resolvedMainGenreName,
        subGenreName: resolvedSubGenreName,
        areaName: fields.area ?? artist.area_name ?? null,
        tags: fields.tags,
        coverArtUrl: fields.coverArtUrl ?? albumRes?.album.cover_art_url ?? null,
        errorMessage: null,
      });

      await this.listeningRepo.updateRawOperationalStatus(db, raw.id, 'Normalized', null);
      if (options.useSavepoint) {
        await db.query(`RELEASE SAVEPOINT ${savepointName}`);
      }
      return { ok: true, normalized };
    } catch (err) {
      if (options.useSavepoint) {
        await db.query(`ROLLBACK TO SAVEPOINT ${savepointName}`);
      }
      const msg = err instanceof Error ? err.message : 'Normalization failed';
      await this.listeningRepo.updateRawOperationalStatus(db, raw.id, 'Error', msg);
      return { ok: false, error: msg };
    }
  }

  /**
   * Independent normalization worker pass: atomically claims Unprocessed/Error (or all for
   * reprocessing) raw scrobbles using FOR UPDATE SKIP LOCKED inside per-row transactions.
   * Never modifies raw_payload or interferes with ingestion/enrichment.
   */
  public async normalizePendingRawScrobbles(
    options: {
      rawRows?: RawScrobbleRow[];
      hintsByRawId?: Map<string, NormalizationOverrideHint>;
      statuses?: RawOperationalStatus[];
      limit?: number;
      reprocessAll?: boolean;
      normalizationVersion?: string;
    } = {}
  ): Promise<NormalizationRunResult> {
    const result: NormalizationRunResult = {
      processed: 0,
      normalized: 0,
      failed: 0,
      normalizedRows: [],
      errors: [],
    };

    if (options.rawRows) {
      for (const raw of options.rawRows) {
        const hint = options.hintsByRawId?.get(raw.id);
        const outcome = await this.txManager.withTransaction((tx) =>
          this.normalizeSingleRawScrobble(tx, raw, {
            hint,
            normalizationVersion: options.normalizationVersion,
            useSavepoint: true,
          })
        );
        result.processed++;
        if (outcome.ok) {
          result.normalized++;
          result.normalizedRows.push(outcome.normalized);
        } else {
          result.failed++;
          result.errors.push({ rawScrobbleId: raw.id, reason: outcome.error });
        }
      }
      return result;
    }

    const limit = Math.min(Math.max(options.limit ?? 500, 1), 5000);
    const claimedIds: string[] = [];

    for (let i = 0; i < limit; i++) {
      const step = await this.txManager.withTransaction(async (tx) => {
        const raw = await this.listeningRepo.claimNextRawForNormalization(tx, {
          statuses: options.statuses,
          includeAllForReprocess: options.reprocessAll,
          excludeIds: claimedIds,
        });
        if (!raw) return null;

        const hint = options.hintsByRawId?.get(raw.id);
        const outcome = await this.normalizeSingleRawScrobble(tx, raw, {
          hint,
          normalizationVersion: options.normalizationVersion,
          useSavepoint: true,
        });
        return { rawId: raw.id, outcome };
      });

      if (!step) break;

      claimedIds.push(step.rawId);
      result.processed++;
      if (step.outcome.ok) {
        result.normalized++;
        result.normalizedRows.push(step.outcome.normalized);
      } else {
        result.failed++;
        result.errors.push({ rawScrobbleId: step.rawId, reason: step.outcome.error });
      }
    }

    return result;
  }
}
