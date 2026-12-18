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

/**
 * Drops null/undefined/empty-array values so a provider result can never erase metadata that
 * was already stored (e.g. an empty result must not wipe an existing coverArtUrl).
 */
function compactAttributes(attributes: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(attributes)) {
    if (value === undefined || value === null) continue;
    if (Array.isArray(value) && value.length === 0) continue;
    out[key] = value;
  }
  return out;
}

export class MetadataRepository {
  /**
   * Records provenance unconditionally (provider refresh outcome), and applies entity_metadata
   * updates (stored entity metadata state) according to status:
   *
   *  - Available: applied only when the incoming provider priority is >= the highest priority of
   *    any existing Available row, so a valid refresh still updates metadata per priority policy
   *    while a lower-priority provider never overwrites higher-priority data.
   *  - Unavailable / Error: these are provider refresh outcomes, NOT a downgrade of stored
   *    metadata. They are always written to metadata_provenance + metadata_refresh_logs, but
   *    entity_metadata is only updated when NO Available metadata exists for the entity at all
   *    (any provider, any priority, including the same provider that previously succeeded).
   *    Stored Available metadata and its attributes are therefore never downgraded or erased.
   *  - Nothing is ever deleted, and an empty/lower-priority result cannot clear Available metadata.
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

    const existingRes = await db.query<EntityMetadataRow>(
      `SELECT * FROM entity_metadata
       WHERE entity_type = $1 AND entity_id = $2
       ORDER BY priority_score DESC, updated_at DESC;`,
      [input.entityType, input.entityId]
    );

    const existingRows = existingRes.rows;
    const highestExistingPriority = existingRows.reduce(
      (max, row) => Math.max(max, row.priority_score),
      -1
    );
    const highestAvailablePriority = existingRows
      .filter((row) => row.metadata_status === 'Available')
      .reduce((max, row) => Math.max(max, row.priority_score), -1);

    const incomingIsAvailable = input.enrichmentStatus === 'Available';
    // Entity metadata state vs provider refresh outcome:
    //  - a valid Available refresh still updates metadata per the priority policy
    //  - ANY stored Available metadata protects the entity from Unavailable/Error outcomes,
    //    regardless of the provider that produced them (same provider, lower or higher priority).
    const protectsAvailable = highestAvailablePriority >= 0;
    const apply = incomingIsAvailable
      ? priority >= highestAvailablePriority
      : !protectsAvailable;

    let outcome: MetadataRefreshLogRow['outcome'];
    let skipReason: string | null = null;
    if (!apply) {
      outcome = 'skipped_lower_priority';
      skipReason = incomingIsAvailable ? 'lower_priority_provider' : 'available_metadata_protected';
    } else if (input.enrichmentStatus === 'Unavailable') {
      outcome = 'unavailable';
    } else if (input.enrichmentStatus === 'Error') {
      outcome = 'error';
    } else {
      outcome = 'updated';
    }

    let applied = apply;
    if (apply) {
      // The WHERE clause on the upsert is a second, row-level guard against concurrent writers:
      // an Available row is never downgraded to Unavailable/Error even if another transaction
      // stored Available metadata between the SELECT above and this write.
      const upsert = await db.query<{ id: string }>(
        `INSERT INTO entity_metadata (
           id, entity_type, entity_id, active_provider, priority_score,
           attributes, metadata_status, version, updated_at
         ) VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7, 1, NOW())
         ON CONFLICT (entity_type, entity_id, active_provider) DO UPDATE
           SET attributes = COALESCE(entity_metadata.attributes, '{}'::jsonb) || EXCLUDED.attributes,
               priority_score = EXCLUDED.priority_score,
               metadata_status = EXCLUDED.metadata_status,
               version = entity_metadata.version + 1,
               updated_at = NOW()
           WHERE NOT (
             entity_metadata.metadata_status = 'Available'
             AND EXCLUDED.metadata_status IN ('Unavailable', 'Error')
           )
         RETURNING id;`,
        [
          uuidv4(),
          input.entityType,
          input.entityId,
          input.provider,
          priority,
          JSON.stringify(compactAttributes(input.attributes)),
          input.enrichmentStatus,
        ]
      );
      if (upsert.rowCount === 0) {
        applied = false;
        outcome = 'skipped_lower_priority';
        skipReason = 'available_metadata_protected';
      }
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
          highestAvailablePriority,
          incomingStatus: input.enrichmentStatus,
          applied,
          protectedAvailable: !applied && protectsAvailable && !incomingIsAvailable,
          skipReason,
          metadataVersion: input.metadataVersion,
        }),
      ]
    );

    return { applied, outcome };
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
