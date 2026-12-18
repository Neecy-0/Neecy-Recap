import { v4 as uuidv4 } from 'uuid';
import type {
  DbQueryable,
  MediaAssetLinkRow,
  StorageAssetRole,
  StorageObjectRow,
} from '../types.ts';

export interface RegisterR2ObjectInput {
  bucket: string;
  objectKey: string;
  contentType: string;
  fileSize: number;
  checksumSha256: string;
  assetRole: StorageAssetRole | string;
  metadata?: Record<string, unknown>;
}

/**
 * Stores ONLY Cloudflare R2 object metadata and entity relationships in Neon PostgreSQL.
 * Binary assets live exclusively in R2 and are never stored in JSONB or auto-deleted on DB changes.
 */
export class StorageRepository {
  public async registerStorageObject(
    db: DbQueryable,
    input: RegisterR2ObjectInput
  ): Promise<StorageObjectRow> {
    if ('binaryData' in (input.metadata ?? {}) || 'base64' in (input.metadata ?? {})) {
      throw new Error('Binary payloads must be stored in Cloudflare R2, not in PostgreSQL JSONB.');
    }

    const res = await db.query<StorageObjectRow>(
      `INSERT INTO storage_objects (
         id, provider, bucket, object_key, content_type, file_size,
         checksum_sha256, asset_role, metadata, is_deleted_soft, created_at
       ) VALUES ($1, 'cloudflare_r2', $2, $3, $4, $5, $6, $7, $8::jsonb, FALSE, NOW())
       ON CONFLICT (bucket, object_key) DO UPDATE
         SET content_type = EXCLUDED.content_type,
             file_size = EXCLUDED.file_size,
             checksum_sha256 = EXCLUDED.checksum_sha256,
             asset_role = EXCLUDED.asset_role,
             metadata = storage_objects.metadata || EXCLUDED.metadata
       RETURNING *;`,
      [
        uuidv4(),
        input.bucket.trim(),
        input.objectKey.trim(),
        input.contentType.trim(),
        Math.max(0, Math.floor(input.fileSize)),
        input.checksumSha256.trim().toLowerCase(),
        input.assetRole,
        JSON.stringify(input.metadata ?? {}),
      ]
    );
    return res.rows[0];
  }

  public async linkMediaAsset(
    db: DbQueryable,
    input: {
      storageObjectId: string;
      entityType: MediaAssetLinkRow['entity_type'];
      entityId: string;
      assetRole: StorageAssetRole | string;
      isPrimary?: boolean;
    }
  ): Promise<MediaAssetLinkRow> {
    const res = await db.query<MediaAssetLinkRow>(
      `INSERT INTO media_asset_links (
         id, storage_object_id, entity_type, entity_id, asset_role, is_primary, created_at
       ) VALUES ($1, $2, $3, $4, $5, $6, NOW())
       ON CONFLICT (storage_object_id, entity_type, entity_id, asset_role) DO UPDATE
         SET is_primary = media_asset_links.is_primary OR EXCLUDED.is_primary
       RETURNING *;`,
      [
        uuidv4(),
        input.storageObjectId,
        input.entityType,
        input.entityId,
        input.assetRole,
        input.isPrimary ?? true,
      ]
    );
    return res.rows[0];
  }

  public async listAssetsForEntity(
    db: DbQueryable,
    entityType: MediaAssetLinkRow['entity_type'],
    entityId: string
  ): Promise<Array<StorageObjectRow & { link_role: string; is_primary: boolean }>> {
    const res = await db.query<StorageObjectRow & { link_role: string; is_primary: boolean }>(
      `SELECT s.*, l.asset_role AS link_role, l.is_primary
       FROM media_asset_links l
       JOIN storage_objects s ON s.id = l.storage_object_id
       WHERE l.entity_type = $1 AND l.entity_id = $2 AND s.is_deleted_soft = FALSE
       ORDER BY l.is_primary DESC, s.created_at DESC;`,
      [entityType, entityId]
    );
    return res.rows;
  }

  /**
   * Unlinks metadata reference without issuing any deletion against R2 storage_objects.
   */
  public async unlinkAssetReferenceOnly(
    db: DbQueryable,
    entityType: MediaAssetLinkRow['entity_type'],
    entityId: string,
    storageObjectId: string
  ): Promise<number> {
    const res = await db.query(
      `DELETE FROM media_asset_links
       WHERE entity_type = $1 AND entity_id = $2 AND storage_object_id = $3;`,
      [entityType, entityId, storageObjectId]
    );
    return res.rowCount ?? 0;
  }
}
