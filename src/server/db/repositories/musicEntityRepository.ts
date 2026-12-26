import { v4 as uuidv4 } from 'uuid';
import type { MetadataStatus } from '../../../shared/types.ts';
import {
  ExternalEntityIdentityError,
  resolveExternalEntityTargetTable,
  validateExternalEntityLinkShape,
} from '../externalEntityPolicy.ts';
import type {
  AlbumRow,
  AreaRow,
  ArtistRow,
  DbQueryable,
  ExternalEntityIdRow,
  ExternalEntityType,
  GenreRow,
  TrackRow,
} from '../types.ts';

export function normalizeEntityName(value: string): string {
  return value.normalize('NFC').trim().replace(/\s+/g, ' ').toLowerCase();
}

export class MusicEntityRepository {
  public async upsertArea(db: DbQueryable, name: string, isoCode?: string | null): Promise<AreaRow> {
    const clean = name.trim();
    const norm = normalizeEntityName(clean);
    const res = await db.query<AreaRow>(
      `INSERT INTO areas (id, name, normalized_name, iso_code, created_at)
       VALUES ($1, $2, $3, $4, NOW())
       ON CONFLICT (normalized_name) DO UPDATE
         SET iso_code = COALESCE(areas.iso_code, EXCLUDED.iso_code)
       RETURNING *;`,
      [uuidv4(), clean, norm, isoCode ?? null]
    );
    return res.rows[0];
  }

  public async upsertGenre(
    db: DbQueryable,
    name: string,
    isMainGenre: boolean,
    parentGenreId?: string | null
  ): Promise<GenreRow> {
    const clean = name.trim();
    const norm = normalizeEntityName(clean);
    const res = await db.query<GenreRow>(
      `INSERT INTO genres (id, name, normalized_name, is_main_genre, parent_genre_id, created_at)
       VALUES ($1, $2, $3, $4, $5, NOW())
       ON CONFLICT (normalized_name) DO UPDATE
         SET is_main_genre = genres.is_main_genre OR EXCLUDED.is_main_genre,
             parent_genre_id = COALESCE(genres.parent_genre_id, EXCLUDED.parent_genre_id)
       RETURNING *;`,
      [uuidv4(), clean, norm, isMainGenre, parentGenreId ?? null]
    );
    return res.rows[0];
  }

  public async linkArtistGenre(
    db: DbQueryable,
    input: {
      artistId: string;
      genreId: string;
      weight?: number;
      isPrimary?: boolean;
      sourceProvider?: string | null;
    }
  ): Promise<void> {
    await db.query(
      `INSERT INTO artist_genres (artist_id, genre_id, weight, is_primary, source_provider)
       VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (artist_id, genre_id) DO UPDATE
         SET weight = GREATEST(artist_genres.weight, EXCLUDED.weight),
             is_primary = artist_genres.is_primary OR EXCLUDED.is_primary,
             source_provider = COALESCE(artist_genres.source_provider, EXCLUDED.source_provider);`,
      [
        input.artistId,
        input.genreId,
        input.weight ?? 1,
        input.isPrimary ?? false,
        input.sourceProvider ?? null,
      ]
    );
  }

  public async findEntityUuidByExternalId(
    db: DbQueryable,
    provider: string,
    entityType: ExternalEntityType,
    externalId: string
  ): Promise<string | null> {
    const res = await db.query<{ entity_uuid: string }>(
      `SELECT entity_uuid
       FROM external_entity_ids
       WHERE provider = $1 AND entity_type = $2 AND external_id = $3
       LIMIT 1;`,
      [provider, entityType, externalId.trim()]
    );
    return res.rows[0]?.entity_uuid ?? null;
  }

  /**
   * Validates the entity_type -> entity_uuid relationship before inserting or updating
   * an external identity. Existing links are never rewritten or removed here.
   */
  private async assertExternalEntityTargetExists(
    db: DbQueryable,
    entityType: string,
    entityUuid: string
  ): Promise<void> {
    const targetTable = resolveExternalEntityTargetTable(entityType);
    if (targetTable === 'artists') {
      const artist = await this.getArtistById(db, entityUuid);
      if (!artist) {
        throw new ExternalEntityIdentityError(
          `external_entity_ids.entity_uuid ${entityUuid} does not reference an existing artists row for entity_type "${entityType}".`
        );
      }
      return;
    }
    if (targetTable === 'albums') {
      const album = await this.getAlbumById(db, entityUuid);
      if (!album) {
        throw new ExternalEntityIdentityError(
          `external_entity_ids.entity_uuid ${entityUuid} does not reference an existing albums row for entity_type "${entityType}".`
        );
      }
      return;
    }
    const track = await this.getTrackById(db, entityUuid);
    if (!track) {
      throw new ExternalEntityIdentityError(
        `external_entity_ids.entity_uuid ${entityUuid} does not reference an existing tracks row for entity_type "${entityType}".`
      );
    }
  }

