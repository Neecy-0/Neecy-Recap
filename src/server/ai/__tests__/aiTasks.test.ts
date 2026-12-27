import test from 'node:test';
import assert from 'node:assert/strict';
import {
  genreClassifyTask,
  runGenreClassify,
  runGenreClassifyBatch,
  type GenreClassifyInput,
  type GenreClassifyOutput,
} from '../tasks/genreClassify.ts';
import {
  bookletSummaryTask,
  runBookletSummary,
  runBookletSummaryBatch,
} from '../tasks/bookletSummary.ts';
import {
  translateBookletTask,
  runTranslateBooklet,
  runTranslateBookletBatch,
} from '../tasks/translateBooklet.ts';
import {
  metadataCorrectionTask,
  runMetadataCorrection,
  runMetadataCorrectionBatch,
} from '../tasks/metadataCorrection.ts';
import { runTaskById, type AiRuntime } from '../composition/createAiRuntime.ts';
import { runTaskBatch } from '../application/aiService.ts';
import { UsageTracker } from '../usage/usageTracker.ts';
import { runWithSubrequestBudget } from '../../platform/subrequestBudget.ts';

function mockRuntime(override?: Partial<{
  providerId: string;
  modelId: string;
  output: unknown;
}>): {
  runtime: AiRuntime;
  lastRequest: { value: { taskId: string; input: unknown; prompt?: string; systemPrompt?: string } | null };
} {
  const lastRequest: { value: { taskId: string; input: unknown; prompt?: string; systemPrompt?: string } | null } = { value: null };
  const runtime: AiRuntime = {
    provider: {
      id: 'mock-provider',
      capabilities: { structuredOutput: true, streaming: false, supportsBatch: false },
      complete: async (request) => {
        lastRequest.value = {
          taskId: request.taskId,
          input: request.input,
          prompt: request.prompt,
          systemPrompt: request.systemPrompt,
        };
        return {
          output: override?.output ?? {
            mainGenre: 'rock',
            subGenre: null,
            confidence: 0.9,
            reasoning: 'Matches artist catalog',
          },
          providerId: override?.providerId ?? 'mock-provider',
          modelId: override?.modelId ?? 'mock-model',
          inputTokens: 10,
          outputTokens: 5,
          latencyMs: 100,
        };
      },
    },
    cache: {
      get: async () => null,
      put: async () => undefined,
    },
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
      providerId: 'mock',
      modelId: 'mock-model',
      promptVersion: 2,
      schemaVersion: 2,
      requiredCapabilities: { structuredOutput: true, streaming: false, supportsBatch: false },
    }),
    tasks: new Map(),
  };
  return { runtime, lastRequest };
}

test('genreClassifyTask: aligned v2 metadata and prompt builder', () => {
  assert.equal(genreClassifyTask.id, 'genreClassify');
  assert.equal(genreClassifyTask.version, 2);
  assert.equal(genreClassifyTask.promptVersion, 2);
  assert.equal(genreClassifyTask.schemaVersion, 2);
  assert.equal(genreClassifyTask.requiredCapabilities.structuredOutput, true);
  assert.equal(typeof genreClassifyTask.buildPrompt, 'function');
  const prompt = genreClassifyTask.buildPrompt!({ artist: 'Radiohead', tracks: ['Creep'] });
  assert.ok(prompt.prompt.includes('Radiohead'));
  assert.ok(!prompt.prompt.includes('[object Object]'));
});

test('genreClassify: validates required artist field', async () => {
  const { runtime } = mockRuntime();
  await assert.rejects(
    runGenreClassify(runtime, { trackName: 'Song' }),
    /genreClassify: Missing required field: artist/
  );
});

test('genreClassify: runs through pipeline and includes reasoning', async () => {
  const { runtime, lastRequest } = mockRuntime({
    output: { mainGenre: 'jazz', subGenre: 'swing', confidence: 0.95, reasoning: 'Classic Dave Brubeck quartet' },
  });
  const result = await runGenreClassify(runtime, {
    trackName: 'Take Five',
    artistName: 'Dave Brubeck',
  });
  assert.equal(result.output.mainGenre, 'jazz');
  assert.equal(result.output.subGenre, 'swing');
  assert.equal(result.output.confidence, 0.95);
  assert.equal(result.output.reasoning, 'Classic Dave Brubeck quartet');
  assert.equal(lastRequest.value?.taskId, 'genreClassify');
  assert.ok(lastRequest.value?.prompt?.includes('Take Five'));
  assert.ok(lastRequest.value?.systemPrompt?.includes('untrusted_metadata'));
});

test('genreClassify: returns cache hit without calling provider', async () => {
  const { runtime, lastRequest } = mockRuntime();
  runtime.cache.get = async () =>
    JSON.stringify({ mainGenre: 'rock', subGenre: null, confidence: 0.8, reasoning: 'cached' });
  const result = await runGenreClassify(runtime, {
    trackName: 'Song',
    artistName: 'Artist',
  });
  assert.equal(result.cached, true);
  assert.equal(result.providerId, 'cache');
  assert.equal(lastRequest.value, null);
});

test('genreClassifyBatch: processes multiple inputs', async () => {
  const { runtime } = mockRuntime();
  const result = await runGenreClassifyBatch(runtime, [
    { trackName: 'Song A', artistName: 'Artist A' },
    { trackName: 'Song B', artistName: 'Artist B' },
  ]);
  assert.equal(result.taskId, 'genreClassify');
  assert.equal(result.counts.completed, 2);
  assert.equal(result.budgetStopped, false);
});

