import type { MetadataStatus } from '../../../shared/types.ts';
import { deriveMainAndSubGenre } from '../../domain/genreClassifier.ts';
import {
  MusicEntityRepository,
  normalizeEntityName,
} from '../repositories/musicEntityRepository.ts';
import type { AlbumRow, ArtistRow, DbQueryable, TrackRow } from '../types.ts';

export interface ResolveArtistInput {
  name: string;
  mbid?: string | null;
  metadataStatus?: MetadataStatus;
  areaName?: string | null;
  mainGenre?: string | null;
  subGenre?: string | null;
  tags?: string[];
  imageUrl?: string | null;
  imageWideUrl?: string | null;
  imageCheckedAt?: string | null;
}

export interface ResolveAlbumInput {
  title: string;
  artistId: string | null;
  releaseMbid?: string | null;
  metadataStatus?: MetadataStatus;
  releaseYear?: number | null;
  mainGenre?: string | null;
  subGenre?: string | null;
  coverArtUrl?: string | null;
  coverArtCheckedAt?: string | null;
}

export interface ResolveTrackInput {
  title: string;
  artistId: string | null;
  albumId: string | null;
  recordingMbid?: string | null;
  metadataStatus?: MetadataStatus;
}

export class EntityResolutionService {
  constructor(private readonly entityRepo = new MusicEntityRepository()) {}

  private async ensureArea(db: DbQueryable, areaName?: string | null): Promise<{ areaId: string | null; areaName: string | null }> {
    const clean = areaName?.trim();
    if (!clean) return { areaId: null, areaName: null };
    const row = await this.entityRepo.upsertArea(db, clean);
    return { areaId: row.id, areaName: row.name };
  }

  private async ensureGenres(
    db: DbQueryable,
    mainGenre?: string | null,
    subGenre?: string | null,
    tags?: string[]
  ): Promise<{
    mainGenreId: string | null;
    subGenreId: string | null;
    mainGenreName: string | null;
    subGenreName: string | null;
  }> {
    let resolvedMain = mainGenre?.trim() || null;
    let resolvedSub = subGenre?.trim() || null;
    if (!resolvedMain && tags && tags.length > 0) {
      const derived = deriveMainAndSubGenre(tags.map((name) => ({ name })));
      resolvedMain = derived.mainGenre;
      resolvedSub = resolvedSub ?? derived.subGenre;
    }

    const mainRow = resolvedMain
      ? await this.entityRepo.upsertGenre(db, resolvedMain, true, null)
      : null;
    const subRow = resolvedSub
      ? await this.entityRepo.upsertGenre(db, resolvedSub, false, mainRow?.id ?? null)
      : null;

    return {
      mainGenreId: mainRow?.id ?? null,
      subGenreId: subRow?.id ?? null,
      mainGenreName: mainRow?.name ?? null,
      subGenreName: subRow?.name ?? null,
    };
  }

