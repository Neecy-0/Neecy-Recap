import type { DatabaseConnection } from './connection.ts';
import { MigrationManager } from './migrationManager.ts';
import { computePayloadSha256 } from './repositories/listeningRepository.ts';
import { TransactionManager } from './transaction.ts';
import type {
  AppSettingsCompatibilityReport,
  DbQueryable,
  DbQueryResultRow,
  SchemaColumnDiff,
  SchemaConstraintValidation,
  SchemaPreflightReport,
  SchemaReconciliationResult,
  WorkspacesCompatibilityReport,
} from './types.ts';

interface TargetColumnSpec {
  name: string;
  targetType: string;
  nullable: boolean;
  defaultExpr: string | null;
  /** Strictly nullable ADD COLUMN expression used during Stage 3 */
  nullableAddClause: string;
  /** Legacy field kept for compatibility with create/add inspection */
  addClause: string;
  /** If true, added nullable first and promoted only after backfill confirms 0 NULLs */
  deferNotNullUntilBackfilled?: boolean;
  /** If true, blank ('') historical string values are rejected as blockers/deferred constraints */
  rejectBlankHistorical?: boolean;
}

interface TargetTableSpec {
  name: string;
  createSql: string;
  columns: TargetColumnSpec[];
}

interface TargetIndexSpec {
  name: string;
  table: string;
  unique: boolean;
  createSql: string;
  validationKind?: 'raw_source_event' | 'raw_payload_hash_no_event' | 'normalized_raw_id';
}

interface TargetForeignKeySpec {
  name: string;
  table: string;
  column: string;
  refTable: string;
  refColumn: string;
  onDelete: 'SET NULL' | 'RESTRICT' | 'CASCADE';
}

interface InspectedColumnMeta extends DbQueryResultRow {
  column_name: string;
  data_type: string;
  udt_name: string;
  is_nullable: 'YES' | 'NO';
  column_default: string | null;
}

const col = (
  name: string,
  targetType: string,
  nullable = true,
  defaultExpr: string | null = null,
  deferNotNullUntilBackfilled = false,
  rejectBlankHistorical = false
): TargetColumnSpec => {
  const defPart = defaultExpr ? ` DEFAULT ${defaultExpr}` : '';
  const nullPart = !nullable && !deferNotNullUntilBackfilled ? ' NOT NULL' : '';
  return {
    name,
    targetType,
    nullable,
    defaultExpr,
    deferNotNullUntilBackfilled,
    rejectBlankHistorical,
    nullableAddClause: `${name} ${targetType}`,
    addClause: `${name} ${targetType}${defPart}${nullPart}`,
  };
};

