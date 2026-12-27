import type { MetadataStatus, NormalizedScrobble } from '../../../shared/types.ts';
import type { RecordingDimensionMetadata } from '../../integrations/listenbrainz.ts';
import type { DatabaseConnection } from '../connection.ts';
import { MetadataRepository } from '../repositories/metadataRepository.ts';
import { MusicEntityRepository } from '../repositories/musicEntityRepository.ts';
import { SyncRepository } from '../repositories/syncRepository.ts';
import { TransactionManager } from '../transaction.ts';
import type {
  AlbumRow,
  ArtistRow,
  DbQueryable,
  EnrichmentJobRow,
  NormalizedScrobbleRow,
  TrackRow,
} from '../types.ts';

const UUID_LIKE_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isUuidLike(value: string | null | undefined): value is string {
  return typeof value === 'string' && UUID_LIKE_PATTERN.test(value.trim());
}

export type EnrichmentEntityKind = 'track' | 'album' | 'artist';

export interface TrackEnrichmentContext {
  track: TrackRow;
  artist: ArtistRow | null;
  album: AlbumRow | null;
  recordingMbid: string | null;
  artistMbid: string | null;
  releaseMbid: string | null;
  representative: NormalizedScrobble;
}

export interface AlbumEnrichmentContext {
  album: AlbumRow;
  artist: ArtistRow | null;
  releaseMbid: string | null;
  artistMbid: string | null;
}

export interface ArtistEnrichmentContext {
  artist: ArtistRow;
  artistMbid: string | null;
}

export class EnrichmentService {
  private readonly txManager: TransactionManager;

  constructor(
    private readonly connection: DatabaseConnection,
    private readonly metadataRepo = new MetadataRepository(),
    private readonly entityRepo = new MusicEntityRepository(),
    private readonly syncRepo = new SyncRepository()
  ) {
    this.txManager = new TransactionManager(connection);
  }

