import test from 'node:test';
import assert from 'node:assert/strict';
import { genreClassifyTask, runGenreClassify } from '../tasks/genreClassify.ts';
import { bookletSummaryTask, runBookletSummary } from '../tasks/bookletSummary.ts';
import { translateBookletTask } from '../tasks/translateBooklet.ts';
import { runMetadataCorrection } from '../tasks/metadataCorrection.ts';
import { createAiRuntime, runTaskById, type AiRuntime } from '../composition/createAiRuntime.ts';
import type { AiCachePort } from '../ports/aiCachePort.ts';
import { runTaskBatch } from '../application/aiService.ts';
import { UsageTracker } from '../usage/usageTracker.ts';
import { FallbackProvider } from '../providers/fallback.ts';
import { AiOutputError, AiProviderError } from '../ports/errors.ts';
import { buildOpenRouterRequestBody } from '../providers/openAiCompatible.ts';

function memoryCache() {
  const store = new Map<string, string>();
  return {
    store,
    get: async (k: string) => store.get(k) ?? null,
    put: async (k: string, v: string) => {
      store.set(k, v);
    },
  };
}

function buildRuntime({
  provider = 'gemini',
  modelId = 'mock-model',
  outputs = new Map<string, unknown>(),
  structured = true,
}: {
  provider?: string;
  modelId?: string;
  outputs?: Map<string, unknown>;
  structured?: boolean;
} = {}): AiRuntime & { calls: string[] } {
  const calls: string[] = [];
  const runtime = {
    provider: {
      id: provider,
      capabilities: { structuredOutput: structured, streaming: false, supportsBatch: false },
      complete: async (request: { taskId?: string }) => {
        const taskId = request.taskId ?? '';
        calls.push(taskId);
        const out = outputs.get(taskId) ?? {
          mainGenre: 'rock',
          subGenre: null,
          confidence: 0.9,
          reasoning: 'Matches genre catalog',
        };
        return {
          output: out,
          providerId: provider,
          modelId,
          inputTokens: 10,
          outputTokens: 5,
          latencyMs: 10,
        };
      },
    },
    cache: null as unknown as AiCachePort,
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
    getPreset: (taskId: string) => ({
      taskId,
      providerId: provider,
      modelId,
      promptVersion: 2,
      schemaVersion: 2,
      requiredCapabilities: { structuredOutput: structured, streaming: false, supportsBatch: false },
    }),
    tasks: new Map(),
    calls,
  } as unknown as AiRuntime & { calls: string[] };
  return runtime;
}

test('composition: createAiRuntime initializes cleanly with API keys and non-empty default models', () => {
  const runtime = createAiRuntime({
    GEMINI_API_KEY: 'test-gemini-key',
    OPENROUTER_API_KEY: 'test-openrouter-key',
  });
  assert.equal(runtime.provider.id, 'fallback');
  assert.equal(runtime.providerStatuses?.find((p) => p.id === 'gemini')?.configured, true);
  assert.equal(runtime.providerStatuses?.find((p) => p.id === 'openrouter')?.configured, true);
  assert.equal(runtime.providerStatuses?.find((p) => p.id === 'workers-ai')?.configured, false);
  assert.ok(runtime.getPreset('genreClassify')?.modelId.length! > 0);
});

test('fallback: invalid input stops without calling provider', async () => {
  const runtime = buildRuntime();
  await assert.rejects(
    runGenreClassify(runtime, { trackName: 'Only track' }),
    /Missing required field: artist/
  );
  assert.equal(runtime.calls.length, 0);
});

