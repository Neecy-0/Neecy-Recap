/**
 * HTTP routes for the Neecap AI module (`/api/v1/ai/*`).
 *
 * Security & data integrity rules:
 *  - API keys are read strictly on the server (Worker bindings or process.env) and never returned.
 *  - Task IDs are strictly allowlisted.
 *  - AI tasks never mutate listening tables directly; metadata changes require explicit
 *    user approval via `/api/v1/ai/candidates/:id/approve`, which delegates to
 *    `store.updateScrobblesMetadataAsync` so manual priority (1000) and track_id propagation apply.
 *  - Falls back cleanly to in-memory usage accounting when Neon is not connected.
 */

import type { Express } from 'express';
import { v4 as uuidv4 } from 'uuid';
import type { PersistenceStore } from '../persistence/store.ts';
import {
  AiRepository,
  type AiCandidateRow,
  type AiCandidateStatus,
  type AiJobRow,
} from '../db/repositories/aiRepository.ts';
import { getWorkerBindings } from '../platform/workerBindings.ts';
import {
  createAiRuntime,
  createAiRuntimeFromBindings,
  runTaskById,
  type AiRuntime,
} from './composition/createAiRuntime.ts';
import {
  AiBudgetExceededError,
  AiConfigurationError,
  AiInputError,
  AiOutputError,
} from './ports/errors.ts';
import { UsageTracker } from './usage/usageTracker.ts';
import type {
  AiJobSummary,
  AiMetadataCandidate,
  AiTaskId,
  ScrobbleMetadataPatch,
} from '../../shared/types.ts';

const ALLOWED_TASK_IDS = new Set<AiTaskId>([
  'genreClassify',
  'bookletSummary',
  'translateBooklet',
  'metadataCorrection',
]);

const ALLOWED_CANDIDATE_STATUSES = new Set<AiCandidateStatus>([
  'proposed',
  'validated',
  'approved',
  'applied',
  'rejected',
]);

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Process-level memory usage fallback (used when Neon is disconnected).
const fallbackUsage = new UsageTracker();

function toIso(value: Date | string | null | undefined): string | null {
  if (!value) return null;
  if (value instanceof Date) return value.toISOString();
  return String(value);
}

function mapJobRow(row: AiJobRow): AiJobSummary {
  return {
    id: row.id,
    idempotencyKey: row.idempotency_key,
    taskId: row.task_id as AiTaskId,
    status: row.status,
    providerId: row.provider_id,
    modelId: row.model_id,
    cached: Boolean(row.cached),
    attempts: Number(row.attempts ?? 0),
    maxAttempts: Number(row.max_attempts ?? 3),
    lastError: row.last_error,
    createdAt: toIso(row.created_at) ?? new Date().toISOString(),
    updatedAt: toIso(row.updated_at) ?? new Date().toISOString(),
    completedAt: toIso(row.completed_at),
  };
}

function mapCandidateRow(row: AiCandidateRow): AiMetadataCandidate {
  return {
    id: row.id,
    jobId: row.job_id,
    taskId: row.task_id,
    entityType: row.entity_type,
    entityId: row.entity_id,
    targetScrobbleIds: Array.isArray(row.target_scrobble_ids) ? row.target_scrobble_ids : [],
    currentMetadata: row.current_metadata ?? {},
    proposedChanges: (row.proposed_changes ?? {}) as ScrobbleMetadataPatch,
    confidence: Number(row.confidence ?? 0),
    reasoning: row.reasoning ?? '',
    evidence: Array.isArray(row.evidence) ? row.evidence : [],
    status: row.status,
    reviewedAt: toIso(row.reviewed_at),
    appliedAt: toIso(row.applied_at),
    createdAt: toIso(row.created_at) ?? new Date().toISOString(),
  };
}