export const TARGET_TABLES: TargetTableSpec[] = [
  {
    name: 'areas',
    createSql: `
      CREATE TABLE areas (
        id UUID PRIMARY KEY,
        name TEXT NOT NULL,
        normalized_name TEXT NOT NULL UNIQUE,
        iso_code TEXT,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );`,
    columns: [
      col('id', 'UUID', false),
      col('name', 'TEXT', false, null, false, true),
      col('normalized_name', 'TEXT', false, null, false, true),
      col('iso_code', 'TEXT', true),
      col('created_at', 'TIMESTAMPTZ', false, 'NOW()'),
    ],
  },
  {
    name: 'genres',
    createSql: `
      CREATE TABLE genres (
        id UUID PRIMARY KEY,
        name TEXT NOT NULL,
        normalized_name TEXT NOT NULL UNIQUE,
        is_main_genre BOOLEAN NOT NULL DEFAULT FALSE,
        parent_genre_id UUID REFERENCES genres(id) ON DELETE SET NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );`,
    columns: [
      col('id', 'UUID', false),
      col('name', 'TEXT', false, null, false, true),
      col('normalized_name', 'TEXT', false, null, false, true),
      col('is_main_genre', 'BOOLEAN', false, 'FALSE'),
      col('parent_genre_id', 'UUID', true),
      col('created_at', 'TIMESTAMPTZ', false, 'NOW()'),
    ],
  },
  {
    name: 'artists',
    createSql: `
      CREATE TABLE artists (
        id UUID PRIMARY KEY,
        canonical_name TEXT NOT NULL,
        normalized_name TEXT NOT NULL,
        disambiguation TEXT,
        metadata_status TEXT NOT NULL DEFAULT 'Pending'
          CHECK (metadata_status IN ('Pending', 'Available', 'Unavailable', 'Error')),
        area_id UUID REFERENCES areas(id) ON DELETE SET NULL,
        area_name TEXT,
        country_code TEXT,
        main_genre_id UUID REFERENCES genres(id) ON DELETE SET NULL,
        sub_genre_id UUID REFERENCES genres(id) ON DELETE SET NULL,
        main_genre_name TEXT,
        sub_genre_name TEXT,
        tags JSONB NOT NULL DEFAULT '[]'::jsonb,
        image_url TEXT,
        image_wide_url TEXT,
        image_checked_at TIMESTAMPTZ,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );`,
    columns: [
      col('id', 'UUID', false),
      col('canonical_name', 'TEXT', false, null, false, true),
      col('normalized_name', 'TEXT', false, null, false, true),
      col('disambiguation', 'TEXT', true),
      col('metadata_status', 'TEXT', false, "'Pending'"),
      col('area_id', 'UUID', true),
      col('area_name', 'TEXT', true),
      col('country_code', 'TEXT', true),
      col('main_genre_id', 'UUID', true),
      col('sub_genre_id', 'UUID', true),
      col('main_genre_name', 'TEXT', true),
      col('sub_genre_name', 'TEXT', true),
      col('tags', 'JSONB', false, "'[]'::jsonb"),
      col('image_url', 'TEXT', true),
      col('image_wide_url', 'TEXT', true),
      col('image_checked_at', 'TIMESTAMPTZ', true),
      col('created_at', 'TIMESTAMPTZ', false, 'NOW()'),
      col('updated_at', 'TIMESTAMPTZ', false, 'NOW()'),
    ],
  },
  {
    name: 'albums',
    createSql: `
      CREATE TABLE albums (
        id UUID PRIMARY KEY,
        title TEXT NOT NULL,
        normalized_title TEXT NOT NULL,
        artist_id UUID REFERENCES artists(id) ON DELETE SET NULL,
        metadata_status TEXT NOT NULL DEFAULT 'Pending'
          CHECK (metadata_status IN ('Pending', 'Available', 'Unavailable', 'Error')),
        release_year INTEGER CHECK (release_year IS NULL OR (release_year >= 1800 AND release_year <= 2200)),
        main_genre_id UUID REFERENCES genres(id) ON DELETE SET NULL,
        sub_genre_id UUID REFERENCES genres(id) ON DELETE SET NULL,
        main_genre_name TEXT,
        sub_genre_name TEXT,
        cover_art_url TEXT,
        cover_art_checked_at TIMESTAMPTZ,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );`,
    columns: [
      col('id', 'UUID', false),
      col('title', 'TEXT', false, null, false, true),
      col('normalized_title', 'TEXT', false, null, false, true),
      col('artist_id', 'UUID', true),
      col('metadata_status', 'TEXT', false, "'Pending'"),
      col('release_year', 'INTEGER', true),
      col('main_genre_id', 'UUID', true),
      col('sub_genre_id', 'UUID', true),
      col('main_genre_name', 'TEXT', true),
      col('sub_genre_name', 'TEXT', true),
      col('cover_art_url', 'TEXT', true),
      col('cover_art_checked_at', 'TIMESTAMPTZ', true),
      col('created_at', 'TIMESTAMPTZ', false, 'NOW()'),
      col('updated_at', 'TIMESTAMPTZ', false, 'NOW()'),
    ],
  },
  {
    name: 'tracks',
    createSql: `
      CREATE TABLE tracks (
        id UUID PRIMARY KEY,
        title TEXT NOT NULL,
        normalized_title TEXT NOT NULL,
        artist_id UUID REFERENCES artists(id) ON DELETE SET NULL,
        album_id UUID REFERENCES albums(id) ON DELETE SET NULL,
        metadata_status TEXT NOT NULL DEFAULT 'Pending'
          CHECK (metadata_status IN ('Pending', 'Available', 'Unavailable', 'Error')),
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );`,
    columns: [
      col('id', 'UUID', false),
      col('title', 'TEXT', false, null, false, true),
      col('normalized_title', 'TEXT', false, null, false, true),
      col('artist_id', 'UUID', true),
      col('album_id', 'UUID', true),
      col('metadata_status', 'TEXT', false, "'Pending'"),
      col('created_at', 'TIMESTAMPTZ', false, 'NOW()'),
      col('updated_at', 'TIMESTAMPTZ', false, 'NOW()'),
    ],
  },
  {
    name: 'external_entity_ids',
    createSql: `
      CREATE TABLE external_entity_ids (
        id UUID PRIMARY KEY,
        provider TEXT NOT NULL,
        entity_type TEXT NOT NULL
          CHECK (entity_type IN ('artist', 'album', 'track', 'recording', 'release', 'release_group')),
        external_id TEXT NOT NULL,
        entity_uuid UUID NOT NULL,
        is_primary BOOLEAN NOT NULL DEFAULT TRUE,
        confidence NUMERIC(4, 3) NOT NULL DEFAULT 1.000,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        CONSTRAINT uq_external_entity_ids UNIQUE (provider, entity_type, external_id)
      );`,
    columns: [
      col('id', 'UUID', false),
      col('provider', 'TEXT', false, null, false, true),
      col('entity_type', 'TEXT', false, null, false, true),
      col('external_id', 'TEXT', false, null, false, true),
      col('entity_uuid', 'UUID', false),
      col('is_primary', 'BOOLEAN', false, 'TRUE'),
      col('confidence', 'NUMERIC(4, 3)', false, '1.000'),
      col('created_at', 'TIMESTAMPTZ', false, 'NOW()'),
      col('updated_at', 'TIMESTAMPTZ', false, 'NOW()'),
    ],
  },
  {
    name: 'artist_genres',
    createSql: `
      CREATE TABLE artist_genres (
        artist_id UUID NOT NULL REFERENCES artists(id) ON DELETE CASCADE,
        genre_id UUID NOT NULL REFERENCES genres(id) ON DELETE CASCADE,
        weight INTEGER NOT NULL DEFAULT 1,
        is_primary BOOLEAN NOT NULL DEFAULT FALSE,
        source_provider TEXT,
        PRIMARY KEY (artist_id, genre_id)
      );`,
    columns: [
      col('artist_id', 'UUID', false),
      col('genre_id', 'UUID', false),
      col('weight', 'INTEGER', false, '1'),
      col('is_primary', 'BOOLEAN', false, 'FALSE'),
      col('source_provider', 'TEXT', true),
    ],
  },
  {
    name: 'ingestion_batches',
    createSql: `
      CREATE TABLE ingestion_batches (
        id UUID PRIMARY KEY,
        source_id TEXT NOT NULL,
        batch_type TEXT NOT NULL,
        source_label TEXT,
        status TEXT NOT NULL DEFAULT 'running'
          CHECK (status IN ('running', 'completed', 'partial', 'failed')),
        submitted_count INTEGER NOT NULL DEFAULT 0,
        inserted_count INTEGER NOT NULL DEFAULT 0,
        duplicate_count INTEGER NOT NULL DEFAULT 0,
        error_count INTEGER NOT NULL DEFAULT 0,
        started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        completed_at TIMESTAMPTZ,
        metadata JSONB NOT NULL DEFAULT '{}'::jsonb
      );`,
    columns: [
      col('id', 'UUID', false),
      col('source_id', 'TEXT', false, null, false, true),
      col('batch_type', 'TEXT', false, null, false, true),
      col('source_label', 'TEXT', true),
      col('status', 'TEXT', false, "'running'"),
      col('submitted_count', 'INTEGER', false, '0'),
      col('inserted_count', 'INTEGER', false, '0'),
      col('duplicate_count', 'INTEGER', false, '0'),
      col('error_count', 'INTEGER', false, '0'),
      col('started_at', 'TIMESTAMPTZ', false, 'NOW()'),
      col('completed_at', 'TIMESTAMPTZ', true),
      col('metadata', 'JSONB', false, "'{}'::jsonb"),
    ],
  },
  {
    name: 'raw_scrobbles',
    createSql: `
      CREATE TABLE raw_scrobbles (
        id UUID PRIMARY KEY,
        ingestion_batch_id UUID REFERENCES ingestion_batches(id) ON DELETE SET NULL,
        source_id TEXT NOT NULL,
        source_event_id TEXT,
        payload_hash VARCHAR(64) NOT NULL,
        raw_payload JSONB NOT NULL,
        received_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        listened_at_hint TIMESTAMPTZ,
        processing_status TEXT NOT NULL DEFAULT 'Unprocessed'
          CHECK (processing_status IN ('Unprocessed', 'Normalized', 'Error')),
        normalization_attempts INTEGER NOT NULL DEFAULT 0,
        last_error TEXT,
        last_normalized_at TIMESTAMPTZ
      );`,
    columns: [
      col('id', 'UUID', false),
      col('ingestion_batch_id', 'UUID', true),
      col('source_id', 'TEXT', false, null, false, true),
      col('source_event_id', 'TEXT', true),
      col('payload_hash', 'VARCHAR(64)', false, null, true),
      col('raw_payload', 'JSONB', false, null),
      col('received_at', 'TIMESTAMPTZ', false, 'NOW()', true),
      col('listened_at_hint', 'TIMESTAMPTZ', true),
      col('processing_status', 'TEXT', false, "'Unprocessed'", true),
      col('normalization_attempts', 'INTEGER', false, '0'),
      col('last_error', 'TEXT', true),
      col('last_normalized_at', 'TIMESTAMPTZ', true),
    ],
  },
  {
    name: 'normalized_scrobbles',
    createSql: `
      CREATE TABLE normalized_scrobbles (
        id UUID PRIMARY KEY,
        raw_scrobble_id UUID NOT NULL UNIQUE REFERENCES raw_scrobbles(id) ON DELETE RESTRICT,
        source_id TEXT NOT NULL,
        artist_id UUID REFERENCES artists(id) ON DELETE SET NULL,
        album_id UUID REFERENCES albums(id) ON DELETE SET NULL,
        track_id UUID REFERENCES tracks(id) ON DELETE SET NULL,
        artist_name TEXT NOT NULL,
        album_name TEXT,
        track_name TEXT NOT NULL,
        listened_at_utc TIMESTAMPTZ NOT NULL,
        original_timestamp TEXT NOT NULL,
        normalized_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        normalization_version TEXT NOT NULL DEFAULT 'norm-v1',
        processing_status TEXT NOT NULL DEFAULT 'Normalized'
          CHECK (processing_status IN ('Normalized', 'Unprocessed', 'Error')),
        metadata_status TEXT NOT NULL DEFAULT 'Pending'
          CHECK (metadata_status IN ('Pending', 'Available', 'Unavailable', 'Error')),
        release_year INTEGER CHECK (release_year IS NULL OR (release_year >= 1800 AND release_year <= 2200)),
        main_genre_id UUID REFERENCES genres(id) ON DELETE SET NULL,
        sub_genre_id UUID REFERENCES genres(id) ON DELETE SET NULL,
        area_id UUID REFERENCES areas(id) ON DELETE SET NULL,
        main_genre_name TEXT,
        sub_genre_name TEXT,
        area_name TEXT,
        tags JSONB NOT NULL DEFAULT '[]'::jsonb,
        cover_art_url TEXT,
        error_message TEXT,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );`,
    columns: [
      col('id', 'UUID', false),
      col('raw_scrobble_id', 'UUID', false, null, true),
      col('source_id', 'TEXT', false, null, false, true),
      col('artist_id', 'UUID', true),
      col('album_id', 'UUID', true),
      col('track_id', 'UUID', true),
      col('artist_name', 'TEXT', false, null, false, true),
      col('album_name', 'TEXT', true),
      col('track_name', 'TEXT', false, null, false, true),
      col('listened_at_utc', 'TIMESTAMPTZ', false, null),
      col('original_timestamp', 'TEXT', false, null, false, true),
      col('normalized_at', 'TIMESTAMPTZ', false, 'NOW()'),
      col('normalization_version', 'TEXT', false, "'norm-v1'"),
      col('processing_status', 'TEXT', false, "'Normalized'"),
      col('metadata_status', 'TEXT', false, "'Pending'"),
      col('release_year', 'INTEGER', true),
      col('main_genre_id', 'UUID', true),
      col('sub_genre_id', 'UUID', true),
      col('area_id', 'UUID', true),
      col('main_genre_name', 'TEXT', true),
      col('sub_genre_name', 'TEXT', true),
      col('area_name', 'TEXT', true),
      col('tags', 'JSONB', false, "'[]'::jsonb"),
      col('cover_art_url', 'TEXT', true),
      col('error_message', 'TEXT', true),
      col('updated_at', 'TIMESTAMPTZ', false, 'NOW()'),
    ],
  },
  {
    name: 'entity_metadata',
    createSql: `
      CREATE TABLE entity_metadata (
        id UUID PRIMARY KEY,
        entity_type TEXT NOT NULL CHECK (entity_type IN ('artist', 'album', 'track')),
        entity_id UUID NOT NULL,
        active_provider TEXT NOT NULL,
        priority_score INTEGER NOT NULL DEFAULT 100,
        attributes JSONB NOT NULL DEFAULT '{}'::jsonb,
        metadata_status TEXT NOT NULL DEFAULT 'Available'
          CHECK (metadata_status IN ('Pending', 'Available', 'Unavailable', 'Error')),
        version INTEGER NOT NULL DEFAULT 1,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        CONSTRAINT uq_entity_metadata_provider UNIQUE (entity_type, entity_id, active_provider)
      );`,
    columns: [
      col('id', 'UUID', false),
      col('entity_type', 'TEXT', false, null, false, true),
      col('entity_id', 'UUID', false),
      col('active_provider', 'TEXT', false, null, false, true),
      col('priority_score', 'INTEGER', false, '100'),
      col('attributes', 'JSONB', false, "'{}'::jsonb"),
      col('metadata_status', 'TEXT', false, "'Available'"),
      col('version', 'INTEGER', false, '1'),
      col('updated_at', 'TIMESTAMPTZ', false, 'NOW()'),
    ],
  },
  {
    name: 'metadata_provenance',
    createSql: `
      CREATE TABLE metadata_provenance (
        id UUID PRIMARY KEY,
        entity_type TEXT NOT NULL CHECK (entity_type IN ('artist', 'album', 'track', 'normalized_scrobble')),
        entity_id UUID NOT NULL,
        provider TEXT NOT NULL,
        external_id TEXT,
        priority INTEGER NOT NULL DEFAULT 100,
        retrieved_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        metadata_version TEXT NOT NULL,
        enrichment_status TEXT NOT NULL
          CHECK (enrichment_status IN ('Pending', 'Available', 'Unavailable', 'Error')),
        source_payload JSONB,
        raw_payload_ref TEXT,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );`,
    columns: [
      col('id', 'UUID', false),
      col('entity_type', 'TEXT', false, null, false, true),
      col('entity_id', 'UUID', false),
      col('provider', 'TEXT', false, null, false, true),
      col('external_id', 'TEXT', true),
      col('priority', 'INTEGER', false, '100'),
      col('retrieved_at', 'TIMESTAMPTZ', false, 'NOW()'),
      col('metadata_version', 'TEXT', false, null, false, true),
      col('enrichment_status', 'TEXT', false, null, false, true),
      col('source_payload', 'JSONB', true),
      col('raw_payload_ref', 'TEXT', true),
      col('created_at', 'TIMESTAMPTZ', false, 'NOW()'),
    ],
  },
  {
    name: 'metadata_refresh_logs',
    createSql: `
      CREATE TABLE metadata_refresh_logs (
        id UUID PRIMARY KEY,
        entity_type TEXT NOT NULL,
        entity_id UUID NOT NULL,
        provider TEXT NOT NULL,
        external_id TEXT,
        outcome TEXT NOT NULL
          CHECK (outcome IN ('updated', 'skipped_lower_priority', 'unavailable', 'error')),
        details JSONB NOT NULL DEFAULT '{}'::jsonb,
        refreshed_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );`,
    columns: [
      col('id', 'UUID', false),
      col('entity_type', 'TEXT', false, null, false, true),
      col('entity_id', 'UUID', false),
      col('provider', 'TEXT', false, null, false, true),
      col('external_id', 'TEXT', true),
      col('outcome', 'TEXT', false, null, false, true),
      col('details', 'JSONB', false, "'{}'::jsonb"),
      col('refreshed_at', 'TIMESTAMPTZ', false, 'NOW()'),
    ],
  },
  {
    name: 'sync_checkpoints',
    createSql: `
      CREATE TABLE sync_checkpoints (
        id UUID PRIMARY KEY,
        provider TEXT NOT NULL,
        account_key TEXT NOT NULL,
        newest_ts BIGINT,
        oldest_ts BIGINT,
        history_exhausted BOOLEAN NOT NULL DEFAULT FALSE,
        cursor_metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        CONSTRAINT uq_sync_checkpoints_provider_account UNIQUE (provider, account_key)
      );`,
    columns: [
      col('id', 'UUID', false),
      col('provider', 'TEXT', false, null, false, true),
      col('account_key', 'TEXT', false, null, false, true),
      col('newest_ts', 'BIGINT', true),
      col('oldest_ts', 'BIGINT', true),
      col('history_exhausted', 'BOOLEAN', false, 'FALSE'),
      col('cursor_metadata', 'JSONB', false, "'{}'::jsonb"),
      col('updated_at', 'TIMESTAMPTZ', false, 'NOW()'),
    ],
  },
  {
    name: 'sync_jobs',
    createSql: `
      CREATE TABLE sync_jobs (
        id UUID PRIMARY KEY,
        job_type TEXT NOT NULL,
        status TEXT NOT NULL CHECK (status IN ('queued', 'running', 'completed', 'failed')),
        progress INTEGER NOT NULL DEFAULT 0,
        processed_count INTEGER NOT NULL DEFAULT 0,
        inserted_count INTEGER NOT NULL DEFAULT 0,
        duplicate_count INTEGER NOT NULL DEFAULT 0,
        error_count INTEGER NOT NULL DEFAULT 0,
        message TEXT NOT NULL,
        worker_id TEXT,
        locked_at TIMESTAMPTZ,
        lease_expires_at TIMESTAMPTZ,
        last_error JSONB,
        started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        completed_at TIMESTAMPTZ,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );`,
    columns: [
      col('id', 'UUID', false),
      col('job_type', 'TEXT', false, null, false, true),
      col('status', 'TEXT', false, null, false, true),
      col('progress', 'INTEGER', false, '0'),
      col('processed_count', 'INTEGER', false, '0'),
      col('inserted_count', 'INTEGER', false, '0'),
      col('duplicate_count', 'INTEGER', false, '0'),
      col('error_count', 'INTEGER', false, '0'),
      col('message', 'TEXT', false, null),
      col('worker_id', 'TEXT', true),
      col('locked_at', 'TIMESTAMPTZ', true),
      col('lease_expires_at', 'TIMESTAMPTZ', true),
      col('last_error', 'JSONB', true),
      col('started_at', 'TIMESTAMPTZ', false, 'NOW()'),
      col('completed_at', 'TIMESTAMPTZ', true),
      col('updated_at', 'TIMESTAMPTZ', false, 'NOW()'),
    ],
  },
  {
    name: 'enrichment_jobs',
    createSql: `
      CREATE TABLE enrichment_jobs (
        id UUID PRIMARY KEY,
        entity_type TEXT NOT NULL CHECK (entity_type IN ('artist', 'album', 'track', 'recording')),
        entity_id UUID NOT NULL,
        target_provider TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'queued'
          CHECK (status IN ('queued', 'claimed', 'completed', 'failed', 'dead_letter')),
        priority INTEGER NOT NULL DEFAULT 100,
        attempts INTEGER NOT NULL DEFAULT 0,
        max_attempts INTEGER NOT NULL DEFAULT 5,
        next_run_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        claimed_by TEXT,
        claimed_at TIMESTAMPTZ,
        lease_expires_at TIMESTAMPTZ,
        last_error JSONB,
        payload JSONB NOT NULL DEFAULT '{}'::jsonb,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        CONSTRAINT uq_enrichment_job_target UNIQUE (entity_type, entity_id, target_provider)
      );`,
    columns: [
      col('id', 'UUID', false),
      col('entity_type', 'TEXT', false, null, false, true),
      col('entity_id', 'UUID', false),
      col('target_provider', 'TEXT', false, null, false, true),
      col('status', 'TEXT', false, "'queued'"),
      col('priority', 'INTEGER', false, '100'),
      col('attempts', 'INTEGER', false, '0'),
      col('max_attempts', 'INTEGER', false, '5'),
      col('next_run_at', 'TIMESTAMPTZ', false, 'NOW()'),
      col('claimed_by', 'TEXT', true),
      col('claimed_at', 'TIMESTAMPTZ', true),
      col('lease_expires_at', 'TIMESTAMPTZ', true),
      col('last_error', 'JSONB', true),
      col('payload', 'JSONB', false, "'{}'::jsonb"),
      col('created_at', 'TIMESTAMPTZ', false, 'NOW()'),
      col('updated_at', 'TIMESTAMPTZ', false, 'NOW()'),
    ],
  },
  {
    name: 'enrichment_attempts',
    createSql: `
      CREATE TABLE enrichment_attempts (
        id UUID PRIMARY KEY,
        enrichment_job_id UUID NOT NULL REFERENCES enrichment_jobs(id) ON DELETE CASCADE,
        attempt_number INTEGER NOT NULL,
        worker_id TEXT,
        status TEXT NOT NULL CHECK (status IN ('succeeded', 'failed', 'unavailable')),
        provider_response JSONB,
        error_details JSONB,
        started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        finished_at TIMESTAMPTZ
      );`,
    columns: [
      col('id', 'UUID', false),
      col('enrichment_job_id', 'UUID', false),
      col('attempt_number', 'INTEGER', false),
      col('worker_id', 'TEXT', true),
      col('status', 'TEXT', false, null, false, true),
      col('provider_response', 'JSONB', true),
      col('error_details', 'JSONB', true),
      col('started_at', 'TIMESTAMPTZ', false, 'NOW()'),
      col('finished_at', 'TIMESTAMPTZ', true),
    ],
  },
  {
    name: 'app_settings',
    createSql: `
      CREATE TABLE app_settings (
        key TEXT PRIMARY KEY,
        value JSONB NOT NULL,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );`,
    columns: [
      col('key', 'TEXT', false, null, false, true),
      col('value', 'JSONB', false, null),
      col('updated_at', 'TIMESTAMPTZ', false, 'NOW()'),
    ],
  },
  {
    name: 'workspaces',
    createSql: `
      CREATE TABLE workspaces (
        id UUID PRIMARY KEY,
        name TEXT NOT NULL,
        version INTEGER NOT NULL DEFAULT 1,
        canvas JSONB NOT NULL,
        blocks JSONB NOT NULL DEFAULT '[]'::jsonb,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        deleted_at TIMESTAMPTZ
      );`,
    columns: [
      col('id', 'UUID', false),
      col('name', 'TEXT', false, null, false, true),
      col('version', 'INTEGER', false, '1'),
      col('canvas', 'JSONB', false, null),
      col('blocks', 'JSONB', false, "'[]'::jsonb"),
      col('created_at', 'TIMESTAMPTZ', false, 'NOW()'),
      col('updated_at', 'TIMESTAMPTZ', false, 'NOW()'),
      col('deleted_at', 'TIMESTAMPTZ', true),
    ],
  },
  {
    name: 'workspace_revisions',
    createSql: `
      CREATE TABLE workspace_revisions (
        id UUID PRIMARY KEY,
        workspace_id UUID NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
        version INTEGER NOT NULL,
        name TEXT NOT NULL,
        canvas JSONB NOT NULL,
        blocks JSONB NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        CONSTRAINT uq_workspace_revision_version UNIQUE (workspace_id, version)
      );`,
    columns: [
      col('id', 'UUID', false),
      col('workspace_id', 'UUID', false),
      col('version', 'INTEGER', false),
      col('name', 'TEXT', false, null, false, true),
      col('canvas', 'JSONB', false, null),
      col('blocks', 'JSONB', false, null),
      col('created_at', 'TIMESTAMPTZ', false, 'NOW()'),
    ],
  },
  {
    name: 'booklets',
    createSql: `
      CREATE TABLE booklets (
        id UUID PRIMARY KEY,
        report_type TEXT NOT NULL CHECK (report_type IN ('weekly', 'monthly', 'yearly')),
        year INTEGER NOT NULL,
        week INTEGER NOT NULL DEFAULT 0,
        month INTEGER NOT NULL DEFAULT 0,
        timezone TEXT NOT NULL DEFAULT 'Asia/Makassar',
        latest_version INTEGER NOT NULL DEFAULT 1,
        document JSONB NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        CONSTRAINT uq_booklet_period UNIQUE (report_type, year, week, month, timezone)
      );`,
    columns: [
      col('id', 'UUID', false),
      col('report_type', 'TEXT', false, null, false, true),
      col('year', 'INTEGER', false),
      col('week', 'INTEGER', false, '0'),
      col('month', 'INTEGER', false, '0'),
      col('timezone', 'TEXT', false, "'Asia/Makassar'"),
      col('latest_version', 'INTEGER', false, '1'),
      col('document', 'JSONB', false, null),
      col('created_at', 'TIMESTAMPTZ', false, 'NOW()'),
      col('updated_at', 'TIMESTAMPTZ', false, 'NOW()'),
    ],
  },
  {
    name: 'booklet_revisions',
    createSql: `
      CREATE TABLE booklet_revisions (
        id UUID PRIMARY KEY,
        booklet_id UUID NOT NULL REFERENCES booklets(id) ON DELETE CASCADE,
        version INTEGER NOT NULL,
        document JSONB NOT NULL,
        generated_at_utc TIMESTAMPTZ NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        CONSTRAINT uq_booklet_revision_version UNIQUE (booklet_id, version)
      );`,
    columns: [
      col('id', 'UUID', false),
      col('booklet_id', 'UUID', false),
      col('version', 'INTEGER', false),
      col('document', 'JSONB', false, null),
      col('generated_at_utc', 'TIMESTAMPTZ', false, null),
      col('created_at', 'TIMESTAMPTZ', false, 'NOW()'),
    ],
  },
  {
    name: 'storage_objects',
    createSql: `
      CREATE TABLE storage_objects (
        id UUID PRIMARY KEY,
        provider TEXT NOT NULL DEFAULT 'cloudflare_r2',
        bucket TEXT NOT NULL,
        object_key TEXT NOT NULL,
        content_type TEXT NOT NULL,
        file_size BIGINT NOT NULL CHECK (file_size >= 0),
        checksum_sha256 VARCHAR(64) NOT NULL,
        asset_role TEXT NOT NULL,
        metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
        is_deleted_soft BOOLEAN NOT NULL DEFAULT FALSE,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        CONSTRAINT uq_storage_bucket_object UNIQUE (bucket, object_key)
      );`,
    columns: [
      col('id', 'UUID', false),
      col('provider', 'TEXT', false, "'cloudflare_r2'"),
      col('bucket', 'TEXT', false, null, false, true),
      col('object_key', 'TEXT', false, null, false, true),
      col('content_type', 'TEXT', false, null, false, true),
      col('file_size', 'BIGINT', false, null),
      col('checksum_sha256', 'VARCHAR(64)', false, null, false, true),
      col('asset_role', 'TEXT', false, null, false, true),
      col('metadata', 'JSONB', false, "'{}'::jsonb"),
      col('is_deleted_soft', 'BOOLEAN', false, 'FALSE'),
      col('created_at', 'TIMESTAMPTZ', false, 'NOW()'),
    ],
  },
  {
    name: 'media_asset_links',
    createSql: `
      CREATE TABLE media_asset_links (
        id UUID PRIMARY KEY,
        storage_object_id UUID NOT NULL REFERENCES storage_objects(id) ON DELETE RESTRICT,
        entity_type TEXT NOT NULL CHECK (entity_type IN ('artist', 'album', 'track', 'booklet', 'workspace')),
        entity_id UUID NOT NULL,
        asset_role TEXT NOT NULL,
        is_primary BOOLEAN NOT NULL DEFAULT TRUE,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        CONSTRAINT uq_media_asset_link UNIQUE (storage_object_id, entity_type, entity_id, asset_role)
      );`,
    columns: [
      col('id', 'UUID', false),
      col('storage_object_id', 'UUID', false),
      col('entity_type', 'TEXT', false, null, false, true),
      col('entity_id', 'UUID', false),
      col('asset_role', 'TEXT', false, null, false, true),
      col('is_primary', 'BOOLEAN', false, 'TRUE'),
      col('created_at', 'TIMESTAMPTZ', false, 'NOW()'),
    ],
  },
  {
    name: 'legacy_migration_runs',
    createSql: `
      CREATE TABLE legacy_migration_runs (
        id UUID PRIMARY KEY,
        source_key TEXT NOT NULL,
        status TEXT NOT NULL CHECK (status IN ('running', 'completed', 'completed_with_errors', 'failed')),
        report JSONB NOT NULL DEFAULT '{}'::jsonb,
        errors JSONB NOT NULL DEFAULT '[]'::jsonb,
        started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        completed_at TIMESTAMPTZ
      );`,
    columns: [
      col('id', 'UUID', false),
      col('source_key', 'TEXT', false, null, false, true),
      col('status', 'TEXT', false, null, false, true),
      col('report', 'JSONB', false, "'{}'::jsonb"),
      col('errors', 'JSONB', false, "'[]'::jsonb"),
      col('started_at', 'TIMESTAMPTZ', false, 'NOW()'),
      col('completed_at', 'TIMESTAMPTZ', true),
    ],
  },
  {
    name: 'legacy_migration_dead_letter',
    createSql: `
      CREATE TABLE legacy_migration_dead_letter (
        id UUID PRIMARY KEY,
        run_id UUID NOT NULL REFERENCES legacy_migration_runs(id) ON DELETE CASCADE,
        domain TEXT NOT NULL,
        legacy_id TEXT NOT NULL,
        reason TEXT NOT NULL,
        payload JSONB NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );`,
    columns: [
      col('id', 'UUID', false),
      col('run_id', 'UUID', false),
      col('domain', 'TEXT', false, null, false, true),
      col('legacy_id', 'TEXT', false, null, false, true),
      col('reason', 'TEXT', false, null, false, true),
      col('payload', 'JSONB', false, null),
      col('created_at', 'TIMESTAMPTZ', false, 'NOW()'),
    ],
  },
];

