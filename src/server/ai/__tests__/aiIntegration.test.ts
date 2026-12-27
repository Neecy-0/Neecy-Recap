import test from 'node:test';
import assert from 'node:assert/strict';
import { v4 as uuidv4 } from 'uuid';
import { PglitePostgresAdapter } from '../../db/__tests__/pgliteAdapter.ts';
import { BUNDLED_MIGRATION_FILES } from '../../db/bundledMigrations.ts';
import { AiRepository } from '../../db/repositories/aiRepository.ts';
import { createApp } from '../../app.ts';
import { handleAiQueueMessage } from '../../../../worker/aiQueueConsumer.ts';
import type { AiRuntime } from '../composition/createAiRuntime.ts';
import { genreClassifyTask } from '../tasks/genreClassify.ts';
import { UsageTracker } from '../usage/usageTracker.ts';

async function setupMigratedDb() {
  const db = new PglitePostgresAdapter();
  for (const mig of BUNDLED_MIGRATION_FILES) {
    await db.exec(mig.sql);
  }
  return db;
}

test('AI-INT-001: migration 0003 + AiRepository idempotent jobs, usage logs, and candidate approval lifecycle', async () => {
  const db = await setupMigratedDb();
  try {
    const repo = new AiRepository(db);

    // 1. Idempotent enqueue
    const first = await repo.enqueueJob({
      idempotencyKey: 'genreClassify:track-1:v2',
      taskId: 'genreClassify',
      inputPayload: { artistName: 'Radiohead', trackName: 'Creep' },
    });
    const dup = await repo.enqueueJob({
      idempotencyKey: 'genreClassify:track-1:v2',
      taskId: 'genreClassify',
      inputPayload: { artistName: 'Radiohead', trackName: 'Creep' },
    });
    assert.equal(first.created, true);
    assert.equal(dup.created, false);
    assert.equal(dup.job.id, first.job.id);

    // 2. Claim & complete job
    const claimed = await repo.claimJobById(first.job.id, 'worker-test', 60);
    assert.ok(claimed);
    assert.equal(claimed!.status, 'processing');
    assert.equal(claimed!.attempts, 1);

    // Second concurrent claim must skip
    const secondClaim = await repo.claimJobById(first.job.id, 'worker-other', 60);
    assert.equal(secondClaim, null);

    await repo.completeJob(first.job.id, {
      resultPayload: { mainGenre: 'Alternative Rock', subGenre: 'Grunge', confidence: 0.91 },
      providerId: 'gemini',
      modelId: 'gemini-2.5-flash',
      cached: false,
    });

    const done = await repo.getJob(first.job.id);
    assert.equal(done?.status, 'completed');

    // 3. Usage accounting
    await repo.recordUsage({
      jobId: first.job.id,
      taskId: 'genreClassify',
      providerId: 'gemini',
      modelId: 'gemini-2.5-flash',
      inputTokens: 120,
      outputTokens: 40,
      latencyMs: 320,
      cacheHit: false,
      retryCount: 0,
      status: 'completed',
    });
    await repo.recordUsage({
      taskId: 'genreClassify',
      providerId: 'cache',
      modelId: 'gemini-2.5-flash',
      inputTokens: 0,
      outputTokens: 0,
      latencyMs: 2,
      cacheHit: true,
      retryCount: 0,
      status: 'cached',
    });
    const summary = await repo.getUsageSummary(10);
    assert.equal(summary.totalRequests, 2);
    assert.equal(summary.totalCacheHits, 1);
    assert.equal(summary.totalInputTokens, 120);
    assert.equal(summary.totalOutputTokens, 40);

    // 4. Metadata candidates manual approval lifecycle
    const targetId = uuidv4();
    const cand = await repo.createCandidate({
      jobId: first.job.id,
      taskId: 'genreClassify',
      entityType: 'normalized_scrobble',
      entityId: targetId,
      targetScrobbleIds: [targetId],
      currentMetadata: { artistName: 'Radiohead', trackName: 'Creep' },
      proposedChanges: { mainGenre: 'Alternative Rock', subGenre: 'Grunge' },
      confidence: 0.91,
      reasoning: 'Matches artist catalog',
    });
    assert.equal(cand.status, 'validated');

    const approved = await repo.markCandidateApproved(cand.id);
    assert.equal(approved?.status, 'approved');
    const applied = await repo.markCandidateApplied(cand.id);
    assert.equal(applied?.status, 'applied');

    // Rejected candidate cannot be re-approved
    const cand2 = await repo.createCandidate({
      taskId: 'metadataCorrection',
      entityType: 'track',
      entityId: uuidv4(),
      targetScrobbleIds: [uuidv4()],
      currentMetadata: { artistName: 'X' },
      proposedChanges: { artistName: 'Y' },
      confidence: 0.4,
      reasoning: 'Low confidence suggestion',
    });
    const rejected = await repo.markCandidateRejected(cand2.id);
    assert.equal(rejected?.status, 'rejected');
    assert.equal(await repo.markCandidateApproved(cand2.id), null);
  } finally {
    await db.close();
  }
});

