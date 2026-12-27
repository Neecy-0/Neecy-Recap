/**
 * AI persistence repository (Neon PostgreSQL / PGlite).
 *
 * Manages:
 *  - `ai_jobs`: idempotent queue delivery state, lease/claim recovery, retries
 *  - `ai_usage_logs`: persistent request usage accounting (no global monetary budget)
 *  - `ai_metadata_candidates`: manual-approval candidates (AI never mutates listening tables directly)
 */

import { v4 as uuidv4 } from 'uuid';
import type { DbQueryable, DbQueryResultRow } from '../types.ts';

export type AiJobStatus =
  | 'pending'
  | 'processing'
  | 'retrying'
  | 'completed'
  | 'failed'
  | 'budget_exceeded'
  | 'cancelled';

export type AiCandidateStatus =
  | 'proposed'
  | 'validated'
  | 'approved'
  | 'applied'
  | 'rejected';

export interface AiJobRow extends DbQueryResultRow {
  id: string;
  idempotency_key: string;
  task_id: string;
  status: AiJobStatus;
  input_payload: Record<string, unknown>;
  result_payload: Record<string, unknown> | null;
  provider_id: string | null;
  model_id: string | null;
  cached: boolean;
  attempts: number;
  max_attempts: number;
  next_run_at: Date | string;
  claimed_by: string | null;
  lease_expires_at: Date | string | null;
  last_error: string | null;
  created_at: Date | string;
  updated_at: Date | string;
  completed_at: Date | string | null;
}

export interface AiUsageLogRow extends DbQueryResultRow {
  id: string;
  request_id: string | null;
  job_id: string | null;
  task_id: string;
  provider_id: string;
  model_id: string;
  input_tokens: number;
  output_tokens: number;
  estimated_cost_usd: string | null;
  latency_ms: number;
  cache_hit: boolean;
  retry_count: number;
  status: 'completed' | 'cached' | 'failed';
  created_at: Date | string;
}

export interface AiCandidateRow extends DbQueryResultRow {
  id: string;
  job_id: string | null;
  task_id: 'genreClassify' | 'metadataCorrection';
  entity_type: 'normalized_scrobble' | 'track' | 'album' | 'artist';
  entity_id: string;
  target_scrobble_ids: string[];
  current_metadata: Record<string, unknown>;
  proposed_changes: Record<string, unknown>;
  confidence: string | number;
  reasoning: string;
  evidence: string[];
  status: AiCandidateStatus;
  reviewed_at: Date | string | null;
  applied_at: Date | string | null;
  created_at: Date | string;
  updated_at: Date | string;
}

export class AiRepository {
  constructor(private readonly db: DbQueryable) {}

  // -------------------------------------------------------------------------
  // AI Jobs (idempotent enqueue + atomic lease claim + retry/recovery)
  // -------------------------------------------------------------------------

  async enqueueJob(input: {
    idempotencyKey: string;
    taskId: 'genreClassify' | 'bookletSummary' | 'translateBooklet' | 'metadataCorrection';
    inputPayload: Record<string, unknown>;
    maxAttempts?: number;
  }): Promise<{ job: AiJobRow; created: boolean }> {
    const id = uuidv4();
    const maxAttempts = Math.max(1, Math.min(10, input.maxAttempts ?? 3));

    const inserted = await this.db.query<AiJobRow>(
      `INSERT INTO ai_jobs (
         id, idempotency_key, task_id, status, input_payload, max_attempts
       ) VALUES ($1, $2, $3, 'pending', $4::jsonb, $5)
       ON CONFLICT (idempotency_key) DO NOTHING
       RETURNING *`,
      [id, input.idempotencyKey, input.taskId, JSON.stringify(input.inputPayload ?? {}), maxAttempts]
    );

    if (inserted.rows[0]) {
      return { job: inserted.rows[0], created: true };
    }

    const existing = await this.db.query<AiJobRow>(
      `SELECT * FROM ai_jobs WHERE idempotency_key = $1 LIMIT 1`,
      [input.idempotencyKey]
    );
    if (!existing.rows[0]) {
      throw new Error(`Failed to enqueue or retrieve AI job for key "${input.idempotencyKey}".`);
    }
    return { job: existing.rows[0], created: false };
  }