export const TARGET_INDEXES: TargetIndexSpec[] = [
  {
    name: 'uq_raw_scrobbles_source_event',
    table: 'raw_scrobbles',
    unique: true,
    validationKind: 'raw_source_event',
    createSql: `CREATE UNIQUE INDEX uq_raw_scrobbles_source_event ON raw_scrobbles (source_id, source_event_id) WHERE source_event_id IS NOT NULL;`,
  },
  {
    name: 'uq_raw_scrobbles_source_payload_hash_no_event',
    table: 'raw_scrobbles',
    unique: true,
    validationKind: 'raw_payload_hash_no_event',
    createSql: `CREATE UNIQUE INDEX uq_raw_scrobbles_source_payload_hash_no_event ON raw_scrobbles (source_id, payload_hash) WHERE source_event_id IS NULL;`,
  },
  {
    name: 'uq_normalized_scrobbles_raw_scrobble_id',
    table: 'normalized_scrobbles',
    unique: true,
    validationKind: 'normalized_raw_id',
    createSql: `CREATE UNIQUE INDEX uq_normalized_scrobbles_raw_scrobble_id ON normalized_scrobbles (raw_scrobble_id);`,
  },
  {
    name: 'idx_raw_scrobbles_status_received',
    table: 'raw_scrobbles',
    unique: false,
    createSql: `CREATE INDEX idx_raw_scrobbles_status_received ON raw_scrobbles (processing_status, received_at ASC);`,
  },
  {
    name: 'idx_raw_scrobbles_source_received',
    table: 'raw_scrobbles',
    unique: false,
    createSql: `CREATE INDEX idx_raw_scrobbles_source_received ON raw_scrobbles (source_id, received_at DESC);`,
  },
  {
    name: 'idx_normalized_scrobbles_listened_at',
    table: 'normalized_scrobbles',
    unique: false,
    createSql: `CREATE INDEX idx_normalized_scrobbles_listened_at ON normalized_scrobbles (listened_at_utc DESC);`,
  },
  {
    name: 'idx_normalized_scrobbles_artist_id',
    table: 'normalized_scrobbles',
    unique: false,
    createSql: `CREATE INDEX idx_normalized_scrobbles_artist_id ON normalized_scrobbles (artist_id);`,
  },
  {
    name: 'idx_normalized_scrobbles_album_id',
    table: 'normalized_scrobbles',
    unique: false,
    createSql: `CREATE INDEX idx_normalized_scrobbles_album_id ON normalized_scrobbles (album_id);`,
  },
  {
    name: 'idx_normalized_scrobbles_track_id',
    table: 'normalized_scrobbles',
    unique: false,
    createSql: `CREATE INDEX idx_normalized_scrobbles_track_id ON normalized_scrobbles (track_id);`,
  },
  {
    name: 'idx_normalized_scrobbles_metadata_status',
    table: 'normalized_scrobbles',
    unique: false,
    createSql: `CREATE INDEX idx_normalized_scrobbles_metadata_status ON normalized_scrobbles (metadata_status);`,
  },
  {
    name: 'idx_artists_normalized_name',
    table: 'artists',
    unique: false,
    createSql: `CREATE INDEX idx_artists_normalized_name ON artists (normalized_name);`,
  },
  {
    name: 'idx_albums_artist_title',
    table: 'albums',
    unique: false,
    createSql: `CREATE INDEX idx_albums_artist_title ON albums (artist_id, normalized_title);`,
  },
  {
    name: 'idx_tracks_artist_title',
    table: 'tracks',
    unique: false,
    createSql: `CREATE INDEX idx_tracks_artist_title ON tracks (artist_id, normalized_title);`,
  },
  {
    name: 'idx_external_entity_ids_uuid',
    table: 'external_entity_ids',
    unique: false,
    createSql: `CREATE INDEX idx_external_entity_ids_uuid ON external_entity_ids (entity_type, entity_uuid);`,
  },
  {
    name: 'idx_metadata_provenance_entity',
    table: 'metadata_provenance',
    unique: false,
    createSql: `CREATE INDEX idx_metadata_provenance_entity ON metadata_provenance (entity_type, entity_id, priority DESC, retrieved_at DESC);`,
  },
  {
    name: 'idx_enrichment_jobs_fair_queue',
    table: 'enrichment_jobs',
    unique: false,
    createSql: `CREATE INDEX idx_enrichment_jobs_fair_queue ON enrichment_jobs (status, next_run_at ASC, priority ASC, attempts ASC, created_at ASC);`,
  },
  {
    name: 'idx_workspaces_active_updated',
    table: 'workspaces',
    unique: false,
    createSql: `CREATE INDEX idx_workspaces_active_updated ON workspaces (updated_at DESC) WHERE deleted_at IS NULL;`,
  },
  {
    name: 'idx_media_asset_links_entity',
    table: 'media_asset_links',
    unique: false,
    createSql: `CREATE INDEX idx_media_asset_links_entity ON media_asset_links (entity_type, entity_id, asset_role);`,
  },
];

export const TARGET_FOREIGN_KEYS: TargetForeignKeySpec[] = [
  { name: 'fk_albums_artist_id', table: 'albums', column: 'artist_id', refTable: 'artists', refColumn: 'id', onDelete: 'SET NULL' },
  { name: 'fk_tracks_artist_id', table: 'tracks', column: 'artist_id', refTable: 'artists', refColumn: 'id', onDelete: 'SET NULL' },
  { name: 'fk_tracks_album_id', table: 'tracks', column: 'album_id', refTable: 'albums', refColumn: 'id', onDelete: 'SET NULL' },
  { name: 'fk_raw_scrobbles_batch', table: 'raw_scrobbles', column: 'ingestion_batch_id', refTable: 'ingestion_batches', refColumn: 'id', onDelete: 'SET NULL' },
  { name: 'fk_normalized_scrobbles_raw', table: 'normalized_scrobbles', column: 'raw_scrobble_id', refTable: 'raw_scrobbles', refColumn: 'id', onDelete: 'RESTRICT' },
  { name: 'fk_normalized_scrobbles_artist', table: 'normalized_scrobbles', column: 'artist_id', refTable: 'artists', refColumn: 'id', onDelete: 'SET NULL' },
  { name: 'fk_normalized_scrobbles_album', table: 'normalized_scrobbles', column: 'album_id', refTable: 'albums', refColumn: 'id', onDelete: 'SET NULL' },
  { name: 'fk_normalized_scrobbles_track', table: 'normalized_scrobbles', column: 'track_id', refTable: 'tracks', refColumn: 'id', onDelete: 'SET NULL' },
  { name: 'fk_enrichment_attempts_job', table: 'enrichment_attempts', column: 'enrichment_job_id', refTable: 'enrichment_jobs', refColumn: 'id', onDelete: 'CASCADE' },
  { name: 'fk_workspace_revisions_ws', table: 'workspace_revisions', column: 'workspace_id', refTable: 'workspaces', refColumn: 'id', onDelete: 'CASCADE' },
  { name: 'fk_booklet_revisions_booklet', table: 'booklet_revisions', column: 'booklet_id', refTable: 'booklets', refColumn: 'id', onDelete: 'CASCADE' },
  { name: 'fk_media_asset_links_storage', table: 'media_asset_links', column: 'storage_object_id', refTable: 'storage_objects', refColumn: 'id', onDelete: 'RESTRICT' },
  { name: 'fk_legacy_migration_dl_run', table: 'legacy_migration_dead_letter', column: 'run_id', refTable: 'legacy_migration_runs', refColumn: 'id', onDelete: 'CASCADE' },
];

const IMMUTABILITY_FUNCTION_SQL = `
CREATE OR REPLACE FUNCTION prevent_raw_scrobble_payload_mutation()
RETURNS TRIGGER AS $$
BEGIN
  IF NEW.raw_payload IS DISTINCT FROM OLD.raw_payload
     OR NEW.source_id IS DISTINCT FROM OLD.source_id
     OR NEW.source_event_id IS DISTINCT FROM OLD.source_event_id
     OR NEW.payload_hash IS DISTINCT FROM OLD.payload_hash
     OR NEW.received_at IS DISTINCT FROM OLD.received_at THEN
    RAISE EXCEPTION 'raw_scrobbles immutable source archive fields cannot be modified';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;`;

const IMMUTABILITY_TRIGGER_SQL = `
CREATE TRIGGER trg_raw_scrobbles_immutable
  BEFORE UPDATE ON raw_scrobbles
  FOR EACH ROW
  EXECUTE FUNCTION prevent_raw_scrobble_payload_mutation();`;

const LEGACY_PRESERVED_COLUMNS = new Map<string, string[]>([
  ['raw_scrobbles', ['source_scrobble_id', 'ingested_at']],
  [
    'app_settings',
    [
      'id',
      'listenbrainz_username',
      'last_sync_at',
      'auto_enrich_on_sync',
      'sync_checkpoints',
      'created_at',
    ],
  ],
  ['workspaces', ['config']],
]);

const APP_SETTINGS_KNOWN_LEGACY_COLS = [
  'listenbrainz_username',
  'last_sync_at',
  'auto_enrich_on_sync',
  'sync_checkpoints',
] as const;

const APP_SETTINGS_MAPPED_OR_ALLOWED_COLS = new Set<string>([
  'key',
  'value',
  'updated_at',
  'id',
  'created_at',
  ...APP_SETTINGS_KNOWN_LEGACY_COLS,
]);

function parseLegacySyncCheckpoints(
  raw: unknown
): { ok: true; value: Record<string, unknown> } | { ok: false; reason: string } {
  if (raw === null || raw === undefined) {
    return { ok: true, value: {} };
  }
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed) {
      return { ok: true, value: {} };
    }
    try {
      const parsed: unknown = JSON.parse(trimmed);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return {
          ok: false,
          reason: 'app_settings.sync_checkpoints JSON string must parse to a JSON object.',
        };
      }
      return { ok: true, value: parsed as Record<string, unknown> };
    } catch {
      return {
        ok: false,
        reason: 'app_settings.sync_checkpoints contains malformed JSON string.',
      };
    }
  }
  if (typeof raw === 'object' && !Array.isArray(raw)) {
    return { ok: true, value: raw as Record<string, unknown> };
  }
  return {
    ok: false,
    reason: 'app_settings.sync_checkpoints has unsupported non-object value.',
  };
}

function rowNeedsLegacyPrefsMigration(
  row: Record<string, unknown>,
  hasValueColumn: boolean,
  parsedCheckpoints: Record<string, unknown>
): boolean {
  const rawVal = hasValueColumn ? row.value : undefined;
  if (!rawVal || typeof rawVal !== 'object' || Array.isArray(rawVal)) {
    return true;
  }
  const v = rawVal as Record<string, unknown>;
  const hasLegacyUsername =
    typeof row.listenbrainz_username === 'string' && row.listenbrainz_username.trim().length > 0;
  const hasLegacyLastSync =
    row.last_sync_at !== null &&
    row.last_sync_at !== undefined &&
    String(row.last_sync_at).trim() !== '';
  const hasLegacyAutoEnrich = row.auto_enrich_on_sync === true;
  const hasLegacyCheckpoints = Object.keys(parsedCheckpoints).length > 0;
  const hasAnyLegacyValue =
    hasLegacyUsername || hasLegacyLastSync || hasLegacyAutoEnrich || hasLegacyCheckpoints;

  if (Object.keys(v).length === 0) {
    return true;
  }
  if (!hasAnyLegacyValue) {
    return false;
  }

  const valMissingUsername =
    hasLegacyUsername &&
    (typeof v.listenbrainzUsername !== 'string' || v.listenbrainzUsername.trim().length === 0);
  const valMissingLastSync =
    hasLegacyLastSync && (v.lastSyncAt === null || v.lastSyncAt === undefined || v.lastSyncAt === '');
  const valMissingAutoEnrich = hasLegacyAutoEnrich && typeof v.autoEnrichOnSync !== 'boolean';
  const valDefaultFalseWhileEmpty =
    hasLegacyAutoEnrich &&
    v.autoEnrichOnSync === false &&
    (typeof v.listenbrainzUsername !== 'string' || v.listenbrainzUsername.trim().length === 0) &&
    (v.lastSyncAt === null || v.lastSyncAt === undefined || v.lastSyncAt === '') &&
    (!v.syncCheckpoints ||
      typeof v.syncCheckpoints !== 'object' ||
      Object.keys(v.syncCheckpoints as Record<string, unknown>).length === 0);
  const valMissingCheckpoints =
    hasLegacyCheckpoints &&
    (!v.syncCheckpoints ||
      typeof v.syncCheckpoints !== 'object' ||
      Array.isArray(v.syncCheckpoints) ||
      Object.keys(v.syncCheckpoints as Record<string, unknown>).length === 0);

  return (
    valMissingUsername ||
    valMissingLastSync ||
    valMissingAutoEnrich ||
    valDefaultFalseWhileEmpty ||
    valMissingCheckpoints
  );
}

