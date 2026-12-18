/**
 * External Entity Identity Policy for `external_entity_ids`.
 *
 * `entity_uuid` must always reference an internal entity row in the Neon schema, never a
 * provider external ID. The Neon relational contract has no `recordings`, `releases` or
 * `release_groups` tables, so entity types are mapped onto the internal tables that
 * actually represent them in this application:
 *
 *  - artist        -> artists.id
 *  - album         -> albums.id
 *  - track         -> tracks.id
 *  - release       -> albums.id   (MusicBrainz release MBID attached to the album entity)
 *  - recording     -> tracks.id   (MusicBrainz recording MBID attached to the track entity)
 *
 * `release_group` has no internal target table and no actual usage in the application;
 * links for it are rejected instead of being stored without a verifiable target.
 */

export type ExternalEntityTargetTable = 'artists' | 'albums' | 'tracks';

export const EXTERNAL_ENTITY_TARGET_TABLES: Record<string, ExternalEntityTargetTable> = {
  artist: 'artists',
  album: 'albums',
  track: 'tracks',
  release: 'albums',
  recording: 'tracks',
};

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export class ExternalEntityIdentityError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ExternalEntityIdentityError';
  }
}

export function resolveExternalEntityTargetTable(entityType: string): ExternalEntityTargetTable {
  const target = EXTERNAL_ENTITY_TARGET_TABLES[entityType];
  if (target) return target;

  if (entityType === 'release_group') {
    throw new ExternalEntityIdentityError(
      "external_entity_ids.entity_type 'release_group' has no internal target table in the Neon schema; refusing to store an unverifiable identity."
    );
  }
  throw new ExternalEntityIdentityError(
    `Unsupported external_entity_ids.entity_type "${entityType}".`
  );
}

export interface ValidatedExternalEntityLink {
  targetTable: ExternalEntityTargetTable;
  entityType: string;
  externalId: string;
  entityUuid: string;
}

/**
 * Structural validation for an external identity link before insert/update:
 *  - entity_type must map onto an internal table (no assumed recording/release/release_group tables),
 *  - entity_uuid must be a valid internal UUID (never a raw provider ID),
 *  - external_id must be non-empty and must not be the internal UUID itself.
 */
export function validateExternalEntityLinkShape(input: {
  entityType: string;
  externalId: string;
  entityUuid: string;
}): ValidatedExternalEntityLink {
  const targetTable = resolveExternalEntityTargetTable(input.entityType);

  const externalId = typeof input.externalId === 'string' ? input.externalId.trim() : '';
  if (!externalId) {
    throw new ExternalEntityIdentityError('external_entity_ids.external_id must be a non-empty provider ID.');
  }

  const entityUuid = typeof input.entityUuid === 'string' ? input.entityUuid.trim() : '';
  if (!UUID_PATTERN.test(entityUuid)) {
    throw new ExternalEntityIdentityError(
      `external_entity_ids.entity_uuid must be an internal UUID for entity_type "${input.entityType}", received "${input.entityUuid}".`
    );
  }

  if (externalId.toLowerCase() === entityUuid.toLowerCase()) {
    throw new ExternalEntityIdentityError(
      'external_entity_ids.external_id must not reuse the internal entity UUID; provider IDs and internal UUIDs cannot be mixed.'
    );
  }

  return { targetTable, entityType: input.entityType, externalId, entityUuid };
}