  async claimJobById(
    jobId: string,
    workerId: string,
    leaseSeconds = 120
  ): Promise<AiJobRow | null> {
    const res = await this.db.query<AiJobRow>(
      `UPDATE ai_jobs
       SET status = 'processing',
           claimed_by = $2,
           lease_expires_at = NOW() + ($3 * INTERVAL '1 second'),
           attempts = attempts + 1,
           updated_at = NOW()
       WHERE id = $1
         AND (
           status IN ('pending', 'retrying')
           OR (status = 'processing' AND lease_expires_at IS NOT NULL AND lease_expires_at < NOW())
         )
       RETURNING *`,
      [jobId, workerId, Math.max(15, leaseSeconds)]
    );
    return res.rows[0] ?? null;
  }

  async completeJob(
    jobId: string,
    result: {
      resultPayload: Record<string, unknown>;
      providerId: string;
      modelId: string;
      cached: boolean;
    }
  ): Promise<AiJobRow | null> {
    const res = await this.db.query<AiJobRow>(
      `UPDATE ai_jobs
       SET status = 'completed',
           result_payload = $2::jsonb,
           provider_id = $3,
           model_id = $4,
           cached = $5,
           last_error = NULL,
           lease_expires_at = NULL,
           completed_at = NOW(),
           updated_at = NOW()
       WHERE id = $1
       RETURNING *`,
      [
        jobId,
        JSON.stringify(result.resultPayload ?? {}),
        result.providerId,
        result.modelId,
        result.cached,
      ]
    );
    return res.rows[0] ?? null;
  }

  async failJob(
    jobId: string,
    input: {
      error: string;
      status: 'retrying' | 'failed' | 'budget_exceeded' | 'cancelled';
      backoffSeconds?: number;
    }
  ): Promise<AiJobRow | null> {
    const delaySec = Math.max(5, Math.min(3600, input.backoffSeconds ?? 30));
    const res = await this.db.query<AiJobRow>(
      `UPDATE ai_jobs
       SET status = $2,
           last_error = $3,
           next_run_at = CASE
             WHEN $2 = 'retrying' THEN NOW() + ($4 * INTERVAL '1 second')
             ELSE next_run_at
           END,
           lease_expires_at = NULL,
           completed_at = CASE
             WHEN $2 IN ('failed', 'budget_exceeded', 'cancelled') THEN NOW()
             ELSE completed_at
           END,
           updated_at = NOW()
       WHERE id = $1
       RETURNING *`,
      [jobId, input.status, input.error.slice(0, 2000), delaySec]
    );
    return res.rows[0] ?? null;
  }

  async recoverExpiredLeases(): Promise<number> {
    const res = await this.db.query(
      `UPDATE ai_jobs
       SET status = CASE WHEN attempts >= max_attempts THEN 'failed' ELSE 'retrying' END,
           last_error = COALESCE(last_error, 'Lease expired before completion'),
           lease_expires_at = NULL,
           updated_at = NOW()
       WHERE status = 'processing'
         AND lease_expires_at IS NOT NULL
         AND lease_expires_at < NOW()`
    );
    return res.rowCount ?? 0;
  }

  async getJob(jobId: string): Promise<AiJobRow | null> {
    const res = await this.db.query<AiJobRow>(
      `SELECT * FROM ai_jobs WHERE id = $1 LIMIT 1`,
      [jobId]
    );
    return res.rows[0] ?? null;
  }

  async listJobs(limit = 30): Promise<AiJobRow[]> {
    const res = await this.db.query<AiJobRow>(
      `SELECT * FROM ai_jobs ORDER BY created_at DESC LIMIT $1`,
      [Math.max(1, Math.min(100, limit))]
    );
    return res.rows;
  }

  // -------------------------------------------------------------------------
  // Usage Logs
  // -------------------------------------------------------------------------

