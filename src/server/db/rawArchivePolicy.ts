/**
 * Permanent Raw Archive Policy for `raw_scrobbles`.
 *
 * Raw scrobbles are the permanent source archive. Application code must never:
 *  - issue DELETE against raw_scrobbles (deduplication never removes the archive), or
 *  - UPDATE identity/source columns once the row has been received.
 *
 * Only operational processing columns may be updated while normalizing or retrying.
 */

export const RAW_ARCHIVE_IMMUTABLE_COLUMNS = [
  'id',
  'raw_payload',
  'source_id',
  'source_event_id',
  'payload_hash',
  'received_at',
] as const;

export const RAW_ARCHIVE_OPERATIONAL_COLUMNS = [
  'processing_status',
  'normalization_attempts',
  'last_error',
  'last_normalized_at',
  'ingestion_batch_id',
  'listened_at_hint',
] as const;

export type RawImmutableColumn = (typeof RAW_ARCHIVE_IMMUTABLE_COLUMNS)[number];
export type RawOperationalColumn = (typeof RAW_ARCHIVE_OPERATIONAL_COLUMNS)[number];

export class RawArchivePolicyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'RawArchivePolicyError';
  }
}

/**
 * Throws unless every targeted column is an approved operational column.
 */
export function assertRawArchiveUpdateAllowed(columns: readonly string[]): void {
  if (columns.length === 0) {
    throw new RawArchivePolicyError('raw_scrobbles operational update must target at least one column.');
  }
  const forbidden = columns.filter(
    (column) => !(RAW_ARCHIVE_OPERATIONAL_COLUMNS as readonly string[]).includes(column)
  );
  if (forbidden.length > 0) {
    throw new RawArchivePolicyError(
      `raw_scrobbles immutable archive columns cannot be updated: ${forbidden.join(', ')}. ` +
        `Allowed operational columns: ${RAW_ARCHIVE_OPERATIONAL_COLUMNS.join(', ')}.`
    );
  }
}

/**
 * Raw deletion is never permitted through application services.
 */
export function assertRawArchiveDeletionBlocked(operation = 'delete'): never {
  throw new RawArchivePolicyError(
    `raw_scrobbles is a permanent source archive; ${operation} is not permitted through application services.`
  );
}
