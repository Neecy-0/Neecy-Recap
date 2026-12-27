/**
 * Cloudflare Queues consumer for asynchronous AI jobs.
 *
 * Idempotent by design:
 *  - Claims the job atomically via AiRepository.claimJobById (skipping completed/locked jobs).
 *  - Runs the task through createAiRuntimeFromBindings (Gemini -> OpenRouter -> Workers AI).
 *  - Persists usage logs and creates manual-approval candidates for genreClassify/metadataCorrection.
 *  - Retries transient errors with exponential backoff; acks terminal/configuration/input errors.
 */

import { v4 as uuidv4 } from 'uuid';
import { DatabaseConnection } from '../src/server/db/connection.ts';
import { AiRepository } from '../src/server/db/repositories/aiRepository.ts';
import { createAiRuntimeFromBindings, runTaskById } from '../src/server/ai/composition/createAiRuntime.ts';
import {
  AiBudgetExceededError,
  AiConfigurationError,
  AiInputError,
  AiProviderError,
} from '../src/server/ai/ports/errors.ts';
import type { AiQueueMessagePayload, WorkerBindings } from '../src/server/platform/workerBindings.ts';

export interface QueueMessageLike {
  readonly id?: string;
  readonly attempts?: number;
  readonly body: AiQueueMessagePayload;
  ack(): void;
  retry(options?: { delaySeconds?: number }): void;
}

export interface QueueBatchLike {
  readonly messages: readonly QueueMessageLike[];
}

export async function handleAiQueueMessage(
  message: QueueMessageLike,
  deps: {
    repo: AiRepository;
    runtime: ReturnType<typeof createAiRuntimeFromBindings>;
    workerId?: string;
  }
): Promise<'completed' | 'skipped' | 'retrying' | 'failed' | 'budget_exceeded'> {
  const payload = message.body;
  if (!payload?.jobId || typeof payload.jobId !== 'string') {
    message.ack();
    return 'skipped';
  }

  const workerId = deps.workerId ?? `worker-${uuidv4().slice(0, 8)}`;
  const existing = await deps.repo.getJob(payload.jobId);
  if (!existing || existing.status === 'completed' || existing.status === 'cancelled') {
    message.ack();
    return 'skipped';
  }

  const claimed = await deps.repo.claimJobById(payload.jobId, workerId, 120);
  if (!claimed) {
    message.ack();
    return 'skipped';
  }

  try {
    const result = await runTaskById(deps.runtime, claimed.task_id, claimed.input_payload, {
      requestId: message.id ?? claimed.id,
    });

    await deps.repo.completeJob(claimed.id, {
      resultPayload: result.output as Record<string, unknown>,
      providerId: result.providerId,
      modelId: result.modelId,
      cached: result.cached,
    });

    // For metadata-producing tasks, store a candidate for explicit manual approval only.
    if (claimed.task_id === 'genreClassify' || claimed.task_id === 'metadataCorrection') {
      const out = result.output as Record<string, unknown>;
      const input = claimed.input_payload as Record<string, unknown>;
      const targetIds = Array.isArray(input.targetScrobbleIds)
        ? input.targetScrobbleIds.filter((id): id is string => typeof id === 'string')
        : [];
      const proposedChanges =
        claimed.task_id === 'genreClassify'
          ? {
              ...(out.mainGenre ? { mainGenre: out.mainGenre } : {}),
              ...(out.subGenre ? { subGenre: out.subGenre } : {}),
            }
          : (out.proposedChanges && typeof out.proposedChanges === 'object'
              ? (out.proposedChanges as Record<string, unknown>)
              : {});

      if (Object.keys(proposedChanges).length > 0 && targetIds.length > 0) {
        await deps.repo.createCandidate({
          jobId: claimed.id,
          taskId: claimed.task_id,
          entityType:
            (input.entityType as 'normalized_scrobble' | 'track' | 'album' | 'artist') ||
            'normalized_scrobble',
          entityId: String(input.entityId ?? targetIds[0]),
          targetScrobbleIds: targetIds,
          currentMetadata:
            (input.currentMetadata as Record<string, unknown>) ?? {
              artistName: input.artistName ?? input.artist,
              trackName: input.trackName,
              albumName: input.albumName ?? input.album,
            },
          proposedChanges,
          confidence: Number(out.confidence ?? 0),
          reasoning: String(out.reasoning ?? ''),
          evidence: Array.isArray(out.evidence) ? (out.evidence as string[]) : [],
        });
      }
    }

    message.ack();
    return 'completed';
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);

    if (err instanceof AiBudgetExceededError || msg.includes('budget')) {
      await deps.repo.failJob(claimed.id, { error: msg, status: 'budget_exceeded' });
      message.ack();
      return 'budget_exceeded';
    }

    if (err instanceof AiInputError || err instanceof AiConfigurationError) {
      await deps.repo.failJob(claimed.id, { error: msg, status: 'failed' });
      message.ack();
      return 'failed';
    }

    const canRetry =
      claimed.attempts < claimed.max_attempts &&
      (!(err instanceof AiProviderError) || err.retryable);

    if (canRetry) {
      const delaySeconds = Math.min(300, Math.pow(2, claimed.attempts) * 15);
      await deps.repo.failJob(claimed.id, {
        error: msg,
        status: 'retrying',
        backoffSeconds: delaySeconds,
      });
      message.retry({ delaySeconds });
      return 'retrying';
    }

    await deps.repo.failJob(claimed.id, { error: msg, status: 'failed' });
    message.ack();
    return 'failed';
  }
}

export async function handleAiQueueBatch(
  batch: QueueBatchLike,
  env: WorkerBindings & { DATABASE_URL?: string; SUBREQUEST_BUDGET?: string }
): Promise<void> {
  const db = new DatabaseConnection(() => ({
    connectionString: env.DATABASE_URL ?? process.env.DATABASE_URL,
  }));
  if (!db.isConfigured()) {
    for (const msg of batch.messages) {
      msg.retry({ delaySeconds: 60 });
    }
    return;
  }

  const repo = new AiRepository(db);
  const runtime = createAiRuntimeFromBindings(env, env, {
    usageSink: async (record) => {
      await repo.recordUsage({
        requestId: record.requestId,
        taskId: record.taskId,
        providerId: record.providerId,
        modelId: record.modelId,
        inputTokens: record.inputTokens,
        outputTokens: record.outputTokens,
        latencyMs: record.latencyMs,
        cacheHit: record.cacheHit,
        retryCount: record.retryCount,
        status: record.status,
      });
    },
  });

  for (const message of batch.messages) {
    await handleAiQueueMessage(message, { repo, runtime });
  }
}
