import { v4 as uuidv4 } from 'uuid';
import type { DatabaseConnection } from '../connection.ts';
import { ApplicationRepository } from '../repositories/applicationRepository.ts';
import {
  computePayloadSha256,
  ListeningRepository,
} from '../repositories/listeningRepository.ts';
import { MetadataRepository } from '../repositories/metadataRepository.ts';
import {
  MusicEntityRepository,
  normalizeEntityName,
} from '../repositories/musicEntityRepository.ts';
import { SyncRepository } from '../repositories/syncRepository.ts';
import { TransactionManager } from '../transaction.ts';
import type {
  DbQueryable,
  LegacyConflictEntry,
  LegacyDeadLetterEntry,
  LegacyMigrationCounts,
  LegacyMigrationReport,
} from '../types.ts';
import {
  computeLegacySnapshotCounts,
  type LegacyMasterStoreSnapshot,
} from './legacyMasterStoreReader.ts';

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function ensureValidUuid(candidate: string | null | undefined): string {
  if (candidate && UUID_REGEX.test(candidate.trim())) {
    return candidate.trim().toLowerCase();
  }
  return uuidv4();
}

export interface MigrateLegacyOptions {
  sourceKey?: string;
  dryRun?: boolean;
}

export class LegacyMigrator {
  private readonly txManager: TransactionManager;

  constructor(
    private readonly connection: DatabaseConnection,
    private readonly entityRepo = new MusicEntityRepository(),
    private readonly listeningRepo = new ListeningRepository(),
    private readonly metadataRepo = new MetadataRepository(),
    private readonly syncRepo = new SyncRepository(),
    private readonly appRepo = new ApplicationRepository()
  ) {
    this.txManager = new TransactionManager(connection);
  }