function parseLegacyWorkspaceConfigObject(
  raw: unknown
): { ok: true; value: Record<string, unknown> } | { ok: false; reason: string } {
  if (raw === null || raw === undefined) {
    return { ok: false, reason: 'workspaces.config is NULL.' };
  }
  let candidate: unknown = raw;
  if (typeof candidate === 'string') {
    const trimmed = candidate.trim();
    if (!trimmed) {
      return { ok: false, reason: 'workspaces.config is an empty string.' };
    }
    try {
      candidate = JSON.parse(trimmed);
    } catch {
      return { ok: false, reason: 'workspaces.config contains malformed JSON.' };
    }
  }
  if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate)) {
    return { ok: false, reason: 'workspaces.config must be a JSON object.' };
  }
  return { ok: true, value: candidate as Record<string, unknown> };
}

function isValidWorkspaceCanvasObject(
  candidate: unknown
): candidate is Record<string, unknown> {
  if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate)) {
    return false;
  }
  const c = candidate as Record<string, unknown>;
  return (
    typeof c.width === 'number' &&
    Number.isFinite(c.width) &&
    c.width > 0 &&
    typeof c.height === 'number' &&
    Number.isFinite(c.height) &&
    c.height > 0 &&
    typeof c.preset === 'string' &&
    c.preset.trim().length > 0 &&
    typeof c.backgroundColor === 'string' &&
    c.backgroundColor.trim().length > 0 &&
    typeof c.showGrid === 'boolean' &&
    typeof c.snapToGrid === 'boolean' &&
    (c.snapToGuides === undefined || typeof c.snapToGuides === 'boolean') &&
    typeof c.gridSize === 'number' &&
    Number.isFinite(c.gridSize) &&
    c.gridSize > 0 &&
    (c.locked === undefined || typeof c.locked === 'boolean') &&
    (c.guides === undefined ||
      (typeof c.guides === 'object' &&
        c.guides !== null &&
        !Array.isArray(c.guides) &&
        typeof (c.guides as Record<string, unknown>).enabled === 'boolean'))
  );
}

function extractCanvasFromLegacyWorkspaceConfig(
  rawConfig: unknown
): { ok: true; canvas: Record<string, unknown> } | { ok: false; reason: string } {
  const parsed = parseLegacyWorkspaceConfigObject(rawConfig);
  if (!parsed.ok) {
    return parsed;
  }
  const obj = parsed.value;
  if ('canvas' in obj) {
    let canvasCandidate: unknown = obj.canvas;
    if (typeof canvasCandidate === 'string') {
      try {
        canvasCandidate = JSON.parse(canvasCandidate);
      } catch {
        return { ok: false, reason: 'workspaces.config.canvas contains malformed JSON string.' };
      }
    }
    if (!isValidWorkspaceCanvasObject(canvasCandidate)) {
      return {
        ok: false,
        reason: 'workspaces.config.canvas is missing required canvas fields or is empty.',
      };
    }
    return { ok: true, canvas: canvasCandidate };
  }
  if (isValidWorkspaceCanvasObject(obj)) {
    return { ok: true, canvas: obj };
  }
  return {
    ok: false,
    reason: 'workspaces.config does not contain a valid deterministic canvas object.',
  };
}

function extractBlocksFromLegacyWorkspaceConfig(
  rawConfig: unknown
):
  | { ok: true; hasBlocks: true; blocks: unknown[] }
  | { ok: true; hasBlocks: false }
  | { ok: false; reason: string } {
  const parsed = parseLegacyWorkspaceConfigObject(rawConfig);
  if (!parsed.ok) {
    return parsed;
  }
  const obj = parsed.value;
  if (!('blocks' in obj) || obj.blocks === undefined) {
    return { ok: true, hasBlocks: false };
  }
  if (Array.isArray(obj.blocks)) {
    return { ok: true, hasBlocks: true, blocks: obj.blocks };
  }
  return {
    ok: false,
    reason: 'workspaces.config.blocks exists but is not a JSON array.',
  };
}

export class SchemaReconciler {
  private readonly txManager: TransactionManager;
  private readonly migrationManager: MigrationManager;

  constructor(private readonly db: DatabaseConnection) {
    this.txManager = new TransactionManager(db);
    this.migrationManager = new MigrationManager(db);
  }

  private async inspectAppSettingsCompatibility(
    queryable: DbQueryable,
    existingTableSet: Set<string>,
    colsByTable: Map<string, Map<string, InspectedColumnMeta>>,
    indexes: Array<{ indexname: string; tablename: string; indexdef?: string }>
  ): Promise<AppSettingsCompatibilityReport> {
    if (!existingTableSet.has('app_settings')) {
      return {
        tableExists: false,
        mode: 'table_missing',
        rowCount: 0,
        presentColumns: [],
        legacyColumns: [],
        hasKeyColumn: false,
        hasValueColumn: false,
        hasUpdatedAtColumn: false,
        nullKeyCount: 0,
        duplicateKeyCount: 0,
        hasUniqueKeyIndex: false,
        hasPrimaryKey: false,
        canMapDeterministically: true,
        targetKey: null,
        unmappedLegacyColumns: [],
        conflictReason: null,
      };
    }

    const colMap = colsByTable.get('app_settings') ?? new Map<string, InspectedColumnMeta>();
    const presentColumns = [...colMap.keys()];
    const hasKeyColumn = colMap.has('key');
    const hasValueColumn = colMap.has('value');
    const hasUpdatedAtColumn = colMap.has('updated_at');
    const targetColSet = new Set(['key', 'value', 'updated_at']);
    const legacyColumns = presentColumns.filter((c) => !targetColSet.has(c));
    const unmappedLegacyColumns = presentColumns.filter(
      (c) => !APP_SETTINGS_MAPPED_OR_ALLOWED_COLS.has(c)
    );
    const hasRecognizableLegacySettingsCols = APP_SETTINGS_KNOWN_LEGACY_COLS.some((c) =>
      colMap.has(c)
    );

    const pkRes = await queryable.query<{ c: string | number }>(
      `SELECT COUNT(*) AS c
       FROM information_schema.table_constraints
       WHERE table_schema = 'public'
         AND table_name = 'app_settings'
         AND constraint_type = 'PRIMARY KEY';`
    );
    const hasPrimaryKey = Number(pkRes.rows[0]?.c ?? 0) > 0;

    const hasUniqueKeyIndex = indexes.some(
      (idx) =>
        idx.tablename === 'app_settings' &&
        Boolean(idx.indexdef) &&
        /\bunique\b/i.test(idx.indexdef ?? '') &&
        /\(\s*key\s*\)/i.test(idx.indexdef ?? '')
    );

    const countRes = await queryable.query<{ c: string | number }>(
      `SELECT COUNT(*) AS c FROM app_settings;`
    );
    const rowCount = Number(countRes.rows[0]?.c ?? 0);

    if (unmappedLegacyColumns.length > 0) {
      return {
        tableExists: true,
        mode: 'conflict_blocker',
        rowCount,
        presentColumns,
        legacyColumns,
        hasKeyColumn,
        hasValueColumn,
        hasUpdatedAtColumn,
        nullKeyCount: hasKeyColumn ? 0 : rowCount,
        duplicateKeyCount: 0,
        hasUniqueKeyIndex,
        hasPrimaryKey,
        canMapDeterministically: false,
        targetKey: null,
        unmappedLegacyColumns,
        conflictReason: `app_settings contains unmapped legacy column(s) without an explicit mapping rule: ${unmappedLegacyColumns.join(', ')}.`,
      };
    }

    if (rowCount === 0) {
      return {
        tableExists: true,
        mode: 'clean_empty',
        rowCount: 0,
        presentColumns,
        legacyColumns,
        hasKeyColumn,
        hasValueColumn,
        hasUpdatedAtColumn,
        nullKeyCount: 0,
        duplicateKeyCount: 0,
        hasUniqueKeyIndex,
        hasPrimaryKey,
        canMapDeterministically: true,
        targetKey: null,
        unmappedLegacyColumns: [],
        conflictReason: null,
      };
    }

    // Validate sync_checkpoints JSON syntax when column exists on non-empty table
    if (colMap.has('sync_checkpoints')) {
      const cpRes = await queryable.query<{ sync_checkpoints: unknown }>(
        `SELECT sync_checkpoints FROM app_settings;`
      );
      for (const cpRow of cpRes.rows) {
        const parsedCp = parseLegacySyncCheckpoints(cpRow.sync_checkpoints);
        if (!parsedCp.ok) {
          return {
            tableExists: true,
            mode: 'conflict_blocker',
            rowCount,
            presentColumns,
            legacyColumns,
            hasKeyColumn,
            hasValueColumn,
            hasUpdatedAtColumn,
            nullKeyCount: hasKeyColumn ? 0 : rowCount,
            duplicateKeyCount: 0,
            hasUniqueKeyIndex,
            hasPrimaryKey,
            canMapDeterministically: false,
            targetKey: null,
            unmappedLegacyColumns: [],
            conflictReason: parsedCp.reason,
          };
        }
      }
    }

    if (!hasKeyColumn) {
      if (rowCount === 1 && hasRecognizableLegacySettingsCols) {
        return {
          tableExists: true,
          mode: 'single_legacy_mappable',
          rowCount,
          presentColumns,
          legacyColumns,
          hasKeyColumn: false,
          hasValueColumn,
          hasUpdatedAtColumn,
          nullKeyCount: 1,
          duplicateKeyCount: 0,
          hasUniqueKeyIndex: false,
          hasPrimaryKey,
          canMapDeterministically: true,
          targetKey: 'app_preferences',
          unmappedLegacyColumns: [],
          conflictReason: null,
        };
      }

      const reason =
        rowCount > 1
          ? `app_settings contains ${rowCount} rows and lacks "key" column; cannot deterministically assign keys without inventing arbitrary identifiers.`
          : `app_settings contains ${rowCount} row(s), lacks "key" column, and has no recognizable legacy configuration columns (${APP_SETTINGS_KNOWN_LEGACY_COLS.join(', ')}); halting to avoid arbitrary key mapping.`;

      return {
        tableExists: true,
        mode: 'conflict_blocker',
        rowCount,
        presentColumns,
        legacyColumns,
        hasKeyColumn: false,
        hasValueColumn,
        hasUpdatedAtColumn,
        nullKeyCount: rowCount,
        duplicateKeyCount: 0,
        hasUniqueKeyIndex: false,
        hasPrimaryKey,
        canMapDeterministically: false,
        targetKey: null,
        unmappedLegacyColumns: [],
        conflictReason: reason,
      };
    }

    const keyAuditRes = await queryable.query<{
      null_cnt: string | number;
      has_app_prefs: string | number;
    }>(
      `SELECT
         COUNT(*) FILTER (WHERE key IS NULL OR BTRIM(key) = '') AS null_cnt,
         COUNT(*) FILTER (WHERE key = 'app_preferences') AS has_app_prefs
       FROM app_settings;`
    );
    const nullKeyCount = Number(keyAuditRes.rows[0]?.null_cnt ?? 0);
    const hasAppPreferences = Number(keyAuditRes.rows[0]?.has_app_prefs ?? 0) > 0;

    const dupKeyRes = await queryable.query<{ c: string | number }>(
      `SELECT COUNT(*) AS c FROM (
         SELECT key
         FROM app_settings
         WHERE key IS NOT NULL AND BTRIM(key) <> ''
         GROUP BY key
         HAVING COUNT(*) > 1
       ) d;`
    );
    const duplicateKeyCount = Number(dupKeyRes.rows[0]?.c ?? 0);

    if (duplicateKeyCount > 0) {
      return {
        tableExists: true,
        mode: 'conflict_blocker',
        rowCount,
        presentColumns,
        legacyColumns,
        hasKeyColumn: true,
        hasValueColumn,
        hasUpdatedAtColumn,
        nullKeyCount,
        duplicateKeyCount,
        hasUniqueKeyIndex,
        hasPrimaryKey,
        canMapDeterministically: false,
        targetKey: null,
        unmappedLegacyColumns: [],
        conflictReason: `app_settings has ${duplicateKeyCount} duplicate non-null key group(s); refusing to delete or merge rows automatically.`,
      };
    }

    if (nullKeyCount > 0) {
      if (nullKeyCount === 1 && !hasAppPreferences && hasRecognizableLegacySettingsCols) {
        return {
          tableExists: true,
          mode: 'single_legacy_mappable',
          rowCount,
          presentColumns,
          legacyColumns,
          hasKeyColumn: true,
          hasValueColumn,
          hasUpdatedAtColumn,
          nullKeyCount,
          duplicateKeyCount: 0,
          hasUniqueKeyIndex,
          hasPrimaryKey,
          canMapDeterministically: true,
          targetKey: 'app_preferences',
          unmappedLegacyColumns: [],
          conflictReason: null,
        };
      }

      const reason = hasAppPreferences
        ? `app_settings has ${nullKeyCount} row(s) with NULL/empty key while key='app_preferences' already exists; halting to prevent overwrite.`
        : nullKeyCount > 1
        ? `app_settings has ${nullKeyCount} rows with NULL/empty key; cannot deterministically assign keys without arbitrary values.`
        : `app_settings has a NULL/empty key row without recognizable legacy columns; refusing arbitrary key assignment.`;

      return {
        tableExists: true,
        mode: 'conflict_blocker',
        rowCount,
        presentColumns,
        legacyColumns,
        hasKeyColumn: true,
        hasValueColumn,
        hasUpdatedAtColumn,
        nullKeyCount,
        duplicateKeyCount: 0,
        hasUniqueKeyIndex,
        hasPrimaryKey,
        canMapDeterministically: false,
        targetKey: null,
        unmappedLegacyColumns: [],
        conflictReason: reason,
      };
    }

    // Even when key column is present and non-null (or already set to 'app_preferences'),
    // check whether legacy configuration columns still have data awaiting migration into value JSONB
    // (including when value is '{}' or partially populated).
    if (hasRecognizableLegacySettingsCols) {
      const selectable = ['key', ...(hasValueColumn ? ['value'] : []), ...APP_SETTINGS_KNOWN_LEGACY_COLS]
        .filter((c, i, arr) => colMap.has(c) && arr.indexOf(c) === i);
      const rowsRes = await queryable.query<Record<string, unknown>>(
        `SELECT ${selectable.join(', ')} FROM app_settings;`
      );
      const rowsNeedingMigration: Record<string, unknown>[] = [];
      for (const r of rowsRes.rows) {
        const parsedCp = parseLegacySyncCheckpoints(r.sync_checkpoints);
        if (!parsedCp.ok) {
          return {
            tableExists: true,
            mode: 'conflict_blocker',
            rowCount,
            presentColumns,
            legacyColumns,
            hasKeyColumn: true,
            hasValueColumn,
            hasUpdatedAtColumn,
            nullKeyCount: 0,
            duplicateKeyCount: 0,
            hasUniqueKeyIndex,
            hasPrimaryKey,
            canMapDeterministically: false,
            targetKey: null,
            unmappedLegacyColumns: [],
            conflictReason: parsedCp.reason,
          };
        }
        if (rowNeedsLegacyPrefsMigration(r, hasValueColumn, parsedCp.value)) {
          rowsNeedingMigration.push(r);
        }
      }

      if (rowsNeedingMigration.length === 1 && rowsNeedingMigration[0].key === 'app_preferences') {
        return {
          tableExists: true,
          mode: 'single_legacy_mappable',
          rowCount,
          presentColumns,
          legacyColumns,
          hasKeyColumn: true,
          hasValueColumn,
          hasUpdatedAtColumn,
          nullKeyCount: 0,
          duplicateKeyCount: 0,
          hasUniqueKeyIndex,
          hasPrimaryKey,
          canMapDeterministically: true,
          targetKey: 'app_preferences',
          unmappedLegacyColumns: [],
          conflictReason: null,
        };
      }

      if (rowsNeedingMigration.length > 0) {
        return {
          tableExists: true,
          mode: 'conflict_blocker',
          rowCount,
          presentColumns,
          legacyColumns,
          hasKeyColumn: true,
          hasValueColumn,
          hasUpdatedAtColumn,
          nullKeyCount: 0,
          duplicateKeyCount: 0,
          hasUniqueKeyIndex,
          hasPrimaryKey,
          canMapDeterministically: false,
          targetKey: null,
          unmappedLegacyColumns: [],
          conflictReason:
            rowsNeedingMigration.length > 1
              ? `app_settings has ${rowsNeedingMigration.length} rows with unmigrated legacy configuration columns; refusing ambiguous multi-row merge.`
              : `app_settings has unmigrated legacy configuration columns on key='${String(rowsNeedingMigration[0].key)}' instead of 'app_preferences'; refusing implicit overwrite.`,
        };
      }
    }

    return {
      tableExists: true,
      mode: 'v2_ready',
      rowCount,
      presentColumns,
      legacyColumns,
      hasKeyColumn: true,
      hasValueColumn,
      hasUpdatedAtColumn,
      nullKeyCount: 0,
      duplicateKeyCount: 0,
      hasUniqueKeyIndex,
      hasPrimaryKey,
      canMapDeterministically: true,
      targetKey: null,
      unmappedLegacyColumns: [],
      conflictReason: null,
    };
  }

