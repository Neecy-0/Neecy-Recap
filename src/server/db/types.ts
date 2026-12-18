import type {
  BookletDocument,
  BookletReportType,
  MetadataStatus,
  ProcessingStatus,
  SourceType,
  SyncJob,
  WorkspaceBlock,
  WorkspaceConfig,
} from '../../shared/types.ts';

export interface DbQueryResultRow {
  [column: string]: unknown;
}

export interface DbQueryResult<T extends DbQueryResultRow = DbQueryResultRow> {
  rows: T[];
  rowCount: number | null;
}

export interface DbQueryable {
  query<T extends DbQueryResultRow = DbQueryResultRow>(
    sql: string,
    params?: readonly unknown[]
  ): Promise<DbQueryResult<T>>;
}

export interface DbTransaction extends DbQueryable {
  readonly transactionId: string;
}

export type DbTransportKind = 'pg_pool' | 'pg_workers' | 'custom_adapter';

export interface DbConnectionConfig {
  connectionString?: string;
  transportKind?: DbTransportKind;
  maxPoolSize?: number;
  idleTimeoutMillis?: number;
  connectionTimeoutMillis?: number;
  sslRejectUnauthorized?: boolean;
}

export interface DbHealthStatus {
  configured: boolean;
  connected: boolean;
  transport: DbTransportKind | 'unconfigured';
  mode: 'neon_relational' | 'local_fallback';
  lastCheckedAt: string | null;
  lastWriteAt: string | null;
  appliedMigrationVersions: string[];
  pendingMigrationVersions: string[];
  error: string | null;
}

// ---------------------------------------------------------------------------
// LISTENING DOMAIN
// ---------------------------------------------------------------------------

export interface IngestionBatchRow extends DbQueryResultRow {
  id: string;
  source_id: SourceType;
  batch_type: string;
  source_label: string | null;
  status: 'running' | 'completed' | 'partial' | 'failed';
  submitted_count: number;
  inserted_count: number;
  duplicate_count: number;
  error_count: number;
  started_at: string;
  completed_at: string | null;
  metadata: Record<string, unknown>;
}

export type RawOperationalStatus = 'Unprocessed' | 'Normalized' | 'Error';

export interface RawScrobbleRow extends DbQueryResultRow {
  id: string;
  ingestion_batch_id: string | null;
  source_id: SourceType;
  source_event_id: string | null;
  payload_hash: string;
  raw_payload: Record<string, unknown>;
  received_at: string;
  listened_at_hint: string | null;
  processing_status: RawOperationalStatus;
  normalization_attempts: number;
  last_error: string | null;
  last_normalized_at: string | null;
}

export interface NormalizedScrobbleRow extends DbQueryResultRow {
  id: string;
  raw_scrobble_id: string;
  source_id: SourceType;
  artist_id: string | null;
  album_id: string | null;
  track_id: string | null;
  artist_name: string;
  album_name: string | null;
  track_name: string;
  listened_at_utc: string;
  original_timestamp: string;
  normalized_at: string;
  normalization_version: string;
  processing_status: ProcessingStatus;
  metadata_status: MetadataStatus;
  release_year: number | null;
  main_genre_id: string | null;
  sub_genre_id: string | null;
  area_id: string | null;
  main_genre_name: string | null;
  sub_genre_name: string | null;
  area_name: string | null;
  tags: string[];
  cover_art_url: string | null;
  error_message: string | null;
  updated_at: string;
}

// ---------------------------------------------------------------------------
// MUSIC ENTITY DOMAIN
// ---------------------------------------------------------------------------

export interface AreaRow extends DbQueryResultRow {
  id: string;
  name: string;
  normalized_name: string;
  iso_code: string | null;
  created_at: string;
}

export interface GenreRow extends DbQueryResultRow {
  id: string;
  name: string;
  normalized_name: string;
  is_main_genre: boolean;
  parent_genre_id: string | null;
  created_at: string;
}

