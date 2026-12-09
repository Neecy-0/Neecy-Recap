-- Neecap Music 2.0 — Initial PostgreSQL Schema Migration (Stage 7)
-- Tracked in schema_migrations; uses internal UUIDs and preserves raw immutability.

CREATE TABLE IF NOT EXISTS schema_migrations (
  version TEXT PRIMARY KEY,
  applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS sources (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  source_type TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS artists (
  id UUID PRIMARY KEY,
  name TEXT NOT NULL,
  mbid TEXT,
  metadata_status TEXT NOT NULL DEFAULT 'Pending',
  country TEXT,
  tags JSONB DEFAULT '[]'::jsonb
);

CREATE TABLE IF NOT EXISTS albums (
  id UUID PRIMARY KEY,
  title TEXT NOT NULL,
  artist_id UUID REFERENCES artists(id) ON DELETE SET NULL,
  mbid TEXT,
  metadata_status TEXT NOT NULL DEFAULT 'Pending',
  release_year INTEGER
);

CREATE TABLE IF NOT EXISTS tracks (
  id UUID PRIMARY KEY,
  title TEXT NOT NULL,
  artist_id UUID REFERENCES artists(id) ON DELETE SET NULL,
  album_id UUID REFERENCES albums(id) ON DELETE SET NULL,
  mbid TEXT,
  metadata_status TEXT NOT NULL DEFAULT 'Pending'
);

CREATE TABLE IF NOT EXISTS artist_tracks (
  artist_id UUID REFERENCES artists(id) ON DELETE CASCADE,
  track_id UUID REFERENCES tracks(id) ON DELETE CASCADE,
  PRIMARY KEY (artist_id, track_id)
);

CREATE TABLE IF NOT EXISTS album_tracks (
  album_id UUID REFERENCES albums(id) ON DELETE CASCADE,
  track_id UUID REFERENCES tracks(id) ON DELETE CASCADE,
  PRIMARY KEY (album_id, track_id)
);

CREATE TABLE IF NOT EXISTS raw_scrobbles (
  id UUID PRIMARY KEY,
  source_id TEXT NOT NULL REFERENCES sources(id),
  source_scrobble_id TEXT,
  raw_payload JSONB NOT NULL,
  ingested_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (source_id, source_scrobble_id)
);

CREATE TABLE IF NOT EXISTS normalized_scrobbles (
  id UUID PRIMARY KEY,
  raw_scrobble_id UUID NOT NULL REFERENCES raw_scrobbles(id) ON DELETE CASCADE,
  source_id TEXT NOT NULL REFERENCES sources(id),
  track_id UUID REFERENCES tracks(id) ON DELETE SET NULL,
  artist_id UUID REFERENCES artists(id) ON DELETE SET NULL,
  album_id UUID REFERENCES albums(id) ON DELETE SET NULL,
  track_name TEXT NOT NULL,
  artist_name TEXT NOT NULL,
  album_name TEXT,
  listened_at_utc TIMESTAMPTZ NOT NULL,
  original_timestamp TEXT NOT NULL,
  normalized_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  processing_status TEXT NOT NULL DEFAULT 'Normalized',
  metadata_status TEXT NOT NULL DEFAULT 'Pending'
);

CREATE INDEX IF NOT EXISTS idx_normalized_scrobbles_listened_at ON normalized_scrobbles(listened_at_utc DESC);
CREATE INDEX IF NOT EXISTS idx_normalized_scrobbles_artist ON normalized_scrobbles(artist_id);
CREATE INDEX IF NOT EXISTS idx_normalized_scrobbles_track ON normalized_scrobbles(track_id);

CREATE TABLE IF NOT EXISTS sync_jobs (
  id UUID PRIMARY KEY,
  job_type TEXT NOT NULL,
  status TEXT NOT NULL,
  progress INTEGER NOT NULL DEFAULT 0,
  processed_count INTEGER NOT NULL DEFAULT 0,
  inserted_count INTEGER NOT NULL DEFAULT 0,
  duplicate_count INTEGER NOT NULL DEFAULT 0,
  error_count INTEGER NOT NULL DEFAULT 0,
  message TEXT NOT NULL DEFAULT '',
  started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  completed_at TIMESTAMPTZ
);

CREATE TABLE IF NOT EXISTS workspaces (
  id UUID PRIMARY KEY,
  name TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1,
  config JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

INSERT INTO schema_migrations (version) VALUES ('001_initial') ON CONFLICT DO NOTHING;