  public async applyBulkRecordingMetadata(
    metadataMap: Map<string, RecordingDimensionMetadata>,
    provider = 'listenbrainz'
  ): Promise<number> {
    if (metadataMap.size === 0) return 0;

    return this.txManager.withTransaction(async (tx) => {
      let updatedCount = 0;

      for (const [recordingMbid, meta] of metadataMap.entries()) {
        const trackId = await this.entityRepo.findEntityUuidByExternalId(
          tx,
          'musicbrainz',
          'recording',
          recordingMbid
        );

        let mainGenreId: string | null = null;
        let subGenreId: string | null = null;
        let areaId: string | null = null;

        if (meta.mainGenre) {
          const mg = await this.entityRepo.upsertGenre(tx, meta.mainGenre, true, null);
          mainGenreId = mg.id;
        }
        if (meta.subGenre) {
          const sg = await this.entityRepo.upsertGenre(tx, meta.subGenre, false, mainGenreId);
          subGenreId = sg.id;
        }
        if (meta.area) {
          const ar = await this.entityRepo.upsertArea(tx, meta.area);
          areaId = ar.id;
        }

        if (trackId) {
          const prov = await this.metadataRepo.recordWithProvenance(tx, {
            entityType: 'track',
            entityId: trackId,
            provider,
            externalId: recordingMbid,
            metadataVersion: 'lb-bulk-v1',
            enrichmentStatus: 'Available',
            attributes: {
              releaseYear: meta.releaseYear,
              mainGenre: meta.mainGenre,
              subGenre: meta.subGenre,
              area: meta.area,
              tags: meta.tags,
              coverArtUrl: meta.coverArtUrl,
            },
          });

          if (prov.applied) {
            const updateNorm = await tx.query(
              `UPDATE normalized_scrobbles
               SET metadata_status = 'Available',
                   release_year = COALESCE(release_year, $2),
                   main_genre_id = COALESCE(main_genre_id, $3),
                   sub_genre_id = COALESCE(sub_genre_id, $4),
                   area_id = COALESCE(area_id, $5),
                   main_genre_name = COALESCE(main_genre_name, $6),
                   sub_genre_name = COALESCE(sub_genre_name, $7),
                   area_name = COALESCE(area_name, $8),
                   tags = CASE WHEN jsonb_array_length(tags) = 0 AND jsonb_array_length($9::jsonb) > 0 THEN $9::jsonb ELSE tags END,
                   cover_art_url = COALESCE(cover_art_url, $10),
                   updated_at = NOW()
               WHERE track_id = $1;`,
              [
                trackId,
                meta.releaseYear ?? null,
                mainGenreId,
                subGenreId,
                areaId,
                meta.mainGenre ?? null,
                meta.subGenre ?? null,
                meta.area ?? null,
                JSON.stringify(meta.tags ?? []),
                meta.coverArtUrl ?? null,
              ]
            );
            updatedCount += updateNorm.rowCount ?? 0;
            await tx.query(
              `UPDATE tracks SET metadata_status = 'Available', updated_at = NOW() WHERE id = $1;`,
              [trackId]
            );
          }
        }

        if (meta.artistMbid) {
          const artistId = await this.entityRepo.findEntityUuidByExternalId(
            tx,
            'musicbrainz',
            'artist',
            meta.artistMbid
          );
          if (artistId) {
            const prov = await this.metadataRepo.recordWithProvenance(tx, {
              entityType: 'artist',
              entityId: artistId,
              provider,
              externalId: meta.artistMbid,
              metadataVersion: 'lb-bulk-v1',
              enrichmentStatus: 'Available',
              attributes: {
                area: meta.area,
                mainGenre: meta.mainGenre,
                subGenre: meta.subGenre,
                tags: meta.tags,
              },
            });
            if (prov.applied) {
              await this.entityRepo.updateArtistAttributes(tx, artistId, {
                metadataStatus: 'Available',
                areaId,
                areaName: meta.area ?? null,
                mainGenreId,
                subGenreId,
                mainGenreName: meta.mainGenre ?? null,
                subGenreName: meta.subGenre ?? null,
                tags: meta.tags,
              });
            }
          }
        }

        if (meta.releaseMbid) {
          const albumId = await this.entityRepo.findEntityUuidByExternalId(
            tx,
            'musicbrainz',
            'release',
            meta.releaseMbid
          );
          if (albumId) {
            const prov = await this.metadataRepo.recordWithProvenance(tx, {
              entityType: 'album',
              entityId: albumId,
              provider,
              externalId: meta.releaseMbid,
              metadataVersion: 'lb-bulk-v1',
              enrichmentStatus: 'Available',
              attributes: {
                releaseYear: meta.releaseYear,
                mainGenre: meta.mainGenre,
                subGenre: meta.subGenre,
                coverArtUrl: meta.coverArtUrl,
              },
            });
            if (prov.applied) {
              await this.entityRepo.updateAlbumAttributes(tx, albumId, {
                metadataStatus: 'Available',
                releaseYear: meta.releaseYear ?? null,
                mainGenreId,
                subGenreId,
                mainGenreName: meta.mainGenre ?? null,
                subGenreName: meta.subGenre ?? null,
                coverArtUrl: meta.coverArtUrl ?? null,
              });
            }
          }
        }
      }

      // Propagate enriched entity-level dimensions across sibling normalized scrobbles
      // without referencing target alias `n` inside a FROM-clause JOIN (PostgreSQL rule)
      // and without overwriting genres locked by manual (priority 1000) track overrides.
      await tx.query(
        `UPDATE normalized_scrobbles n
         SET area_id = COALESCE(n.area_id, src.area_id),
             area_name = COALESCE(n.area_name, src.area_name),
             main_genre_id = CASE
               WHEN src.has_manual_main_genre THEN n.main_genre_id
               ELSE COALESCE(n.main_genre_id, src.main_genre_id)
             END,
             sub_genre_id = CASE
               WHEN src.has_manual_sub_genre THEN n.sub_genre_id
               ELSE COALESCE(n.sub_genre_id, src.sub_genre_id)
             END,
             main_genre_name = CASE
               WHEN src.has_manual_main_genre THEN n.main_genre_name
               ELSE COALESCE(n.main_genre_name, src.main_genre_name)
             END,
             sub_genre_name = CASE
               WHEN src.has_manual_sub_genre THEN n.sub_genre_name
               ELSE COALESCE(n.sub_genre_name, src.sub_genre_name)
             END,
             release_year = COALESCE(n.release_year, src.release_year),
             cover_art_url = COALESCE(n.cover_art_url, src.cover_art_url)
         FROM (
           SELECT n2.id,
                  a.area_id,
                  a.area_name,
                  COALESCE(al.main_genre_id, a.main_genre_id) AS main_genre_id,
                  COALESCE(al.sub_genre_id, a.sub_genre_id) AS sub_genre_id,
                  COALESCE(al.main_genre_name, a.main_genre_name) AS main_genre_name,
                  COALESCE(al.sub_genre_name, a.sub_genre_name) AS sub_genre_name,
                  al.release_year,
                  al.cover_art_url,
                  COALESCE((em.attributes ? 'mainGenre'), FALSE) AS has_manual_main_genre,
                  COALESCE((em.attributes ? 'subGenre'), FALSE) AS has_manual_sub_genre
           FROM normalized_scrobbles n2
           INNER JOIN artists a ON a.id = n2.artist_id
           LEFT JOIN albums al ON al.id = n2.album_id
           LEFT JOIN entity_metadata em
             ON em.entity_type = 'track'
            AND em.entity_id = n2.track_id
            AND em.active_provider = 'manual'
            AND em.metadata_status = 'Available'
           WHERE (
             (n2.area_name IS NULL AND a.area_name IS NOT NULL)
             OR (n2.main_genre_name IS NULL AND COALESCE(al.main_genre_name, a.main_genre_name) IS NOT NULL AND COALESCE((em.attributes ? 'mainGenre'), FALSE) = FALSE)
             OR (n2.sub_genre_name IS NULL AND COALESCE(al.sub_genre_name, a.sub_genre_name) IS NOT NULL AND COALESCE((em.attributes ? 'subGenre'), FALSE) = FALSE)
             OR (n2.release_year IS NULL AND al.release_year IS NOT NULL)
             OR (n2.cover_art_url IS NULL AND al.cover_art_url IS NOT NULL)
           )
         ) src
         WHERE n.id = src.id;`
      );

      return updatedCount;
    });
  }

