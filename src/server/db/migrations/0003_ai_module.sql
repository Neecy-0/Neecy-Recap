-- Migration 0003: AI Module Jobs, Usage Logs, and Metadata Correction Candidates
-- Authority: Neon PostgreSQL (manual execution only via MigrationManager)
-- Aligned with CAI_ MODULE.md persistence and manual approval contracts.

CREATE TABLE ai_jobs (
  id UUID PRIMARY KEY,
  idempotency_key TEXT NOT NULL UNIQUE,
  task_id TEXT NOT NULL
    CHECK (task_id IN ('genreClassify', 'bookletSummary', 'translateBooklet', 'metadataCorrection')),
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'processing', 'retrying', 'completed', 'failed', 'budget_exceeded', 'cancelled')),
  input_payload JSONB NOT NULL DEFAULT '{}'::jsonb,
  result_payload JSONB,
  provider_id TEXT,
  model_id TEXT,
  cached BOOLEAN NOT NULL DEFAULT FALSE,
  attempts INTEGER NOT NULL DEFAULT 0,
  max_attempts INTEGER NOT NULL DEFAULT 3,
  next_run_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  claimed_by TEXT,
  lease_expires_at TIMESTAMPTZ,
  last_error TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  completed_at TIMESTAMPTZ
);

CREATE INDEX idx_ai_jobs_status_next_run
  ON ai_jobs (status, next_run_at ASC, created_at ASC);

CREATE TABLE ai_usage_logs (
  id UUID PRIMARY KEY,
  request_id TEXT,
  job_id UUID REFERENCES ai_jobs(id) ON DELETE SET NULL,
  task_id TEXT NOT NULL,
  provider_id TEXT NOT NULL,
  model_id TEXT NOT NULL,
  input_tokens INTEGER NOT NULL DEFAULT 0 CHECK (input_tokens >= 0),
  output_tokens INTEGER NOT NULL DEFAULT 0 CHECK (output_tokens >= 0),
  estimated_cost_usd NUMERIC(12, 6),
  latency_ms INTEGER NOT NULL DEFAULT 0 CHECK (latency_ms >= 0),
  cache_hit BOOLEAN NOT NULL DEFAULT FALSE,
  retry_count INTEGER NOT NULL DEFAULT 0 CHECK (retry_count >= 0),
  status TEXT NOT NULL CHECK (status IN ('completed', 'cached', 'failed')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_ai_usage_logs_created
  ON ai_usage_logs (created_at DESC);

CREATE INDEX idx_ai_usage_logs_task_provider
  ON ai_usage_logs (task_id, provider_id);

CREATE TABLE ai_metadata_candidates (
  id UUID PRIMARY KEY,
  job_id UUID REFERENCES ai_jobs(id) ON DELETE SET NULL,
  task_id TEXT NOT NULL
    CHECK (task_id IN ('genreClassify', 'metadataCorrection')),
  entity_type TEXT NOT NULL
    CHECK (entity_type IN ('normalized_scrobble', 'track', 'album', 'artist')),
  entity_id TEXT NOT NULL,
  target_scrobble_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
  current_metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  proposed_changes JSONB NOT NULL DEFAULT '{}'::jsonb,
  confidence NUMERIC(4, 3) NOT NULL CHECK (confidence >= 0 AND confidence <= 1),
  reasoning TEXT NOT NULL DEFAULT '',
  evidence JSONB NOT NULL DEFAULT '[]'::jsonb,
  status TEXT NOT NULL DEFAULT 'proposed'
    CHECK (status IN ('proposed', 'validated', 'approved', 'applied', 'rejected')),
  reviewed_at TIMESTAMPTZ,
  applied_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_ai_metadata_candidates_status_created
  ON ai_metadata_candidates (status, created_at DESC);