  /**
   * UUID-first resolution for artists.
   * Prevents merging two distinct artists with identical names when their MusicBrainz IDs differ.
   */
  public async resolveOrCreateArtist(
    db: DbQueryable,
    input: ResolveArtistInput
  ): Promise<{ artist: ArtistRow; externalMbid: string | null; created: boolean }> {
    const cleanName = input.name.trim();
    const normName = normalizeEntityName(cleanName);
    const cleanMbid = input.mbid?.trim() ? input.mbid.trim() : null;

    const areaInfo = await this.ensureArea(db, input.areaName);
    const genreInfo = await this.ensureGenres(db, input.mainGenre, input.subGenre, input.tags);

    let matched: ArtistRow | null = null;
    if (cleanMbid) {
      const uuid = await this.entityRepo.findEntityUuidByExternalId(
        db,
        'musicbrainz',
        'artist',
        cleanMbid
      );
      if (uuid) {
        matched = await this.entityRepo.getArtistById(db, uuid);
      }
    }

    if (!matched) {
      const candidates = await this.entityRepo.findArtistsByNormalizedName(db, normName);
      if (cleanMbid) {
        // Safe reconciliation: only attach MBID to an existing same-name artist that has NO MBID yet
        for (const candidate of candidates) {
          const existingMbid = await this.entityRepo.findExternalIdForEntity(
            db,
            'musicbrainz',
            'artist',
            candidate.id
          );
          if (!existingMbid) {
            matched = candidate;
            break;
          }
        }
      } else if (candidates.length > 0) {
        matched = candidates[0];
      }
    }

    if (matched) {
      if (cleanMbid) {
        await this.entityRepo.linkExternalId(db, {
          provider: 'musicbrainz',
          entityType: 'artist',
          externalId: cleanMbid,
          entityUuid: matched.id,
          isPrimary: true,
        });
      }

      const nextStatus: MetadataStatus =
        cleanMbid && matched.metadata_status === 'Pending'
          ? 'Available'
          : input.metadataStatus ?? matched.metadata_status;

      const needsPatch =
        (cleanMbid && matched.metadata_status === 'Pending') ||
        (areaInfo.areaName && !matched.area_name) ||
        (genreInfo.mainGenreName && !matched.main_genre_name) ||
        (genreInfo.subGenreName && !matched.sub_genre_name) ||
        (input.tags && input.tags.length > 0 && (!matched.tags || matched.tags.length === 0)) ||
        (input.imageUrl && !matched.image_url) ||
        (input.imageWideUrl && !matched.image_wide_url);

      if (needsPatch) {
        await this.entityRepo.updateArtistAttributes(db, matched.id, {
          metadataStatus: nextStatus,
          areaId: areaInfo.areaId,
          areaName: areaInfo.areaName,
          mainGenreId: genreInfo.mainGenreId,
          subGenreId: genreInfo.subGenreId,
          mainGenreName: genreInfo.mainGenreName,
          subGenreName: genreInfo.subGenreName,
          tags: input.tags,
          imageUrl: input.imageUrl ?? null,
          imageWideUrl: input.imageWideUrl ?? null,
          imageCheckedAt: input.imageCheckedAt ?? null,
        });
        matched = (await this.entityRepo.getArtistById(db, matched.id)) ?? matched;
      }

      if (genreInfo.mainGenreId) {
        await this.entityRepo.linkArtistGenre(db, {
          artistId: matched.id,
          genreId: genreInfo.mainGenreId,
          isPrimary: true,
          sourceProvider: cleanMbid ? 'musicbrainz' : 'inferred',
        });
      }
      if (genreInfo.subGenreId) {
        await this.entityRepo.linkArtistGenre(db, {
          artistId: matched.id,
          genreId: genreInfo.subGenreId,
          isPrimary: false,
          sourceProvider: cleanMbid ? 'musicbrainz' : 'inferred',
        });
      }

      const resolvedMbid =
        cleanMbid ??
        (await this.entityRepo.findExternalIdForEntity(db, 'musicbrainz', 'artist', matched.id));
      return { artist: matched, externalMbid: resolvedMbid, created: false };
    }

    const status =
      input.metadataStatus ?? (cleanMbid ? 'Available' : 'Pending');

    const created = await this.entityRepo.createArtist(db, {
      canonicalName: cleanName,
      metadataStatus: status,
      areaId: areaInfo.areaId,
      areaName: areaInfo.areaName,
      mainGenreId: genreInfo.mainGenreId,
      subGenreId: genreInfo.subGenreId,
      mainGenreName: genreInfo.mainGenreName,
      subGenreName: genreInfo.subGenreName,
      tags: input.tags ?? [],
      imageUrl: input.imageUrl ?? null,
      imageWideUrl: input.imageWideUrl ?? null,
      imageCheckedAt: input.imageCheckedAt ?? null,
    });

    if (cleanMbid) {
      await this.entityRepo.linkExternalId(db, {
        provider: 'musicbrainz',
        entityType: 'artist',
        externalId: cleanMbid,
        entityUuid: created.id,
        isPrimary: true,
      });
    }
    if (genreInfo.mainGenreId) {
      await this.entityRepo.linkArtistGenre(db, {
        artistId: created.id,
        genreId: genreInfo.mainGenreId,
        isPrimary: true,
        sourceProvider: cleanMbid ? 'musicbrainz' : 'inferred',
      });
    }
    if (genreInfo.subGenreId) {
      await this.entityRepo.linkArtistGenre(db, {
        artistId: created.id,
        genreId: genreInfo.subGenreId,
        isPrimary: false,
        sourceProvider: cleanMbid ? 'musicbrainz' : 'inferred',
      });
    }

    return { artist: created, externalMbid: cleanMbid, created: true };
  }