  public async applyManualOrFallbackScrobbleMetadata(
    scrobbleId: string,
    patch: {
      provider?: string;
      metadataStatus: MetadataStatus;
      recordingMbid?: string | null;
      artistMbid?: string | null;
      releaseMbid?: string | null;
      releaseYear?: number | null;
      area?: string | null;
      mainGenre?: string | null;
      subGenre?: string | null;
      tags?: string[];
      coverArtUrl?: string | null;
    }
  ): Promise<void> {
    const provider = patch.provider ?? 'musicbrainz';
    await this.txManager.withTransaction(async (tx) => {
      const scrobbleRes = await tx.query<{
        id: string;
        track_id: string | null;
        artist_id: string | null;
        album_id: string | null;
      }>(`SELECT id, track_id, artist_id, album_id FROM normalized_scrobbles WHERE id = $1 LIMIT 1;`, [
        scrobbleId,
      ]);
      const row = scrobbleRes.rows[0];
      if (!row) return;

      const areaId = patch.area ? (await this.entityRepo.upsertArea(tx, patch.area)).id : null;
      const mainGenreId = patch.mainGenre
        ? (await this.entityRepo.upsertGenre(tx, patch.mainGenre, true, null)).id
        : null;
      const subGenreId = patch.subGenre
        ? (await this.entityRepo.upsertGenre(tx, patch.subGenre, false, mainGenreId)).id
        : null;

      let trackProvApplied = true;
      if (row.track_id) {
        if (patch.recordingMbid) {
          await this.entityRepo.linkExternalId(tx, {
            provider: 'musicbrainz',
            entityType: 'recording',
            externalId: patch.recordingMbid,
            entityUuid: row.track_id,
          });
        }
        const trackProv = await this.metadataRepo.recordWithProvenance(tx, {
          entityType: 'track',
          entityId: row.track_id,
          provider,
          externalId: patch.recordingMbid ?? null,
          metadataVersion: 'mb-fallback-v1',
          enrichmentStatus: patch.metadataStatus,
          attributes: {
            releaseYear: patch.releaseYear ?? null,
            mainGenre: patch.mainGenre ?? null,
            subGenre: patch.subGenre ?? null,
          },
        });
        trackProvApplied = trackProv.applied;
      }

      if (trackProvApplied) {
        await tx.query(
          `UPDATE normalized_scrobbles
           SET metadata_status = $2,
               release_year = COALESCE($3, release_year),
               area_id = COALESCE($4, area_id),
               area_name = COALESCE($5, area_name),
               main_genre_id = COALESCE($6, main_genre_id),
               main_genre_name = COALESCE($7, main_genre_name),
               sub_genre_id = COALESCE($8, sub_genre_id),
               sub_genre_name = COALESCE($9, sub_genre_name),
               tags = CASE WHEN $10::jsonb IS NOT NULL THEN $10::jsonb ELSE tags END,
               cover_art_url = COALESCE($11, cover_art_url),
               updated_at = NOW()
           WHERE id = $1;`,
          [
            scrobbleId,
            patch.metadataStatus,
            patch.releaseYear ?? null,
            areaId,
            patch.area ?? null,
            mainGenreId,
            patch.mainGenre ?? null,
            subGenreId,
            patch.subGenre ?? null,
            patch.tags ? JSON.stringify(patch.tags) : null,
            patch.coverArtUrl ?? null,
          ]
        );
      }

      if (row.artist_id) {
        if (patch.artistMbid) {
          await this.entityRepo.linkExternalId(tx, {
            provider: 'musicbrainz',
            entityType: 'artist',
            externalId: patch.artistMbid,
            entityUuid: row.artist_id,
          });
        }
        await this.metadataRepo.recordWithProvenance(tx, {
          entityType: 'artist',
          entityId: row.artist_id,
          provider,
          externalId: patch.artistMbid ?? null,
          metadataVersion: 'mb-fallback-v1',
          enrichmentStatus: patch.metadataStatus,
          attributes: {
            area: patch.area ?? null,
            mainGenre: patch.mainGenre ?? null,
            subGenre: patch.subGenre ?? null,
            tags: patch.tags ?? [],
          },
        });
        await this.entityRepo.updateArtistAttributes(tx, row.artist_id, {
          metadataStatus: patch.metadataStatus,
          areaId,
          areaName: patch.area ?? null,
          mainGenreId,
          subGenreId,
          mainGenreName: patch.mainGenre ?? null,
          subGenreName: patch.subGenre ?? null,
          tags: patch.tags,
        });
      }

      if (row.album_id) {
        if (patch.releaseMbid) {
          await this.entityRepo.linkExternalId(tx, {
            provider: 'musicbrainz',
            entityType: 'release',
            externalId: patch.releaseMbid,
            entityUuid: row.album_id,
          });
        }
        await this.entityRepo.updateAlbumAttributes(tx, row.album_id, {
          metadataStatus: patch.metadataStatus,
          releaseYear: patch.releaseYear ?? null,
          mainGenreId,
          subGenreId,
          mainGenreName: patch.mainGenre ?? null,
          subGenreName: patch.subGenre ?? null,
          coverArtUrl: patch.coverArtUrl ?? null,
        });
      }
    });
  }

