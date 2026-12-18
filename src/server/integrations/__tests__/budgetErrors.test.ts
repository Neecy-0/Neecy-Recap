import test from 'node:test';
import assert from 'node:assert/strict';
import { lookupCoverArt } from '../musicbrainz.ts';
import { ProviderTransientError, rethrowIfBudgetExhausted } from '../providerErrors.ts';
import { SubrequestBudgetExceeded, runWithSubrequestBudget } from '../../platform/subrequestBudget.ts';

test('BI-1: rethrowIfBudgetExhausted rethrows only budget exhaustion', () => {
  assert.throws(() => rethrowIfBudgetExhausted(new SubrequestBudgetExceeded(1, 1)), SubrequestBudgetExceeded);
  assert.doesNotThrow(() => rethrowIfBudgetExhausted(new ProviderTransientError('x', 503)));
  assert.doesNotThrow(() => rethrowIfBudgetExhausted(new Error('x')));
});

test('BI-2: cover art lookup surfaces budget exhaustion instead of returning "no artwork"', async () => {
  const originalFetch = globalThis.fetch;
  let networkCalls = 0;
  globalThis.fetch = (async () => {
    networkCalls += 1;
    return new Response(null, { status: 404 });
  }) as typeof fetch;
  try {
    await runWithSubrequestBudget(async () => {
      await assert.rejects(
        lookupCoverArt('00000000-0000-4000-8000-0000000000b2'),
        SubrequestBudgetExceeded
      );
    }, 0);
    assert.equal(networkCalls, 0);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('BI-3: outside a budget scope a 404 still means "no artwork" (unchanged behaviour)', async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async () => new Response(null, { status: 404 })) as typeof fetch;
  try {
    assert.equal(await lookupCoverArt('00000000-0000-4000-8000-0000000000b3'), null);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