test('fallback: invalid output throws AiOutputError so FallbackProvider can retry/fail over', async () => {
  const runtime = buildRuntime({
    outputs: new Map([['genreClassify', { mainGenre: '', subGenre: null, confidence: 0.9 }]]),
  });
  await assert.rejects(
    runGenreClassify(runtime, { trackName: 'Song', artistName: 'Artist' }),
    (err: unknown) => err instanceof AiOutputError
  );

  // Confirm FallbackProvider falls over after AiProviderError / AiOutputError
  let firstCalls = 0;
  let secondCalls = 0;
  const fallback = new FallbackProvider({
    defaultRetryLimit: 0,
    providers: [
      {
        id: 'gemini',
        capabilities: { structuredOutput: true, streaming: false, supportsBatch: false },
        complete: async () => {
          firstCalls++;
          throw new AiProviderError('transient 503', true);
        },
      },
      {
        id: 'openrouter',
        capabilities: { structuredOutput: true, streaming: false, supportsBatch: false },
        complete: async () => {
          secondCalls++;
          return {
            output: '{"ok":true}',
            providerId: 'openrouter',
            modelId: 'or-model',
            inputTokens: 1,
            outputTokens: 1,
            latencyMs: 5,
          };
        },
      },
    ],
  });
  const res = await fallback.complete({
    taskId: 'genreClassify',
    taskVersion: 2,
    promptVersion: 2,
    schemaVersion: 2,
    input: { artist: 'A' },
    modelConfig: { requiredCapabilities: { structuredOutput: true } },
  });
  assert.equal(res.providerId, 'openrouter');
  assert.equal(firstCalls, 1);
  assert.equal(secondCalls, 1);
});

test('cache: modelId and task version are part of cache key so model swap misses cache', async () => {
  const cache = memoryCache();
  const r1 = buildRuntime({ modelId: 'model-a' });
  r1.cache = cache;
  r1.tasks.set('genreClassify', genreClassifyTask);

  await runTaskById(r1, 'genreClassify', { trackName: 'Song', artistName: 'Artist' });
  assert.equal(cache.store.size, 1);
  const keyA = Array.from(cache.store.keys())[0];
  assert.ok(keyA.includes('v2'));
  assert.ok(keyA.includes('mmodel-a'));

  // Same input + different modelId -> cache miss (2 entries)
  const r2 = buildRuntime({ modelId: 'model-b' });
  r2.cache = cache;
  r2.tasks.set('genreClassify', genreClassifyTask);
  const res2 = await runTaskById(r2, 'genreClassify', { trackName: 'Song', artistName: 'Artist' });
  assert.equal(res2.cached, false);
  assert.equal(cache.store.size, 2);

  // Same input + same modelId -> cache hit
  const res3 = await runTaskById(r2, 'genreClassify', { trackName: 'Song', artistName: 'Artist' });
  assert.equal(res3.cached, true);
});

test('request limits: batch cache hits do not consume provider budget', async () => {
  const cache = memoryCache();
  const runtime = buildRuntime();
  runtime.cache = cache;
  runtime.tasks.set('genreClassify', genreClassifyTask);

  // Pre-warm cache for item 1
  await runTaskById(runtime, 'genreClassify', { trackName: 'Cached', artistName: 'Artist' });
  runtime.calls.length = 0;

  let remaining = 1;
  runtime.budget = {
    limit: 1,
    used: 0,
    reserve: 1,
    canSpend: () => remaining >= 1,
    spend: () => { remaining -= 1; },
    remaining: () => remaining,
    exceeded: () => remaining <= 0,
  };

  const batch = await runTaskBatch(runtime, {
    taskId: 'genreClassify',
    inputs: [
      { trackName: 'Cached', artistName: 'Artist' },
      { trackName: 'Fresh', artistName: 'Artist' },
    ],
    inputSchema: genreClassifyTask.inputSchema,
    outputSchema: genreClassifyTask.outputSchema,
    taskVersion: 2,
    promptVersion: 2,
    schemaVersion: 2,
    validationRules: genreClassifyTask.validationRules,
    requestLimits: genreClassifyTask.requestLimits,
    buildPrompt: genreClassifyTask.buildPrompt,
  });

  assert.equal(batch.counts.cached, 1);
  assert.equal(batch.counts.completed, 1);
  assert.equal(batch.budgetStopped, false);
  assert.equal(runtime.calls.length, 1);
});

