import { v4 as uuidv4 } from 'uuid';
import type { SyncJob } from '../../../shared/types.ts';
import type {
  DbQueryable,
  EnrichmentAttemptRow,
  EnrichmentJobRow,
  SyncCheckpointRow,
  SyncJobRow,
} from '../types.ts';

export class SyncRepository {
  public async getCheckpoint(
    db: DbQueryable,
    provider: string,
    accountKey: string
  ): Promise<SyncCheckpointRow | null> {
    const res = await db.query<SyncCheckpointRow>(
      `SELECT * FROM sync_checkpoints WHERE provider = $1 AND account_key = $2 LIMIT 1;`,
      [provider, accountKey.trim().toLowerCase()]
    );
    return res.rows[0] ?? null;
  }

  public async listCheckpoints(db: DbQueryable): Promise<SyncCheckpointRow[]> {
    const res = await db.query<SyncCheckpointRow>(
      `SELECT * FROM sync_checkpoints ORDER BY updated_at DESC;`
    );
    return res.rows;
  }

  /**
   * Monotonically advances checkpoint boundaries inside the caller's transaction.
   * Prevents regression of newest_ts (never shrinks) or oldest_ts (never narrows backward)
   * and should only be invoked atomically with Raw record persistence.
   */
  public async advanceCheckpoint(
    db: DbQueryable,
    input: {
      provider: string;
      accountKey: string;
      newestTs?: number | null;
      oldestTs?: number | null;
      historyExhausted?: boolean;
      cursorMetadata?: Record<string, unknown>;
    }
  ): Promise<SyncCheckpointRow> {
    const cleanKey = input.accountKey.trim().toLowerCase();
    const res = await db.query<SyncCheckpointRow>(
      `INSERT INTO sync_checkpoints (
         id, provider, account_key, newest_ts, oldest_ts, history_exhausted, cursor_metadata, updated_at
       ) VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, NOW())
       ON CONFLICT (provider, account_key) DO UPDATE
         SET newest_ts = CASE
               WHEN EXCLUDED.newest_ts IS NULL THEN sync_checkpoints.newest_ts
               WHEN sync_checkpoints.newest_ts IS NULL THEN EXCLUDED.newest_ts
               ELSE GREATEST(sync_checkpoints.newest_ts, EXCLUDED.newest_ts)
             END,
             oldest_ts = CASE
               WHEN EXCLUDED.oldest_ts IS NULL THEN sync_checkpoints.oldest_ts
               WHEN sync_checkpoints.oldest_ts IS NULL THEN EXCLUDED.oldest_ts
               ELSE LEAST(sync_checkpoints.oldest_ts, EXCLUDED.oldest_ts)
             END,
             history_exhausted = sync_checkpoints.history_exhausted OR EXCLUDED.history_exhausted,
             cursor_metadata = sync_checkpoints.cursor_metadata || EXCLUDED.cursor_metadata,
             updated_at = NOW()
       RETURNING *;`,
      [
        uuidv4(),
        input.provider,
        cleanKey,
        input.newestTs ?? null,
        input.oldestTs ?? null,
        Boolean(input.historyExhausted),
        JSON.stringify(input.cursorMetadata ?? {}),
      ]
    );
    return res.rows[0];
  }

  public async createSyncJob(
    db: DbQueryable,
    input: {
      id?: string;
      type: SyncJob['type'];
      status?: SyncJob['status'];
      message: string;
      workerId?: string | null;
      startedAt?: string;
    }
  ): Promise<SyncJobRow> {
    const id = input.id || uuidv4();
    const res = await db.query<SyncJobRow>(
      `INSERT INTO sync_jobs (
         id, job_type, status, progress, processed_count, inserted_count,
         duplicate_count, error_count, message, worker_id, started_at, updated_at
       ) VALUES ($1, $2, $3, 0, 0, 0, 0, 0, $4, $5, COALESCE($6::timestamptz, NOW()), NOW())
       RETURNING *;`,
      [id, input.type, input.status ?? 'running', input.message, input.workerId ?? null, input.startedAt ?? null]
    );
    return res.rows[0];
  }