  public async resolveOrCreateAlbum(
    db: DbQueryable,
    input: ResolveAlbumInput
  ): Promise<{ album: AlbumRow; externalMbid: string | null; created: boolean }> {
    const cleanTitle = input.title.trim();
    const normTitle = normalizeEntityName(cleanTitle);
    const cleanMbid = input.releaseMbid?.trim() ? input.releaseMbid.trim() : null;
    const genreInfo = await this.ensureGenres(db, input.mainGenre, input.subGenre);

    let matched: AlbumRow | null = null;
    if (cleanMbid) {
      const uuid = await this.entityRepo.findEntityUuidByExternalId(
        db,
        'musicbrainz',
        'release',
        cleanMbid
      );
      if (uuid) {
        matched = await this.entityRepo.getAlbumById(db, uuid);
      }
    }

    if (!matched) {
      const candidates = await this.entityRepo.findAlbumsByArtistAndTitle(
        db,
        input.artistId,
        normTitle
      );
      if (cleanMbid) {
        for (const candidate of candidates) {
          const existingMbid = await this.entityRepo.findExternalIdForEntity(
            db,
            'musicbrainz',
            'release',
            candidate.id
          );
          if (!existingMbid) {
            matched = candidate;
            break;
          }
        }
      } else if (candidates.length > 0) {
        matched = candidates[0];
      }
    }

    if (matched) {
      if (cleanMbid) {
        await this.entityRepo.linkExternalId(db, {
          provider: 'musicbrainz',
          entityType: 'release',
          externalId: cleanMbid,
          entityUuid: matched.id,
          isPrimary: true,
        });
      }

      const needsPatch =
        (cleanMbid && matched.metadata_status === 'Pending') ||
        (input.releaseYear && !matched.release_year) ||
        (genreInfo.mainGenreName && !matched.main_genre_name) ||
        (genreInfo.subGenreName && !matched.sub_genre_name) ||
        (input.coverArtUrl && !matched.cover_art_url);

      if (needsPatch) {
        await this.entityRepo.updateAlbumAttributes(db, matched.id, {
          metadataStatus:
            cleanMbid && matched.metadata_status === 'Pending'
              ? 'Available'
              : input.metadataStatus ?? matched.metadata_status,
          releaseYear: input.releaseYear ?? null,
          mainGenreId: genreInfo.mainGenreId,
          subGenreId: genreInfo.subGenreId,
          mainGenreName: genreInfo.mainGenreName,
          subGenreName: genreInfo.subGenreName,
          coverArtUrl: input.coverArtUrl ?? null,
          coverArtCheckedAt: input.coverArtCheckedAt ?? null,
        });
        matched = (await this.entityRepo.getAlbumById(db, matched.id)) ?? matched;
      }

      const resolvedMbid =
        cleanMbid ??
        (await this.entityRepo.findExternalIdForEntity(db, 'musicbrainz', 'release', matched.id));
      return { album: matched, externalMbid: resolvedMbid, created: false };
    }

    const status = input.metadataStatus ?? (cleanMbid ? 'Available' : 'Pending');
    const created = await this.entityRepo.createAlbum(db, {
      title: cleanTitle,
      artistId: input.artistId,
      metadataStatus: status,
      releaseYear: input.releaseYear ?? null,
      mainGenreId: genreInfo.mainGenreId,
      subGenreId: genreInfo.subGenreId,
      mainGenreName: genreInfo.mainGenreName,
      subGenreName: genreInfo.subGenreName,
      coverArtUrl: input.coverArtUrl ?? null,
      coverArtCheckedAt: input.coverArtCheckedAt ?? null,
    });

    if (cleanMbid) {
      await this.entityRepo.linkExternalId(db, {
        provider: 'musicbrainz',
        entityType: 'release',
        externalId: cleanMbid,
        entityUuid: created.id,
        isPrimary: true,
      });
    }

    return { album: created, externalMbid: cleanMbid, created: true };
  }