  /**
   * Applies a MusicBrainz name-based fallback lookup to EVERY normalized scrobble of a track
   * (entity-level update) and links discovered MBIDs / provenance for track, artist and album.
   */
  public async applyTrackFallbackMetadata(
    trackId: string,
    patch: {
      provider?: string;
      metadataStatus: MetadataStatus;
      recordingMbid?: string | null;
      artistMbid?: string | null;
      releaseMbid?: string | null;
      releaseYear?: number | null;
      area?: string | null;
      mainGenre?: string | null;
      subGenre?: string | null;
      tags?: string[];
      coverArtUrl?: string | null;
    }
  ): Promise<void> {
    const provider = patch.provider ?? 'musicbrainz';
    await this.txManager.withTransaction(async (tx) => {
      const track = await this.entityRepo.getTrackById(tx, trackId);
      if (!track) return;
      const artist = track.artist_id
        ? await this.entityRepo.getArtistById(tx, track.artist_id)
        : null;
      const album = track.album_id ? await this.entityRepo.getAlbumById(tx, track.album_id) : null;

      const areaId = patch.area ? (await this.entityRepo.upsertArea(tx, patch.area)).id : null;
      const mainGenreId = patch.mainGenre
        ? (await this.entityRepo.upsertGenre(tx, patch.mainGenre, true, null)).id
        : null;
      const subGenreId = patch.subGenre
        ? (await this.entityRepo.upsertGenre(tx, patch.subGenre, false, mainGenreId)).id
        : null;

      if (isUuidLike(patch.recordingMbid)) {
        await this.entityRepo.linkExternalId(tx, {
          provider: 'musicbrainz',
          entityType: 'recording',
          externalId: patch.recordingMbid.trim(),
          entityUuid: trackId,
        });
      }
      const trackProv = await this.metadataRepo.recordWithProvenance(tx, {
        entityType: 'track',
        entityId: trackId,
        provider,
        externalId: patch.recordingMbid ?? null,
        metadataVersion: `${provider}-fallback-v1`,
        enrichmentStatus: patch.metadataStatus,
        attributes: {
          releaseYear: patch.releaseYear ?? null,
          mainGenre: patch.mainGenre ?? null,
          subGenre: patch.subGenre ?? null,
          area: patch.area ?? null,
          tags: patch.tags ?? [],
          coverArtUrl: patch.coverArtUrl ?? null,
        },
      });

      if (trackProv.applied) {
        await tx.query(
          `UPDATE normalized_scrobbles
           SET metadata_status = $2,
               release_year = COALESCE($3, release_year),
               area_id = COALESCE($4, area_id),
               area_name = COALESCE($5, area_name),
               main_genre_id = COALESCE($6, main_genre_id),
               main_genre_name = COALESCE($7, main_genre_name),
               sub_genre_id = COALESCE($8, sub_genre_id),
               sub_genre_name = COALESCE($9, sub_genre_name),
               tags = CASE WHEN $10::jsonb IS NOT NULL AND jsonb_array_length($10::jsonb) > 0 THEN $10::jsonb ELSE tags END,
               cover_art_url = COALESCE($11, cover_art_url),
               updated_at = NOW()
           WHERE track_id = $1;`,
          [
            trackId,
            patch.metadataStatus,
            patch.releaseYear ?? null,
            areaId,
            patch.area ?? null,
            mainGenreId,
            patch.mainGenre ?? null,
            subGenreId,
            patch.subGenre ?? null,
            JSON.stringify(patch.tags ?? []),
            patch.coverArtUrl ?? null,
          ]
        );
        await tx.query(
          `UPDATE tracks
           SET metadata_status = $2, updated_at = NOW()
           WHERE id = $1 AND metadata_status <> 'Available';`,
          [trackId, patch.metadataStatus]
        );
      }

      if (artist) {
        if (isUuidLike(patch.artistMbid)) {
          await this.entityRepo.linkExternalId(tx, {
            provider: 'musicbrainz',
            entityType: 'artist',
            externalId: patch.artistMbid.trim(),
            entityUuid: artist.id,
          });
        }
        const artistProv = await this.metadataRepo.recordWithProvenance(tx, {
          entityType: 'artist',
          entityId: artist.id,
          provider,
          externalId: patch.artistMbid ?? null,
          metadataVersion: `${provider}-fallback-v1`,
          enrichmentStatus: patch.metadataStatus,
          attributes: {
            area: patch.area ?? null,
            mainGenre: patch.mainGenre ?? null,
            subGenre: patch.subGenre ?? null,
            tags: patch.tags ?? [],
          },
        });
        if (artistProv.applied) {
          await this.entityRepo.updateArtistAttributes(tx, artist.id, {
            metadataStatus: patch.metadataStatus,
            areaId,
            areaName: patch.area ?? null,
            mainGenreId,
            subGenreId,
            mainGenreName: patch.mainGenre ?? null,
            subGenreName: patch.subGenre ?? null,
            tags: patch.tags,
          });
        }
      }

      if (album) {
        if (isUuidLike(patch.releaseMbid)) {
          await this.entityRepo.linkExternalId(tx, {
            provider: 'musicbrainz',
            entityType: 'release',
            externalId: patch.releaseMbid.trim(),
            entityUuid: album.id,
          });
        }
        const albumProv = await this.metadataRepo.recordWithProvenance(tx, {
          entityType: 'album',
          entityId: album.id,
          provider,
          externalId: patch.releaseMbid ?? null,
          metadataVersion: `${provider}-fallback-v1`,
          enrichmentStatus: patch.metadataStatus,
          attributes: {
            releaseYear: patch.releaseYear ?? null,
            mainGenre: patch.mainGenre ?? null,
            subGenre: patch.subGenre ?? null,
            coverArtUrl: patch.coverArtUrl ?? null,
          },
        });
        if (albumProv.applied) {
          await this.entityRepo.updateAlbumAttributes(tx, album.id, {
            metadataStatus: patch.metadataStatus,
            releaseYear: patch.releaseYear ?? null,
            mainGenreId,
            subGenreId,
            mainGenreName: patch.mainGenre ?? null,
            subGenreName: patch.subGenre ?? null,
            coverArtUrl: patch.coverArtUrl ?? null,
          });
        }
      }
    });
  }