  private async inspectWorkspacesCompatibility(
    queryable: DbQueryable,
    existingTableSet: Set<string>,
    colsByTable: Map<string, Map<string, InspectedColumnMeta>>
  ): Promise<WorkspacesCompatibilityReport> {
    if (!existingTableSet.has('workspaces')) {
      return {
        tableExists: false,
        rowCount: 0,
        hasConfigColumn: false,
        hasCanvasColumn: false,
        hasBlocksColumn: false,
        configIsNotNull: false,
        nullCanvasCount: 0,
        backfillableCanvasFromConfigCount: 0,
        backfillableBlocksFromConfigCount: 0,
        unmappableCanvasCount: 0,
        unmappableBlocksCount: 0,
        canMapDeterministically: true,
        conflictReason: null,
      };
    }

    const colMap = colsByTable.get('workspaces') ?? new Map<string, InspectedColumnMeta>();
    const hasConfigColumn = colMap.has('config');
    const hasCanvasColumn = colMap.has('canvas');
    const hasBlocksColumn = colMap.has('blocks');
    const configIsNotNull = colMap.get('config')?.is_nullable === 'NO';

    const countRes = await queryable.query<{ c: string | number }>(
      `SELECT COUNT(*) AS c FROM workspaces;`
    );
    const rowCount = Number(countRes.rows[0]?.c ?? 0);

    if (rowCount === 0) {
      return {
        tableExists: true,
        rowCount: 0,
        hasConfigColumn,
        hasCanvasColumn,
        hasBlocksColumn,
        configIsNotNull,
        nullCanvasCount: 0,
        backfillableCanvasFromConfigCount: 0,
        backfillableBlocksFromConfigCount: 0,
        unmappableCanvasCount: 0,
        unmappableBlocksCount: 0,
        canMapDeterministically: true,
        conflictReason: null,
      };
    }

    const selectCols = [
      'id',
      ...(hasConfigColumn ? ['config'] : []),
      ...(hasCanvasColumn ? ['canvas'] : []),
      ...(hasBlocksColumn ? ['blocks'] : []),
    ];
    const whereClause =
      hasCanvasColumn && hasBlocksColumn
        ? `WHERE canvas IS NULL OR blocks IS NULL`
        : hasCanvasColumn && !hasConfigColumn
        ? `WHERE canvas IS NULL`
        : '';

    const rowsRes = await queryable.query<{
      id: string;
      config?: unknown;
      canvas?: unknown;
      blocks?: unknown;
    }>(`SELECT ${selectCols.join(', ')} FROM workspaces${whereClause ? ` ${whereClause}` : ''};`);

    let nullCanvasCount = 0;
    let backfillableCanvasFromConfigCount = 0;
    let backfillableBlocksFromConfigCount = 0;
    let unmappableCanvasCount = 0;
    let unmappableBlocksCount = 0;
    let conflictReason: string | null = null;

    for (const row of rowsRes.rows) {
      const missingCanvas = !hasCanvasColumn || row.canvas === null || row.canvas === undefined;
      if (missingCanvas) {
        nullCanvasCount += 1;
        if (!hasConfigColumn) {
          unmappableCanvasCount += 1;
          conflictReason ??=
            'workspaces has row(s) missing canvas and no legacy config column; refusing synthetic default.';
        } else {
          const extracted = extractCanvasFromLegacyWorkspaceConfig(row.config);
          if (extracted.ok) {
            backfillableCanvasFromConfigCount += 1;
          } else {
            unmappableCanvasCount += 1;
            conflictReason ??= `workspaces row ${row.id}: ${extracted.reason}`;
          }
        }
      }

      const missingBlocks = !hasBlocksColumn || row.blocks === null || row.blocks === undefined;
      if (missingBlocks && hasConfigColumn) {
        const extractedBlocks = extractBlocksFromLegacyWorkspaceConfig(row.config);
        if (!extractedBlocks.ok) {
          unmappableBlocksCount += 1;
          conflictReason ??= `workspaces row ${row.id}: ${extractedBlocks.reason}`;
        } else if (extractedBlocks.hasBlocks) {
          backfillableBlocksFromConfigCount += 1;
        }
      }
    }

    return {
      tableExists: true,
      rowCount,
      hasConfigColumn,
      hasCanvasColumn,
      hasBlocksColumn,
      configIsNotNull,
      nullCanvasCount,
      backfillableCanvasFromConfigCount,
      backfillableBlocksFromConfigCount,
      unmappableCanvasCount,
      unmappableBlocksCount,
      canMapDeterministically: unmappableCanvasCount === 0 && unmappableBlocksCount === 0,
      conflictReason,
    };
  }