export interface ArtistRow extends DbQueryResultRow {
  id: string;
  canonical_name: string;
  normalized_name: string;
  disambiguation: string | null;
  metadata_status: MetadataStatus;
  area_id: string | null;
  area_name: string | null;
  country_code: string | null;
  main_genre_id: string | null;
  sub_genre_id: string | null;
  main_genre_name: string | null;
  sub_genre_name: string | null;
  tags: string[];
  image_url: string | null;
  image_wide_url: string | null;
  image_checked_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface AlbumRow extends DbQueryResultRow {
  id: string;
  title: string;
  normalized_title: string;
  artist_id: string | null;
  metadata_status: MetadataStatus;
  release_year: number | null;
  main_genre_id: string | null;
  sub_genre_id: string | null;
  main_genre_name: string | null;
  sub_genre_name: string | null;
  cover_art_url: string | null;
  cover_art_checked_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface TrackRow extends DbQueryResultRow {
  id: string;
  title: string;
  normalized_title: string;
  artist_id: string | null;
  album_id: string | null;
  metadata_status: MetadataStatus;
  created_at: string;
  updated_at: string;
}

export type ExternalEntityProvider = 'musicbrainz' | 'listenbrainz' | 'theaudiodb' | 'legacy';
export type ExternalEntityType =
  | 'artist'
  | 'album'
  | 'track'
  | 'recording'
  | 'release'
  | 'release_group';

export interface ExternalEntityIdRow extends DbQueryResultRow {
  id: string;
  provider: ExternalEntityProvider | string;
  entity_type: ExternalEntityType;
  external_id: string;
  entity_uuid: string;
  is_primary: boolean;
  confidence: number;
  created_at: string;
  updated_at: string;
}

export interface ArtistGenreRow extends DbQueryResultRow {
  artist_id: string;
  genre_id: string;
  weight: number;
  is_primary: boolean;
  source_provider: string | null;
}

// ---------------------------------------------------------------------------
// METADATA DOMAIN
// ---------------------------------------------------------------------------

export const METADATA_PROVIDER_PRIORITY: Record<string, number> = {
  manual: 1000,
  musicbrainz: 800,
  listenbrainz: 700,
  coverartarchive: 650,
  theaudiodb: 600,
  legacy_migration: 300,
  inferred: 100,
};

export interface EntityMetadataRow extends DbQueryResultRow {
  id: string;
  entity_type: 'artist' | 'album' | 'track';
  entity_id: string;
  active_provider: string;
  priority_score: number;
  attributes: Record<string, unknown>;
  metadata_status: MetadataStatus;
  version: number;
  updated_at: string;
}

export interface MetadataProvenanceRow extends DbQueryResultRow {
  id: string;
  entity_type: 'artist' | 'album' | 'track' | 'normalized_scrobble';
  entity_id: string;
  provider: string;
  external_id: string | null;
  priority: number;
  retrieved_at: string;
  metadata_version: string;
  enrichment_status: MetadataStatus;
  source_payload: Record<string, unknown> | null;
  raw_payload_ref: string | null;
  created_at: string;
}

export interface MetadataRefreshLogRow extends DbQueryResultRow {
  id: string;
  entity_type: string;
  entity_id: string;
  provider: string;
  external_id: string | null;
  outcome: 'updated' | 'skipped_lower_priority' | 'unavailable' | 'error';
  details: Record<string, unknown>;
  refreshed_at: string;
}

// ---------------------------------------------------------------------------
// SYNCHRONIZATION & ENRICHMENT DOMAIN
// ---------------------------------------------------------------------------

export interface SyncCheckpointRow extends DbQueryResultRow {
  id: string;
  provider: string;
  account_key: string;
  newest_ts: number | null;
  oldest_ts: number | null;
  history_exhausted: boolean;
  cursor_metadata: Record<string, unknown>;
  updated_at: string;
}

export interface SyncJobRow extends DbQueryResultRow {
  id: string;
  job_type: SyncJob['type'];
  status: SyncJob['status'];
  progress: number;
  processed_count: number;
  inserted_count: number;
  duplicate_count: number;
  error_count: number;
  message: string;
  worker_id: string | null;
  locked_at: string | null;
  lease_expires_at: string | null;
  last_error: Record<string, unknown> | null;
  started_at: string;
  completed_at: string | null;
  updated_at: string;
}

export type EnrichmentJobStatus = 'queued' | 'claimed' | 'completed' | 'failed' | 'dead_letter';

export interface EnrichmentJobRow extends DbQueryResultRow {
  id: string;
  entity_type: 'artist' | 'album' | 'track' | 'recording';
  entity_id: string;
  target_provider: string;
  status: EnrichmentJobStatus;
  priority: number;
  attempts: number;
  max_attempts: number;
  next_run_at: string;
  claimed_by: string | null;
  claimed_at: string | null;
  lease_expires_at: string | null;
  last_error: Record<string, unknown> | null;
  payload: Record<string, unknown>;
  created_at: string;
  updated_at: string;
}

export interface EnrichmentAttemptRow extends DbQueryResultRow {
  id: string;
  enrichment_job_id: string;
  attempt_number: number;
  worker_id: string | null;
  status: 'succeeded' | 'failed' | 'unavailable';
  provider_response: Record<string, unknown> | null;
  error_details: Record<string, unknown> | null;
  started_at: string;
  finished_at: string | null;
}

// ---------------------------------------------------------------------------
// APPLICATION DOMAIN
// ---------------------------------------------------------------------------

export interface AppSettingRow extends DbQueryResultRow {
  key: string;
  value: unknown;
  updated_at: string;
}

export interface WorkspaceRow extends DbQueryResultRow {
  id: string;
  name: string;
  version: number;
  canvas: WorkspaceConfig['canvas'];
  blocks: WorkspaceBlock[];
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
}

export interface WorkspaceRevisionRow extends DbQueryResultRow {
  id: string;
  workspace_id: string;
  version: number;
  name: string;
  canvas: WorkspaceConfig['canvas'];
  blocks: WorkspaceBlock[];
  created_at: string;
}

export interface BookletRow extends DbQueryResultRow {
  id: string;
  report_type: BookletReportType;
  year: number;
  week: number;
  month: number;
  timezone: string;
  latest_version: number;
  document: BookletDocument;
  created_at: string;
  updated_at: string;
}

export interface BookletRevisionRow extends DbQueryResultRow {
  id: string;
  booklet_id: string;
  version: number;
  document: BookletDocument;
  generated_at_utc: string;
  created_at: string;
}

// ---------------------------------------------------------------------------
// STORAGE DOMAIN (CLOUDFLARE R2 METADATA)
// ---------------------------------------------------------------------------

export type StorageAssetRole =
  | 'artist_thumb'
  | 'artist_wide'
  | 'album_cover'
  | 'booklet_export_png'
  | 'booklet_export_pdf'
  | 'workbench_export_svg'
  | 'workbench_export_png';

export interface StorageObjectRow extends DbQueryResultRow {
  id: string;
  provider: 'cloudflare_r2';
  bucket: string;
  object_key: string;
  content_type: string;
  file_size: number;
  checksum_sha256: string;
  asset_role: StorageAssetRole | string;
  metadata: Record<string, unknown>;
  is_deleted_soft: boolean;
  created_at: string;
}

export interface MediaAssetLinkRow extends DbQueryResultRow {
  id: string;
  storage_object_id: string;
  entity_type: 'artist' | 'album' | 'track' | 'booklet' | 'workspace';
  entity_id: string;
  asset_role: StorageAssetRole | string;
  is_primary: boolean;
  created_at: string;
}

// ---------------------------------------------------------------------------
// MIGRATION & RECONCILIATION DOMAIN
// ---------------------------------------------------------------------------

export type MigrationStatusValue = 'applied' | 'legacy_applied' | 'failed';

export type MigrationHistoryState =
  | 'missing'
  | 'legacy_only'
  | 'mixed_adopted'
  | 'v2_current';

export interface SchemaMigrationRow extends DbQueryResultRow {
  version: string;
  name: string;
  checksum: string;
  status: MigrationStatusValue;
  applied_at: string;
  execution_ms: number | null;
  error_message: string | null;
  is_legacy?: boolean;
}

export interface MigrationConflict {
  version: string;
  reason: 'checksum_mismatch' | 'failed_previous_run' | 'version_conflict' | 'corrupt_legacy_record';
  message: string;
  recordedChecksum: string | null;
  expectedChecksum: string | null;
}

export interface LegacyDeadLetterEntry {
  domain: string;
  legacyId: string;
  reason: string;
  payload: unknown;
}

export interface LegacyMigrationCounts {
  rawScrobbles: number;
  normalizedScrobbles: number;
  artists: number;
  albums: number;
  tracks: number;
  externalEntityIds: number;
  syncCheckpoints: number;
  syncJobs: number;
  workspaces: number;
  booklets: number;
}

export interface LegacyConflictEntry {
  domain: string;
  legacyId: string;
  reason: string;
}

export interface LegacyMigrationReport {
  runId: string;
  sourceKey: string;
  dryRun: boolean;
  startedAt: string;
  completedAt: string;
  status: 'completed' | 'completed_with_errors' | 'failed';
  sourceCounts: LegacyMigrationCounts;
  migratedCounts: LegacyMigrationCounts;
  skippedDuplicates: number;
  conflictCount: number;
  conflicts: LegacyConflictEntry[];
  deadLetterCount: number;
  deadLetters: LegacyDeadLetterEntry[];
}

export interface DataReconciliationReport {
  checkedAt: string;
  matched: boolean;
  legacyCounts: LegacyMigrationCounts;
  neonCounts: LegacyMigrationCounts;
  foreignKeyViolations: {
    normalizedMissingRaw: number;
    normalizedMissingArtist: number;
    normalizedMissingTrack: number;
    albumMissingArtist: number;
    trackMissingArtist: number;
  };
  metadataCoverage: {
    totalNormalized: number;
    withGenre: number;
    withArea: number;
    withReleaseYear: number;
    provenanceRecords: number;
  };
  discrepancies: {
    metric: string;
    legacyValue: number;
    neonValue: number;
    delta: number;
    explanation: string;
  }[];
}

export interface SchemaColumnDiff {
  table: string;
  column: string;
  targetType: string;
  nullable: boolean;
  defaultExpr: string | null;
}

export interface SchemaConstraintValidation {
  name: string;
  table: string;
  kind: 'unique_index' | 'foreign_key' | 'check' | 'trigger';
  alreadyPresent: boolean;
  valid: boolean;
  violationCount: number;
  detail: string;
  action: 'none' | 'create' | 'deferred_conflict';
}

export type AppSettingsMigrationMode =
  | 'table_missing'
  | 'clean_empty'
  | 'v2_ready'
  | 'single_legacy_mappable'
  | 'conflict_blocker';

export interface AppSettingsCompatibilityReport {
  tableExists: boolean;
  mode: AppSettingsMigrationMode;
  rowCount: number;
  presentColumns: string[];
  legacyColumns: string[];
  hasKeyColumn: boolean;
  hasValueColumn: boolean;
  hasUpdatedAtColumn: boolean;
  nullKeyCount: number;
  duplicateKeyCount: number;
  hasUniqueKeyIndex: boolean;
  hasPrimaryKey: boolean;
  canMapDeterministically: boolean;
  targetKey: string | null;
  unmappedLegacyColumns?: string[];
  conflictReason: string | null;
}

export interface WorkspacesCompatibilityReport {
  tableExists: boolean;
  rowCount: number;
  hasConfigColumn: boolean;
  hasCanvasColumn: boolean;
  hasBlocksColumn: boolean;
  configIsNotNull: boolean;
  nullCanvasCount: number;
  backfillableCanvasFromConfigCount: number;
  backfillableBlocksFromConfigCount: number;
  unmappableCanvasCount: number;
  unmappableBlocksCount: number;
  canMapDeterministically: boolean;
  conflictReason: string | null;
}

export interface SchemaPreflightReport {
  inspectedAt: string;
  existingTables: string[];
  missingTables: string[];
  missingColumns: SchemaColumnDiff[];
  preservedLegacyColumns: Array<{ table: string; column: string; dataType: string }>;
  missingIndexes: Array<{ name: string; table: string }>;
  constraintValidations: SchemaConstraintValidation[];
  appSettingsCompatibility: AppSettingsCompatibilityReport;
  workspacesCompatibility?: WorkspacesCompatibilityReport;
  legacyArchive: {
    neecapStorageExists: boolean;
    masterStoreExists: boolean;
    masterStoreBytes: number | null;
  };
  dataSnapshot: {
    rawScrobblesCount: number;
    normalizedScrobblesCount: number;
    unmatchedRawCount: number;
    rawMissingSourceEventIdFromLegacyCount: number;
    rawMissingPayloadHashCount: number;
    rawMissingReceivedAtCount: number;
  };
  backfillPlan: {
    sourceEventIdFromSourceScrobbleId: number;
    receivedAtFromIngestedAt: number;
    payloadHashToCompute: number;
  };
  readyForOperationalCutover: boolean;
  blockingReasons: string[];
}

export interface SchemaReconciliationResult {
  executedAt: string;
  dryRun: boolean;
  preflightBefore: SchemaPreflightReport;
  preflightAfter: SchemaPreflightReport;
  appliedActions: string[];
  deferredConstraints: Array<{ name: string; table: string; reason: string; violationCount: number }>;
  preservedCounts: {
    rawScrobblesBefore: number;
    rawScrobblesAfter: number;
    normalizedScrobblesBefore: number;
    normalizedScrobblesAfter: number;
    masterStoreBytesBefore: number | null;
    masterStoreBytesAfter: number | null;
  };
  verified: boolean;
}

export interface UnmatchedRawBreakdown {
  totalRaw: number;
  totalNormalized: number;
  unmatchedRawCount: number;
  byProcessingStatus: Record<string, number>;
  bySourceId: Record<string, number>;
  sourceScrobbleIdOnlyCount: number;
  recoverableCount: number;
  unparseableCount: number;
  sampleUnmatched: Array<{
    rawId: string;
    sourceId: string;
    sourceScrobbleId: string | null;
    sourceEventId: string | null;
    processingStatus: string | null;
    parseable: boolean;
    parseError: string | null;
  }>;
  foreignKeyViolations: {
    normalizedMissingRaw: number;
    normalizedMissingArtist: number;
    normalizedMissingTrack: number;
  };
  duplicateDiagnostics: {
    rawDuplicateSourceEventIds: number;
    rawDuplicatePayloadHashes: number;
    normalizedDuplicateRawIds: number;
  };
  schemaReadyForRecovery: boolean;
  inspectedWithPartialSchema: boolean;
  recoveryPrerequisitesMissing: string[];
}