test('AI-INT-002: Worker queue consumer is idempotent and creates manual-approval candidates', async () => {
  const db = await setupMigratedDb();
  try {
    const repo = new AiRepository(db);
    const scrobbleId = uuidv4();
    const { job } = await repo.enqueueJob({
      idempotencyKey: 'queue-test-1',
      taskId: 'genreClassify',
      inputPayload: {
        artistName: 'Daft Punk',
        trackName: 'One More Time',
        targetScrobbleIds: [scrobbleId],
      },
    });

    let acks = 0;
    let retries = 0;
    const runtime: AiRuntime = {
      provider: {
        id: 'gemini',
        capabilities: { structuredOutput: true, streaming: false, supportsBatch: false },
        complete: async () => ({
          output: {
            mainGenre: 'Electronic',
            subGenre: 'French House',
            confidence: 0.96,
            reasoning: 'Classic French house single',
          },
          providerId: 'gemini',
          modelId: 'gemini-2.5-flash',
          inputTokens: 50,
          outputTokens: 25,
          latencyMs: 120,
        }),
      },
      cache: { get: async () => null, put: async () => undefined },
      budget: {
        limit: 40,
        used: 0,
        reserve: 8,
        canSpend: () => true,
        spend: () => undefined,
        remaining: () => 40,
        exceeded: () => false,
      },
      usage: new UsageTracker(),
      presets: [],
      getPreset: (taskId) => ({
        taskId,
        providerId: 'gemini',
        modelId: 'gemini-2.5-flash',
        promptVersion: 2,
        schemaVersion: 2,
        requiredCapabilities: { structuredOutput: true, streaming: false, supportsBatch: false },
      }),
      tasks: new Map([[genreClassifyTask.id, genreClassifyTask]]),
    };

    const msg = {
      id: 'msg-1',
      body: { jobId: job.id, taskId: 'genreClassify', idempotencyKey: job.idempotency_key },
      ack: () => { acks++; },
      retry: () => { retries++; },
    };

    const firstOutcome = await handleAiQueueMessage(msg, { repo, runtime });
    assert.equal(firstOutcome, 'completed');
    assert.equal(acks, 1);
    assert.equal(retries, 0);

    // Redelivery of completed job must skip idempotently
    const secondOutcome = await handleAiQueueMessage(msg, { repo, runtime });
    assert.equal(secondOutcome, 'skipped');
    assert.equal(acks, 2);

    const candidates = await repo.listCandidates({ status: 'validated' });
    assert.equal(candidates.length, 1);
    assert.deepEqual(candidates[0].proposed_changes, {
      mainGenre: 'Electronic',
      subGenre: 'French House',
    });
  } finally {
    await db.close();
  }
});

test('AI-INT-003: /api/v1/ai/status never leaks secrets and rejects unknown tasks', async () => {
  const prevKey = process.env.GEMINI_API_KEY;
  process.env.GEMINI_API_KEY = 'super-secret-do-not-leak';
  const app = createApp();
  const server = app.listen(0, '127.0.0.1');
  await new Promise<void>((resolve) => server.once('listening', () => resolve()));
  try {
    const addr = server.address();
    const port = addr && typeof addr === 'object' ? addr.port : 0;

    const statusRes = await fetch(`http://127.0.0.1:${port}/api/v1/ai/status`);
    assert.equal(statusRes.status, 200);
    const rawText = await statusRes.text();
    assert.equal(rawText.includes('super-secret-do-not-leak'), false);
    const statusJson = JSON.parse(rawText) as {
      anyProviderConfigured: boolean;
      providers: Array<{ id: string; configured: boolean }>;
    };
    assert.equal(statusJson.anyProviderConfigured, true);
    assert.equal(statusJson.providers.find((p) => p.id === 'gemini')?.configured, true);

    const badTask = await fetch(`http://127.0.0.1:${port}/api/v1/ai/tasks/dropEverything/run`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ input: {} }),
    });
    assert.equal(badTask.status, 400);
  } finally {
    if (prevKey === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = prevKey;
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