  /**
   * Persists album cover art (or a definitive "Unavailable" result) for one album entity,
   * propagates cover_art_url to its normalized scrobbles, and records provenance.
   * When `existingDb` is provided the caller controls the transaction boundary.
   */
  public async applyAlbumCoverArt(
    albumId: string,
    patch: {
      coverArtUrl?: string | null;
      coverArtCheckedAt?: string;
      provider?: string;
      externalId?: string | null;
      metadataVersion?: string;
    },
    existingDb?: DbQueryable
  ): Promise<boolean> {
    const run = async (tx: DbQueryable): Promise<boolean> => {
      const album = await this.entityRepo.getAlbumById(tx, albumId);
      if (!album) return false;
      const provider = patch.provider ?? 'theaudiodb';
      const coverArtUrl = patch.coverArtUrl ?? null;
      const checkedAt = patch.coverArtCheckedAt ?? new Date().toISOString();
      await this.entityRepo.updateAlbumAttributes(tx, albumId, {
        coverArtUrl,
        coverArtCheckedAt: checkedAt,
        // Artwork found by a provider is Available metadata for the album (never downgrade).
        ...(coverArtUrl && album.metadata_status !== 'Available'
          ? { metadataStatus: 'Available' as const }
          : {}),
      });
      if (coverArtUrl) {
        await tx.query(
          `UPDATE normalized_scrobbles
           SET cover_art_url = COALESCE(cover_art_url, $2), updated_at = NOW()
           WHERE album_id = $1;`,
          [albumId, coverArtUrl]
        );
      }
      await this.metadataRepo.recordWithProvenance(tx, {
        entityType: 'album',
        entityId: albumId,
        provider,
        externalId: patch.externalId ?? null,
        metadataVersion: patch.metadataVersion ?? `${provider}-cover-v1`,
        enrichmentStatus: coverArtUrl ? 'Available' : 'Unavailable',
        attributes: { coverArtUrl },
      });
      return true;
    };
    if (existingDb) return run(existingDb);
    return this.txManager.withTransaction((tx) => run(tx));
  }