  public async linkExternalId(
    db: DbQueryable,
    input: {
      provider: string;
      entityType: ExternalEntityType;
      externalId: string;
      entityUuid: string;
      isPrimary?: boolean;
      confidence?: number;
    }
  ): Promise<ExternalEntityIdRow> {
    const validated = validateExternalEntityLinkShape({
      entityType: input.entityType,
      externalId: input.externalId,
      entityUuid: input.entityUuid,
    });

    // Reject links whose target row does not exist in the internal entity table.
    await this.assertExternalEntityTargetExists(db, validated.entityType, validated.entityUuid);

    const res = await db.query<ExternalEntityIdRow>(
      `INSERT INTO external_entity_ids (
         id, provider, entity_type, external_id, entity_uuid, is_primary, confidence, created_at, updated_at
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, NOW(), NOW())
       ON CONFLICT (provider, entity_type, external_id) DO UPDATE
         SET is_primary = CASE
               WHEN external_entity_ids.entity_uuid = EXCLUDED.entity_uuid
                 THEN external_entity_ids.is_primary OR EXCLUDED.is_primary
               ELSE external_entity_ids.is_primary
             END,
             updated_at = CASE
               WHEN external_entity_ids.entity_uuid = EXCLUDED.entity_uuid
                 THEN NOW()
               ELSE external_entity_ids.updated_at
             END
       RETURNING *;`,
      [
        uuidv4(),
        input.provider,
        validated.entityType,
        validated.externalId,
        validated.entityUuid,
        input.isPrimary ?? true,
        input.confidence ?? 1.0,
      ]
    );
    return res.rows[0];
  }

  public async findExternalIdForEntity(
    db: DbQueryable,
    provider: string,
    entityType: ExternalEntityType,
    entityUuid: string
  ): Promise<string | null> {
    const res = await db.query<{ external_id: string }>(
      `SELECT external_id
       FROM external_entity_ids
       WHERE provider = $1 AND entity_type = $2 AND entity_uuid = $3
       ORDER BY is_primary DESC, created_at ASC
       LIMIT 1;`,
      [provider, entityType, entityUuid]
    );
    return res.rows[0]?.external_id ?? null;
  }

  public async listAllExternalEntityIds(db: DbQueryable): Promise<ExternalEntityIdRow[]> {
    const res = await db.query<ExternalEntityIdRow>(`SELECT * FROM external_entity_ids;`);
    return res.rows;
  }

  public async getArtistById(db: DbQueryable, id: string): Promise<ArtistRow | null> {
    const res = await db.query<ArtistRow>(`SELECT * FROM artists WHERE id = $1 LIMIT 1;`, [id]);
    return res.rows[0] ?? null;
  }

  public async listArtistsByIds(db: DbQueryable, ids: string[]): Promise<ArtistRow[]> {
    if (ids.length === 0) return [];
    const res = await db.query<ArtistRow>(`SELECT * FROM artists WHERE id = ANY($1::uuid[]);`, [
      ids,
    ]);
    return res.rows;
  }

  public async findArtistsByNormalizedName(
    db: DbQueryable,
    normalizedName: string
  ): Promise<ArtistRow[]> {
    const res = await db.query<ArtistRow>(
      `SELECT * FROM artists WHERE normalized_name = $1 ORDER BY created_at ASC;`,
      [normalizedName]
    );
    return res.rows;
  }

  public async createArtist(
    db: DbQueryable,
    input: {
      id?: string;
      canonicalName: string;
      metadataStatus: MetadataStatus;
      areaId?: string | null;
      areaName?: string | null;
      mainGenreId?: string | null;
      subGenreId?: string | null;
      mainGenreName?: string | null;
      subGenreName?: string | null;
      tags?: string[];
      imageUrl?: string | null;
      imageWideUrl?: string | null;
      imageCheckedAt?: string | null;
    }
  ): Promise<ArtistRow> {
    const id = input.id || uuidv4();
    const clean = input.canonicalName.trim();
    const res = await db.query<ArtistRow>(
      `INSERT INTO artists (
         id, canonical_name, normalized_name, metadata_status,
         area_id, area_name, main_genre_id, sub_genre_id, main_genre_name, sub_genre_name,
         tags, image_url, image_wide_url, image_checked_at, created_at, updated_at
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11::jsonb, $12, $13, $14::timestamptz, NOW(), NOW())
       RETURNING *;`,
      [
        id,
        clean,
        normalizeEntityName(clean),
        input.metadataStatus,
        input.areaId ?? null,
        input.areaName ?? null,
        input.mainGenreId ?? null,
        input.subGenreId ?? null,
        input.mainGenreName ?? null,
        input.subGenreName ?? null,
        JSON.stringify(input.tags ?? []),
        input.imageUrl ?? null,
        input.imageWideUrl ?? null,
        input.imageCheckedAt ?? null,
      ]
    );
    return res.rows[0];
  }