  public async migrateSnapshot(
    snapshot: LegacyMasterStoreSnapshot,
    options: MigrateLegacyOptions = {}
  ): Promise<LegacyMigrationReport> {
    const runId = uuidv4();
    const startedAt = new Date().toISOString();
    const sourceKey = options.sourceKey ?? 'master_store';
    const dryRun = Boolean(options.dryRun);

    const sourceCounts = computeLegacySnapshotCounts(snapshot);
    const migratedCounts: LegacyMigrationCounts = {
      rawScrobbles: 0,
      normalizedScrobbles: 0,
      artists: 0,
      albums: 0,
      tracks: 0,
      externalEntityIds: 0,
      syncCheckpoints: 0,
      syncJobs: 0,
      workspaces: 0,
      booklets: 0,
    };

    const deadLetters: LegacyDeadLetterEntry[] = [];
    const conflicts: LegacyConflictEntry[] = [];
    let skippedDuplicates = 0;

    if (!dryRun) {
      await this.connection.query(
        `INSERT INTO legacy_migration_runs (id, source_key, status, started_at)
         VALUES ($1, $2, 'running', $3::timestamptz);`,
        [runId, sourceKey, startedAt]
      );
    }

    const recordDeadLetter = async (
      db: DbQueryable,
      domain: string,
      legacyId: string,
      reason: string,
      payload: unknown
    ) => {
      deadLetters.push({ domain, legacyId, reason, payload });
      if (!dryRun) {
        await db.query(
          `INSERT INTO legacy_migration_dead_letter (id, run_id, domain, legacy_id, reason, payload, created_at)
           VALUES ($1, $2, $3, $4, $5, $6::jsonb, NOW());`,
          [uuidv4(), runId, domain, legacyId, reason, JSON.stringify(payload ?? null)]
        );
      }
    };

    const runMigrationBody = async (tx: DbQueryable) => {
      const artistIdMap = new Map<string, string>();
      const albumIdMap = new Map<string, string>();
      const trackIdMap = new Map<string, string>();
      const rawIdMap = new Map<string, string>();

      // 1. Settings + Checkpoints
      await this.txManager.withSavepoint(tx, 'mig_settings', async () => {
        const existingSettings = await this.appRepo.getSettings(tx);
        const mergedSettings = {
          listenbrainzUsername:
            snapshot.settings.listenbrainzUsername || existingSettings.listenbrainzUsername,
          lastSyncAt: snapshot.settings.lastSyncAt ?? existingSettings.lastSyncAt,
          autoEnrichOnSync:
            snapshot.settings.autoEnrichOnSync ?? existingSettings.autoEnrichOnSync,
          syncCheckpoints: {
            ...(existingSettings.syncCheckpoints ?? {}),
            ...(snapshot.settings.syncCheckpoints ?? {}),
          },
        };
        await this.appRepo.saveSettings(tx, mergedSettings);
      });

      const checkpoints = Object.values(snapshot.settings.syncCheckpoints ?? {});
      for (let i = 0; i < checkpoints.length; i++) {
        const cp = checkpoints[i];
        try {
          await this.txManager.withSavepoint(tx, `mig_cp_${i}`, async () => {
            if (!cp?.username?.trim()) {
              throw new Error('Legacy sync checkpoint is missing username.');
            }
            await this.syncRepo.advanceCheckpoint(tx, {
              provider: 'listenbrainz',
              accountKey: cp.username,
              newestTs: cp.newestTs ?? null,
              oldestTs: cp.oldestTs ?? null,
              historyExhausted: Boolean(cp.historyExhausted),
              cursorMetadata: { migratedFromLegacy: true },
            });
            migratedCounts.syncCheckpoints++;
          });
        } catch (err) {
          await recordDeadLetter(
            tx,
            'sync_checkpoint',
            cp?.username ?? `idx:${i}`,
            err instanceof Error ? err.message : String(err),
            cp
          );
        }
      }

      // 2. Artists (dependency root for albums/tracks/normalized_scrobbles)
      for (let i = 0; i < snapshot.artists.length; i++) {
        const artist = snapshot.artists[i];
        const legacyArtistId = artist?.id || `artist:${i}`;
        try {
          await this.txManager.withSavepoint(tx, `mig_artist_${i}`, async () => {
            if (!artist?.name?.trim()) {
              throw new Error('Artist name is empty.');
            }
            const cleanMbid = artist.mbid?.trim() || null;
            let canonicalId: string | null = null;

            if (cleanMbid) {
              canonicalId = await this.entityRepo.findEntityUuidByExternalId(
                tx,
                'musicbrainz',
                'artist',
                cleanMbid
              );
            }

            if (!canonicalId) {
              const targetUuid = ensureValidUuid(artist.id);
              const existingByUuid = await this.entityRepo.getArtistById(tx, targetUuid);
              if (existingByUuid) {
                canonicalId = existingByUuid.id;
                skippedDuplicates++;
              } else {
                const areaRow = artist.area?.trim()
                  ? await this.entityRepo.upsertArea(tx, artist.area.trim())
                  : null;
                const mainGenreRow = artist.mainGenre?.trim()
                  ? await this.entityRepo.upsertGenre(tx, artist.mainGenre.trim(), true, null)
                  : null;
                const subGenreRow = artist.subGenre?.trim()
                  ? await this.entityRepo.upsertGenre(
                      tx,
                      artist.subGenre.trim(),
                      false,
                      mainGenreRow?.id ?? null
                    )
                  : null;

                const created = await this.entityRepo.createArtist(tx, {
                  id: targetUuid,
                  canonicalName: artist.name.trim(),
                  metadataStatus: artist.metadataStatus ?? 'Pending',
                  areaId: areaRow?.id ?? null,
                  areaName: areaRow?.name ?? artist.area ?? null,
                  mainGenreId: mainGenreRow?.id ?? null,
                  subGenreId: subGenreRow?.id ?? null,
                  mainGenreName: mainGenreRow?.name ?? artist.mainGenre ?? null,
                  subGenreName: subGenreRow?.name ?? artist.subGenre ?? null,
                  tags: artist.tags ?? [],
                  imageUrl: artist.imageUrl ?? null,
                  imageWideUrl: artist.imageWideUrl ?? null,
                  imageCheckedAt: artist.imageCheckedAt ?? null,
                });
                canonicalId = created.id;
                migratedCounts.artists++;

                if (mainGenreRow) {
                  await this.entityRepo.linkArtistGenre(tx, {
                    artistId: canonicalId,
                    genreId: mainGenreRow.id,
                    isPrimary: true,
                    sourceProvider: 'legacy_migration',
                  });
                }
                if (subGenreRow) {
                  await this.entityRepo.linkArtistGenre(tx, {
                    artistId: canonicalId,
                    genreId: subGenreRow.id,
                    isPrimary: false,
                    sourceProvider: 'legacy_migration',
                  });
                }
                if (artist.area || artist.mainGenre || artist.imageUrl) {
                  await this.metadataRepo.recordWithProvenance(tx, {
                    entityType: 'artist',
                    entityId: canonicalId,
                    provider: 'legacy_migration',
                    externalId: cleanMbid,
                    metadataVersion: 'legacy-v1',
                    enrichmentStatus: artist.metadataStatus ?? 'Pending',
                    attributes: {
                      area: artist.area ?? null,
                      mainGenre: artist.mainGenre ?? null,
                      subGenre: artist.subGenre ?? null,
                      tags: artist.tags ?? [],
                      imageUrl: artist.imageUrl ?? null,
                    },
                  });
                }
              }
            } else {
              const existingByUuid = await this.entityRepo.getArtistById(tx, canonicalId);
              if (
                existingByUuid &&
                existingByUuid.normalized_name !== normalizeEntityName(artist.name)
              ) {
                conflicts.push({
                  domain: 'artist',
                  legacyId: legacyArtistId,
                  reason: `MBID ${cleanMbid} maps to existing artist "${existingByUuid.canonical_name}" (${canonicalId}), differing from legacy "${artist.name}".`,
                });
              } else {
                skippedDuplicates++;
              }
            }

            if (cleanMbid && canonicalId) {
              const prevExt = await this.entityRepo.findEntityUuidByExternalId(
                tx,
                'musicbrainz',
                'artist',
                cleanMbid
              );
              await this.entityRepo.linkExternalId(tx, {
                provider: 'musicbrainz',
                entityType: 'artist',
                externalId: cleanMbid,
                entityUuid: canonicalId,
                isPrimary: true,
              });
              if (!prevExt) migratedCounts.externalEntityIds++;
            }

            if (artist.id && canonicalId) {
              artistIdMap.set(artist.id, canonicalId);
            }
          });
        } catch (err) {
          await recordDeadLetter(
            tx,
            'artist',
            legacyArtistId,
            err instanceof Error ? err.message : String(err),
            artist
          );
        }
      }

      // 3. Albums
      for (let i = 0; i < snapshot.albums.length; i++) {
        const album = snapshot.albums[i];
        const legacyAlbumId = album?.id || `album:${i}`;
        try {
          await this.txManager.withSavepoint(tx, `mig_album_${i}`, async () => {
            if (!album?.title?.trim()) {
              throw new Error('Album title is empty.');
            }
            const resolvedArtistId = album.artistId
              ? artistIdMap.get(album.artistId) ?? null
              : null;
            const cleanMbid = album.mbid?.trim() || null;
            let canonicalId: string | null = null;

            if (cleanMbid) {
              canonicalId = await this.entityRepo.findEntityUuidByExternalId(
                tx,
                'musicbrainz',
                'release',
                cleanMbid
              );
            }

            if (!canonicalId) {
              const targetUuid = ensureValidUuid(album.id);
              const existingByUuid = await this.entityRepo.getAlbumById(tx, targetUuid);
              if (existingByUuid) {
                canonicalId = existingByUuid.id;
                skippedDuplicates++;
              } else {
                const mainGenreRow = album.mainGenre?.trim()
                  ? await this.entityRepo.upsertGenre(tx, album.mainGenre.trim(), true, null)
                  : null;
                const subGenreRow = album.subGenre?.trim()
                  ? await this.entityRepo.upsertGenre(
                      tx,
                      album.subGenre.trim(),
                      false,
                      mainGenreRow?.id ?? null
                    )
                  : null;

                const created = await this.entityRepo.createAlbum(tx, {
                  id: targetUuid,
                  title: album.title.trim(),
                  artistId: resolvedArtistId,
                  metadataStatus: album.metadataStatus ?? 'Pending',
                  releaseYear: album.releaseYear ?? null,
                  mainGenreId: mainGenreRow?.id ?? null,
                  subGenreId: subGenreRow?.id ?? null,
                  mainGenreName: mainGenreRow?.name ?? album.mainGenre ?? null,
                  subGenreName: subGenreRow?.name ?? album.subGenre ?? null,
                  coverArtUrl: album.coverArtUrl ?? null,
                  coverArtCheckedAt: album.coverArtCheckedAt ?? null,
                });
                canonicalId = created.id;
                migratedCounts.albums++;
              }
            } else {
              skippedDuplicates++;
            }

            if (cleanMbid && canonicalId) {
              const prevExt = await this.entityRepo.findEntityUuidByExternalId(
                tx,
                'musicbrainz',
                'release',
                cleanMbid
              );
              await this.entityRepo.linkExternalId(tx, {
                provider: 'musicbrainz',
                entityType: 'release',
                externalId: cleanMbid,
                entityUuid: canonicalId,
                isPrimary: true,
              });
              if (!prevExt) migratedCounts.externalEntityIds++;
            }

            if (album.id && canonicalId) {
              albumIdMap.set(album.id, canonicalId);
            }
          });
        } catch (err) {
          await recordDeadLetter(
            tx,
            'album',
            legacyAlbumId,
            err instanceof Error ? err.message : String(err),
            album
          );
        }
      }

      // 4. Tracks
      for (let i = 0; i < snapshot.tracks.length; i++) {
        const track = snapshot.tracks[i];
        const legacyTrackId = track?.id || `track:${i}`;
        try {
          await this.txManager.withSavepoint(tx, `mig_track_${i}`, async () => {
            if (!track?.title?.trim()) {
              throw new Error('Track title is empty.');
            }
            const resolvedArtistId = track.artistId
              ? artistIdMap.get(track.artistId) ?? null
              : null;
            const resolvedAlbumId = track.albumId
              ? albumIdMap.get(track.albumId) ?? null
              : null;
            const cleanTitle = track.title.trim();
            const normTitle = normalizeEntityName(cleanTitle);
            const cleanMbid = track.mbid?.trim() || null;
            let canonicalId: string | null = null;
            let createdTrackInIteration = false;

            const lockKeys = [
              `track:name:${resolvedArtistId ?? 'null'}:${normTitle}`,
              ...(cleanMbid ? [`track:mbid:musicbrainz:${cleanMbid}`] : []),
            ].sort();
            for (const key of lockKeys) {
              await this.entityRepo.acquireTransactionLock(tx, key);
            }

            if (cleanMbid) {
              canonicalId = await this.entityRepo.findEntityUuidByExternalId(
                tx,
                'musicbrainz',
                'recording',
                cleanMbid
              );
            }

            if (!canonicalId) {
              const candidates = await this.entityRepo.findTracksByArtistAndTitle(
                tx,
                resolvedArtistId,
                normTitle
              );
              if (cleanMbid) {
                // Safe reconciliation: only attach MBID to a same-artist/title track with NO MBID yet.
                for (const candidate of candidates) {
                  const existingMbid = await this.entityRepo.findExternalIdForEntity(
                    tx,
                    'musicbrainz',
                    'recording',
                    candidate.id
                  );
                  if (!existingMbid) {
                    canonicalId = candidate.id;
                    break;
                  }
                }
              } else if (candidates.length > 0) {
                canonicalId = candidates[0].id;
              }
            }

            if (!canonicalId) {
              const targetUuid = ensureValidUuid(track.id);
              const existingByUuid = await this.entityRepo.getTrackById(tx, targetUuid);
              if (existingByUuid) {
                canonicalId = existingByUuid.id;
                skippedDuplicates++;
              } else {
                const created = await this.entityRepo.createTrack(tx, {
                  id: targetUuid,
                  title: cleanTitle,
                  artistId: resolvedArtistId,
                  albumId: resolvedAlbumId,
                  metadataStatus: track.metadataStatus ?? 'Pending',
                });
                canonicalId = created.id;
                createdTrackInIteration = true;
                migratedCounts.tracks++;
              }
            } else {
              skippedDuplicates++;
            }

            if (cleanMbid && canonicalId) {
              const prevExt = await this.entityRepo.findEntityUuidByExternalId(
                tx,
                'musicbrainz',
                'recording',
                cleanMbid
              );
              const link = await this.entityRepo.linkExternalId(tx, {
                provider: 'musicbrainz',
                entityType: 'recording',
                externalId: cleanMbid,
                entityUuid: canonicalId,
                isPrimary: true,
              });
              if (link.entity_uuid !== canonicalId) {
                const winningTrack = await this.entityRepo.getTrackById(tx, link.entity_uuid);
                if (!winningTrack) {
                  throw new Error(
                    `External recording ID "${cleanMbid}" is already linked to ${link.entity_uuid}, which does not exist in tracks.`
                  );
                }
                if (createdTrackInIteration) {
                  await this.entityRepo.deleteTrackById(tx, canonicalId);
                  migratedCounts.tracks--;
                }
                canonicalId = winningTrack.id;
              } else if (!prevExt) {
                migratedCounts.externalEntityIds++;
              }
            }

            if (track.id && canonicalId) {
              trackIdMap.set(track.id, canonicalId);
            }
          });
        } catch (err) {
          await recordDeadLetter(
            tx,
            'track',
            legacyTrackId,
            err instanceof Error ? err.message : String(err),
            track
          );
        }
      }

      // 5. Raw Scrobbles
      const normStatusByRawId = new Map(
        snapshot.normalizedScrobbles.map((n) => [n.rawScrobbleId, n])
      );
      const migBatch = await this.listeningRepo.createIngestionBatch(tx, {
        sourceId: 'listenbrainz',
        batchType: 'legacy_migration',
        sourceLabel: sourceKey,
        submittedCount: snapshot.rawScrobbles.length,
        metadata: { runId, dryRun },
      });

      for (let i = 0; i < snapshot.rawScrobbles.length; i++) {
        const raw = snapshot.rawScrobbles[i];
        const legacyRawId = raw?.id || `raw:${i}`;
        try {
          await this.txManager.withSavepoint(tx, `mig_raw_${i}`, async () => {
            if (!raw?.sourceId || !raw?.rawPayload || typeof raw.rawPayload !== 'object') {
              throw new Error('Legacy raw scrobble missing sourceId or rawPayload.');
            }
            const targetRawUuid = ensureValidUuid(raw.id);
            const existingById = await this.listeningRepo.getRawScrobbleById(tx, targetRawUuid);
            if (existingById) {
              rawIdMap.set(raw.id, existingById.id);
              skippedDuplicates++;
              return;
            }

            const linkedNorm = normStatusByRawId.get(raw.id);
            const insertRes = await this.listeningRepo.insertRawScrobble(tx, {
              id: targetRawUuid,
              ingestionBatchId: migBatch.id,
              sourceId: raw.sourceId,
              sourceEventId: raw.sourceScrobbleId ?? null,
              rawPayload: raw.rawPayload,
              receivedAt: raw.ingestedAt || new Date().toISOString(),
              listenedAtHint: linkedNorm?.listenedAtUtc ?? null,
            });

            if (insertRes.inserted && insertRes.row) {
              rawIdMap.set(raw.id, insertRes.row.id);
              migratedCounts.rawScrobbles++;
            } else if (insertRes.row) {
              rawIdMap.set(raw.id, insertRes.row.id);
              const incomingHash = computePayloadSha256(raw.rawPayload);
              if (insertRes.row.payload_hash && insertRes.row.payload_hash !== incomingHash) {
                conflicts.push({
                  domain: 'raw_scrobble',
                  legacyId: legacyRawId,
                  reason: `Duplicate source_event_id="${raw.sourceScrobbleId}" matched existing row ${insertRes.row.id} with differing payload_hash.`,
                });
              } else {
                skippedDuplicates++;
              }
            } else {
              throw new Error(`Unable to insert or resolve raw scrobble payload hash=${computePayloadSha256(raw.rawPayload)}`);
            }
          });
        } catch (err) {
          await recordDeadLetter(
            tx,
            'raw_scrobble',
            legacyRawId,
            err instanceof Error ? err.message : String(err),
            raw
          );
        }
      }

      // 6. Normalized Scrobbles
      for (let i = 0; i < snapshot.normalizedScrobbles.length; i++) {
        const norm = snapshot.normalizedScrobbles[i];
        const legacyNormId = norm?.id || `norm:${i}`;
        try {
          await this.txManager.withSavepoint(tx, `mig_norm_${i}`, async () => {
            if (!norm?.rawScrobbleId || !norm?.trackName?.trim() || !norm?.artistName?.trim() || !norm?.listenedAtUtc) {
              throw new Error('Normalized scrobble missing required fields (rawScrobbleId/trackName/artistName/listenedAtUtc).');
            }
            const resolvedRawId =
              rawIdMap.get(norm.rawScrobbleId) ??
              (await this.listeningRepo.getRawScrobbleById(tx, ensureValidUuid(norm.rawScrobbleId)))?.id ??
              null;

            if (!resolvedRawId) {
              throw new Error(`Orphan normalized scrobble: raw_scrobble_id=${norm.rawScrobbleId} missing.`);
            }

            // Ensure resolved artist/album/track foreign keys exist if legacy IDs existed
            let resolvedArtistId = norm.artistId ? artistIdMap.get(norm.artistId) ?? null : null;
            if (!resolvedArtistId && norm.artistName) {
              const found = await this.entityRepo.findArtistsByNormalizedName(
                tx,
                normalizeEntityName(norm.artistName)
              );
              resolvedArtistId = found[0]?.id ?? null;
            }
            const resolvedAlbumId = norm.albumId ? albumIdMap.get(norm.albumId) ?? null : null;
            let resolvedTrackId = norm.trackId ? trackIdMap.get(norm.trackId) ?? null : null;
            if (!resolvedTrackId && norm.trackId && UUID_REGEX.test(norm.trackId.trim())) {
              const existingTrack = await this.entityRepo.getTrackById(
                tx,
                norm.trackId.trim().toLowerCase()
              );
              resolvedTrackId = existingTrack?.id ?? null;
            }
            const cleanRecMbid = norm.recordingMbid?.trim() || null;
            if (!resolvedTrackId && cleanRecMbid) {
              const mbidTrackUuid = await this.entityRepo.findEntityUuidByExternalId(
                tx,
                'musicbrainz',
                'recording',
                cleanRecMbid
              );
              if (mbidTrackUuid) {
                const existingTrack = await this.entityRepo.getTrackById(tx, mbidTrackUuid);
                resolvedTrackId = existingTrack?.id ?? null;
              }
            }
            if (!resolvedTrackId && resolvedArtistId && norm.trackName) {
              const trackCandidates = await this.entityRepo.findTracksByArtistAndTitle(
                tx,
                resolvedArtistId,
                normalizeEntityName(norm.trackName)
              );
              if (cleanRecMbid) {
                const unlinked: typeof trackCandidates = [];
                for (const candidate of trackCandidates) {
                  const existingMbid = await this.entityRepo.findExternalIdForEntity(
                    tx,
                    'musicbrainz',
                    'recording',
                    candidate.id
                  );
                  if (!existingMbid) unlinked.push(candidate);
                }
                if (unlinked.length === 1) {
                  resolvedTrackId = unlinked[0].id;
                } else if (unlinked.length > 1) {
                  conflicts.push({
                    domain: 'normalized_scrobble',
                    legacyId: legacyNormId,
                    reason: `Missing/unmapped trackId and ${unlinked.length} unlinked track candidates match artist=${resolvedArtistId}, title="${norm.trackName}". Leaving track_id NULL to avoid misattribution.`,
                  });
                }
              } else if (trackCandidates.length === 1) {
                resolvedTrackId = trackCandidates[0].id;
              } else if (trackCandidates.length > 1) {
                conflicts.push({
                  domain: 'normalized_scrobble',
                  legacyId: legacyNormId,
                  reason: `Missing/unmapped trackId and ${trackCandidates.length} track candidates match artist=${resolvedArtistId}, title="${norm.trackName}" without recordingMbid. Leaving track_id NULL to avoid misattribution.`,
                });
              }
            }

            const existingNorm = await tx.query<{ id: string }>(
              `SELECT id FROM normalized_scrobbles WHERE raw_scrobble_id = $1 LIMIT 1;`,
              [resolvedRawId]
            );
            const alreadyPresent = existingNorm.rows.length > 0;

            const areaRow = norm.area?.trim()
              ? await this.entityRepo.upsertArea(tx, norm.area.trim())
              : null;
            const mainGenreRow = norm.mainGenre?.trim()
              ? await this.entityRepo.upsertGenre(tx, norm.mainGenre.trim(), true, null)
              : null;
            const subGenreRow = norm.subGenre?.trim()
              ? await this.entityRepo.upsertGenre(
                  tx,
                  norm.subGenre.trim(),
                  false,
                  mainGenreRow?.id ?? null
                )
              : null;

            await this.listeningRepo.upsertNormalizedScrobble(tx, {
              id: ensureValidUuid(norm.id),
              rawScrobbleId: resolvedRawId,
              sourceId: norm.sourceId,
              artistId: resolvedArtistId,
              albumId: resolvedAlbumId,
              trackId: resolvedTrackId,
              artistName: norm.artistName.trim(),
              albumName: norm.albumName?.trim() || null,
              trackName: norm.trackName.trim(),
              listenedAtUtc: norm.listenedAtUtc,
              originalTimestamp: norm.originalTimestamp || norm.listenedAtUtc,
              normalizedAt: norm.normalizedAt || new Date().toISOString(),
              normalizationVersion: 'legacy-migrated-v1',
              processingStatus: norm.processingStatus ?? 'Normalized',
              metadataStatus: norm.metadataStatus ?? 'Pending',
              releaseYear: norm.releaseYear ?? null,
              mainGenreId: mainGenreRow?.id ?? null,
              subGenreId: subGenreRow?.id ?? null,
              areaId: areaRow?.id ?? null,
              mainGenreName: norm.mainGenre ?? null,
              subGenreName: norm.subGenre ?? null,
              areaName: norm.area ?? null,
              tags: norm.tags ?? [],
              coverArtUrl: norm.coverArtUrl ?? null,
            });

            await this.listeningRepo.updateRawOperationalStatus(
              tx,
              resolvedRawId,
              norm.processingStatus === 'Error'
                ? 'Error'
                : norm.processingStatus === 'Unprocessed'
                ? 'Unprocessed'
                : 'Normalized',
              null
            );

            if (alreadyPresent) {
              skippedDuplicates++;
            } else {
              migratedCounts.normalizedScrobbles++;
            }
          });
        } catch (err) {
          await recordDeadLetter(
            tx,
            'normalized_scrobble',
            legacyNormId,
            err instanceof Error ? err.message : String(err),
            norm
          );
        }
      }

      await this.listeningRepo.completeIngestionBatch(tx, migBatch.id, {
        status: deadLetters.length > 0 ? 'partial' : 'completed',
        insertedCount: migratedCounts.rawScrobbles,
        duplicateCount: skippedDuplicates,
        errorCount: deadLetters.length,
      });

      // 7. Sync Jobs
      for (let i = 0; i < snapshot.syncJobs.length; i++) {
        const job = snapshot.syncJobs[i];
        const legacyJobId = job?.id || `job:${i}`;
        try {
          await this.txManager.withSavepoint(tx, `mig_job_${i}`, async () => {
            if (!job?.type || !job?.status) {
              throw new Error('Legacy sync job missing type or status.');
            }
            const jobId = ensureValidUuid(job.id);
            const exists = await this.syncRepo.getSyncJob(tx, jobId);
            if (exists) {
              skippedDuplicates++;
              return;
            }
            await tx.query(
              `INSERT INTO sync_jobs (
                 id, job_type, status, progress, processed_count, inserted_count,
                 duplicate_count, error_count, message, started_at, completed_at, updated_at
               ) VALUES (
                 $1, $2, $3, $4, $5, $6, $7, $8, $9, $10::timestamptz, $11::timestamptz, NOW()
               );`,
              [
                jobId,
                job.type,
                job.status,
                job.progress ?? 0,
                job.processedCount ?? 0,
                job.insertedCount ?? 0,
                job.duplicateCount ?? 0,
                job.errorCount ?? 0,
                job.message ?? '',
                job.startedAt || new Date().toISOString(),
                job.completedAt ?? null,
              ]
            );
            migratedCounts.syncJobs++;
          });
        } catch (err) {
          await recordDeadLetter(
            tx,
            'sync_job',
            legacyJobId,
            err instanceof Error ? err.message : String(err),
            job
          );
        }
      }

      // 8. Workspaces + Revisions
      for (let i = 0; i < snapshot.workspaces.length; i++) {
        const ws = snapshot.workspaces[i];
        const legacyWsId = ws?.id || `ws:${i}`;
        try {
          await this.txManager.withSavepoint(tx, `mig_ws_${i}`, async () => {
            if (!ws?.name) {
              throw new Error('Legacy workspace missing name.');
            }
            const wsId = ensureValidUuid(ws.id);
            const exists = await this.appRepo.getWorkspace(tx, wsId);
            if (exists) {
              skippedDuplicates++;
              return;
            }
            await this.appRepo.createWorkspace(tx, {
              id: wsId,
              name: ws.name,
              version: ws.version ?? 1,
              createdAt: ws.createdAt,
              updatedAt: ws.updatedAt,
              canvas: ws.canvas,
              blocks: ws.blocks ?? [],
            });
            migratedCounts.workspaces++;
          });
        } catch (err) {
          await recordDeadLetter(
            tx,
            'workspace',
            legacyWsId,
            err instanceof Error ? err.message : String(err),
            ws
          );
        }
      }

      // 9. Booklets + Revisions (if present)
      for (let i = 0; i < (snapshot.booklets?.length ?? 0); i++) {
        const doc = snapshot.booklets![i];
        const legacyBookletId = doc?.id || `booklet:${i}`;
        try {
          await this.txManager.withSavepoint(tx, `mig_booklet_${i}`, async () => {
            if (!doc?.period?.reportType || !doc?.period?.year) {
              throw new Error('Legacy booklet document missing period.');
            }
            await this.appRepo.saveBookletWithRevision(tx, {
              ...doc,
              id: ensureValidUuid(doc.id),
            });
            migratedCounts.booklets++;
          });
        } catch (err) {
          await recordDeadLetter(
            tx,
            'booklet',
            legacyBookletId,
            err instanceof Error ? err.message : String(err),
            doc
          );
        }
      }
    };

    if (dryRun) {
      await this.txManager.withTransaction(async (tx) => {
        await this.txManager.withSavepoint(tx, 'dry_run_migration', async () => {
          await runMigrationBody(tx);
          throw new Error('__DRY_RUN_ROLLBACK__');
        }).catch((err) => {
          if (err instanceof Error && err.message === '__DRY_RUN_ROLLBACK__') {
            return;
          }
          throw err;
        });
      });
    } else {
      await this.txManager.withTransaction(async (tx) => {
        await runMigrationBody(tx);
      });
    }

    const completedAt = new Date().toISOString();
    const status: LegacyMigrationReport['status'] =
      deadLetters.length > 0 ? 'completed_with_errors' : 'completed';

    const report: LegacyMigrationReport = {
      runId,
      sourceKey,
      dryRun,
      startedAt,
      completedAt,
      status,
      sourceCounts,
      migratedCounts,
      skippedDuplicates,
      conflictCount: conflicts.length,
      conflicts,
      deadLetterCount: deadLetters.length,
      deadLetters,
    };

    if (!dryRun) {
      await this.connection.query(
        `UPDATE legacy_migration_runs
         SET status = $2,
             report = $3::jsonb,
             errors = $4::jsonb,
             completed_at = $5::timestamptz
         WHERE id = $1;`,
        [runId, status, JSON.stringify(report), JSON.stringify(deadLetters), completedAt]
      );
    }

    return report;
  }
}
