import test from 'node:test';
import assert from 'node:assert/strict';
import { runScrobbleSync } from '../scrobbleSyncService.ts';
import { runWithSubrequestBudget, spendSubrequests } from '../../platform/subrequestBudget.ts';

/** In-memory stand-in for the sync persistence surface; records every checkpoint advance. */
function makeStore() {
  let checkpoint: Record<string, unknown> = {
    newestTs: null,
    oldestTs: null,
    historyExhausted: false,
  };
  const advances: Array<Record<string, unknown> | undefined> = [];
  const store = {
    getSyncCheckpoint: () => checkpoint,
    updateSyncCheckpoint: (_u: string, patch: Record<string, unknown>) => {
      checkpoint = { ...checkpoint, ...patch };
      return checkpoint;
    },
    ingestScrobbleBatchAsync: async (_items: unknown, advance?: Record<string, unknown>) => {
      advances.push(advance);
      checkpoint = {
        ...checkpoint,
        newestTs: advance?.newestTs ?? checkpoint.newestTs,
        oldestTs: advance?.oldestTs ?? checkpoint.oldestTs,
      };
      return { inserted: 0, duplicates: 0, errors: 0 };
    },
    updateJobAsync: async () => null,
    updateSettingsAsync: async () => ({}),
  };
  return { store, advances, checkpoint: () => checkpoint };
}

/** Each page request spends one subrequest (like a real fetch) and walks the history backwards. */
function makeFetchListens() {
  let oldest = 100_000;
  return async () => {
    spendSubrequests(1);
    oldest -= 1_000;
    return { listens: [], rawCount: 200, newestTs: 100_000, oldestTs: oldest };
  };
}

test('SC-1: sync stops between pages when the invocation budget cannot cover another page', async () => {
  const { store, advances } = makeStore();
  const result = await runWithSubrequestBudget(
    () =>
      runScrobbleSync(store as never, {
        username: 'tester',
        mode: 'smart',
        pageSize: 200,
        maxPages: 10,
        fetchListens: makeFetchListens() as never,
        pace: async () => undefined,
      }),
    5 // reserve is 3 per page: pages 1..3 fit (5 -> 2 left), page 4 does not
  );
  assert.equal(result.budgetStopped, true);
  assert.equal(result.backwardPages, 3);
  assert.equal(advances.length, 3);
  assert.match(result.message, /subrequest budget/);
});

test('SC-2: the checkpoint reflects exactly the pages that were ingested before the stop', async () => {
  const { store, checkpoint } = makeStore();
  await runWithSubrequestBudget(
    () =>
      runScrobbleSync(store as never, {
        username: 'tester',
        mode: 'smart',
        pageSize: 200,
        maxPages: 10,
        fetchListens: makeFetchListens() as never,
        pace: async () => undefined,
      }),
    5
  );
  // Three pages were ingested: oldest moved 100000 -> 99000 -> 98000 -> 97000.
  assert.equal(checkpoint().oldestTs, 97_000);
  assert.equal(checkpoint().historyExhausted, false);
});

test('SC-3: outside a budget scope the run is unchanged and not budget-stopped', async () => {
  const { store } = makeStore();
  const result = await runScrobbleSync(store as never, {
    username: 'tester',
    mode: 'smart',
    pageSize: 200,
    maxPages: 4,
    fetchListens: makeFetchListens() as never,
    pace: async () => undefined,
  });
  assert.equal(result.budgetStopped, false);
  assert.equal(result.backwardPages, 4);
});

// --- Enrichment worker: pre-claim budget gate -------------------------------------------------

import { runEnrichmentWorker } from '../../db/services/enrichmentWorker.ts';

function fakeEnrichmentService() {
  const claimCalls: number[] = [];
  const service = {
    claimBatch: async (_workerId: string, limit: number) => {
      claimCalls.push(limit);
      return [];
    },
  };
  return { service, claimCalls };
}

test('EW-1: the worker does not claim a batch the invocation budget cannot finish', async () => {
  const { service, claimCalls } = fakeEnrichmentService();
  const summary = await runWithSubrequestBudget(
    () =>
      runEnrichmentWorker({
        connection: {} as never,
        service: service as never,
        workerId: 'test-worker',
        maxJobs: 5,
        batchSize: 2,
      }),
    0 // budget 0: a batch of 2 needs 2 * 3 subrequests
  );
  assert.equal(summary.stoppedReason, 'subrequest_budget');
  assert.equal(summary.claimed, 0);
  assert.deepEqual(claimCalls, [], 'no job may be claimed when the budget cannot cover it');
});

test('EW-2: outside a budget scope the worker is unchanged and drains an empty queue', async () => {
  const { service, claimCalls } = fakeEnrichmentService();
  const summary = await runEnrichmentWorker({
    connection: {} as never,
    service: service as never,
    workerId: 'test-worker',
    maxJobs: 5,
    batchSize: 2,
  });
  assert.equal(summary.stoppedReason, 'drained');
  assert.equal(claimCalls.length, 1);
});