  public async updateArtistAttributes(
    db: DbQueryable,
    artistId: string,
    patch: {
      metadataStatus?: MetadataStatus;
      areaId?: string | null;
      areaName?: string | null;
      mainGenreId?: string | null;
      subGenreId?: string | null;
      mainGenreName?: string | null;
      subGenreName?: string | null;
      tags?: string[];
      imageUrl?: string | null;
      imageWideUrl?: string | null;
      imageCheckedAt?: string | null;
    }
  ): Promise<void> {
    await db.query(
      `UPDATE artists
       SET metadata_status = COALESCE($2, metadata_status),
           area_id = COALESCE($3, area_id),
           area_name = COALESCE($4, area_name),
           main_genre_id = COALESCE($5, main_genre_id),
           sub_genre_id = COALESCE($6, sub_genre_id),
           main_genre_name = COALESCE($7, main_genre_name),
           sub_genre_name = COALESCE($8, sub_genre_name),
           tags = CASE WHEN $9::jsonb IS NOT NULL AND jsonb_array_length($9::jsonb) > 0 THEN $9::jsonb ELSE tags END,
           image_url = COALESCE($10, image_url),
           image_wide_url = COALESCE($11, image_wide_url),
           image_checked_at = COALESCE($12::timestamptz, image_checked_at),
           updated_at = NOW()
       WHERE id = $1;`,
      [
        artistId,
        patch.metadataStatus ?? null,
        patch.areaId ?? null,
        patch.areaName ?? null,
        patch.mainGenreId ?? null,
        patch.subGenreId ?? null,
        patch.mainGenreName ?? null,
        patch.subGenreName ?? null,
        patch.tags ? JSON.stringify(patch.tags) : null,
        patch.imageUrl ?? null,
        patch.imageWideUrl ?? null,
        patch.imageCheckedAt ?? null,
      ]
    );
  }

  public async getAlbumById(db: DbQueryable, id: string): Promise<AlbumRow | null> {
    const res = await db.query<AlbumRow>(`SELECT * FROM albums WHERE id = $1 LIMIT 1;`, [id]);
    return res.rows[0] ?? null;
  }

  public async findAlbumsByArtistAndTitle(
    db: DbQueryable,
    artistId: string | null,
    normalizedTitle: string
  ): Promise<AlbumRow[]> {
    if (artistId) {
      const res = await db.query<AlbumRow>(
        `SELECT * FROM albums WHERE artist_id = $1 AND normalized_title = $2 ORDER BY created_at ASC;`,
        [artistId, normalizedTitle]
      );
      return res.rows;
    }
    const res = await db.query<AlbumRow>(
      `SELECT * FROM albums WHERE artist_id IS NULL AND normalized_title = $1 ORDER BY created_at ASC;`,
      [normalizedTitle]
    );
    return res.rows;
  }

  public async createAlbum(
    db: DbQueryable,
    input: {
      id?: string;
      title: string;
      artistId: string | null;
      metadataStatus: MetadataStatus;
      releaseYear?: number | null;
      mainGenreId?: string | null;
      subGenreId?: string | null;
      mainGenreName?: string | null;
      subGenreName?: string | null;
      coverArtUrl?: string | null;
      coverArtCheckedAt?: string | null;
    }
  ): Promise<AlbumRow> {
    const id = input.id || uuidv4();
    const clean = input.title.trim();
    const res = await db.query<AlbumRow>(
      `INSERT INTO albums (
         id, title, normalized_title, artist_id, metadata_status,
         release_year, main_genre_id, sub_genre_id, main_genre_name, sub_genre_name,
         cover_art_url, cover_art_checked_at, created_at, updated_at
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12::timestamptz, NOW(), NOW())
       RETURNING *;`,
      [
        id,
        clean,
        normalizeEntityName(clean),
        input.artistId,
        input.metadataStatus,
        input.releaseYear ?? null,
        input.mainGenreId ?? null,
        input.subGenreId ?? null,
        input.mainGenreName ?? null,
        input.subGenreName ?? null,
        input.coverArtUrl ?? null,
        input.coverArtCheckedAt ?? null,
      ]
    );
    return res.rows[0];
  }