  public async updateSyncJob(
    db: DbQueryable,
    jobId: string,
    patch: Partial<{
      status: SyncJob['status'];
      progress: number;
      processedCount: number;
      insertedCount: number;
      duplicateCount: number;
      errorCount: number;
      message: string;
      completedAt: string | null;
      lastError: Record<string, unknown> | null;
    }>
  ): Promise<SyncJobRow | null> {
    const res = await db.query<SyncJobRow>(
      `UPDATE sync_jobs
       SET status = COALESCE($2, status),
           progress = COALESCE($3, progress),
           processed_count = COALESCE($4, processed_count),
           inserted_count = COALESCE($5, inserted_count),
           duplicate_count = COALESCE($6, duplicate_count),
           error_count = COALESCE($7, error_count),
           message = COALESCE($8, message),
           completed_at = COALESCE($9::timestamptz, completed_at),
           last_error = COALESCE($10::jsonb, last_error),
           updated_at = NOW()
       WHERE id = $1
       RETURNING *;`,
      [
        jobId,
        patch.status ?? null,
        patch.progress ?? null,
        patch.processedCount ?? null,
        patch.insertedCount ?? null,
        patch.duplicateCount ?? null,
        patch.errorCount ?? null,
        patch.message ?? null,
        patch.completedAt ?? null,
        patch.lastError ? JSON.stringify(patch.lastError) : null,
      ]
    );
    return res.rows[0] ?? null;
  }

  public async getSyncJob(db: DbQueryable, jobId: string): Promise<SyncJobRow | null> {
    const res = await db.query<SyncJobRow>(`SELECT * FROM sync_jobs WHERE id = $1 LIMIT 1;`, [jobId]);
    return res.rows[0] ?? null;
  }

  public async listSyncJobs(db: DbQueryable, limit = 25): Promise<SyncJobRow[]> {
    const res = await db.query<SyncJobRow>(
      `SELECT * FROM sync_jobs ORDER BY started_at DESC LIMIT $1;`,
      [limit]
    );
    return res.rows;
  }

  /** Jobs queued by the API (Workers) and waiting for the scheduled runner, oldest first. */
  public async listQueuedSyncJobs(db: DbQueryable, limit = 10): Promise<SyncJobRow[]> {
    const res = await db.query<SyncJobRow>(
      `SELECT * FROM sync_jobs WHERE status = 'queued' ORDER BY started_at ASC LIMIT $1;`,
      [limit]
    );
    return res.rows;
  }

  /**
   * Requeues stalled sync jobs whose worker lease expired.
   */
  public async recoverStalledSyncJobs(db: DbQueryable): Promise<number> {
    const res = await db.query(
      `UPDATE sync_jobs
       SET status = 'queued',
           worker_id = NULL,
           locked_at = NULL,
           lease_expires_at = NULL,
           updated_at = NOW()
       WHERE status = 'running'
         AND lease_expires_at IS NOT NULL
         AND lease_expires_at < NOW();`
    );
    return res.rowCount ?? 0;
  }

  public async enqueueEnrichmentJob(
    db: DbQueryable,
    input: {
      entityType: EnrichmentJobRow['entity_type'];
      entityId: string;
      targetProvider: string;
      priority?: number;
      maxAttempts?: number;
      payload?: Record<string, unknown>;
    }
  ): Promise<EnrichmentJobRow> {
    const res = await db.query<EnrichmentJobRow>(
      `INSERT INTO enrichment_jobs (
         id, entity_type, entity_id, target_provider, status,
         priority, attempts, max_attempts, next_run_at, payload, created_at, updated_at
       ) VALUES ($1, $2, $3, $4, 'queued', $5, 0, $6, NOW(), $7::jsonb, NOW(), NOW())
       ON CONFLICT (entity_type, entity_id, target_provider) DO UPDATE
         SET priority = LEAST(enrichment_jobs.priority, EXCLUDED.priority),
             payload = enrichment_jobs.payload || EXCLUDED.payload,
             updated_at = NOW()
       RETURNING *;`,
      [
        uuidv4(),
        input.entityType,
        input.entityId,
        input.targetProvider,
        input.priority ?? 100,
        input.maxAttempts ?? 5,
        JSON.stringify(input.payload ?? {}),
      ]
    );
    return res.rows[0];
  }

