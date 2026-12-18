import test from 'node:test';
import assert from 'node:assert/strict';
import { aiCacheKey, type AiCacheDeps } from '../aiCache.ts';
import { AI_CHUNK_SIZE, runAiBatch, type AiProvider } from '../aiJobService.ts';
import { runWithSubrequestBudget } from '../../platform/subrequestBudget.ts';

function memoryCache(): AiCacheDeps & { store: Map<string, string>; gets: number } {
  const store = new Map<string, string>();
  const cache = {
    store,
    gets: 0,
    get: async (key: string) => {
      cache.gets++;
      return store.get(key) ?? null;
    },
    put: async (key: string, value: string) => {
      store.set(key, value);
    },
  };
  return cache;
}

function countingProvider(opts: { fail?: boolean; wrongCount?: boolean } = {}) {
  const calls: string[][] = [];
  const provider: AiProvider = {
    name: 'test-provider',
    run: async (_task, inputs) => {
      calls.push(inputs);
      if (opts.fail) throw new Error('upstream down');
      if (opts.wrongCount) return inputs.slice(1);
      return inputs.map((input) => `out:${input}`);
    },
  };
  return { provider, calls };
}

const inputs = (n: number) => Array.from({ length: n }, (_, i) => `item-${i}`);

test('AI-1: without a configured provider nothing is called and nothing is spent', async () => {
  const result = await runWithSubrequestBudget(
    () => runAiBatch('summarize', inputs(3), { provider: null, cache: null }),
    0
  );
  assert.deepEqual(
    result.items.map((i) => i.status),
    ['not_configured', 'not_configured', 'not_configured']
  );
  assert.equal(result.budgetStopped, false);
});

test('AI-2: a cached input is returned without a provider call', async () => {
  const cache = memoryCache();
  cache.store.set(aiCacheKey('summarize', 'item-0'), 'cached-output');
  const { provider, calls } = countingProvider();
  const result = await runAiBatch('summarize', inputs(2), { provider, cache });
  assert.equal(result.items[0].status, 'cached');
  assert.equal(result.items[0].output, 'cached-output');
  assert.equal(result.items[1].status, 'completed');
  assert.deepEqual(calls, [['item-1']], 'only the uncached input reaches the provider');
});

test('AI-3: misses are sent in chunks and each completed output is cached', async () => {
  const cache = memoryCache();
  const { provider, calls } = countingProvider();
  const count = AI_CHUNK_SIZE + 3;
  const result = await runWithSubrequestBudget(() => runAiBatch('summarize', inputs(count), { provider, cache }), 50);
  assert.equal(calls.length, 2, 'one provider request per chunk');
  assert.equal(result.counts.completed, count);
  assert.equal(cache.store.size, count);
});

test('AI-4: the batch stops when the budget cannot cover another chunk; the rest stay pending', async () => {
  const { provider, calls } = countingProvider();
  const count = AI_CHUNK_SIZE * 3;
  // Budget 1: exactly one chunk fits (AI_CHUNK_RESERVE = 1).
  const result = await runWithSubrequestBudget(
    () => runAiBatch('summarize', inputs(count), { provider, cache: null }),
    1
  );
  assert.equal(result.budgetStopped, true);
  assert.equal(calls.length, 1);
  assert.equal(result.counts.completed, AI_CHUNK_SIZE);
  assert.equal(result.counts.pending, count - AI_CHUNK_SIZE);
});

test('AI-5: a provider error marks only its chunk as error and the batch continues', async () => {
  let call = 0;
  const provider: AiProvider = {
    name: 'flaky',
    run: async (_task, inputs) => {
      call++;
      if (call === 1) throw new Error('boom');
      return inputs.map((i) => `ok:${i}`);
    },
  };
  const count = AI_CHUNK_SIZE + 2;
  const result = await runWithSubrequestBudget(
    () => runAiBatch('summarize', inputs(count), { provider, cache: null }),
    10
  );
  assert.equal(result.counts.error, AI_CHUNK_SIZE);
  assert.equal(result.counts.completed, 2);
  assert.equal(result.items[0].error, 'boom');
});

test('AI-6: a provider that returns the wrong number of outputs is treated as an error, not guessed', async () => {
  const { provider } = countingProvider({ wrongCount: true });
  const result = await runWithSubrequestBudget(
    () => runAiBatch('summarize', inputs(3), { provider, cache: null }),
    10
  );
  assert.equal(result.counts.error, 3);
  assert.equal(result.counts.completed, 0);
});

test('AI-7: cache keys are task-scoped and reject unsafe task names', () => {
  assert.notEqual(aiCacheKey('summarize', 'x'), aiCacheKey('classify', 'x'));
  assert.ok(aiCacheKey('summarize', 'x').startsWith('ai/summarize/'));
  assert.throws(() => aiCacheKey('../etc', 'x'), /Invalid AI task name/);
  assert.throws(() => aiCacheKey('Has Spaces', 'x'), /Invalid AI task name/);
});
