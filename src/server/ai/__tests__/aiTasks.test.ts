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
  type BookletSummaryInput,
  type BookletSummaryOutput,
} from '../tasks/bookletSummary.ts';
import {
  translateBookletTask,
  runTranslateBooklet,
  runTranslateBookletBatch,
  type TranslateBookletInput,
  type TranslateBookletOutput,
} from '../tasks/translateBooklet.ts';
import {
  metadataCorrectionTask,
  runMetadataCorrection,
  runMetadataCorrectionBatch,
  type MetadataCorrectionInput,
  type MetadataCorrectionOutput,
} from '../tasks/metadataCorrection.ts';
import { createAiRuntime, runTaskById, type RunTaskByIdResult } from '../composition/createAiRuntime.ts';
import { runTaskBatch, type BatchResult } from '../application/aiService.ts';
import { UsageTracker } from '../usage/usageTracker.ts';
import { runWithSubrequestBudget } from '../../platform/subrequestBudget.ts';

// ---------------------------------------------------------------------------
// Mock runtime
// ---------------------------------------------------------------------------

function mockRuntime(override?: Partial<{
  providerId: string;
  modelId: string;
  output: unknown;
}>): {
  runtime: Parameters<typeof runTaskById>[0];
  lastRequest: { value: { taskId: string; input: unknown } | null };
} {
  const lastRequest: { value: { taskId: string; input: unknown } | null } = { value: null };
  const runtime = {
    provider: {
      id: 'mock-provider',
      capabilities: { structuredOutput: true, streaming: false, supportsBatch: false },
      complete: async (request: unknown) => {
        lastRequest.value = { taskId: (request as { taskId?: string }).taskId ?? '', input: (request as { input?: unknown }).input };
        return {
          output: override?.output ?? { mainGenre: 'rock', subGenre: null, confidence: 0.9 },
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
    getPreset: () => ({ taskId: 'mock', providerId: 'mock', modelId: 'mock-model', promptVersion: 1, schemaVersion: 1, requiredCapabilities: { structuredOutput: true, streaming: false, supportsBatch: false } } as any),
    tasks: new Map(),
  };
  return { runtime, lastRequest };
}

// ---------------------------------------------------------------------------
// genreClassify task tests
// ---------------------------------------------------------------------------

test('genreClassifyTask: id, version, capabilities', () => {
  assert.equal(genreClassifyTask.id, 'genreClassify');
  assert.equal(genreClassifyTask.version, 1);
  assert.equal(genreClassifyTask.promptVersion, 1);
  assert.equal(genreClassifyTask.schemaVersion, 1);
  assert.equal(genreClassifyTask.requiredCapabilities.structuredOutput, true);
  assert.equal(genreClassifyTask.requiredCapabilities.streaming, false);
  assert.equal(genreClassifyTask.requiredCapabilities.supportsBatch, false);
  assert.equal(genreClassifyTask.validationRules.requiredFields.length, 2);
  assert.ok(genreClassifyTask.validationRules.requiredFields.includes('trackName'));
  assert.ok(genreClassifyTask.validationRules.requiredFields.includes('artistName'));
  assert.equal(genreClassifyTask.validationRules.allowUnknownFields, false);
});

test('genreClassify: validates required input fields', async () => {
  const { runtime } = mockRuntime();
  await assert.rejects(
    runGenreClassify(runtime as any, { trackName: 'Song' } as any),
    /genreClassify: Missing required field: artistName/
  );
});

test('genreClassify: runs through pipeline and returns output', async () => {
  const { runtime, lastRequest } = mockRuntime({ output: { mainGenre: 'jazz', subGenre: 'swing', confidence: 0.95 } });
  const result = await runGenreClassify(runtime, {
    trackName: 'Take Five',
    artistName: 'Dave Brubeck',
  });
  assert.equal(result.output.mainGenre, 'jazz');
  assert.equal(result.output.subGenre, 'swing');
  assert.equal(result.output.confidence, 0.95);
  assert.equal(result.cached, false);
  assert.equal(result.providerId, 'mock-provider');
  assert.equal(result.modelId, 'mock-model');
  assert.equal(result.inputTokens, 10);
  assert.equal(result.outputTokens, 5);
  assert.equal(result.latencyMs, 100);
  assert.equal(lastRequest.value?.taskId, 'genreClassify');
  assert.equal((lastRequest.value?.input as { trackName?: string })?.trackName, 'Take Five');
});

test('genreClassify: caches when provider returns cached result', async () => {
  const { runtime } = mockRuntime({
    output: { mainGenre: 'rock', subGenre: null, confidence: 0.8 },
  });
  // Simulate a cache hit by overriding cache.get
  (runtime.cache as { get: (key: string) => Promise<string | null> }).get = async () =>
    JSON.stringify({ mainGenre: 'rock', subGenre: null, confidence: 0.8 });
  const result = await runGenreClassify(runtime, {
    trackName: 'Song',
    artistName: 'Artist',
  });
  assert.equal(result.cached, true);
  assert.equal(result.providerId, 'cache');
});

test('genreClassifyBatch: processes multiple inputs', async () => {
  const { runtime } = mockRuntime();
  const result = await runGenreClassifyBatch(runtime, [
    { trackName: 'Song A', artistName: 'Artist A' },
    { trackName: 'Song B', artistName: 'Artist B' },
  ]);
  assert.equal(result.taskId, 'genreClassify');
  assert.equal(result.counts.completed, 2);
  assert.equal(result.items.length, 2);
  assert.equal(result.budgetStopped, false);
});

// ---------------------------------------------------------------------------
// bookletSummary task tests
// ---------------------------------------------------------------------------

test('bookletSummaryTask: id, version, capabilities', () => {
  assert.equal(bookletSummaryTask.id, 'bookletSummary');
  assert.equal(bookletSummaryTask.version, 1);
  assert.equal(bookletSummaryTask.requiredCapabilities.structuredOutput, true);
  assert.equal(bookletSummaryTask.validationRules.requiredFields.length, 2);
  assert.ok(bookletSummaryTask.validationRules.requiredFields.includes('periodLabel'));
  assert.ok(bookletSummaryTask.validationRules.requiredFields.includes('totals'));
});

test('bookletSummary: validates required input fields', async () => {
  const { runtime } = mockRuntime();
  await assert.rejects(
    runBookletSummary(runtime as any, { periodLabel: '2026 W50' } as any),
    /bookletSummary: Missing required field: totals/
  );
});

test('bookletSummary: runs through pipeline', async () => {
  const { runtime, lastRequest } = mockRuntime({
    output: { summary: 'Great week!', highlights: ['Top artist: X', 'Top track: Y'] },
  });
  const result = await runBookletSummary(runtime, {
    periodLabel: '2026 W50',
    totals: { scrobbles: 100, uniqueArtists: 10, uniqueTracks: 50, listeningDays: 7 },
    topArtists: [{ name: 'X', count: 30, share: 0.3 }],
    topTracks: [{ name: 'Y', artistName: 'X', count: 10 }],
    topGenres: [{ name: 'rock', count: 40, share: 0.4 }],
  });
  assert.equal(result.output.summary, 'Great week!');
  assert.deepEqual(result.output.highlights, ['Top artist: X', 'Top track: Y']);
  assert.equal(lastRequest.value?.taskId, 'bookletSummary');
});

test('bookletSummaryBatch: processes multiple inputs', async () => {
  const { runtime } = mockRuntime({
    output: { summary: 'Great week!', highlights: ['Top artist: X'] },
  });
  const result = await runBookletSummaryBatch(runtime, [
    {
      periodLabel: '2026 W50',
      totals: { scrobbles: 100, uniqueArtists: 10, uniqueTracks: 50, listeningDays: 7 },
      topArtists: [],
      topTracks: [],
      topGenres: [],
    },
    {
      periodLabel: '2026 W51',
      totals: { scrobbles: 200, uniqueArtists: 20, uniqueTracks: 80, listeningDays: 7 },
      topArtists: [],
      topTracks: [],
      topGenres: [],
    },
  ]);
  assert.equal(result.taskId, 'bookletSummary');
  assert.equal(result.counts.completed, 2);
});

// ---------------------------------------------------------------------------
// translateBooklet task tests
// ---------------------------------------------------------------------------

test('translateBookletTask: id, version, capabilities', () => {
  assert.equal(translateBookletTask.id, 'translateBooklet');
  assert.equal(translateBookletTask.version, 1);
  assert.equal(translateBookletTask.requiredCapabilities.structuredOutput, true);
  assert.equal(translateBookletTask.validationRules.requiredFields.length, 2);
  assert.ok(translateBookletTask.validationRules.requiredFields.includes('text'));
  assert.ok(translateBookletTask.validationRules.requiredFields.includes('targetLanguage'));
});

test('translateBooklet: validates required input fields', async () => {
  const { runtime } = mockRuntime();
  await assert.rejects(
    runTranslateBooklet(runtime as any, { text: 'Hello' } as any),
    /translateBooklet: Missing required field: targetLanguage/
  );
});

test('translateBooklet: runs through pipeline', async () => {
  const { runtime, lastRequest } = mockRuntime({
    output: { translatedText: 'Hola mundo', sourceLanguage: 'en' },
  });
  const result = await runTranslateBooklet(runtime, {
    text: 'Hello world',
    targetLanguage: 'es',
  });
  assert.equal(result.output.translatedText, 'Hola mundo');
  assert.equal(result.output.sourceLanguage, 'en');
  assert.equal(lastRequest.value?.taskId, 'translateBooklet');
});

test('translateBookletBatch: processes multiple inputs', async () => {
  const { runtime } = mockRuntime({
    output: { translatedText: 'Hola', sourceLanguage: 'en' },
  });
  const result = await runTranslateBookletBatch(runtime, [
    { text: 'Hello', targetLanguage: 'es' },
    { text: 'Goodbye', targetLanguage: 'es' },
  ]);
  assert.equal(result.taskId, 'translateBooklet');
  assert.equal(result.counts.completed, 2);
});

// ---------------------------------------------------------------------------
// metadataCorrection task tests
// ---------------------------------------------------------------------------

test('metadataCorrectionTask: id, version, capabilities', () => {
  assert.equal(metadataCorrectionTask.id, 'metadataCorrection');
  assert.equal(metadataCorrectionTask.version, 1);
  assert.equal(metadataCorrectionTask.requiredCapabilities.structuredOutput, true);
  assert.equal(metadataCorrectionTask.validationRules.requiredFields.length, 2);
  assert.ok(metadataCorrectionTask.validationRules.requiredFields.includes('field'));
  assert.ok(metadataCorrectionTask.validationRules.requiredFields.includes('currentValue'));
});

test('metadataCorrection: validates required input fields', async () => {
  const { runtime } = mockRuntime();
  await assert.rejects(
    runMetadataCorrection(runtime as any, { field: 'mainGenre' } as any),
    /metadataCorrection: Missing required field: currentValue/
  );
});

test('metadataCorrection: runs through pipeline', async () => {
  const { runtime, lastRequest } = mockRuntime({
    output: { correctedValue: 'Rock', reason: 'Capitalize genre', confidence: 0.9 },
  });
  const result = await runMetadataCorrection(runtime, {
    field: 'mainGenre',
    currentValue: 'rock',
  });
  assert.equal(result.output.correctedValue, 'Rock');
  assert.equal(result.output.reason, 'Capitalize genre');
  assert.equal(result.output.confidence, 0.9);
  assert.equal(lastRequest.value?.taskId, 'metadataCorrection');
});

test('metadataCorrectionBatch: processes multiple inputs', async () => {
  const { runtime } = mockRuntime({
    output: { correctedValue: 'Rock', reason: 'Capitalize', confidence: 0.9 },
  });
  const result = await runMetadataCorrectionBatch(runtime, [
    { field: 'mainGenre', currentValue: 'rock' },
    { field: 'subGenre', currentValue: 'indie' },
  ]);
  assert.equal(result.taskId, 'metadataCorrection');
  assert.equal(result.counts.completed, 2);
});

// ---------------------------------------------------------------------------
// runTaskById: composition layer wiring
// ---------------------------------------------------------------------------

test('runTaskById: runs registered task by id', async () => {
  const { runtime } = mockRuntime();
  runtime.tasks.set('genreClassify', genreClassifyTask);
  runtime.tasks.set('bookletSummary', bookletSummaryTask);

  const result = await runTaskById<GenreClassifyInput, GenreClassifyOutput>(
    runtime,
    'genreClassify',
    { trackName: 'Song', artistName: 'Artist' }
  );
  assert.equal(result.output.mainGenre, 'rock');
  assert.equal(result.providerId, 'mock-provider');
});

test('runTaskById: throws for unknown task id', async () => {
  const { runtime } = mockRuntime();
  await assert.rejects(
    runTaskById(runtime, 'nonexistent', {}),
    /No task registered for task id "nonexistent"/
  );
});

// ---------------------------------------------------------------------------
// runTaskBatch: batch helper
// ---------------------------------------------------------------------------

test('runTaskBatch: stops on budget exhaustion', async () => {
  const result = await runWithSubrequestBudget(async () => {
    const runtime = {
      provider: {
        id: 'mock',
        capabilities: { structuredOutput: true, streaming: false, supportsBatch: false },
        complete: async () => ({
          output: { mainGenre: 'rock', subGenre: null, confidence: 0.9 },
          providerId: 'mock',
          modelId: 'mock',
          inputTokens: 0,
          outputTokens: 0,
          latencyMs: 0,
        }),
      },
      cache: { get: async () => null, put: async () => undefined },
      budget: {
        limit: 3,
        used: 0,
        reserve: 0,
        canSpend: () => true,
        spend: () => undefined,
        remaining: () => 0,
        exceeded: () => false,
      },
      usage: new UsageTracker(),
      presets: [],
      getPreset: () => ({ taskId: 'mock', providerId: 'mock', modelId: 'mock-model', promptVersion: 1, schemaVersion: 1, requiredCapabilities: { structuredOutput: true, streaming: false, supportsBatch: false } } as any),
      tasks: new Map(),
    };

    return runTaskBatch(runtime, {
      taskId: 'genreClassify',
      inputs: [
        { trackName: 'A', artistName: 'B' },
        { trackName: 'C', artistName: 'D' },
        { trackName: 'E', artistName: 'F' },
      ],
      inputSchema: genreClassifyTask.inputSchema,
      outputSchema: genreClassifyTask.outputSchema,
      taskVersion: 1,
      promptVersion: 1,
      schemaVersion: 1,
    });
  }, 4); // 2 batch spends + 2 cache-write spends

  assert.equal(result.budgetStopped, true);
  assert.equal(result.counts.completed, 2);
  assert.equal(result.counts.pending, 1);
});