  /**
   * Claims eligible enrichment jobs fairly using FOR UPDATE SKIP LOCKED.
   * Expired leases (and claimed rows without a lease) are eligible for recovery, and failed jobs
   * are deferred via next_run_at and ordered by attempts ASC so problematic items never starve
   * healthy ones. Recovered jobs keep their existing enrichment_attempts history untouched.
   */
  public async claimEnrichmentBatch(
    db: DbQueryable,
    workerId: string,
    limit = 10,
    leaseSeconds = 120
  ): Promise<EnrichmentJobRow[]> {
    const res = await db.query<EnrichmentJobRow>(
      `WITH candidate AS (
         SELECT id
         FROM enrichment_jobs
         WHERE (
           (status IN ('queued', 'failed') AND next_run_at <= NOW())
           OR (
             status = 'claimed'
             AND (lease_expires_at IS NULL OR lease_expires_at < NOW())
           )
         )
         AND attempts < max_attempts
         ORDER BY attempts ASC, next_run_at ASC, priority ASC, created_at ASC
         LIMIT $2
         FOR UPDATE SKIP LOCKED
       )
       UPDATE enrichment_jobs j
       SET status = 'claimed',
           claimed_by = $1,
           claimed_at = NOW(),
           lease_expires_at = NOW() + make_interval(secs => $3),
           updated_at = NOW()
       FROM candidate c
       WHERE j.id = c.id
       RETURNING j.*;`,
      [workerId, limit, leaseSeconds]
    );
    return res.rows;
  }

  /**
   * Extends the lease of a job ONLY while the caller still owns the active claim.
   * Atomic ownership + status + lease validation: the row is updated only when
   * status = 'claimed', claimed_by = workerId, and the current lease is still valid.
   * Returns false when ownership was lost (e.g. the lease expired and another worker
   * reclaimed the job); the caller must then stop processing that job.
   */
  public async renewEnrichmentLease(
    db: DbQueryable,
    jobId: string,
    workerId: string,
    leaseSeconds = 120
  ): Promise<boolean> {
    const res = await db.query<{ id: string }>(
      `UPDATE enrichment_jobs
       SET lease_expires_at = NOW() + make_interval(secs => $3),
           updated_at = NOW()
       WHERE id = $1
         AND claimed_by = $2
         AND status = 'claimed'
         AND lease_expires_at IS NOT NULL
         AND lease_expires_at > NOW()
       RETURNING id;`,
      [jobId, workerId, leaseSeconds]
    );
    return (res.rows?.length ?? 0) > 0;
  }

  /**
   * Completes a claimed job ONLY if the caller still owns the claim AND the lease is still valid.
   * Returns false when the claim was lost (lease expired/reclaimed by another worker or wrong
   * worker id), in which case nothing is changed and no attempt row is recorded.
   */
  private async completeClaimedEnrichmentJob(
    db: DbQueryable,
    jobId: string,
    workerId: string,
    attemptNumber: number
  ): Promise<boolean> {
    const res = await db.query<{ id: string }>(
      `UPDATE enrichment_jobs
       SET status = 'completed',
           attempts = $3,
           claimed_by = NULL,
           lease_expires_at = NULL,
           last_error = NULL,
           updated_at = NOW()
       WHERE id = $1
         AND claimed_by = $2
         AND status = 'claimed'
         AND lease_expires_at IS NOT NULL
         AND lease_expires_at > NOW()
       RETURNING id;`,
      [jobId, workerId, attemptNumber]
    );
    return (res.rows?.length ?? 0) > 0;
  }

  public async recordEnrichmentSuccess(
    db: DbQueryable,
    jobId: string,
    workerId: string,
    attemptNumber: number,
    providerResponse?: Record<string, unknown> | null
  ): Promise<boolean> {
    const owned = await this.completeClaimedEnrichmentJob(db, jobId, workerId, attemptNumber);
    if (!owned) return false;

    await db.query<EnrichmentAttemptRow>(
      `INSERT INTO enrichment_attempts (
         id, enrichment_job_id, attempt_number, worker_id, status, provider_response, started_at, finished_at
       ) VALUES ($1, $2, $3, $4, 'succeeded', $5::jsonb, NOW(), NOW());`,
      [uuidv4(), jobId, attemptNumber, workerId, providerResponse ? JSON.stringify(providerResponse) : null]
    );
    return true;
  }