  public async inspectPreflight(queryable: DbQueryable = this.db): Promise<SchemaPreflightReport> {
    const inspectedAt = new Date().toISOString();

    const tablesRes = await queryable.query<{ table_name: string }>(
      `SELECT table_name
       FROM information_schema.tables
       WHERE table_schema = 'public'
       ORDER BY table_name ASC;`
    );
    const existingTableSet = new Set(tablesRes.rows.map((r) => r.table_name));
    const existingTables = [...existingTableSet].sort();
    const missingTables = TARGET_TABLES.map((t) => t.name).filter((n) => !existingTableSet.has(n));

    const colsRes = await queryable.query<InspectedColumnMeta & { table_name: string }>(
      `SELECT table_name, column_name, data_type, udt_name, is_nullable, column_default
       FROM information_schema.columns
       WHERE table_schema = 'public'
       ORDER BY table_name ASC, ordinal_position ASC;`
    );
    const colsByTable = new Map<string, Map<string, InspectedColumnMeta>>();
    for (const row of colsRes.rows) {
      let tableCols = colsByTable.get(row.table_name);
      if (!tableCols) {
        tableCols = new Map();
        colsByTable.set(row.table_name, tableCols);
      }
      tableCols.set(row.column_name, row);
    }

    const missingColumns: SchemaColumnDiff[] = [];
    const preservedLegacyColumns: Array<{ table: string; column: string; dataType: string }> = [];
    for (const spec of TARGET_TABLES) {
      if (!existingTableSet.has(spec.name)) continue;
      const existingCols = colsByTable.get(spec.name) ?? new Map<string, InspectedColumnMeta>();
      for (const colSpec of spec.columns) {
        if (!existingCols.has(colSpec.name)) {
          missingColumns.push({
            table: spec.name,
            column: colSpec.name,
            targetType: colSpec.targetType,
            nullable: colSpec.nullable,
            defaultExpr: colSpec.defaultExpr,
          });
        }
      }
      const targetColSet = new Set(spec.columns.map((c) => c.name));
      for (const [colName, meta] of existingCols.entries()) {
        if (!targetColSet.has(colName) || (LEGACY_PRESERVED_COLUMNS.get(spec.name) ?? []).includes(colName)) {
          preservedLegacyColumns.push({
            table: spec.name,
            column: colName,
            dataType: meta.data_type || meta.udt_name,
          });
        }
      }
    }

    // Legacy archive inspection (read-only)
    const neecapStorageExists = existingTableSet.has('neecap_storage');
    let masterStoreExists = false;
    let masterStoreBytes: number | null = null;
    if (neecapStorageExists) {
      const archiveRes = await queryable.query<{ bytes: string | number | null }>(
        `SELECT octet_length(data::text) AS bytes
         FROM neecap_storage
         WHERE key = 'master_store'
         LIMIT 1;`
      );
      if (archiveRes.rows.length > 0) {
        masterStoreExists = true;
        masterStoreBytes = archiveRes.rows[0].bytes !== null ? Number(archiveRes.rows[0].bytes) : null;
      }
    }

    // Indexes & constraints inspection
    const idxRes = await queryable.query<{ indexname: string; tablename: string; indexdef?: string }>(
      `SELECT indexname, tablename, indexdef
       FROM pg_indexes
       WHERE schemaname = 'public';`
    );
    const existingIndexNames = new Set(idxRes.rows.map((r) => r.indexname));
    const missingIndexes = TARGET_INDEXES.filter((idx) => {
      if (existingIndexNames.has(idx.name)) return false;
      // UNIQUE constraint on normalized_scrobbles(raw_scrobble_id) may have auto-created index name
      if (
        idx.name === 'uq_normalized_scrobbles_raw_scrobble_id' &&
        idxRes.rows.some(
          (r) =>
            r.tablename === 'normalized_scrobbles' &&
            r.indexdef?.toLowerCase().includes('unique') &&
            r.indexdef?.toLowerCase().includes('raw_scrobble_id')
        )
      ) {
        return false;
      }
      return true;
    }).map((idx) => ({ name: idx.name, table: idx.table }));

    const fkRes = await queryable.query<{
      table_name: string;
      column_name: string;
      foreign_table_name: string;
      foreign_column_name: string;
      constraint_name: string;
    }>(
      `SELECT tc.table_name, kcu.column_name, ccu.table_name AS foreign_table_name,
              ccu.column_name AS foreign_column_name, tc.constraint_name
       FROM information_schema.table_constraints tc
       JOIN information_schema.key_column_usage kcu
         ON tc.constraint_name = kcu.constraint_name AND tc.table_schema = kcu.table_schema
       JOIN information_schema.constraint_column_usage ccu
         ON ccu.constraint_name = tc.constraint_name AND ccu.table_schema = tc.table_schema
       WHERE tc.constraint_type = 'FOREIGN KEY'
         AND tc.table_schema = 'public';`
    );
    const existingFkSignatureSet = new Set(
      fkRes.rows.map((r) => `${r.table_name}.${r.column_name}->${r.foreign_table_name}.${r.foreign_column_name}`)
    );

    const trigRes = await queryable.query<{ trigger_name: string; event_object_table: string }>(
      `SELECT trigger_name, event_object_table
       FROM information_schema.triggers
       WHERE trigger_schema = 'public';`
    );
    const hasImmutableTrigger = trigRes.rows.some(
      (t) => t.event_object_table === 'raw_scrobbles' && t.trigger_name === 'trg_raw_scrobbles_immutable'
    );

    const appSettingsCompatibility = await this.inspectAppSettingsCompatibility(
      queryable,
      existingTableSet,
      colsByTable,
      idxRes.rows
    );
    const workspacesCompatibility = await this.inspectWorkspacesCompatibility(
      queryable,
      existingTableSet,
      colsByTable
    );

    // Data snapshot & backfill diagnostics
    let rawScrobblesCount = 0;
    let normalizedScrobblesCount = 0;
    let unmatchedRawCount = 0;
    let rawMissingSourceEventIdFromLegacyCount = 0;
    let rawMissingPayloadHashCount = 0;
    let rawMissingReceivedAtCount = 0;
    let receivedAtBackfillableFromIngestedAtCount = 0;

    const rawCols = colsByTable.get('raw_scrobbles');
    const normCols = colsByTable.get('normalized_scrobbles');
    const hasRawTable = existingTableSet.has('raw_scrobbles');
    const hasNormTable = existingTableSet.has('normalized_scrobbles');

    if (hasRawTable) {
      const cRes = await queryable.query<{ c: string | number }>(`SELECT COUNT(*) AS c FROM raw_scrobbles;`);
      rawScrobblesCount = Number(cRes.rows[0]?.c ?? 0);

      if (rawCols?.has('source_scrobble_id') && rawCols?.has('source_event_id')) {
        const res = await queryable.query<{ c: string | number }>(
          `SELECT COUNT(*) AS c FROM raw_scrobbles
           WHERE source_event_id IS NULL AND source_scrobble_id IS NOT NULL AND source_scrobble_id <> '';`
        );
        rawMissingSourceEventIdFromLegacyCount = Number(res.rows[0]?.c ?? 0);
      } else if (rawCols?.has('source_scrobble_id') && !rawCols?.has('source_event_id')) {
        const res = await queryable.query<{ c: string | number }>(
          `SELECT COUNT(*) AS c FROM raw_scrobbles
           WHERE source_scrobble_id IS NOT NULL AND source_scrobble_id <> '';`
        );
        rawMissingSourceEventIdFromLegacyCount = Number(res.rows[0]?.c ?? 0);
      }

      if (rawCols?.has('payload_hash')) {
        const res = await queryable.query<{ c: string | number }>(
          `SELECT COUNT(*) AS c FROM raw_scrobbles WHERE payload_hash IS NULL OR payload_hash = '';`
        );
        rawMissingPayloadHashCount = Number(res.rows[0]?.c ?? 0);
      } else {
        rawMissingPayloadHashCount = rawScrobblesCount;
      }

      if (rawCols?.has('received_at')) {
        const res = await queryable.query<{ c: string | number }>(
          `SELECT COUNT(*) AS c FROM raw_scrobbles WHERE received_at IS NULL;`
        );
        rawMissingReceivedAtCount = Number(res.rows[0]?.c ?? 0);
        if (rawMissingReceivedAtCount > 0 && rawCols.has('ingested_at')) {
          const backRes = await queryable.query<{ c: string | number }>(
            `SELECT COUNT(*) AS c FROM raw_scrobbles WHERE received_at IS NULL AND ingested_at IS NOT NULL;`
          );
          receivedAtBackfillableFromIngestedAtCount = Number(backRes.rows[0]?.c ?? 0);
        }
      } else {
        rawMissingReceivedAtCount = rawScrobblesCount;
        if (rawMissingReceivedAtCount > 0 && rawCols?.has('ingested_at')) {
          const backRes = await queryable.query<{ c: string | number }>(
            `SELECT COUNT(*) AS c FROM raw_scrobbles WHERE ingested_at IS NOT NULL;`
          );
          receivedAtBackfillableFromIngestedAtCount = Number(backRes.rows[0]?.c ?? 0);
        }
      }
    }

    if (hasNormTable) {
      const cRes = await queryable.query<{ c: string | number }>(`SELECT COUNT(*) AS c FROM normalized_scrobbles;`);
      normalizedScrobblesCount = Number(cRes.rows[0]?.c ?? 0);
    }

    if (hasRawTable && hasNormTable && normCols?.has('raw_scrobble_id')) {
      const uRes = await queryable.query<{ c: string | number }>(
        `SELECT COUNT(*) AS c
         FROM raw_scrobbles r
         LEFT JOIN normalized_scrobbles n ON n.raw_scrobble_id = r.id
         WHERE n.id IS NULL;`
      );
      unmatchedRawCount = Number(uRes.rows[0]?.c ?? 0);
    }

    // Constraint & unique index validations
    const constraintValidations: SchemaConstraintValidation[] = [];

    if (appSettingsCompatibility.tableExists) {
      if (appSettingsCompatibility.mode === 'conflict_blocker') {
        constraintValidations.push({
          name: 'app_settings_key_migration',
          table: 'app_settings',
          kind: 'check',
          alreadyPresent: false,
          valid: false,
          violationCount:
            appSettingsCompatibility.duplicateKeyCount > 0
              ? appSettingsCompatibility.duplicateKeyCount
              : appSettingsCompatibility.nullKeyCount,
          detail:
            appSettingsCompatibility.conflictReason ||
            'Ambiguous legacy rows in app_settings; halting compatibility migration cleanly.',
          action: 'deferred_conflict',
        });
      } else if (appSettingsCompatibility.mode === 'single_legacy_mappable') {
        constraintValidations.push({
          name: 'app_settings_key_migration',
          table: 'app_settings',
          kind: 'check',
          alreadyPresent: false,
          valid: true,
          violationCount: 0,
          detail:
            'Single legacy app_settings row can be deterministically mapped to key=app_preferences while preserving legacy columns.',
          action: 'create',
        });
      }
    }

    if (workspacesCompatibility.tableExists) {
      if (!workspacesCompatibility.canMapDeterministically) {
        constraintValidations.push({
          name: 'workspaces_canvas_backfill',
          table: 'workspaces',
          kind: 'check',
          alreadyPresent: false,
          valid: false,
          violationCount:
            workspacesCompatibility.unmappableCanvasCount +
            workspacesCompatibility.unmappableBlocksCount,
          detail:
            workspacesCompatibility.conflictReason ||
            'workspaces contains rows with NULL/missing canvas and unmappable legacy config; refusing synthetic defaults.',
          action: 'deferred_conflict',
        });
      } else if (
        workspacesCompatibility.backfillableCanvasFromConfigCount > 0 ||
        workspacesCompatibility.backfillableBlocksFromConfigCount > 0
      ) {
        constraintValidations.push({
          name: 'workspaces_canvas_backfill',
          table: 'workspaces',
          kind: 'check',
          alreadyPresent: false,
          valid: true,
          violationCount: 0,
          detail: `${workspacesCompatibility.backfillableCanvasFromConfigCount} legacy workspaces row(s) can be deterministically backfilled from config.canvas (and ${workspacesCompatibility.backfillableBlocksFromConfigCount} from config.blocks) while preserving legacy config.`,
          action: 'create',
        });
      }
    }

    for (const idx of TARGET_INDEXES.filter((i) => i.unique)) {
      const alreadyPresent = !missingIndexes.some((m) => m.name === idx.name);
      if (!existingTableSet.has(idx.table)) {
        constraintValidations.push({
          name: idx.name,
          table: idx.table,
          kind: 'unique_index',
          alreadyPresent: false,
          valid: true,
          violationCount: 0,
          detail: 'Target table will be created cleanly.',
          action: 'create',
        });
        continue;
      }

      let violationCount = 0;
      let detail = 'Validated clean against existing rows.';
      if (idx.validationKind === 'raw_source_event') {
        const evtExpr = rawCols?.has('source_event_id')
          ? rawCols?.has('source_scrobble_id')
            ? 'COALESCE(source_event_id, source_scrobble_id)'
            : 'source_event_id'
          : rawCols?.has('source_scrobble_id')
          ? 'source_scrobble_id'
          : null;
        if (evtExpr) {
          const dupRes = await queryable.query<{ c: string | number }>(
            `SELECT COUNT(*) AS c FROM (
               SELECT source_id, ${evtExpr} AS evt
               FROM raw_scrobbles
               WHERE ${evtExpr} IS NOT NULL
               GROUP BY source_id, ${evtExpr}
               HAVING COUNT(*) > 1
             ) d;`
          );
          violationCount = Number(dupRes.rows[0]?.c ?? 0);
          if (violationCount > 0) {
            detail = `${violationCount} duplicate (source_id, source_event_id) groups exist; deferring unique index creation.`;
          }
        }
      } else if (idx.validationKind === 'raw_payload_hash_no_event') {
        if (rawCols?.has('payload_hash')) {
          const evtExpr = rawCols?.has('source_event_id')
            ? rawCols?.has('source_scrobble_id')
              ? 'COALESCE(source_event_id, source_scrobble_id)'
              : 'source_event_id'
            : rawCols?.has('source_scrobble_id')
            ? 'source_scrobble_id'
            : null;
          const noEventFilter = evtExpr ? `${evtExpr} IS NULL` : 'TRUE';
          const dupRes = await queryable.query<{ c: string | number }>(
            `SELECT COUNT(*) AS c FROM (
               SELECT source_id, payload_hash
               FROM raw_scrobbles
               WHERE ${noEventFilter} AND payload_hash IS NOT NULL
               GROUP BY source_id, payload_hash
               HAVING COUNT(*) > 1
             ) d;`
          );
          violationCount = Number(dupRes.rows[0]?.c ?? 0);
          if (violationCount > 0) {
            detail = `${violationCount} duplicate (source_id, payload_hash) groups exist; deferring unique index creation.`;
          }
        } else {
          detail = 'Pending payload_hash column addition and deterministic backfill before index creation.';
        }
      } else if (idx.validationKind === 'normalized_raw_id' && hasNormTable) {
        if (normCols?.has('raw_scrobble_id')) {
          const dupRes = await queryable.query<{ c: string | number }>(
            `SELECT COUNT(*) AS c FROM (
               SELECT raw_scrobble_id
               FROM normalized_scrobbles
               WHERE raw_scrobble_id IS NOT NULL
               GROUP BY raw_scrobble_id
               HAVING COUNT(*) > 1
             ) d;`
          );
          violationCount = Number(dupRes.rows[0]?.c ?? 0);
          if (violationCount > 0) {
            detail = `${violationCount} duplicate raw_scrobble_id groups exist in normalized_scrobbles; deferring unique index.`;
          }
        } else {
          detail = 'Pending raw_scrobble_id column addition on normalized_scrobbles before index creation.';
        }
      }

      constraintValidations.push({
        name: idx.name,
        table: idx.table,
        kind: 'unique_index',
        alreadyPresent,
        valid: violationCount === 0,
        violationCount,
        detail,
        action: alreadyPresent ? 'none' : violationCount === 0 ? 'create' : 'deferred_conflict',
      });
    }

    for (const fk of TARGET_FOREIGN_KEYS) {
      const sig = `${fk.table}.${fk.column}->${fk.refTable}.${fk.refColumn}`;
      const alreadyPresent = existingFkSignatureSet.has(sig);

      if (!existingTableSet.has(fk.table) || !existingTableSet.has(fk.refTable)) {
        constraintValidations.push({
          name: fk.name,
          table: fk.table,
          kind: 'foreign_key',
          alreadyPresent,
          valid: true,
          violationCount: 0,
          detail: 'Parent or child table will be created cleanly.',
          action: alreadyPresent ? 'none' : 'create',
        });
        continue;
      }

      const childCol = colsByTable.get(fk.table)?.get(fk.column);
      const parentCol = colsByTable.get(fk.refTable)?.get(fk.refColumn);
      if (!childCol || !parentCol) {
        constraintValidations.push({
          name: fk.name,
          table: fk.table,
          kind: 'foreign_key',
          alreadyPresent,
          valid: true,
          violationCount: 0,
          detail: 'Pending missing column addition before FK validation/creation.',
          action: alreadyPresent ? 'none' : 'create',
        });
        continue;
      }

      if (childCol.udt_name !== parentCol.udt_name) {
        constraintValidations.push({
          name: fk.name,
          table: fk.table,
          kind: 'foreign_key',
          alreadyPresent,
          valid: false,
          violationCount: 1,
          detail: `Column type mismatch (${fk.table}.${fk.column}:${childCol.udt_name} != ${fk.refTable}.${fk.refColumn}:${parentCol.udt_name}); deferring FK.`,
          action: 'deferred_conflict',
        });
        continue;
      }

      const orphanRes = await queryable.query<{ c: string | number }>(
        `SELECT COUNT(*) AS c
         FROM ${fk.table} c
         LEFT JOIN ${fk.refTable} p ON p.${fk.refColumn} = c.${fk.column}
         WHERE c.${fk.column} IS NOT NULL AND p.${fk.refColumn} IS NULL;`
      );
      const violationCount = Number(orphanRes.rows[0]?.c ?? 0);
      constraintValidations.push({
        name: fk.name,
        table: fk.table,
        kind: 'foreign_key',
        alreadyPresent,
        valid: violationCount === 0,
        violationCount,
        detail:
          violationCount === 0
            ? 'Zero orphan references detected.'
            : `${violationCount} orphan rows violate ${sig}; deferring FK without deleting data.`,
        action: alreadyPresent ? 'none' : violationCount === 0 ? 'create' : 'deferred_conflict',
      });
    }

    constraintValidations.push({
      name: 'trg_raw_scrobbles_immutable',
      table: 'raw_scrobbles',
      kind: 'trigger',
      alreadyPresent: hasImmutableTrigger,
      valid: true,
      violationCount: 0,
      detail: hasImmutableTrigger
        ? 'Raw immutability trigger is active.'
        : 'Raw immutability trigger will be installed after adoption backfill.',
      action: hasImmutableTrigger ? 'none' : 'create',
    });

    // Detect non-nullable target columns on existing tables still marked nullable, containing NULLs,
    // or containing blank historical strings on required historical text columns.
    const nonNullablePending: string[] = [];
    const invalidHistoricalColumns: Array<{ colPath: string; count: number }> = [];
    for (const spec of TARGET_TABLES) {
      if (!existingTableSet.has(spec.name)) continue;
      const existingCols = colsByTable.get(spec.name);
      if (!existingCols) continue;
      for (const colSpec of spec.columns) {
        if (colSpec.nullable) continue;
        const meta = existingCols.get(colSpec.name);
        if (!meta) continue;
        if (meta.is_nullable === 'YES') {
          nonNullablePending.push(`${spec.name}.${colSpec.name}`);
        }
        // Check invalid NULL or blank historical values on existing required columns without synthetic defaults
        if (spec.name === 'app_settings') continue;
        if (spec.name === 'workspaces' && (colSpec.name === 'canvas' || colSpec.name === 'blocks')) {
          continue;
        }
        if (spec.name === 'raw_scrobbles' && (colSpec.name === 'payload_hash' || colSpec.name === 'received_at' || colSpec.name === 'processing_status')) {
          continue;
        }
        if (spec.name === 'normalized_scrobbles' && colSpec.name === 'raw_scrobble_id') {
          continue;
        }
        if (colSpec.rejectBlankHistorical) {
          const invalidRes = await queryable.query<{ c: string | number }>(
            `SELECT COUNT(*) AS c FROM ${spec.name} WHERE ${colSpec.name} IS NULL OR BTRIM(${colSpec.name}) = '';`
          );
          const invalidCnt = Number(invalidRes.rows[0]?.c ?? 0);
          if (invalidCnt > 0) {
            invalidHistoricalColumns.push({ colPath: `${spec.name}.${colSpec.name}`, count: invalidCnt });
          }
        } else if (!colSpec.defaultExpr) {
          const nullRes = await queryable.query<{ c: string | number }>(
            `SELECT COUNT(*) AS c FROM ${spec.name} WHERE ${colSpec.name} IS NULL;`
          );
          const nullCnt = Number(nullRes.rows[0]?.c ?? 0);
          if (nullCnt > 0) {
            invalidHistoricalColumns.push({ colPath: `${spec.name}.${colSpec.name}`, count: nullCnt });
          }
        }
      }
    }

    for (const inv of invalidHistoricalColumns) {
      constraintValidations.push({
        name: `historical_integrity_${inv.colPath.replace('.', '_')}`,
        table: inv.colPath.split('.')[0],
        kind: 'check',
        alreadyPresent: false,
        valid: false,
        violationCount: inv.count,
        detail: `${inv.colPath} has ${inv.count} NULL or blank historical value(s); refusing synthetic default backfill.`,
        action: 'deferred_conflict',
      });
    }

    const blockingReasons: string[] = [];
    if (missingTables.length > 0) {
      blockingReasons.push(`Missing tables (${missingTables.length}): ${missingTables.join(', ')}`);
    }
    if (missingColumns.length > 0) {
      blockingReasons.push(
        `Missing columns (${missingColumns.length}): ${missingColumns.map((c) => `${c.table}.${c.column}`).join(', ')}`
      );
    }
    if (appSettingsCompatibility.mode === 'conflict_blocker') {
      blockingReasons.push(
        `app_settings compatibility conflict: ${appSettingsCompatibility.conflictReason}`
      );
    } else if (appSettingsCompatibility.mode === 'single_legacy_mappable') {
      blockingReasons.push(
        'app_settings contains legacy configuration awaiting deterministic migration to key=app_preferences.'
      );
    } else if (appSettingsCompatibility.tableExists && !appSettingsCompatibility.hasUniqueKeyIndex) {
      blockingReasons.push('app_settings is missing a PRIMARY KEY or UNIQUE index on (key).');
    }
    if (rawMissingSourceEventIdFromLegacyCount > 0 || rawMissingPayloadHashCount > 0 || rawMissingReceivedAtCount > 0) {
      blockingReasons.push(
        `Pending raw_scrobbles compatibility backfills (source_event_id=${rawMissingSourceEventIdFromLegacyCount}, payload_hash=${rawMissingPayloadHashCount}, received_at=${rawMissingReceivedAtCount}).`
      );
    }
    if (nonNullablePending.length > 0) {
      blockingReasons.push(
        `Columns pending NOT NULL promotion (${nonNullablePending.length}): ${nonNullablePending.join(', ')}`
      );
    }
    if (missingIndexes.length > 0) {
      blockingReasons.push(`Missing indexes (${missingIndexes.length}): ${missingIndexes.map((i) => i.name).join(', ')}`);
    }
    if (workspacesCompatibility.tableExists && !workspacesCompatibility.canMapDeterministically) {
      blockingReasons.push(
        `workspaces compatibility conflict: ${workspacesCompatibility.conflictReason}`
      );
    } else if (
      workspacesCompatibility.tableExists &&
      workspacesCompatibility.nullCanvasCount > 0 &&
      workspacesCompatibility.backfillableCanvasFromConfigCount > 0
    ) {
      blockingReasons.push(
        `workspaces contains ${workspacesCompatibility.backfillableCanvasFromConfigCount} row(s) awaiting deterministic config.canvas backfill.`
      );
    }
    const deferred = constraintValidations.filter((v) => v.action === 'deferred_conflict');
    if (deferred.length > 0) {
      blockingReasons.push(
        `Constraint conflicts require review: ${deferred.map((d) => `${d.name} (${d.violationCount})`).join(', ')}`
      );
    }

    return {
      inspectedAt,
      existingTables,
      missingTables,
      missingColumns,
      preservedLegacyColumns,
      missingIndexes,
      constraintValidations,
      appSettingsCompatibility,
      workspacesCompatibility,
      legacyArchive: {
        neecapStorageExists,
        masterStoreExists,
        masterStoreBytes,
      },
      dataSnapshot: {
        rawScrobblesCount,
        normalizedScrobblesCount,
        unmatchedRawCount,
        rawMissingSourceEventIdFromLegacyCount,
        rawMissingPayloadHashCount,
        rawMissingReceivedAtCount,
      },
      backfillPlan: {
        sourceEventIdFromSourceScrobbleId: rawMissingSourceEventIdFromLegacyCount,
        receivedAtFromIngestedAt: receivedAtBackfillableFromIngestedAtCount,
        payloadHashToCompute: rawMissingPayloadHashCount,
      },
      readyForOperationalCutover: blockingReasons.length === 0,
      blockingReasons,
    };
  }

  private async readColumnsByTable(queryable: DbQueryable): Promise<Map<string, Map<string, InspectedColumnMeta>>> {
    const colsRes = await queryable.query<InspectedColumnMeta & { table_name: string }>(
      `SELECT table_name, column_name, data_type, udt_name, is_nullable, column_default
       FROM information_schema.columns
       WHERE table_schema = 'public'
       ORDER BY table_name ASC, ordinal_position ASC;`
    );
    const colsByTable = new Map<string, Map<string, InspectedColumnMeta>>();
    for (const row of colsRes.rows) {
      let tableCols = colsByTable.get(row.table_name);
      if (!tableCols) {
        tableCols = new Map();
        colsByTable.set(row.table_name, tableCols);
      }
      tableCols.set(row.column_name, row);
    }
    return colsByTable;
  }