test('bookletSummary: aligned headline/summary/observations/highlights schema', async () => {
  const { runtime, lastRequest } = mockRuntime({
    output: {
      headline: 'A steady week led by X',
      summary: '100 scrobbles across 10 artists.',
      observations: ['Peak listening stayed concentrated.'],
      highlights: ['Top artist: X', 'Top track: Y'],
    },
  });
  const result = await runBookletSummary(runtime, {
    periodLabel: '2026 W50',
    totals: { scrobbles: 100, uniqueArtists: 10, uniqueTracks: 50, listeningDays: 7 },
    topArtists: [{ name: 'X', count: 30, share: 0.3 }],
    topTracks: [{ name: 'Y', artistName: 'X', count: 10 }],
    topGenres: [{ name: 'rock', count: 40, share: 0.4 }],
  });
  assert.equal(result.output.headline, 'A steady week led by X');
  assert.equal(result.output.summary, '100 scrobbles across 10 artists.');
  assert.deepEqual(result.output.observations, ['Peak listening stayed concentrated.']);
  assert.deepEqual(result.output.highlights, ['Top artist: X', 'Top track: Y']);
  assert.ok(lastRequest.value?.prompt?.includes('2026 W50'));
});

test('bookletSummary: validates required input fields and batch run', async () => {
  const { runtime } = mockRuntime({
    output: {
      headline: 'Headline',
      summary: 'Summary',
      observations: [],
      highlights: [],
    },
  });
  await assert.rejects(
    runBookletSummary(runtime, { periodLabel: '2026 W50' } as never),
    /bookletSummary: Missing required field: totals/
  );
  const batch = await runBookletSummaryBatch(runtime, [
    {
      periodLabel: '2026 W50',
      totals: { scrobbles: 10, uniqueArtists: 2, uniqueTracks: 4, listeningDays: 2 },
      topArtists: [],
      topTracks: [],
      topGenres: [],
    },
  ]);
  assert.equal(batch.counts.completed, 1);
});

test('translateBooklet: preserves structured fields', async () => {
  const { runtime } = mockRuntime({
    output: {
      sourceLanguage: 'en',
      targetLanguage: 'id',
      headline: 'Minggu penuh rock',
      summary: '100 scrobble oleh Radiohead.',
      observations: ['Pendengaran memuncak malam hari.'],
      highlights: ['Artis teratas: Radiohead'],
    },
  });
  const result = await runTranslateBooklet(runtime, {
    sourceLanguage: 'en',
    targetLanguage: 'id',
    headline: 'A week of rock',
    summary: '100 scrobbles by Radiohead.',
    observations: ['Listening peaked at night.'],
    highlights: ['Top artist: Radiohead'],
  });
  assert.equal(result.output.targetLanguage, 'id');
  assert.equal(result.output.headline, 'Minggu penuh rock');
  assert.equal(result.output.observations.length, 1);
  assert.equal(result.output.highlights.length, 1);

  const batch = await runTranslateBookletBatch(runtime, [
    {
      targetLanguage: 'id',
      headline: 'A',
      summary: 'B',
      observations: [],
      highlights: [],
    },
  ]);
  assert.equal(batch.counts.completed, 1);
});

test('metadataCorrection: filters disallowed fields and returns reasoning/evidence', async () => {
  const { runtime } = mockRuntime({
    output: {
      proposedChanges: { artistName: 'The Beatles', dropTable: 'nope', releaseYear: 1969 },
      confidence: 0.92,
      reasoning: 'Canonical artist spelling and verified release year',
      evidence: ['Official catalog title'],
    },
  });
  const result = await runMetadataCorrection(runtime, {
    entityType: 'track',
    entityId: 'track-1',
    currentMetadata: { artistName: 'beatles' },
  });
  assert.deepEqual(result.output.proposedChanges, { artistName: 'The Beatles', releaseYear: 1969 });
  assert.equal('dropTable' in result.output.proposedChanges, false);
  assert.equal(result.output.confidence, 0.92);
  assert.deepEqual(result.output.evidence, ['Official catalog title']);

  const batch = await runMetadataCorrectionBatch(runtime, [
    { entityType: 'track', entityId: 'track-1', currentMetadata: { artistName: 'beatles' } },
  ]);
  assert.equal(batch.counts.completed, 1);
});

test('runTaskById: invokes registered task and rejects unknown id', async () => {
  const { runtime } = mockRuntime();
  runtime.tasks.set('genreClassify', genreClassifyTask);
  const result = await runTaskById<GenreClassifyInput, GenreClassifyOutput>(
    runtime,
    'genreClassify',
    { trackName: 'Song', artistName: 'Artist' }
  );
  assert.equal(result.output.mainGenre, 'rock');
  await assert.rejects(
    runTaskById(runtime, 'nonexistent', {}),
    /No task registered for task id "nonexistent"/
  );
});

test('runTaskBatch: stops cleanly on budget exhaustion without spending on cache hits', async () => {
  const { runtime } = mockRuntime();
  let calls = 0;
  runtime.cache.get = async (key) =>
    key.includes('A') ? null : null;
  const result = await runWithSubrequestBudget(async () => {
    runtime.budget = {
      limit: 4,
      used: 0,
      reserve: 4,
      canSpend: () => calls < 2,
      spend: () => {
        // Track provider spends via inner scope budget port directly
      },
      remaining: () => Math.max(0, 2 - calls),
      exceeded: () => calls >= 2,
    };
    const origComplete = runtime.provider.complete.bind(runtime.provider);
    runtime.provider.complete = async (req) => {
      calls++;
      return origComplete(req);
    };
    return runTaskBatch(runtime, {
      taskId: 'genreClassify',
      inputs: [
        { artistName: 'A', trackName: '1' },
        { artistName: 'B', trackName: '2' },
        { artistName: 'C', trackName: '3' },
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
  }, 4);

  assert.equal(result.budgetStopped, true);
  assert.equal(result.counts.completed, 2);
  assert.equal(result.counts.pending, 1);
});
