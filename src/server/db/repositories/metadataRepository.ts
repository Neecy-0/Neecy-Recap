import { v4 as uuidv4 } from 'uuid';
import type { MetadataStatus, ScrobbleMetadataPatch } from '../../../shared/types.ts';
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

  /**
   * Records a manual in-app metadata override at highest priority (`manual = 1000`):
   *  - per-scrobble audit row in `metadata_provenance` (`entity_type = 'normalized_scrobble'`,
   *    `raw_payload_ref = raw_scrobble_id`)
   *  - track-level override in `entity_metadata` (`entity_type = 'track'`,
   *    `active_provider = 'manual'`) so edits propagate to all rows sharing the same `track_id`
   *    and survive future normalization/enrichment runs.
   */
  public async recordManualScrobbleOverrides(
    db: DbQueryable,
    targets: Array<{ id: string; raw_scrobble_id: string; track_id: string | null }>,
    patch: ScrobbleMetadataPatch
  ): Promise<void> {
    const cleanPatch = extractManualPatchFields(patch);
    if (Object.keys(cleanPatch).length === 0 || targets.length === 0) return;

    const priority = getProviderPriority('manual');
    const seenTrackIds = new Set<string>();

    for (const target of targets) {
      await db.query(
        `INSERT INTO metadata_provenance (
           id, entity_type, entity_id, provider, external_id, priority,
           retrieved_at, metadata_version, enrichment_status, source_payload, raw_payload_ref, created_at
         ) VALUES ($1, 'normalized_scrobble', $2, 'manual', NULL, $3, NOW(), 'manual-v1', 'Available', $4::jsonb, $5, NOW());`,
        [uuidv4(), target.id, priority, JSON.stringify(cleanPatch), target.raw_scrobble_id]
      );
      if (target.track_id) seenTrackIds.add(target.track_id);
    }

    for (const trackId of seenTrackIds) {
      await this.recordWithProvenance(db, {
        entityType: 'track',
        entityId: trackId,
        provider: 'manual',
        externalId: null,
        metadataVersion: 'manual-v1',
        enrichmentStatus: 'Available',
        attributes: cleanPatch as Record<string, unknown>,
      });
    }
  }

  /**
   * Resolves the effective manual metadata override for a normalized scrobble by merging
   * the track-level `entity_metadata` (`active_provider = 'manual'`) row and any per-scrobble
   * `metadata_provenance` (`provider = 'manual'`) rows in chronological order so the most
   * recent manual edit always wins (including propagated edits from sibling rows on the same track).
   */
  public async getEffectiveManualPatch(
    db: DbQueryable,
    params: { rawScrobbleId: string; trackId: string | null }
  ): Promise<ScrobbleMetadataPatch | null> {
    const entries: Array<{ ts: number; patch: ScrobbleMetadataPatch }> = [];

    const scrobbleRes = await db.query<{
      source_payload: Record<string, unknown> | null;
      retrieved_at: string | Date;
    }>(
      `SELECT source_payload, retrieved_at
       FROM metadata_provenance
       WHERE entity_type = 'normalized_scrobble'
         AND provider = 'manual'
         AND raw_payload_ref = $1
       ORDER BY retrieved_at ASC, created_at ASC;`,
      [params.rawScrobbleId]
    );
    for (const row of scrobbleRes.rows) {
      const patch = extractManualPatchFields(row.source_payload);
      if (Object.keys(patch).length > 0) {
        const ts =
          row.retrieved_at instanceof Date
            ? row.retrieved_at.getTime()
            : Date.parse(String(row.retrieved_at)) || 0;
        entries.push({ ts, patch });
      }
    }

    if (params.trackId) {
      const trackRes = await db.query<{
        attributes: Record<string, unknown> | null;
        updated_at: string | Date;
      }>(
        `SELECT attributes, updated_at
         FROM entity_metadata
         WHERE entity_type = 'track'
           AND entity_id = $1
           AND active_provider = 'manual'
           AND metadata_status = 'Available'
         LIMIT 1;`,
        [params.trackId]
      );
      const trackRow = trackRes.rows[0];
      if (trackRow) {
        const patch = extractManualPatchFields(trackRow.attributes);
        if (Object.keys(patch).length > 0) {
          const ts =
            trackRow.updated_at instanceof Date
              ? trackRow.updated_at.getTime()
              : Date.parse(String(trackRow.updated_at)) || 0;
          entries.push({ ts, patch });
        }
      }
    }

    if (entries.length === 0) return null;
    entries.sort((a, b) => a.ts - b.ts);
    const merged: ScrobbleMetadataPatch = {};
    for (const entry of entries) {
      Object.assign(merged, entry.patch);
    }
    return Object.keys(merged).length > 0 ? merged : null;
  }
}

function extractManualPatchFields(raw: unknown): ScrobbleMetadataPatch {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const record = raw as Record<string, unknown>;
  const out: ScrobbleMetadataPatch = {};
  for (const key of ['trackName', 'artistName', 'albumName', 'mainGenre', 'subGenre'] as const) {
    const val = record[key];
    if (typeof val === 'string' && val.trim().length > 0) {
      out[key] = val.trim();
    }
  }
  return out;
}