  /**
   * Persists artist artwork (or a definitive "Unavailable" result) for one artist entity
   * and records provenance. When `existingDb` is provided the caller controls the transaction.
   */
  public async applyArtistArtwork(
    artistId: string,
    patch: {
      imageUrl?: string | null;
      imageWideUrl?: string | null;
      imageCheckedAt?: string;
      mbid?: string | null;
      provider?: string;
      externalId?: string | null;
      metadataVersion?: string;
    },
    existingDb?: DbQueryable
  ): Promise<boolean> {
    const run = async (tx: DbQueryable): Promise<boolean> => {
      const artist = await this.entityRepo.getArtistById(tx, artistId);
      if (!artist) return false;
      const provider = patch.provider ?? 'theaudiodb';
      const checkedAt = patch.imageCheckedAt ?? new Date().toISOString();
      const imageUrl = patch.imageUrl ?? null;
      const imageWideUrl = patch.imageWideUrl ?? null;
      await this.entityRepo.updateArtistAttributes(tx, artistId, {
        imageUrl,
        imageWideUrl,
        imageCheckedAt: checkedAt,
        // Artwork found by a provider is Available metadata for the artist (never downgrade).
        ...(imageUrl || imageWideUrl
          ? artist.metadata_status !== 'Available'
            ? { metadataStatus: 'Available' as const }
            : {}
          : {}),
      });
      if (patch.mbid) {
        await this.entityRepo.linkExternalId(tx, {
          provider: 'musicbrainz',
          entityType: 'artist',
          externalId: patch.mbid,
          entityUuid: artistId,
        });
      }
      await this.metadataRepo.recordWithProvenance(tx, {
        entityType: 'artist',
        entityId: artistId,
        provider,
        externalId: patch.externalId ?? patch.mbid ?? null,
        metadataVersion: patch.metadataVersion ?? `${provider}-artwork-v1`,
        enrichmentStatus: imageUrl || imageWideUrl ? 'Available' : 'Unavailable',
        attributes: { imageUrl, imageWideUrl },
      });
      return true;
    };
    if (existingDb) return run(existingDb);
    return this.txManager.withTransaction((tx) => run(tx));
  }

  /**
   * Persists a non-Available enrichment outcome consistently for artist, album and track:
   *  - entity row (artists / albums / tracks) metadata_status is set to the outcome unless the
   *    entity already has Available metadata (Available is never downgraded by an empty/error result)
   *  - track outcomes also propagate to normalized_scrobbles rows that are not Available
   *  - a definitive Unavailable result stamps the artwork check timestamp (the provider WAS
   *    checked); a technical Error does NOT, so the entity remains eligible for later checks
   *  - provenance + entity_metadata are written through recordWithProvenance, which protects
   *    higher-priority Available metadata and never erases existing attributes
   */
  private async applyNonAvailableStatus(
    entityType: EnrichmentEntityKind,
    entityId: string,
    provider: string,
    status: 'Unavailable' | 'Error',
    externalId: string | null = null,
    details: Record<string, unknown> = {}
  ): Promise<void> {
    const checkedAt = new Date().toISOString();
    await this.txManager.withTransaction(async (tx) => {
      const result = await this.metadataRepo.recordWithProvenance(tx, {
        entityType,
        entityId,
        provider,
        externalId,
        metadataVersion: `${provider}-${status.toLowerCase()}-v1`,
        enrichmentStatus: status,
        attributes: details,
      });
      // Higher-priority Available metadata already exists: this empty/error/lower-priority
      // result must not downgrade the entity status either (only provenance is appended).
      if (result.outcome === 'skipped_lower_priority') return;

      if (entityType === 'track') {
        await tx.query(
          `UPDATE normalized_scrobbles
           SET metadata_status = $2, updated_at = NOW()
           WHERE track_id = $1 AND metadata_status <> 'Available';`,
          [entityId, status]
        );
        await tx.query(
          `UPDATE tracks
           SET metadata_status = $2, updated_at = NOW()
           WHERE id = $1 AND metadata_status <> 'Available';`,
          [entityId, status]
        );
      } else if (entityType === 'album') {
        const album = await this.entityRepo.getAlbumById(tx, entityId);
        if (album && album.metadata_status !== 'Available') {
          await this.entityRepo.updateAlbumAttributes(tx, entityId, {
            metadataStatus: status,
            ...(status === 'Unavailable' ? { coverArtCheckedAt: checkedAt } : {}),
          });
        }
      } else {
        const artist = await this.entityRepo.getArtistById(tx, entityId);
        if (artist && artist.metadata_status !== 'Available') {
          await this.entityRepo.updateArtistAttributes(tx, entityId, {
            metadataStatus: status,
            ...(status === 'Unavailable' ? { imageCheckedAt: checkedAt } : {}),
          });
        }
      }
    });
  }