  public async updateAlbumAttributes(
    db: DbQueryable,
    albumId: string,
    patch: {
      metadataStatus?: MetadataStatus;
      releaseYear?: number | null;
      mainGenreId?: string | null;
      subGenreId?: string | null;
      mainGenreName?: string | null;
      subGenreName?: string | null;
      coverArtUrl?: string | null;
      coverArtCheckedAt?: string | null;
    }
  ): Promise<void> {
    await db.query(
      `UPDATE albums
       SET metadata_status = COALESCE($2, metadata_status),
           release_year = COALESCE($3, release_year),
           main_genre_id = COALESCE($4, main_genre_id),
           sub_genre_id = COALESCE($5, sub_genre_id),
           main_genre_name = COALESCE($6, main_genre_name),
           sub_genre_name = COALESCE($7, sub_genre_name),
           cover_art_url = COALESCE($8, cover_art_url),
           cover_art_checked_at = COALESCE($9::timestamptz, cover_art_checked_at),
           updated_at = NOW()
       WHERE id = $1;`,
      [
        albumId,
        patch.metadataStatus ?? null,
        patch.releaseYear ?? null,
        patch.mainGenreId ?? null,
        patch.subGenreId ?? null,
        patch.mainGenreName ?? null,
        patch.subGenreName ?? null,
        patch.coverArtUrl ?? null,
        patch.coverArtCheckedAt ?? null,
      ]
    );
  }

  public async getTrackById(db: DbQueryable, id: string): Promise<TrackRow | null> {
    const res = await db.query<TrackRow>(`SELECT * FROM tracks WHERE id = $1 LIMIT 1;`, [id]);
    return res.rows[0] ?? null;
  }

  public async findTracksByArtistAndTitle(
    db: DbQueryable,
    artistId: string | null,
    normalizedTitle: string
  ): Promise<TrackRow[]> {
    if (artistId) {
      const res = await db.query<TrackRow>(
        `SELECT * FROM tracks WHERE artist_id = $1 AND normalized_title = $2 ORDER BY created_at ASC;`,
        [artistId, normalizedTitle]
      );
      return res.rows;
    }
    const res = await db.query<TrackRow>(
      `SELECT * FROM tracks WHERE artist_id IS NULL AND normalized_title = $1 ORDER BY created_at ASC;`,
      [normalizedTitle]
    );
    return res.rows;
  }

  public async createTrack(
    db: DbQueryable,
    input: {
      id?: string;
      title: string;
      artistId: string | null;
      albumId: string | null;
      metadataStatus: MetadataStatus;
    }
  ): Promise<TrackRow> {
    const id = input.id || uuidv4();
    const clean = input.title.trim();
    const res = await db.query<TrackRow>(
      `INSERT INTO tracks (
         id, title, normalized_title, artist_id, album_id, metadata_status, created_at, updated_at
       ) VALUES ($1, $2, $3, $4, $5, $6, NOW(), NOW())
       RETURNING *;`,
      [id, clean, normalizeEntityName(clean), input.artistId, input.albumId, input.metadataStatus]
    );
    return res.rows[0];
  }

  public async deleteTrackById(db: DbQueryable, id: string): Promise<boolean> {
    const res = await db.query(`DELETE FROM tracks WHERE id = $1;`, [id]);
    return (res.rowCount ?? 0) > 0;
  }

  public async acquireTransactionLock(db: DbQueryable, lockKey: string): Promise<void> {
    await db.query(`SELECT pg_advisory_xact_lock(hashtextextended($1, 0));`, [lockKey]);
  }

  public async listArtists(db: DbQueryable): Promise<ArtistRow[]> {
    const res = await db.query<ArtistRow>(`SELECT * FROM artists ORDER BY canonical_name ASC;`);
    return res.rows;
  }

  public async listAlbums(db: DbQueryable): Promise<AlbumRow[]> {
    const res = await db.query<AlbumRow>(`SELECT * FROM albums ORDER BY title ASC;`);
    return res.rows;
  }

  public async listTracks(db: DbQueryable): Promise<TrackRow[]> {
    const res = await db.query<TrackRow>(`SELECT * FROM tracks ORDER BY title ASC;`);
    return res.rows;
  }
}
