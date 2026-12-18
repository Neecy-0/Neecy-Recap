-- Migration 0002: Operational Indexes & Legacy Migration Audit Tables

CREATE INDEX idx_raw_scrobbles_status_received
  ON raw_scrobbles (processing_status, received_at ASC);

CREATE INDEX idx_raw_scrobbles_source_received
  ON raw_scrobbles (source_id, received_at DESC);

CREATE INDEX idx_normalized_scrobbles_listened_at
  ON normalized_scrobbles (listened_at_utc DESC);

CREATE INDEX idx_normalized_scrobbles_artist_id
  ON normalized_scrobbles (artist_id);

CREATE INDEX idx_normalized_scrobbles_album_id
  ON normalized_scrobbles (album_id);

CREATE INDEX idx_normalized_scrobbles_track_id
  ON normalized_scrobbles (track_id);

CREATE INDEX idx_normalized_scrobbles_metadata_status
  ON normalized_scrobbles (metadata_status);

CREATE INDEX idx_artists_normalized_name
  ON artists (normalized_name);

CREATE INDEX idx_albums_artist_title
  ON albums (artist_id, normalized_title);

CREATE INDEX idx_tracks_artist_title
  ON tracks (artist_id, normalized_title);

CREATE INDEX idx_external_entity_ids_uuid
  ON external_entity_ids (entity_type, entity_uuid);

CREATE INDEX idx_metadata_provenance_entity
  ON metadata_provenance (entity_type, entity_id, priority DESC, retrieved_at DESC);

CREATE INDEX idx_enrichment_jobs_fair_queue
  ON enrichment_jobs (status, next_run_at ASC, priority ASC, attempts ASC, created_at ASC);

CREATE INDEX idx_workspaces_active_updated
  ON workspaces (updated_at DESC)
  WHERE deleted_at IS NULL;

CREATE INDEX idx_media_asset_links_entity
  ON media_asset_links (entity_type, entity_id, asset_role);

CREATE TABLE legacy_migration_runs (
  id UUID PRIMARY KEY,
  source_key TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('running', 'completed', 'completed_with_errors', 'failed')),
  report JSONB NOT NULL DEFAULT '{}'::jsonb,
  errors JSONB NOT NULL DEFAULT '[]'::jsonb,
  started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  completed_at TIMESTAMPTZ
);

CREATE TABLE legacy_migration_dead_letter (
  id UUID PRIMARY KEY,
  run_id UUID NOT NULL REFERENCES legacy_migration_runs(id) ON DELETE CASCADE,
  domain TEXT NOT NULL,
  legacy_id TEXT NOT NULL,
  reason TEXT NOT NULL,
  payload JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