  /** Provider has no data for this entity: metadata_status becomes 'Unavailable'. */
  public async applyUnavailableState(
    entityType: EnrichmentEntityKind,
    entityId: string,
    provider: string,
    externalId: string | null = null,
    details: Record<string, unknown> = {}
  ): Promise<void> {
    await this.applyNonAvailableStatus(entityType, entityId, provider, 'Unavailable', externalId, details);
  }

  /** Permanent failure or exhausted retries: metadata_status becomes 'Error'. */
  public async applyErrorState(
    entityType: EnrichmentEntityKind,
    entityId: string,
    provider: string,
    externalId: string | null = null,
    details: Record<string, unknown> = {}
  ): Promise<void> {
    await this.applyNonAvailableStatus(entityType, entityId, provider, 'Error', externalId, details);
  }

  public async loadTrackContext(trackId: string): Promise<TrackEnrichmentContext | null> {
    const track = await this.entityRepo.getTrackById(this.connection, trackId);
    if (!track) return null;

    const [artist, album, recordingMbid, artistMbid, releaseMbid, normRes] = await Promise.all([
      track.artist_id
        ? this.entityRepo.getArtistById(this.connection, track.artist_id)
        : Promise.resolve(null),
      track.album_id ? this.entityRepo.getAlbumById(this.connection, track.album_id) : Promise.resolve(null),
      this.entityRepo.findExternalIdForEntity(this.connection, 'musicbrainz', 'recording', trackId),
      track.artist_id
        ? this.entityRepo.findExternalIdForEntity(this.connection, 'musicbrainz', 'artist', track.artist_id)
        : Promise.resolve(null),
      track.album_id
        ? this.entityRepo.findExternalIdForEntity(this.connection, 'musicbrainz', 'release', track.album_id)
        : Promise.resolve(null),
      this.connection.query<NormalizedScrobbleRow>(
        `SELECT * FROM normalized_scrobbles WHERE track_id = $1 ORDER BY listened_at_utc DESC LIMIT 1;`,
        [trackId]
      ),
    ]);

    const row = normRes.rows[0] ?? null;
    const nowIso = new Date().toISOString();
    const representative: NormalizedScrobble = {
      id: row?.id ?? trackId,
      rawScrobbleId: row?.raw_scrobble_id ?? '',
      sourceId: row?.source_id ?? 'listenbrainz',
      trackId,
      artistId: track.artist_id,
      albumId: track.album_id,
      trackName: row?.track_name ?? track.title,
      artistName: row?.artist_name ?? artist?.canonical_name ?? '',
      albumName: row?.album_name ?? album?.title ?? null,
      listenedAtUtc: row ? new Date(row.listened_at_utc).toISOString() : nowIso,
      originalTimestamp: row?.original_timestamp ?? '',
      normalizedAt: row ? new Date(row.normalized_at).toISOString() : nowIso,
      processingStatus: row?.processing_status ?? 'Normalized',
      metadataStatus: row?.metadata_status ?? track.metadata_status,
      recordingMbid,
      artistMbid,
      releaseMbid,
      releaseYear: row?.release_year ?? album?.release_year ?? null,
      mainGenre: row?.main_genre_name ?? artist?.main_genre_name ?? album?.main_genre_name ?? null,
      subGenre: row?.sub_genre_name ?? artist?.sub_genre_name ?? album?.sub_genre_name ?? null,
      area: row?.area_name ?? artist?.area_name ?? null,
      tags: row?.tags ?? [],
      coverArtUrl: row?.cover_art_url ?? album?.cover_art_url ?? null,
    };

    return { track, artist, album, recordingMbid, artistMbid, releaseMbid, representative };
  }