  /**
   * Provider responded definitively that no metadata/artwork exists (Available is FALSE,
   * the request itself did not fail). Completes the job and records an 'unavailable' attempt.
   */
  public async recordEnrichmentUnavailable(
    db: DbQueryable,
    jobId: string,
    workerId: string,
    attemptNumber: number,
    providerResponse?: Record<string, unknown> | null
  ): Promise<boolean> {
    const owned = await this.completeClaimedEnrichmentJob(db, jobId, workerId, attemptNumber);
    if (!owned) return false;

    await db.query<EnrichmentAttemptRow>(
      `INSERT INTO enrichment_attempts (
         id, enrichment_job_id, attempt_number, worker_id, status, provider_response, started_at, finished_at
       ) VALUES ($1, $2, $3, $4, 'unavailable', $5::jsonb, NOW(), NOW());`,
      [uuidv4(), jobId, attemptNumber, workerId, providerResponse ? JSON.stringify(providerResponse) : null]
    );
    return true;
  }

  public async recordEnrichmentFailure(
    db: DbQueryable,
    jobId: string,
    workerId: string,
    attemptNumber: number,
    maxAttempts: number,
    errorDetails: Record<string, unknown>,
    options: { permanent?: boolean } = {}
  ): Promise<boolean> {
    const permanent = options.permanent === true;
    const exhausted = attemptNumber >= maxAttempts;
    const nextStatus: EnrichmentJobRow['status'] =
      permanent || exhausted ? 'dead_letter' : 'failed';
    const backoffSeconds = Math.min(3600, Math.pow(2, attemptNumber) * 30);

    const res = await db.query<{ id: string }>(
      `UPDATE enrichment_jobs
       SET status = $2,
           attempts = $3,
           next_run_at = NOW() + make_interval(secs => $4),
           claimed_at = NULL,
           claimed_by = NULL,
           lease_expires_at = NULL,
           last_error = $5::jsonb,
           updated_at = NOW()
       WHERE id = $1
         AND claimed_by = $6
         AND status = 'claimed'
         AND lease_expires_at IS NOT NULL
         AND lease_expires_at > NOW()
       RETURNING id;`,
      [jobId, nextStatus, attemptNumber, backoffSeconds, JSON.stringify(errorDetails), workerId]
    );
    if ((res.rows?.length ?? 0) === 0) return false;

    await db.query<EnrichmentAttemptRow>(
      `INSERT INTO enrichment_attempts (
         id, enrichment_job_id, attempt_number, worker_id, status, error_details, started_at, finished_at
       ) VALUES ($1, $2, $3, $4, 'failed', $5::jsonb, NOW(), NOW());`,
      [uuidv4(), jobId, attemptNumber, workerId, JSON.stringify({ ...errorDetails, permanent, exhausted })]
    );
    return true;
  }

  /**
   * Explicit requeue for a dead-lettered, failed, or completed job (attempts reset to 0).
   * Never called implicitly by cron/backlog seeding so dead-letter state is not silently reset.
   */
  public async requeueEnrichmentJob(
    db: DbQueryable,
    jobId: string
  ): Promise<EnrichmentJobRow | null> {
    const res = await db.query<EnrichmentJobRow>(
      `UPDATE enrichment_jobs
       SET status = 'queued',
           attempts = 0,
           next_run_at = NOW(),
           claimed_by = NULL,
           claimed_at = NULL,
           lease_expires_at = NULL,
           last_error = NULL,
           updated_at = NOW()
       WHERE id = $1
         AND status IN ('dead_letter', 'failed', 'completed')
       RETURNING *;`,
      [jobId]
    );
    return res.rows[0] ?? null;
  }

  /**
   * Explicit bulk requeue of dead-lettered jobs (bounded by limit, optional filters).
   */
  public async requeueDeadLetterJobs(
    db: DbQueryable,
    filter: {
      limit?: number;
      entityType?: EnrichmentJobRow['entity_type'];
      targetProvider?: string;
    } = {}
  ): Promise<string[]> {
    const limit = Math.min(Math.max(filter.limit ?? 100, 1), 1000);
    const res = await db.query<{ id: string }>(
      `UPDATE enrichment_jobs
       SET status = 'queued',
           attempts = 0,
           next_run_at = NOW(),
           claimed_by = NULL,
           claimed_at = NULL,
           lease_expires_at = NULL,
           last_error = NULL,
           updated_at = NOW()
       WHERE id IN (
         SELECT id FROM enrichment_jobs
         WHERE status = 'dead_letter'
           AND ($2::text IS NULL OR entity_type = $2)
           AND ($3::text IS NULL OR target_provider = $3)
         ORDER BY updated_at ASC
         LIMIT $1
       )
       RETURNING id;`,
      [limit, filter.entityType ?? null, filter.targetProvider ?? null]
    );
    return res.rows.map((r) => r.id);
  }
}