  async recordUsage(input: {
    requestId?: string;
    jobId?: string;
    taskId: string;
    providerId: string;
    modelId: string;
    inputTokens: number;
    outputTokens: number;
    estimatedCostUsd?: number | null;
    latencyMs: number;
    cacheHit: boolean;
    retryCount: number;
    status: 'completed' | 'cached' | 'failed';
  }): Promise<void> {
    await this.db.query(
      `INSERT INTO ai_usage_logs (
         id, request_id, job_id, task_id, provider_id, model_id,
         input_tokens, output_tokens, estimated_cost_usd, latency_ms,
         cache_hit, retry_count, status
       ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`,
      [
        uuidv4(),
        input.requestId ?? null,
        input.jobId ?? null,
        input.taskId,
        input.providerId,
        input.modelId,
        Math.max(0, Math.floor(input.inputTokens)),
        Math.max(0, Math.floor(input.outputTokens)),
        input.estimatedCostUsd ?? null,
        Math.max(0, Math.floor(input.latencyMs)),
        Boolean(input.cacheHit),
        Math.max(0, Math.floor(input.retryCount)),
        input.status,
      ]
    );
  }

  async getUsageSummary(limitRecent = 25): Promise<{
    totalRequests: number;
    totalCacheHits: number;
    totalInputTokens: number;
    totalOutputTokens: number;
    totalLatencyMs: number;
    byProvider: Record<string, { requests: number; inputTokens: number; outputTokens: number }>;
    byTask: Record<string, { requests: number; inputTokens: number; outputTokens: number }>;
    recent: AiUsageLogRow[];
  }> {
    const totalsRes = await this.db.query<{
      total_requests: string;
      total_cache_hits: string;
      total_input_tokens: string;
      total_output_tokens: string;
      total_latency_ms: string;
    }>(
      `SELECT
         COUNT(*)::text AS total_requests,
         COUNT(*) FILTER (WHERE cache_hit)::text AS total_cache_hits,
         COALESCE(SUM(input_tokens), 0)::text AS total_input_tokens,
         COALESCE(SUM(output_tokens), 0)::text AS total_output_tokens,
         COALESCE(SUM(latency_ms), 0)::text AS total_latency_ms
       FROM ai_usage_logs`
    );

    const byProviderRes = await this.db.query<{
      provider_id: string;
      requests: string;
      input_tokens: string;
      output_tokens: string;
    }>(
      `SELECT provider_id,
              COUNT(*)::text AS requests,
              COALESCE(SUM(input_tokens), 0)::text AS input_tokens,
              COALESCE(SUM(output_tokens), 0)::text AS output_tokens
       FROM ai_usage_logs
       GROUP BY provider_id`
    );

    const byTaskRes = await this.db.query<{
      task_id: string;
      requests: string;
      input_tokens: string;
      output_tokens: string;
    }>(
      `SELECT task_id,
              COUNT(*)::text AS requests,
              COALESCE(SUM(input_tokens), 0)::text AS input_tokens,
              COALESCE(SUM(output_tokens), 0)::text AS output_tokens
       FROM ai_usage_logs
       GROUP BY task_id`
    );

    const recentRes = await this.db.query<AiUsageLogRow>(
      `SELECT * FROM ai_usage_logs ORDER BY created_at DESC LIMIT $1`,
      [Math.max(1, Math.min(100, limitRecent))]
    );

    const t = totalsRes.rows[0];
    const byProvider: Record<string, { requests: number; inputTokens: number; outputTokens: number }> = {};
    for (const r of byProviderRes.rows) {
      byProvider[r.provider_id] = {
        requests: Number(r.requests),
        inputTokens: Number(r.input_tokens),
        outputTokens: Number(r.output_tokens),
      };
    }

    const byTask: Record<string, { requests: number; inputTokens: number; outputTokens: number }> = {};
    for (const r of byTaskRes.rows) {
      byTask[r.task_id] = {
        requests: Number(r.requests),
        inputTokens: Number(r.input_tokens),
        outputTokens: Number(r.output_tokens),
      };
    }

    return {
      totalRequests: Number(t?.total_requests ?? 0),
      totalCacheHits: Number(t?.total_cache_hits ?? 0),
      totalInputTokens: Number(t?.total_input_tokens ?? 0),
      totalOutputTokens: Number(t?.total_output_tokens ?? 0),
      totalLatencyMs: Number(t?.total_latency_ms ?? 0),
      byProvider,
      byTask,
      recent: recentRes.rows,
    };
  }