  public async loadAlbumContext(albumId: string): Promise<AlbumEnrichmentContext | null> {
    const album = await this.entityRepo.getAlbumById(this.connection, albumId);
    if (!album) return null;
    const [artist, releaseMbid, artistMbid] = await Promise.all([
      album.artist_id
        ? this.entityRepo.getArtistById(this.connection, album.artist_id)
        : Promise.resolve(null),
      this.entityRepo.findExternalIdForEntity(this.connection, 'musicbrainz', 'release', albumId),
      album.artist_id
        ? this.entityRepo.findExternalIdForEntity(this.connection, 'musicbrainz', 'artist', album.artist_id)
        : Promise.resolve(null),
    ]);
    return { album, artist, releaseMbid, artistMbid };
  }

  public async loadArtistContext(artistId: string): Promise<ArtistEnrichmentContext | null> {
    const artist = await this.entityRepo.getArtistById(this.connection, artistId);
    if (!artist) return null;
    const artistMbid = await this.entityRepo.findExternalIdForEntity(
      this.connection,
      'musicbrainz',
      'artist',
      artistId
    );
    return { artist, artistMbid };
  }

  // -------------------------------------------------------------------------
  // Persistent enrichment_jobs queue
  // -------------------------------------------------------------------------

  public async enqueue(
    db: DbQueryable,
    input: {
      entityType: EnrichmentJobRow['entity_type'];
      entityId: string;
      targetProvider: string;
      priority?: number;
      maxAttempts?: number;
      payload?: Record<string, unknown>;
    }
  ): Promise<EnrichmentJobRow> {
    return this.syncRepo.enqueueEnrichmentJob(db, input);
  }

  public async claimBatch(workerId: string, limit = 10, leaseSeconds = 120): Promise<EnrichmentJobRow[]> {
    return this.txManager.withTransaction((tx) =>
      this.syncRepo.claimEnrichmentBatch(tx, workerId, limit, leaseSeconds)
    );
  }

  /**
   * Atomically extends the lease of a claimed job while this worker still owns a valid lease.
   * Returns false when ownership was lost (lease expired and possibly reclaimed by another worker).
   */
  public async renewLease(job: EnrichmentJobRow, workerId: string, leaseSeconds = 120): Promise<boolean> {
    return this.txManager.withTransaction((tx) =>
      this.syncRepo.renewEnrichmentLease(tx, job.id, workerId, leaseSeconds)
    );
  }

  /** Returns false when the worker no longer owns the claim (nothing is recorded). */
  public async markSucceeded(
    job: EnrichmentJobRow,
    workerId: string,
    providerResponse?: Record<string, unknown> | null
  ): Promise<boolean> {
    return this.txManager.withTransaction((tx) =>
      this.syncRepo.recordEnrichmentSuccess(tx, job.id, workerId, job.attempts + 1, providerResponse)
    );
  }

  /** Returns false when the worker no longer owns the claim (nothing is recorded). */
  public async markUnavailable(
    job: EnrichmentJobRow,
    workerId: string,
    providerResponse?: Record<string, unknown> | null
  ): Promise<boolean> {
    return this.txManager.withTransaction((tx) =>
      this.syncRepo.recordEnrichmentUnavailable(tx, job.id, workerId, job.attempts + 1, providerResponse)
    );
  }

  /** Returns false when the worker no longer owns the claim (nothing is recorded). */
  public async markFailed(
    job: EnrichmentJobRow,
    workerId: string,
    errorDetails: Record<string, unknown>,
    options: { permanent?: boolean } = {}
  ): Promise<boolean> {
    return this.txManager.withTransaction((tx) =>
      this.syncRepo.recordEnrichmentFailure(
        tx,
        job.id,
        workerId,
        job.attempts + 1,
        job.max_attempts,
        errorDetails,
        options
      )
    );
  }

  /** Explicit requeue of one dead-lettered/failed/completed job (attempts reset to 0). */
  public async requeueJob(jobId: string): Promise<EnrichmentJobRow | null> {
    return this.syncRepo.requeueEnrichmentJob(this.connection, jobId);
  }

  /** Explicit, bounded requeue of dead-lettered jobs. Never invoked implicitly by cron. */
  public async requeueDeadLetter(
    filter: {
      limit?: number;
      entityType?: EnrichmentJobRow['entity_type'];
      targetProvider?: string;
    } = {}
  ): Promise<string[]> {
    return this.syncRepo.requeueDeadLetterJobs(this.connection, filter);
  }
}