  public async resolveOrCreateTrack(
    db: DbQueryable,
    input: ResolveTrackInput
  ): Promise<{ track: TrackRow; externalMbid: string | null; created: boolean }> {
    const cleanTitle = input.title.trim();
    const normTitle = normalizeEntityName(cleanTitle);
    const cleanMbid = input.recordingMbid?.trim() ? input.recordingMbid.trim() : null;

    // Acquire transaction-scoped advisory locks in deterministic sorted order to prevent
    // concurrent lookup-or-create races without deadlocks or premature UNIQUE constraints.
    const lockKeys = [
      `track:name:${input.artistId ?? 'null'}:${normTitle}`,
      ...(cleanMbid ? [`track:mbid:musicbrainz:${cleanMbid}`] : []),
    ].sort();
    for (const key of lockKeys) {
      await this.entityRepo.acquireTransactionLock(db, key);
    }

    let matched: TrackRow | null = null;
    if (cleanMbid) {
      const uuid = await this.entityRepo.findEntityUuidByExternalId(
        db,
        'musicbrainz',
        'recording',
        cleanMbid
      );
      if (uuid) {
        matched = await this.entityRepo.getTrackById(db, uuid);
      }
    }

    if (!matched) {
      const candidates = await this.entityRepo.findTracksByArtistAndTitle(
        db,
        input.artistId,
        normTitle
      );
      if (cleanMbid) {
        for (const candidate of candidates) {
          const existingMbid = await this.entityRepo.findExternalIdForEntity(
            db,
            'musicbrainz',
            'recording',
            candidate.id
          );
          if (!existingMbid) {
            matched = candidate;
            break;
          }
        }
      } else if (candidates.length > 0) {
        matched = candidates[0];
      }
    }

    if (matched) {
      if (cleanMbid) {
        const link = await this.entityRepo.linkExternalId(db, {
          provider: 'musicbrainz',
          entityType: 'recording',
          externalId: cleanMbid,
          entityUuid: matched.id,
          isPrimary: true,
        });
        if (link.entity_uuid !== matched.id) {
          const winningTrack = await this.entityRepo.getTrackById(db, link.entity_uuid);
          if (!winningTrack) {
            throw new Error(
              `External recording ID "${cleanMbid}" is already linked to ${link.entity_uuid}, which does not exist in tracks.`
            );
          }
          return { track: winningTrack, externalMbid: cleanMbid, created: false };
        }
      }
      const resolvedMbid =
        cleanMbid ??
        (await this.entityRepo.findExternalIdForEntity(db, 'musicbrainz', 'recording', matched.id));
      return { track: matched, externalMbid: resolvedMbid, created: false };
    }

    const status = input.metadataStatus ?? (cleanMbid ? 'Available' : 'Pending');
    const created = await this.entityRepo.createTrack(db, {
      title: cleanTitle,
      artistId: input.artistId,
      albumId: input.albumId,
      metadataStatus: status,
    });

    if (cleanMbid) {
      const link = await this.entityRepo.linkExternalId(db, {
        provider: 'musicbrainz',
        entityType: 'recording',
        externalId: cleanMbid,
        entityUuid: created.id,
        isPrimary: true,
      });
      if (link.entity_uuid !== created.id) {
        const winningTrack = await this.entityRepo.getTrackById(db, link.entity_uuid);
        if (!winningTrack) {
          throw new Error(
            `External recording ID "${cleanMbid}" is already linked to ${link.entity_uuid}, which does not exist in tracks.`
          );
        }
        await this.entityRepo.deleteTrackById(db, created.id);
        return { track: winningTrack, externalMbid: cleanMbid, created: false };
      }
    }

    return { track: created, externalMbid: cleanMbid, created: true };
  }
}