  // -------------------------------------------------------------------------
  // Metadata Correction Candidates (manual approval lifecycle)
  // -------------------------------------------------------------------------

  async createCandidate(input: {
    jobId?: string;
    taskId: 'genreClassify' | 'metadataCorrection';
    entityType: 'normalized_scrobble' | 'track' | 'album' | 'artist';
    entityId: string;
    targetScrobbleIds: string[];
    currentMetadata: Record<string, unknown>;
    proposedChanges: Record<string, unknown>;
    confidence: number;
    reasoning: string;
    evidence?: string[];
  }): Promise<AiCandidateRow> {
    const id = uuidv4();
    const clampedConf = Math.max(0, Math.min(1, Number.isFinite(input.confidence) ? input.confidence : 0));
    const res = await this.db.query<AiCandidateRow>(
      `INSERT INTO ai_metadata_candidates (
         id, job_id, task_id, entity_type, entity_id,
         target_scrobble_ids, current_metadata, proposed_changes,
         confidence, reasoning, evidence, status
       ) VALUES ($1,$2,$3,$4,$5,$6::jsonb,$7::jsonb,$8::jsonb,$9,$10,$11::jsonb,'validated')
       RETURNING *`,
      [
        id,
        input.jobId ?? null,
        input.taskId,
        input.entityType,
        input.entityId,
        JSON.stringify(input.targetScrobbleIds),
        JSON.stringify(input.currentMetadata ?? {}),
        JSON.stringify(input.proposedChanges ?? {}),
        clampedConf,
        input.reasoning ?? '',
        JSON.stringify(input.evidence ?? []),
      ]
    );
    return res.rows[0];
  }

  async getCandidate(id: string): Promise<AiCandidateRow | null> {
    const res = await this.db.query<AiCandidateRow>(
      `SELECT * FROM ai_metadata_candidates WHERE id = $1 LIMIT 1`,
      [id]
    );
    return res.rows[0] ?? null;
  }

  async listCandidates(options: { status?: AiCandidateStatus; limit?: number } = {}): Promise<AiCandidateRow[]> {
    const limit = Math.max(1, Math.min(100, options.limit ?? 50));
    if (options.status) {
      const res = await this.db.query<AiCandidateRow>(
        `SELECT * FROM ai_metadata_candidates
         WHERE status = $1
         ORDER BY created_at DESC
         LIMIT $2`,
        [options.status, limit]
      );
      return res.rows;
    }
    const res = await this.db.query<AiCandidateRow>(
      `SELECT * FROM ai_metadata_candidates
       ORDER BY created_at DESC
       LIMIT $1`,
      [limit]
    );
    return res.rows;
  }

  async markCandidateApproved(id: string): Promise<AiCandidateRow | null> {
    const res = await this.db.query<AiCandidateRow>(
      `UPDATE ai_metadata_candidates
       SET status = 'approved',
           reviewed_at = NOW(),
           updated_at = NOW()
       WHERE id = $1 AND status IN ('proposed', 'validated')
       RETURNING *`,
      [id]
    );
    return res.rows[0] ?? null;
  }

  async markCandidateApplied(id: string): Promise<AiCandidateRow | null> {
    const res = await this.db.query<AiCandidateRow>(
      `UPDATE ai_metadata_candidates
       SET status = 'applied',
           reviewed_at = COALESCE(reviewed_at, NOW()),
           applied_at = NOW(),
           updated_at = NOW()
       WHERE id = $1 AND status IN ('proposed', 'validated', 'approved')
       RETURNING *`,
      [id]
    );
    return res.rows[0] ?? null;
  }

  async markCandidateRejected(id: string): Promise<AiCandidateRow | null> {
    const res = await this.db.query<AiCandidateRow>(
      `UPDATE ai_metadata_candidates
       SET status = 'rejected',
           reviewed_at = NOW(),
           updated_at = NOW()
       WHERE id = $1 AND status IN ('proposed', 'validated')
       RETURNING *`,
      [id]
    );
    return res.rows[0] ?? null;
  }
}
