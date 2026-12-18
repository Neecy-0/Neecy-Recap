import { v4 as uuidv4 } from 'uuid';
import type { MetadataStatus } from '../../../shared/types.ts';
import type {
  DbQueryable,
  EntityMetadataRow,
  MetadataProvenanceRow,
  MetadataRefreshLogRow,
} from '../types.ts';
import { METADATA_PROVIDER_PRIORITY } from '../types.ts';

export function getProviderPriority(provider: string): number {
  return METADATA_PROVIDER_PRIORITY[provider.toLowerCase()] ?? 200;
}

export interface RecordMetadataInput {
  entityType: 'artist' | 'album' | 'track';
  entityId: string;
  provider: string;
  externalId: string | null;
  metadataVersion: string;
  enrichmentStatus: MetadataStatus;
  attributes: Record<string, unknown>;
  sourcePayload?: Record<string, unknown> | null;
  rawPayloadRef?: string | null;
}

export class MetadataRepository {
  /**
   * Records provenance unconditionally, and applies entity_metadata updates only if the
   * incoming provider has priority >= existing active provider (no silent overwrites).
   */
  public async recordWithProvenance(
    db: DbQueryable,
    input: RecordMetadataInput
  ): Promise<{ applied: boolean; outcome: MetadataRefreshLogRow['outcome'] }> {
    const priority = getProviderPriority(input.provider);

    await db.query(
      `INSERT INTO metadata_provenance (
         id, entity_type, entity_id, provider, external_id, priority,
         retrieved_at, metadata_version, enrichment_status, source_payload, raw_payload_ref, created_at
       ) VALUES ($1, $2, $3, $4, $5, $6, NOW(), $7, $8, $9::jsonb, $10, NOW());`,
      [
        uuidv4(),
        input.entityType,
        input.entityId,
        input.provider,
        input.externalId,
        priority,
        input.metadataVersion,
        input.enrichmentStatus,
        input.sourcePayload ? JSON.stringify(input.sourcePayload) : null,
        input.rawPayloadRef ?? null,
      ]
    );

    const existingTop = await db.query<EntityMetadataRow>(
      `SELECT * FROM entity_metadata
       WHERE entity_type = $1 AND entity_id = $2
       ORDER BY priority_score DESC, updated_at DESC
       LIMIT 1;`,
      [input.entityType, input.entityId]
    );

    const highestExistingPriority = existingTop.rows[0]?.priority_score ?? -1;
    const outcome: MetadataRefreshLogRow['outcome'] =
      input.enrichmentStatus === 'Unavailable'
        ? 'unavailable'
        : input.enrichmentStatus === 'Error'
        ? 'error'
        : priority >= highestExistingPriority
        ? 'updated'
        : 'skipped_lower_priority';

    if (outcome === 'updated') {
      await db.query(
        `INSERT INTO entity_metadata (
           id, entity_type, entity_id, active_provider, priority_score,
           attributes, metadata_status, version, updated_at
         ) VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7, 1, NOW())
         ON CONFLICT (entity_type, entity_id, active_provider) DO UPDATE
           SET attributes = entity_metadata.attributes || EXCLUDED.attributes,
               priority_score = EXCLUDED.priority_score,
               metadata_status = EXCLUDED.metadata_status,
               version = entity_metadata.version + 1,
               updated_at = NOW();`,
        [
          uuidv4(),
          input.entityType,
          input.entityId,
          input.provider,
          priority,
          JSON.stringify(input.attributes),
          input.enrichmentStatus,
        ]
      );
    }

    await db.query(
      `INSERT INTO metadata_refresh_logs (
         id, entity_type, entity_id, provider, external_id, outcome, details, refreshed_at
       ) VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, NOW());`,
      [
        uuidv4(),
        input.entityType,
        input.entityId,
        input.provider,
        input.externalId,
        outcome,
        JSON.stringify({
          incomingPriority: priority,
          highestExistingPriority,
          metadataVersion: input.metadataVersion,
        }),
      ]
    );

    return { applied: outcome === 'updated', outcome };
  }

  public async getProvenanceForEntity(
    db: DbQueryable,
    entityType: 'artist' | 'album' | 'track',
    entityId: string
  ): Promise<MetadataProvenanceRow[]> {
    const res = await db.query<MetadataProvenanceRow>(
      `SELECT * FROM metadata_provenance
       WHERE entity_type = $1 AND entity_id = $2
       ORDER BY priority DESC, retrieved_at DESC;`,
      [entityType, entityId]
    );
    return res.rows;
  }
}