test('metadata correction returns proposedChanges candidate only', async () => {
  const runtime = buildRuntime({
    outputs: new Map([
      [
        'metadataCorrection',
        {
          proposedChanges: { artistName: 'The Beatles' },
          confidence: 0.85,
          reasoning: 'Canonical artist name',
          evidence: ['MusicBrainz canonical title'],
        },
      ],
    ]),
  });
  const result = await runMetadataCorrection(runtime, {
    entityType: 'track',
    entityId: 'id-1',
    currentMetadata: { artistName: 'beatles' },
  });
  assert.deepEqual(result.output.proposedChanges, { artistName: 'The Beatles' });
  assert.equal(result.output.confidence, 0.85);
});

test('booklet summary & translate keep structured copy and determinism', async () => {
  const runtime = buildRuntime({
    outputs: new Map([
      [
        'bookletSummary',
        {
          headline: 'Steady listening week',
          summary: '100 scrobbles across 10 artists.',
          observations: ['Consistent daily rhythm.'],
          highlights: ['Top artist: X'],
        },
      ],
      [
        'translateBooklet',
        {
          sourceLanguage: 'en',
          targetLanguage: 'id',
          headline: 'Minggu mendengarkan yang stabil',
          summary: '100 scrobble dari 10 artis.',
          observations: ['Ritme harian konsisten.'],
          highlights: ['Artis teratas: X'],
        },
      ],
    ]),
  });
  runtime.tasks.set('bookletSummary', bookletSummaryTask);
  runtime.tasks.set('translateBooklet', translateBookletTask);

  const s = await runBookletSummary(runtime, {
    periodLabel: '2026 W50',
    totals: { scrobbles: 100, uniqueArtists: 10, uniqueTracks: 50, listeningDays: 7 },
    topArtists: [{ name: 'X', count: 30, share: 0.3 }],
    topTracks: [],
    topGenres: [],
  });
  assert.equal(s.output.headline, 'Steady listening week');

  const tr = await runTaskById<{
    sourceLanguage: string;
    targetLanguage: string;
    headline: string;
    summary: string;
    observations: string[];
    highlights: string[];
  }, { targetLanguage: string; headline: string }>(runtime, 'translateBooklet', {
    sourceLanguage: 'en',
    targetLanguage: 'id',
    headline: s.output.headline,
    summary: s.output.summary,
    observations: s.output.observations,
    highlights: s.output.highlights,
  });
  assert.equal(tr.output.targetLanguage, 'id');
  assert.equal(tr.output.headline, 'Minggu mendengarkan yang stabil');
});

test('openrouter: applies latency sorting, preferred max latency, and priority model fallbacks', () => {
  const defaultReq = buildOpenRouterRequestBody(
    {
      taskId: 'bookletSummary',
      taskVersion: 2,
      promptVersion: 2,
      schemaVersion: 2,
      input: { periodLabel: '2026 W50' },
      prompt: 'Summarize',
      modelConfig: {},
    },
    'openrouter/free'
  );
  assert.equal(defaultReq.primaryModelId, 'openrouter/free');
  assert.equal(defaultReq.body.model, 'openrouter/free');
  assert.equal(defaultReq.body.models, undefined);
  assert.deepEqual(defaultReq.body.provider, {
    sort: 'latency',
    preferred_max_latency: { p90: 5 },
    allow_fallbacks: true,
  });

  const priorityReq = buildOpenRouterRequestBody(
    {
      taskId: 'bookletSummary',
      taskVersion: 2,
      promptVersion: 2,
      schemaVersion: 2,
      input: { periodLabel: '2026 W50' },
      prompt: 'Summarize',
      modelConfig: {
        openRouterModelId: ' vendor/fast-a:free , vendor/fast-b:free , openrouter/free , vendor/extra:free ',
        openRouterProviderOrder: ['google-ai-studio', 'deepinfra'],
      },
    },
    'openrouter/free'
  );
  assert.equal(priorityReq.primaryModelId, 'vendor/fast-a:free');
  assert.equal(priorityReq.body.model, 'vendor/fast-a:free');
  assert.deepEqual(priorityReq.body.models, [
    'vendor/fast-a:free',
    'vendor/fast-b:free',
    'openrouter/free',
  ]);
  assert.deepEqual(priorityReq.body.provider, {
    sort: 'latency',
    preferred_max_latency: { p90: 5 },
    allow_fallbacks: true,
    order: ['google-ai-studio', 'deepinfra'],
  });
});

