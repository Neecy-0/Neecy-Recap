-- Migration 0001: Neecap 2.0 Domain-Driven Relational + JSONB PostgreSQL Schema
-- Authority: Neon PostgreSQL (manual execution only via MigrationManager)

-- ============================================================================
-- 1. MUSIC ENTITY REFERENCE & TAXONOMY DOMAIN
-- ============================================================================

CREATE TABLE areas (
  id UUID PRIMARY KEY,
  name TEXT NOT NULL,
  normalized_name TEXT NOT NULL UNIQUE,
  iso_code TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE genres (
  id UUID PRIMARY KEY,
  name TEXT NOT NULL,
  normalized_name TEXT NOT NULL UNIQUE,
  is_main_genre BOOLEAN NOT NULL DEFAULT FALSE,
  parent_genre_id UUID REFERENCES genres(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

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
);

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
);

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
);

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
);

CREATE TABLE artist_genres (
  artist_id UUID NOT NULL REFERENCES artists(id) ON DELETE CASCADE,
  genre_id UUID NOT NULL REFERENCES genres(id) ON DELETE CASCADE,
  weight INTEGER NOT NULL DEFAULT 1,
  is_primary BOOLEAN NOT NULL DEFAULT FALSE,
  source_provider TEXT,
  PRIMARY KEY (artist_id, genre_id)
);

-- ============================================================================
-- 2. LISTENING DOMAIN (PERMANENT RAW ARCHIVE + INDEPENDENT NORMALIZATION)
-- ============================================================================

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
);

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
);

CREATE UNIQUE INDEX uq_raw_scrobbles_source_event
  ON raw_scrobbles (source_id, source_event_id)
  WHERE source_event_id IS NOT NULL;

CREATE UNIQUE INDEX uq_raw_scrobbles_source_payload_hash_no_event
  ON raw_scrobbles (source_id, payload_hash)
  WHERE source_event_id IS NULL;

-- Protect raw_payload and identity columns from accidental mutation after insert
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
$$ LANGUAGE plpgsql;

CREATE TRIGGER trg_raw_scrobbles_immutable
  BEFORE UPDATE ON raw_scrobbles
  FOR EACH ROW
  EXECUTE FUNCTION prevent_raw_scrobble_payload_mutation();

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
);

-- ============================================================================
-- 3. METADATA PROVENANCE DOMAIN
-- ============================================================================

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
);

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
);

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
);

-- ============================================================================
-- 4. SYNCHRONIZATION & ENRICHMENT QUEUE DOMAIN
-- ============================================================================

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
);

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
);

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
);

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
);

-- ============================================================================
-- 5. APPLICATION DOMAIN (SETTINGS, WORKSPACES, BOOKLETS & REVISIONS)
-- ============================================================================

CREATE TABLE app_settings (
  key TEXT PRIMARY KEY,
  value JSONB NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE workspaces (
  id UUID PRIMARY KEY,
  name TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1,
  canvas JSONB NOT NULL,
  blocks JSONB NOT NULL DEFAULT '[]'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  deleted_at TIMESTAMPTZ
);

CREATE TABLE workspace_revisions (
  id UUID PRIMARY KEY,
  workspace_id UUID NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  version INTEGER NOT NULL,
  name TEXT NOT NULL,
  canvas JSONB NOT NULL,
  blocks JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_workspace_revision_version UNIQUE (workspace_id, version)
);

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
);

CREATE TABLE booklet_revisions (
  id UUID PRIMARY KEY,
  booklet_id UUID NOT NULL REFERENCES booklets(id) ON DELETE CASCADE,
  version INTEGER NOT NULL,
  document JSONB NOT NULL,
  generated_at_utc TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_booklet_revision_version UNIQUE (booklet_id, version)
);

-- ============================================================================
-- 6. STORAGE DOMAIN (CLOUDFLARE R2 OBJECT REFERENCES ONLY — NO BINARY BLOBS)
-- ============================================================================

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
);

CREATE TABLE media_asset_links (
  id UUID PRIMARY KEY,
  storage_object_id UUID NOT NULL REFERENCES storage_objects(id) ON DELETE RESTRICT,
  entity_type TEXT NOT NULL CHECK (entity_type IN ('artist', 'album', 'track', 'booklet', 'workspace')),
  entity_id UUID NOT NULL,
  asset_role TEXT NOT NULL,
  is_primary BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_media_asset_link UNIQUE (storage_object_id, entity_type, entity_id, asset_role)
);