function buildRequestAiRuntime(repo: AiRepository | null): AiRuntime {
  const bindings = getWorkerBindings();
  const usageSink = async (record: {
    requestId?: string;
    taskId: string;
    providerId: string;
    modelId: string;
    inputTokens: number;
    outputTokens: number;
    latencyMs: number;
    cacheHit: boolean;
    retryCount: number;
    status: 'completed' | 'cached' | 'failed';
  }) => {
    fallbackUsage.record(record);
    if (repo) {
      await repo.recordUsage(record);
    }
  };

  if (bindings) {
    return createAiRuntimeFromBindings(
      {
        GEMINI_API_KEY: bindings.GEMINI_API_KEY ?? process.env.GEMINI_API_KEY,
        GEMINI_MODEL_ID: bindings.GEMINI_MODEL_ID ?? process.env.GEMINI_MODEL_ID,
        OPENROUTER_API_KEY: bindings.OPENROUTER_API_KEY ?? process.env.OPENROUTER_API_KEY,
        OPENROUTER_MODEL_ID: bindings.OPENROUTER_MODEL_ID ?? process.env.OPENROUTER_MODEL_ID,
        WORKERS_AI_BINDING: bindings.WORKERS_AI_BINDING,
        WORKERS_AI_MODEL_ID: bindings.WORKERS_AI_MODEL_ID ?? process.env.WORKERS_AI_MODEL_ID,
      },
      { ARTWORK_STORAGE: bindings.ARTWORK_STORAGE, AI_JOB_QUEUE: bindings.AI_JOB_QUEUE },
      { usageSink }
    );
  }

  return createAiRuntime(process.env, { usageSink });
}

function getAiRepo(store: PersistenceStore): AiRepository | null {
  const db = store.getDatabaseConnection();
  return db ? new AiRepository(db) : null;
}

