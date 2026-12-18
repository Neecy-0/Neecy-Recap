import type { MetadataStatus } from '../../../shared/types.ts';
import type { RecordingDimensionMetadata } from '../../integrations/listenbrainz.ts';
import type { DatabaseConnection } from '../connection.ts';
import { MetadataRepository } from '../repositories/metadataRepository.ts';
import { MusicEntityRepository } from '../repositories/musicEntityRepository.ts';
import { SyncRepository } from '../repositories/syncRepository.ts';
import { TransactionManager } from '../transaction.ts';
import type { DbQueryable, EnrichmentJobRow } from '../types.ts';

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
      await tx.query(
        `UPDATE normalized_scrobbles n
         SET area_id = COALESCE(n.area_id, a.area_id),
             area_name = COALESCE(n.area_name, a.area_name),
             main_genre_id = COALESCE(n.main_genre_id, al.main_genre_id, a.main_genre_id),
             sub_genre_id = COALESCE(n.sub_genre_id, al.sub_genre_id, a.sub_genre_id),
             main_genre_name = COALESCE(n.main_genre_name, al.main_genre_name, a.main_genre_name),
             sub_genre_name = COALESCE(n.sub_genre_name, al.sub_genre_name, a.sub_genre_name),
             release_year = COALESCE(n.release_year, al.release_year),
             cover_art_url = COALESCE(n.cover_art_url, al.cover_art_url)
         FROM artists a
         LEFT JOIN albums al ON al.id = n.album_id
         WHERE n.artist_id = a.id
           AND (
             (n.area_name IS NULL AND a.area_name IS NOT NULL)
             OR (n.main_genre_name IS NULL AND COALESCE(al.main_genre_name, a.main_genre_name) IS NOT NULL)
             OR (n.release_year IS NULL AND al.release_year IS NOT NULL)
             OR (n.cover_art_url IS NULL AND al.cover_art_url IS NOT NULL)
           );`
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

      if (row.track_id && patch.recordingMbid) {
        await this.entityRepo.linkExternalId(tx, {
          provider: 'musicbrainz',
          entityType: 'recording',
          externalId: patch.recordingMbid,
          entityUuid: row.track_id,
        });
        await this.metadataRepo.recordWithProvenance(tx, {
          entityType: 'track',
          entityId: row.track_id,
          provider,
          externalId: patch.recordingMbid,
          metadataVersion: 'mb-fallback-v1',
          enrichmentStatus: patch.metadataStatus,
          attributes: {
            releaseYear: patch.releaseYear ?? null,
            mainGenre: patch.mainGenre ?? null,
            subGenre: patch.subGenre ?? null,
          },
        });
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

  public async markSucceeded(
    job: EnrichmentJobRow,
    workerId: string,
    providerResponse?: Record<string, unknown> | null
  ): Promise<void> {
    await this.txManager.withTransaction((tx) =>
      this.syncRepo.recordEnrichmentSuccess(tx, job.id, workerId, job.attempts + 1, providerResponse)
    );
  }

  public async markFailed(
    job: EnrichmentJobRow,
    workerId: string,
    errorDetails: Record<string, unknown>
  ): Promise<void> {
    await this.txManager.withTransaction((tx) =>
      this.syncRepo.recordEnrichmentFailure(
        tx,
        job.id,
        workerId,
        job.attempts + 1,
        job.max_attempts,
        errorDetails
      )
    );
  }
}