  private async backfillAppSettingsInTx(
    tx: DbQueryable,
    colsByTable: Map<string, Map<string, InspectedColumnMeta>>,
    appliedActions: string[],
    deferredConstraints: Array<{ name: string; table: string; reason: string; violationCount: number }>
  ): Promise<{ blocked: boolean }> {
    const idxRes = await tx.query<{ indexname: string; tablename: string; indexdef?: string }>(
      `SELECT indexname, tablename, indexdef
       FROM pg_indexes
       WHERE schemaname = 'public' AND tablename = 'app_settings';`
    );
    const existingSet = new Set(['app_settings']);
    const compat = await this.inspectAppSettingsCompatibility(tx, existingSet, colsByTable, idxRes.rows);
    const appCols = colsByTable.get('app_settings') ?? new Map<string, InspectedColumnMeta>();

    if (compat.mode === 'conflict_blocker') {
      deferredConstraints.push({
        name: 'app_settings_key_migration',
        table: 'app_settings',
        reason:
          compat.conflictReason ||
          'app_settings contains unmapped or conflicting rows; migration halted without mutating or deleting data.',
        violationCount:
          compat.duplicateKeyCount > 0 ? compat.duplicateKeyCount : Math.max(compat.nullKeyCount, 1),
      });
      return { blocked: true };
    }

    if (compat.mode === 'single_legacy_mappable') {
      // Read the single legacy row strictly preserving all legacy columns, whether key is NULL or already 'app_preferences'
      const selectable = ['key', 'listenbrainz_username', 'last_sync_at', 'auto_enrich_on_sync', 'sync_checkpoints', 'value', 'updated_at', 'created_at']
        .filter((c) => appCols.has(c));
      const rowRes = await tx.query<Record<string, unknown>>(
        `SELECT ${selectable.length > 0 ? selectable.join(', ') : 'key'}
         FROM app_settings
         WHERE key IS NULL OR BTRIM(key) = '' OR key = 'app_preferences'
         ORDER BY CASE WHEN key = 'app_preferences' THEN 0 ELSE 1 END ASC
         LIMIT 1;`
      );
      const legacyRow = rowRes.rows[0] ?? {};
      const existingValue =
        legacyRow.value && typeof legacyRow.value === 'object' && !Array.isArray(legacyRow.value)
          ? (legacyRow.value as Record<string, unknown>)
          : {};

      const parsedCheckpoints = parseLegacySyncCheckpoints(legacyRow.sync_checkpoints);
      if (!parsedCheckpoints.ok) {
        deferredConstraints.push({
          name: 'app_settings_key_migration',
          table: 'app_settings',
          reason: parsedCheckpoints.reason,
          violationCount: 1,
        });
        return { blocked: true };
      }

      const existingCheckpointsObj =
        existingValue.syncCheckpoints &&
        typeof existingValue.syncCheckpoints === 'object' &&
        !Array.isArray(existingValue.syncCheckpoints)
          ? (existingValue.syncCheckpoints as Record<string, unknown>)
          : {};

      const hasLegacyUsername =
        typeof legacyRow.listenbrainz_username === 'string' &&
        legacyRow.listenbrainz_username.trim().length > 0;
      const existingUsername =
        typeof existingValue.listenbrainzUsername === 'string' &&
        existingValue.listenbrainzUsername.trim().length > 0
          ? existingValue.listenbrainzUsername
          : null;

      const existingLastSync =
        existingValue.lastSyncAt !== undefined &&
        existingValue.lastSyncAt !== null &&
        existingValue.lastSyncAt !== ''
          ? existingValue.lastSyncAt
          : null;

      const valueWasEmpty = Object.keys(existingValue).length === 0;
      const autoEnrichFromValue =
        typeof existingValue.autoEnrichOnSync === 'boolean' && !valueWasEmpty
          ? existingValue.autoEnrichOnSync ||
            (Boolean(legacyRow.auto_enrich_on_sync) &&
              !existingUsername &&
              !existingLastSync &&
              Object.keys(existingCheckpointsObj).length === 0)
          : Boolean(legacyRow.auto_enrich_on_sync ?? false);

      const mappedPrefs: Record<string, unknown> = {
        ...existingValue,
        listenbrainzUsername:
          existingUsername ?? (hasLegacyUsername ? (legacyRow.listenbrainz_username as string) : ''),
        lastSyncAt:
          existingLastSync ??
          (legacyRow.last_sync_at
            ? (() => {
                const dt = new Date(legacyRow.last_sync_at as string | Date);
                return Number.isNaN(dt.getTime())
                  ? String(legacyRow.last_sync_at)
                  : dt.toISOString();
              })()
            : null),
        autoEnrichOnSync: autoEnrichFromValue,
        syncCheckpoints:
          Object.keys(existingCheckpointsObj).length > 0
            ? existingCheckpointsObj
            : parsedCheckpoints.value,
      };

      await tx.query(
        `UPDATE app_settings
         SET key = 'app_preferences',
             value = $1::jsonb,
             updated_at = COALESCE(updated_at, NOW())
         WHERE key IS NULL OR BTRIM(key) = '' OR key = 'app_preferences';`,
        [JSON.stringify(mappedPrefs)]
      );
      appliedActions.push(
        'BACKFILL app_settings legacy configuration -> key=app_preferences (legacy columns & row preserved)'
      );
    }

    // Backfill NULL updated_at operational timestamp on existing rows, but NEVER fabricate missing value with {}::jsonb
    if (compat.rowCount > 0) {
      const nullUpdRes = await tx.query<{ c: string | number }>(
        `SELECT COUNT(*) AS c FROM app_settings WHERE updated_at IS NULL;`
      );
      if (Number(nullUpdRes.rows[0]?.c ?? 0) > 0) {
        await tx.query(`UPDATE app_settings SET updated_at = NOW() WHERE updated_at IS NULL;`);
        appliedActions.push('BACKFILL app_settings.updated_at NULL rows with NOW()');
      }
    }

    // Relax NOT NULL on preserved legacy columns for forward compatibility without removing columns/values
    for (const legacyCol of APP_SETTINGS_KNOWN_LEGACY_COLS) {
      const meta = appCols.get(legacyCol);
      if (meta && meta.is_nullable === 'NO') {
        await tx.query(`ALTER TABLE app_settings ALTER COLUMN ${legacyCol} DROP NOT NULL;`);
        appliedActions.push(`ALTER TABLE app_settings ALTER COLUMN ${legacyCol} DROP NOT NULL (forward compatibility)`);
      }
    }

    // Preserve legacy app_settings.id column while giving it a safe DEFAULT if none exists
    const legacyIdMeta = appCols.get('id');
    if (legacyIdMeta && !legacyIdMeta.column_default) {
      const udt = (legacyIdMeta.udt_name || '').toLowerCase();
      if (udt === 'uuid') {
        await tx.query(`ALTER TABLE app_settings ALTER COLUMN id SET DEFAULT gen_random_uuid();`);
        appliedActions.push('ALTER TABLE app_settings ALTER COLUMN id SET DEFAULT gen_random_uuid()');
      } else if (udt === 'int2' || udt === 'int4' || udt === 'int8') {
        await tx.query(`CREATE SEQUENCE IF NOT EXISTS app_settings_id_seq;`);
        await tx.query(
          `SELECT setval('app_settings_id_seq', GREATEST(COALESCE((SELECT MAX(id) FROM app_settings), 0), 1));`
        );
        await tx.query(`ALTER TABLE app_settings ALTER COLUMN id SET DEFAULT nextval('app_settings_id_seq');`);
        appliedActions.push('ALTER TABLE app_settings ALTER COLUMN id SET DEFAULT nextval(app_settings_id_seq)');
      } else if (udt === 'text' || udt === 'varchar' || udt === 'bpchar') {
        await tx.query(`ALTER TABLE app_settings ALTER COLUMN id SET DEFAULT gen_random_uuid()::text;`);
        appliedActions.push('ALTER TABLE app_settings ALTER COLUMN id SET DEFAULT gen_random_uuid()::text');
      }
    }

    return { blocked: false };
  }

  private async backfillWorkspacesInTx(
    tx: DbQueryable,
    colsByTable: Map<string, Map<string, InspectedColumnMeta>>,
    appliedActions: string[],
    deferredConstraints: Array<{ name: string; table: string; reason: string; violationCount: number }>
  ): Promise<void> {
    const wsCols = colsByTable.get('workspaces');
    if (!wsCols) return;

    // Preserve legacy workspaces.config column & data while relaxing NOT NULL for v2 inserts
    const configMeta = wsCols.get('config');
    if (configMeta && configMeta.is_nullable === 'NO') {
      await tx.query(`ALTER TABLE workspaces ALTER COLUMN config DROP NOT NULL;`);
      appliedActions.push('ALTER TABLE workspaces ALTER COLUMN config DROP NOT NULL (forward compatibility)');
    }

    if (!wsCols.has('config') || (!wsCols.has('canvas') && !wsCols.has('blocks'))) {
      return;
    }

    const selectCols = [
      'id',
      'config',
      ...(wsCols.has('canvas') ? ['canvas'] : []),
      ...(wsCols.has('blocks') ? ['blocks'] : []),
    ];
    const conds: string[] = [];
    if (wsCols.has('canvas')) conds.push('canvas IS NULL');
    if (wsCols.has('blocks')) conds.push('blocks IS NULL');

    const rowsRes = await tx.query<{
      id: string;
      config: unknown;
      canvas?: unknown;
      blocks?: unknown;
    }>(`SELECT ${selectCols.join(', ')} FROM workspaces WHERE ${conds.join(' OR ')};`);

    let backfilledCanvasCount = 0;
    let backfilledBlocksCount = 0;
    let unmappableCanvasCount = 0;
    let unmappableBlocksCount = 0;
    let firstCanvasError: string | null = null;
    let firstBlocksError: string | null = null;

    for (const row of rowsRes.rows) {
      if (wsCols.has('canvas') && (row.canvas === null || row.canvas === undefined)) {
        const extractedCanvas = extractCanvasFromLegacyWorkspaceConfig(row.config);
        if (extractedCanvas.ok) {
          await tx.query(
            `UPDATE workspaces SET canvas = $1::jsonb WHERE id = $2 AND canvas IS NULL;`,
            [JSON.stringify(extractedCanvas.canvas), row.id]
          );
          backfilledCanvasCount += 1;
        } else {
          unmappableCanvasCount += 1;
          firstCanvasError ??= `Workspace ${row.id}: ${extractedCanvas.reason}`;
        }
      }

      if (wsCols.has('blocks') && (row.blocks === null || row.blocks === undefined)) {
        const extractedBlocks = extractBlocksFromLegacyWorkspaceConfig(row.config);
        if (!extractedBlocks.ok) {
          unmappableBlocksCount += 1;
          firstBlocksError ??= `Workspace ${row.id}: ${extractedBlocks.reason}`;
        } else if (extractedBlocks.hasBlocks) {
          await tx.query(
            `UPDATE workspaces SET blocks = $1::jsonb WHERE id = $2 AND blocks IS NULL;`,
            [JSON.stringify(extractedBlocks.blocks), row.id]
          );
          backfilledBlocksCount += 1;
        }
      }
    }

    if (backfilledCanvasCount > 0) {
      appliedActions.push(
        `BACKFILL workspaces.canvas from legacy config.canvas (${backfilledCanvasCount} rows; legacy config preserved)`
      );
    }
    if (backfilledBlocksCount > 0) {
      appliedActions.push(
        `BACKFILL workspaces.blocks from legacy config.blocks (${backfilledBlocksCount} rows; legacy config preserved)`
      );
    }
    if (unmappableCanvasCount > 0) {
      deferredConstraints.push({
        name: 'workspaces_canvas_backfill',
        table: 'workspaces',
        reason: `${firstCanvasError} Refusing synthetic '{}' or fabricated canvas defaults.`,
        violationCount: unmappableCanvasCount,
      });
    }
    if (unmappableBlocksCount > 0) {
      deferredConstraints.push({
        name: 'workspaces_blocks_backfill',
        table: 'workspaces',
        reason: `${firstBlocksError} Refusing implicit overwrite with empty blocks.`,
        violationCount: unmappableBlocksCount,
      });
    }
  }