export function registerAiRoutes(
  app: Express,
  store: PersistenceStore,
  parseMetadataPatch: (
    raw: unknown
  ) => { ok: true; patch: ScrobbleMetadataPatch } | { ok: false; error: string }
): void {
  // Status (providers, presets, cache, queue, usage) — never exposes credentials
  app.get('/api/v1/ai/status', async (_req, res) => {
    await store.ensureInitialized();
    const repo = getAiRepo(store);
    const runtime = buildRequestAiRuntime(repo);
    const providers = runtime.providerStatuses ?? [];
    const anyProviderConfigured = providers.some((p) => p.configured);

    let usage;
    if (repo) {
      try {
        const dbSummary = await repo.getUsageSummary(20);
        usage = {
          totalRequests: dbSummary.totalRequests,
          totalCacheHits: dbSummary.totalCacheHits,
          totalInputTokens: dbSummary.totalInputTokens,
          totalOutputTokens: dbSummary.totalOutputTokens,
          totalLatencyMs: dbSummary.totalLatencyMs,
          byProvider: dbSummary.byProvider,
          byTask: dbSummary.byTask,
          source: 'neon' as const,
        };
      } catch {
        const mem = fallbackUsage.summary();
        usage = { ...mem, source: 'memory' as const };
      }
    } else {
      const mem = fallbackUsage.summary();
      usage = {
        totalRequests: mem.totalRequests,
        totalCacheHits: mem.totalCacheHits,
        totalInputTokens: mem.totalInputTokens,
        totalOutputTokens: mem.totalOutputTokens,
        totalLatencyMs: mem.totalLatencyMs,
        byProvider: mem.byProvider,
        byTask: mem.byTask,
        source: 'memory' as const,
      };
    }

    res.json({
      anyProviderConfigured,
      providers,
      presets: runtime.presets.map((p) => ({
        taskId: p.taskId,
        providerId: p.providerId,
        modelId: p.modelId,
        promptVersion: p.promptVersion,
        schemaVersion: p.schemaVersion,
      })),
      cacheConfigured: Boolean(runtime.cacheConfigured),
      queueConfigured: Boolean(runtime.queueConfigured),
      persistenceMode: store.getDbHealthStatus().mode,
      usage,
    });
  });

  // Execute one bounded AI task synchronously (separate from Scrobble Sync)
  app.post('/api/v1/ai/tasks/:taskId/run', async (req, res) => {
    const taskId = String(req.params.taskId ?? '').trim() as AiTaskId;
    if (!ALLOWED_TASK_IDS.has(taskId)) {
      return res.status(400).json({ error: `Unsupported AI task "${taskId}".` });
    }

    await store.ensureInitialized();
    const repo = getAiRepo(store);
    const runtime = buildRequestAiRuntime(repo);

    const anyConfigured = (runtime.providerStatuses ?? []).some((p) => p.configured);
    if (!anyConfigured) {
      return res.status(503).json({
        error:
          'No AI provider is configured on the server. Set GEMINI_API_KEY, OPENROUTER_API_KEY, or enable Workers AI binding.',
      });
    }

    const body = (req.body ?? {}) as {
      input?: Record<string, unknown>;
      targetScrobbleIds?: string[];
      entityType?: 'normalized_scrobble' | 'track' | 'album' | 'artist';
      entityId?: string;
      currentMetadata?: Record<string, unknown>;
    };
    const taskInput = body.input;
    if (!taskInput || typeof taskInput !== 'object' || Array.isArray(taskInput)) {
      return res.status(400).json({ error: 'Request body must contain an "input" object.' });
    }

    const requestId = uuidv4();
    try {
      const result = await runTaskById(runtime, taskId, taskInput, { requestId });

      // Never auto-apply metadata changes; store a manual-approval candidate when target IDs exist.
      let candidate: AiMetadataCandidate | null = null;
      if (taskId === 'genreClassify' || taskId === 'metadataCorrection') {
        const targetIds = Array.isArray(body.targetScrobbleIds)
          ? body.targetScrobbleIds.filter((id): id is string => typeof id === 'string' && UUID_RE.test(id))
          : [];
        const out = result.output as Record<string, unknown>;
        const rawChanges =
          taskId === 'genreClassify'
            ? {
                ...(out.mainGenre ? { mainGenre: String(out.mainGenre) } : {}),
                ...(out.subGenre ? { subGenre: String(out.subGenre) } : {}),
              }
            : (out.proposedChanges && typeof out.proposedChanges === 'object'
                ? (out.proposedChanges as Record<string, unknown>)
                : {});

        const parsedPatch = parseMetadataPatch(rawChanges);
        if (parsedPatch.ok && targetIds.length > 0) {
          const validEntityTypes = new Set(['normalized_scrobble', 'track', 'album', 'artist']);
          const entityType =
            typeof body.entityType === 'string' && validEntityTypes.has(body.entityType)
              ? (body.entityType as 'normalized_scrobble' | 'track' | 'album' | 'artist')
              : 'normalized_scrobble';
          const entityId =
            typeof body.entityId === 'string' && body.entityId.trim()
              ? body.entityId.trim()
              : targetIds[0];
          const currentMetadata = body.currentMetadata ?? {};
          const confidence = Number(out.confidence ?? 0);
          const reasoning = String(out.reasoning ?? '');
          const evidence = Array.isArray(out.evidence) ? (out.evidence as string[]) : [];

          if (repo) {
            try {
              const row = await repo.createCandidate({
                taskId,
                entityType,
                entityId,
                targetScrobbleIds: targetIds,
                currentMetadata,
                proposedChanges: parsedPatch.patch as Record<string, unknown>,
                confidence,
                reasoning,
                evidence,
              });
              candidate = mapCandidateRow(row);
            } catch {
              // If migration 0003 isn't applied yet, still return an inline transient candidate.
              candidate = {
                id: requestId,
                jobId: null,
                taskId,
                entityType,
                entityId,
                targetScrobbleIds: targetIds,
                currentMetadata,
                proposedChanges: parsedPatch.patch,
                confidence,
                reasoning,
                evidence,
                status: 'validated',
                reviewedAt: null,
                appliedAt: null,
                createdAt: new Date().toISOString(),
              };
            }
          } else {
            candidate = {
              id: requestId,
              jobId: null,
              taskId,
              entityType,
              entityId,
              targetScrobbleIds: targetIds,
              currentMetadata,
              proposedChanges: parsedPatch.patch,
              confidence,
              reasoning,
              evidence,
              status: 'validated',
              reviewedAt: null,
              appliedAt: null,
              createdAt: new Date().toISOString(),
            };
          }
        }
      }

      res.json({
        taskId,
        output: result.output,
        providerId: result.providerId,
        modelId: result.modelId,
        cached: result.cached,
        inputTokens: result.inputTokens,
        outputTokens: result.outputTokens,
        latencyMs: result.latencyMs,
        candidate,
      });
    } catch (err) {
      if (err instanceof AiInputError) {
        return res.status(400).json({ error: err.message });
      }
      if (err instanceof AiBudgetExceededError) {
        return res.status(429).json({ error: err.message });
      }
      if (err instanceof AiConfigurationError) {
        return res.status(503).json({ error: err.message });
      }
      if (err instanceof AiOutputError) {
        return res.status(502).json({ error: err.message });
      }
      res.status(502).json({
        error: err instanceof Error ? err.message : 'AI request failed.',
      });
    }
  });

  // Enqueue an asynchronous AI job (Cloudflare Queue when configured + Neon persistence)
  app.post('/api/v1/ai/jobs', async (req, res) => {
    await store.ensureInitialized();
    const repo = getAiRepo(store);
    if (!repo) {
      return res.status(503).json({ error: 'Neon PostgreSQL connection is required for queued AI jobs.' });
    }

    const body = (req.body ?? {}) as {
      taskId?: string;
      input?: Record<string, unknown>;
      idempotencyKey?: string;
      targetScrobbleIds?: string[];
      entityType?: string;
      entityId?: string;
      currentMetadata?: Record<string, unknown>;
    };
    const taskId = String(body.taskId ?? '').trim() as AiTaskId;
    if (!ALLOWED_TASK_IDS.has(taskId)) {
      return res.status(400).json({ error: `Unsupported AI task "${taskId}".` });
    }
    if (!body.input || typeof body.input !== 'object' || Array.isArray(body.input)) {
      return res.status(400).json({ error: 'Request body must contain an "input" object.' });
    }
    const idempotencyKey =
      typeof body.idempotencyKey === 'string' && body.idempotencyKey.trim()
        ? body.idempotencyKey.trim().slice(0, 200)
        : `${taskId}:${uuidv4()}`;

    try {
      const { job, created } = await repo.enqueueJob({
        idempotencyKey,
        taskId,
        inputPayload: {
          ...body.input,
          ...(Array.isArray(body.targetScrobbleIds) ? { targetScrobbleIds: body.targetScrobbleIds } : {}),
          ...(body.entityType ? { entityType: body.entityType } : {}),
          ...(body.entityId ? { entityId: body.entityId } : {}),
          ...(body.currentMetadata ? { currentMetadata: body.currentMetadata } : {}),
        },
      });

      const bindings = getWorkerBindings();
      if (created && bindings?.AI_JOB_QUEUE) {
        await bindings.AI_JOB_QUEUE.send({
          jobId: job.id,
          taskId,
          idempotencyKey: job.idempotency_key,
        });
      }

      res.status(created ? 202 : 200).json({
        job: mapJobRow(job),
        created,
        dispatchedToQueue: Boolean(created && bindings?.AI_JOB_QUEUE),
      });
    } catch (err) {
      res.status(503).json({
        error: err instanceof Error ? err.message : 'Failed to enqueue AI job.',
      });
    }
  });

  app.get('/api/v1/ai/jobs', async (_req, res) => {
    await store.ensureInitialized();
    const repo = getAiRepo(store);
    if (!repo) {
      return res.json({ jobs: [], source: 'memory' });
    }
    try {
      const rows = await repo.listJobs(30);
      res.json({ jobs: rows.map(mapJobRow), source: 'neon' });
    } catch {
      res.json({ jobs: [], source: 'memory' });
    }
  });

  app.get('/api/v1/ai/jobs/:jobId', async (req, res) => {
    if (!UUID_RE.test(req.params.jobId)) {
      return res.status(400).json({ error: 'Invalid job ID.' });
    }
    await store.ensureInitialized();
    const repo = getAiRepo(store);
    if (!repo) {
      return res.status(404).json({ error: 'AI job not found.' });
    }
    try {
      const row = await repo.getJob(req.params.jobId);
      if (!row) return res.status(404).json({ error: 'AI job not found.' });
      res.json({ job: mapJobRow(row) });
    } catch {
      res.status(503).json({ error: 'Failed to load AI job.' });
    }
  });

  app.get('/api/v1/ai/usage', async (_req, res) => {
    await store.ensureInitialized();
    const repo = getAiRepo(store);
    if (repo) {
      try {
        const summary = await repo.getUsageSummary(25);
        return res.json({ ...summary, source: 'neon' });
      } catch {
        // Fall through to memory summary if migration 0003 isn't applied yet.
      }
    }
    const mem = fallbackUsage.summary();
    res.json({ ...mem, recent: mem.records.slice(-25).reverse(), source: 'memory' });
  });

  // Manual approval metadata candidates
  app.get('/api/v1/ai/candidates', async (req, res) => {
    await store.ensureInitialized();
    const repo = getAiRepo(store);
    if (!repo) {
      return res.json({ candidates: [], source: 'memory' });
    }
    const rawStatus = typeof req.query.status === 'string' ? req.query.status.trim() : '';
    const status = ALLOWED_CANDIDATE_STATUSES.has(rawStatus as AiCandidateStatus)
      ? (rawStatus as AiCandidateStatus)
      : undefined;
    try {
      const rows = await repo.listCandidates({ status, limit: 50 });
      res.json({ candidates: rows.map(mapCandidateRow), source: 'neon' });
    } catch {
      res.json({ candidates: [], source: 'memory' });
    }
  });

  app.post('/api/v1/ai/candidates/:id/approve', async (req, res) => {
    if (!UUID_RE.test(req.params.id)) {
      return res.status(400).json({ error: 'Invalid candidate ID.' });
    }
    await store.ensureInitialized();
    const repo = getAiRepo(store);
    if (!repo) {
      return res.status(503).json({ error: 'Neon PostgreSQL connection is required to approve stored candidates.' });
    }

    try {
      const existing = await repo.getCandidate(req.params.id);
      if (!existing) {
        return res.status(404).json({ error: 'Candidate not found.' });
      }
      if (existing.status === 'applied') {
        return res.json({ candidate: mapCandidateRow(existing), updated: 0 });
      }
      if (existing.status === 'rejected') {
        return res.status(409).json({ error: 'Rejected candidate cannot be approved.' });
      }

      const parsedPatch = parseMetadataPatch(existing.proposed_changes);
      if (!parsedPatch.ok) {
        return res.status(400).json({ error: `Candidate patch is invalid: ${parsedPatch.error}` });
      }
      const ids = Array.isArray(existing.target_scrobble_ids)
        ? existing.target_scrobble_ids.filter((id): id is string => typeof id === 'string' && UUID_RE.test(id))
        : [];
      if (ids.length === 0) {
        return res.status(400).json({ error: 'Candidate has no valid target scrobble IDs.' });
      }

      await repo.markCandidateApproved(existing.id);
      // Apply through the exact same manual metadata pathway (priority 1000 + track_id propagation).
      const applied = await store.updateScrobblesMetadataAsync(ids, parsedPatch.patch);
      const finalRow = await repo.markCandidateApplied(existing.id);
      res.json({
        candidate: finalRow ? mapCandidateRow(finalRow) : mapCandidateRow(existing),
        updated: applied.updated,
      });
    } catch (err) {
      res.status(503).json({
        error: err instanceof Error ? err.message : 'Failed to approve and apply candidate.',
      });
    }
  });

  app.post('/api/v1/ai/candidates/:id/reject', async (req, res) => {
    if (!UUID_RE.test(req.params.id)) {
      return res.status(400).json({ error: 'Invalid candidate ID.' });
    }
    await store.ensureInitialized();
    const repo = getAiRepo(store);
    if (!repo) {
      return res.status(503).json({ error: 'Neon PostgreSQL connection is required to reject stored candidates.' });
    }
    try {
      const updated = await repo.markCandidateRejected(req.params.id);
      if (!updated) {
        return res.status(404).json({ error: 'Pending candidate not found.' });
      }
      res.json({ candidate: mapCandidateRow(updated) });
    } catch (err) {
      res.status(503).json({
        error: err instanceof Error ? err.message : 'Failed to reject candidate.',
      });
    }
  });
}