  private async applyReconciliationInTx(
    tx: DbQueryable,
    preflightBefore: SchemaPreflightReport
  ): Promise<{
    appliedActions: string[];
    deferredConstraints: Array<{ name: string; table: string; reason: string; violationCount: number }>;
    preflightAfter: SchemaPreflightReport;
  }> {
    const appliedActions: string[] = [];
    const deferredConstraints: Array<{
      name: string;
      table: string;
      reason: string;
      violationCount: number;
    }> = [];

    // Stage 2: Create ONLY genuinely missing base tables in dependency order
    const missingSet = new Set(preflightBefore.missingTables);
    for (const spec of TARGET_TABLES) {
      if (!missingSet.has(spec.name)) continue;
      await tx.query(spec.createSql);
      appliedActions.push(`CREATE TABLE ${spec.name}`);
    }

    // Stage 3: Add ALL missing columns to pre-existing tables STRICTLY AS NULLABLE
    // (never NOT NULL and never DEFAULT during ADD COLUMN, so legacy rows are preserved
    // and Stage 4 backfills can reliably populate values from legacy columns).
    const colsByTableMissing = new Map<string, SchemaColumnDiff[]>();
    for (const diff of preflightBefore.missingColumns) {
      const list = colsByTableMissing.get(diff.table) ?? [];
      list.push(diff);
      colsByTableMissing.set(diff.table, list);
    }
    for (const spec of TARGET_TABLES) {
      if (missingSet.has(spec.name)) continue;
      const diffs = colsByTableMissing.get(spec.name) ?? [];
      for (const diff of diffs) {
        const colSpec = spec.columns.find((c) => c.name === diff.column);
        if (!colSpec) continue;
        await tx.query(`ALTER TABLE ${spec.name} ADD COLUMN ${colSpec.nullableAddClause};`);
        appliedActions.push(`ALTER TABLE ${spec.name} ADD COLUMN ${colSpec.name} (nullable)`);
      }
    }

    // Refresh column metadata after Stage 3 before any Stage 4 backfills
    const colsByTableAfterAdd = await this.readColumnsByTable(tx);

    // Stage 4a: Preserve legacy columns on raw_scrobbles & perform deterministic adoption backfills
    const rawColMap = colsByTableAfterAdd.get('raw_scrobbles') ?? new Map<string, InspectedColumnMeta>();

    const sourceScrobbleMeta = rawColMap.get('source_scrobble_id');
    if (sourceScrobbleMeta && sourceScrobbleMeta.is_nullable === 'NO') {
      await tx.query(`ALTER TABLE raw_scrobbles ALTER COLUMN source_scrobble_id DROP NOT NULL;`);
      appliedActions.push('ALTER TABLE raw_scrobbles ALTER COLUMN source_scrobble_id DROP NOT NULL (forward compatibility)');
    }
    const ingestedAtMeta = rawColMap.get('ingested_at');
    if (ingestedAtMeta && !ingestedAtMeta.column_default) {
      await tx.query(`ALTER TABLE raw_scrobbles ALTER COLUMN ingested_at SET DEFAULT NOW();`);
      appliedActions.push('ALTER TABLE raw_scrobbles ALTER COLUMN ingested_at SET DEFAULT NOW()');
    }

    let receivedBackfillableCount = 0;
    if (rawColMap.has('ingested_at')) {
      const backRes = await tx.query<{ c: string | number }>(
        `SELECT COUNT(*) AS c FROM raw_scrobbles WHERE received_at IS NULL AND ingested_at IS NOT NULL;`
      );
      receivedBackfillableCount = Number(backRes.rows[0]?.c ?? 0);
    }

    let sourceEventBackfillCount = 0;
    if (rawColMap.has('source_scrobble_id') && rawColMap.has('source_event_id')) {
      const evtNullRes = await tx.query<{ c: string | number }>(
        `SELECT COUNT(*) AS c FROM raw_scrobbles
         WHERE source_event_id IS NULL AND source_scrobble_id IS NOT NULL AND source_scrobble_id <> '';`
      );
      sourceEventBackfillCount = Number(evtNullRes.rows[0]?.c ?? 0);
    }

    const missingHashRows = await tx.query<{ id: string; raw_payload: unknown }>(
      `SELECT id, raw_payload
       FROM raw_scrobbles
       WHERE payload_hash IS NULL OR payload_hash = '';`
    );

    const nullStatusRes = await tx.query<{ c: string | number }>(
      `SELECT COUNT(*) AS c FROM raw_scrobbles WHERE processing_status IS NULL OR processing_status = '';`
    );
    const nullStatusCount = Number(nullStatusRes.rows[0]?.c ?? 0);

    const trigCheck = await tx.query<{ trigger_name: string }>(
      `SELECT trigger_name FROM information_schema.triggers
       WHERE trigger_schema = 'public' AND event_object_table = 'raw_scrobbles'
         AND trigger_name = 'trg_raw_scrobbles_immutable';`
    );
    const hadTriggerBeforeBackfill = trigCheck.rows.length > 0;
    const needsRawAdoptionBackfill =
      receivedBackfillableCount > 0 ||
      sourceEventBackfillCount > 0 ||
      missingHashRows.rows.length > 0 ||
      nullStatusCount > 0;

    if (hadTriggerBeforeBackfill && needsRawAdoptionBackfill) {
      await tx.query(`DROP TRIGGER IF EXISTS trg_raw_scrobbles_immutable ON raw_scrobbles;`);
    }

    // Backfill historical received_at ONLY from ingested_at (NEVER fabricate NOW() for historical rows)
    if (receivedBackfillableCount > 0 && rawColMap.has('ingested_at')) {
      await tx.query(
        `UPDATE raw_scrobbles
         SET received_at = ingested_at
         WHERE received_at IS NULL AND ingested_at IS NOT NULL;`
      );
      appliedActions.push(`BACKFILL raw_scrobbles.received_at from ingested_at (${receivedBackfillableCount} rows)`);
    }

    if (sourceEventBackfillCount > 0) {
      await tx.query(
        `UPDATE raw_scrobbles
         SET source_event_id = source_scrobble_id
         WHERE source_event_id IS NULL
           AND source_scrobble_id IS NOT NULL
           AND source_scrobble_id <> '';`
      );
      appliedActions.push(
        `BACKFILL raw_scrobbles.source_event_id from source_scrobble_id (${sourceEventBackfillCount} rows)`
      );
    }

    if (missingHashRows.rows.length > 0) {
      const chunkSize = 500;
      for (let i = 0; i < missingHashRows.rows.length; i += chunkSize) {
        const chunk = missingHashRows.rows.slice(i, i + chunkSize);
        const ids = chunk.map((r) => r.id);
        const hashes = chunk.map((r) => computePayloadSha256(r.raw_payload ?? {}));
        await tx.query(
          `UPDATE raw_scrobbles AS r
           SET payload_hash = v.hash
           FROM UNNEST($1::uuid[], $2::varchar[]) AS v(id, hash)
           WHERE r.id = v.id;`,
          [ids, hashes]
        );
      }
      appliedActions.push(
        `BACKFILL raw_scrobbles.payload_hash via SHA-256 (${missingHashRows.rows.length} rows; raw_payload untouched)`
      );
    }

    if (nullStatusCount > 0) {
      await tx.query(`
        UPDATE raw_scrobbles r
        SET processing_status = CASE
          WHEN EXISTS (SELECT 1 FROM normalized_scrobbles n WHERE n.raw_scrobble_id = r.id)
            THEN 'Normalized'
          ELSE 'Unprocessed'
        END
        WHERE r.processing_status IS NULL OR r.processing_status = '';
      `);
      appliedActions.push(`BACKFILL raw_scrobbles.processing_status (${nullStatusCount} rows)`);
    }

    const nullAttemptsRes = await tx.query<{ c: string | number }>(
      `SELECT COUNT(*) AS c FROM raw_scrobbles WHERE normalization_attempts IS NULL;`
    );
    if (Number(nullAttemptsRes.rows[0]?.c ?? 0) > 0) {
      await tx.query(`UPDATE raw_scrobbles SET normalization_attempts = 0 WHERE normalization_attempts IS NULL;`);
      appliedActions.push(`BACKFILL raw_scrobbles.normalization_attempts (${nullAttemptsRes.rows[0]?.c} rows)`);
    }

    // Stage 4b: app_settings & workspaces legacy compatibility backfills (never invents arbitrary keys or synthetic canvas)
    const { blocked: appSettingsBlocked } = await this.backfillAppSettingsInTx(
      tx,
      colsByTableAfterAdd,
      appliedActions,
      deferredConstraints
    );

    if (!missingSet.has('workspaces')) {
      await this.backfillWorkspacesInTx(
        tx,
        colsByTableAfterAdd,
        appliedActions,
        deferredConstraints
      );
    }

    // Stage 4c: Backfill nullable-added default columns on all other pre-existing target tables
    for (const spec of TARGET_TABLES) {
      if (missingSet.has(spec.name)) continue;
      if (spec.name === 'raw_scrobbles' || spec.name === 'app_settings') continue;
      for (const colSpec of spec.columns) {
        if (!colSpec.defaultExpr) continue;
        if (spec.name === 'workspaces' && colSpec.name === 'blocks') {
          const hasUnmappableBlocks = deferredConstraints.some(
            (d) => d.name === 'workspaces_blocks_backfill'
          );
          if (hasUnmappableBlocks) continue;
        }
        const nullCntRes = await tx.query<{ c: string | number }>(
          `SELECT COUNT(*) AS c FROM ${spec.name} WHERE ${colSpec.name} IS NULL;`
        );
        const nullCnt = Number(nullCntRes.rows[0]?.c ?? 0);
        if (nullCnt > 0) {
          await tx.query(
            `UPDATE ${spec.name} SET ${colSpec.name} = ${colSpec.defaultExpr} WHERE ${colSpec.name} IS NULL;`
          );
          appliedActions.push(`BACKFILL ${spec.name}.${colSpec.name} (${nullCnt} rows)`);
        }
      }
    }

    // Stage 5: Validate NULLs, blank historical values, duplicates, and referential integrity AFTER all backfills
    const colsByTablePrePromote = await this.readColumnsByTable(tx);
    const columnsReadyForNotNull: Array<{ table: string; column: string }> = [];
    for (const spec of TARGET_TABLES) {
      if (missingSet.has(spec.name)) continue;
      if (spec.name === 'app_settings' && appSettingsBlocked) continue;

      const existingCols = colsByTablePrePromote.get(spec.name) ?? new Map<string, InspectedColumnMeta>();
      for (const colSpec of spec.columns) {
        if (colSpec.nullable) continue;
        const meta = existingCols.get(colSpec.name);
        if (!meta) continue;

        let nullCnt = 0;
        if (meta.is_nullable === 'YES') {
          const nullCntRes = await tx.query<{ c: string | number }>(
            `SELECT COUNT(*) AS c FROM ${spec.name} WHERE ${colSpec.name} IS NULL;`
          );
          nullCnt = Number(nullCntRes.rows[0]?.c ?? 0);
          if (nullCnt > 0) {
            deferredConstraints.push({
              name: `not_null_${spec.name}_${colSpec.name}`,
              table: spec.name,
              reason: `${spec.name}.${colSpec.name} still has ${nullCnt} NULL value(s) after backfill; deferring NOT NULL without deleting rows or fabricating defaults.`,
              violationCount: nullCnt,
            });
          }
        }

        let blankCnt = 0;
        if (colSpec.rejectBlankHistorical) {
          const blankRes = await tx.query<{ c: string | number }>(
            `SELECT COUNT(*) AS c FROM ${spec.name} WHERE BTRIM(${colSpec.name}) = '';`
          );
          blankCnt = Number(blankRes.rows[0]?.c ?? 0);
          if (blankCnt > 0) {
            deferredConstraints.push({
              name: `non_blank_${spec.name}_${colSpec.name}`,
              table: spec.name,
              reason: `${spec.name}.${colSpec.name} contains ${blankCnt} blank historical string value(s); refusing synthetic default or deletion.`,
              violationCount: blankCnt,
            });
          }
        }

        if (meta.is_nullable === 'YES' && nullCnt === 0 && blankCnt === 0) {
          columnsReadyForNotNull.push({ table: spec.name, column: colSpec.name });
        }
      }
    }

    const postBackfillInspection = await this.inspectPreflight(tx);

    // Stage 6: Apply DEFAULTs, validated NOT NULLs, unique/PK constraints, indexes, FKs, and trigger
    for (const spec of TARGET_TABLES) {
      if (missingSet.has(spec.name)) continue;
      if (spec.name === 'app_settings' && appSettingsBlocked) continue;

      const existingCols = colsByTablePrePromote.get(spec.name) ?? new Map<string, InspectedColumnMeta>();
      for (const colSpec of spec.columns) {
        if (!colSpec.defaultExpr) continue;
        const meta = existingCols.get(colSpec.name);
        if (meta && !meta.column_default) {
          await tx.query(
            `ALTER TABLE ${spec.name} ALTER COLUMN ${colSpec.name} SET DEFAULT ${colSpec.defaultExpr};`
          );
          appliedActions.push(
            `ALTER TABLE ${spec.name} ALTER COLUMN ${colSpec.name} SET DEFAULT ${colSpec.defaultExpr}`
          );
        }
      }
    }

    for (const item of columnsReadyForNotNull) {
      await tx.query(`ALTER TABLE ${item.table} ALTER COLUMN ${item.column} SET NOT NULL;`);
      appliedActions.push(`ALTER TABLE ${item.table} ALTER COLUMN ${item.column} SET NOT NULL`);
    }

    if (
      postBackfillInspection.appSettingsCompatibility.tableExists &&
      !appSettingsBlocked &&
      !postBackfillInspection.appSettingsCompatibility.hasUniqueKeyIndex &&
      postBackfillInspection.appSettingsCompatibility.duplicateKeyCount === 0 &&
      postBackfillInspection.appSettingsCompatibility.nullKeyCount === 0
    ) {
      if (!postBackfillInspection.appSettingsCompatibility.hasPrimaryKey) {
        await tx.query(`ALTER TABLE app_settings ADD CONSTRAINT app_settings_pkey PRIMARY KEY (key);`);
        appliedActions.push('ADD PRIMARY KEY app_settings_pkey ON app_settings(key)');
      } else {
        await tx.query(`CREATE UNIQUE INDEX uq_app_settings_key ON app_settings (key);`);
        appliedActions.push('CREATE UNIQUE INDEX uq_app_settings_key ON app_settings(key)');
      }
    }

    const missingIdxSet = new Set(postBackfillInspection.missingIndexes.map((m) => m.name));
    const validationByName = new Map(
      postBackfillInspection.constraintValidations.map((v) => [v.name, v])
    );

    for (const idx of TARGET_INDEXES) {
      if (!missingIdxSet.has(idx.name)) continue;
      if (idx.unique) {
        const validation = validationByName.get(idx.name);
        if (validation && !validation.valid) {
          deferredConstraints.push({
            name: idx.name,
            table: idx.table,
            reason: validation.detail,
            violationCount: validation.violationCount,
          });
          continue;
        }
      }
      await tx.query(idx.createSql);
      appliedActions.push(`CREATE ${idx.unique ? 'UNIQUE INDEX' : 'INDEX'} ${idx.name}`);
    }

    for (const fk of TARGET_FOREIGN_KEYS) {
      const validation = validationByName.get(fk.name);
      if (!validation || validation.alreadyPresent) continue;
      if (!validation.valid) {
        deferredConstraints.push({
          name: fk.name,
          table: fk.table,
          reason: validation.detail,
          violationCount: validation.violationCount,
        });
        continue;
      }
      await tx.query(
        `ALTER TABLE ${fk.table}
         ADD CONSTRAINT ${fk.name}
         FOREIGN KEY (${fk.column}) REFERENCES ${fk.refTable}(${fk.refColumn}) ON DELETE ${fk.onDelete};`
      );
      appliedActions.push(`ADD FOREIGN KEY ${fk.name} ON ${fk.table}(${fk.column})`);
    }

    const trigValidation = validationByName.get('trg_raw_scrobbles_immutable');
    if (trigValidation && (!trigValidation.alreadyPresent || (hadTriggerBeforeBackfill && needsRawAdoptionBackfill))) {
      await tx.query(IMMUTABILITY_FUNCTION_SQL);
      await tx.query(IMMUTABILITY_TRIGGER_SQL);
      appliedActions.push('CREATE TRIGGER trg_raw_scrobbles_immutable ON raw_scrobbles');
    }

    const preflightAfter = await this.inspectPreflight(tx);
    return { appliedActions, deferredConstraints, preflightAfter };
  }

  public async reconcile(options: { dryRun?: boolean } = {}): Promise<SchemaReconciliationResult> {
    const dryRun = options.dryRun !== false;
    const executedAt = new Date().toISOString();
    const startMs = Date.now();
    const preflightBefore = await this.inspectPreflight(this.db);

    let outcome: {
      appliedActions: string[];
      deferredConstraints: Array<{ name: string; table: string; reason: string; violationCount: number }>;
      preflightAfter: SchemaPreflightReport;
    } | null = null;

    if (dryRun) {
      await this.txManager.withTransaction(async (tx) => {
        await this.txManager
          .withSavepoint(tx, 'reconcile_dry_run', async () => {
            outcome = await this.applyReconciliationInTx(tx, preflightBefore);
            throw new Error('__RECONCILE_DRY_RUN_ROLLBACK__');
          })
          .catch((err) => {
            if (err instanceof Error && err.message === '__RECONCILE_DRY_RUN_ROLLBACK__') {
              return;
            }
            throw err;
          });
      });
    } else {
      await this.txManager.withTransaction(async (tx) => {
        outcome = await this.applyReconciliationInTx(tx, preflightBefore);
      });
    }

    const resolvedOutcome = outcome!;
    const execMs = Date.now() - startMs;

    const finalPreflight = dryRun ? preflightBefore : await this.inspectPreflight(this.db);
    const verified =
      !dryRun &&
      resolvedOutcome.deferredConstraints.length === 0 &&
      resolvedOutcome.preflightAfter.readyForOperationalCutover;

    // Stage 7: Update migration tracking ONLY after all stages succeed cleanly
    if (verified) {
      await this.migrationManager.markReconciledMigrations(['0001', '0002'], execMs);
      resolvedOutcome.appliedActions.push(
        'UPGRADE schema_migrations (preserved legacy records & marked 0001/0002 applied)'
      );
    }

    return {
      executedAt,
      dryRun,
      preflightBefore,
      preflightAfter: resolvedOutcome.preflightAfter,
      appliedActions: resolvedOutcome.appliedActions,
      deferredConstraints: resolvedOutcome.deferredConstraints,
      preservedCounts: {
        rawScrobblesBefore: preflightBefore.dataSnapshot.rawScrobblesCount,
        rawScrobblesAfter: dryRun
          ? finalPreflight.dataSnapshot.rawScrobblesCount
          : resolvedOutcome.preflightAfter.dataSnapshot.rawScrobblesCount,
        normalizedScrobblesBefore: preflightBefore.dataSnapshot.normalizedScrobblesCount,
        normalizedScrobblesAfter: dryRun
          ? finalPreflight.dataSnapshot.normalizedScrobblesCount
          : resolvedOutcome.preflightAfter.dataSnapshot.normalizedScrobblesCount,
        masterStoreBytesBefore: preflightBefore.legacyArchive.masterStoreBytes,
        masterStoreBytesAfter: dryRun
          ? finalPreflight.legacyArchive.masterStoreBytes
          : resolvedOutcome.preflightAfter.legacyArchive.masterStoreBytes,
      },
      verified,
    };
  }
}
