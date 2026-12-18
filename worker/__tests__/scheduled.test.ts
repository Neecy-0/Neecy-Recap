import test from 'node:test';
import assert from 'node:assert/strict';
import type { SyncJob } from '../../src/shared/types.ts';
import { runScheduledSlice, type ScheduledDeps } from '../scheduled.ts';

function job(type: SyncJob['type'], id = 'job-1'): SyncJob {
  return {
    id,
    type,
    status: 'queued',
    progress: 0,
    message: 'queued',
    startedAt: new Date(0).toISOString(),
  } as unknown as SyncJob;
}

function fakeDeps(overrides: Partial<ScheduledDeps> = {}) {
  const updates: Array<{ id: string; patch: Partial<SyncJob> }> = [];
  const calls = { sync: 0, enrichment: 0 };
  const deps: ScheduledDeps = {
    ensureInitialized: async () => undefined,
    databaseReady: () => true,
    listQueuedSyncJobs: async () => [],
    updateJob: async (id, patch) => {
      updates.push({ id, patch: patch as Partial<SyncJob> });
      return null;
    },
    listenbrainzUsername: () => 'tester',
    runSync: async () => {
      calls.sync++;
      return { budgetStopped: false, message: 'ok', completedAt: new Date(0).toISOString() };
    },
    runEnrichment: async () => {
      calls.enrichment++;
      return { message: 'ok' };
    },
    ...overrides,
  };
  return { deps, updates, calls };
}

test('SD-1: no database means nothing is touched', async () => {
  const { deps, updates, calls } = fakeDeps({
    databaseReady: () => false,
    listQueuedSyncJobs: async () => [job('listenbrainz_sync')],
  });
  const report = await runScheduledSlice(40, deps);
  assert.equal(report.skipped, 'database_unavailable');
  assert.equal(updates.length, 0);
  assert.equal(calls.sync, 0);
});

test('SD-2: a sync stopped by the budget goes back to queued so the next tick resumes it', async () => {
  const { deps, updates } = fakeDeps({
    listQueuedSyncJobs: async () => [job('listenbrainz_sync', 'sync-1')],
    runSync: async () => ({
      budgetStopped: true,
      message: 'Synced 400 listens. Stopped by the subrequest budget; the next run resumes from the checkpoint.',
      completedAt: new Date(0).toISOString(),
    }),
  });
  const report = await runScheduledSlice(40, deps);
  assert.equal(report.sync, 'queued');
  const last = updates[updates.length - 1];
  assert.equal(last.id, 'sync-1');
  assert.equal(last.patch.status, 'queued');
  assert.match(String(last.patch.message), /^\[partial\]/);
});

test('SD-3: a sync that finishes within the budget is completed', async () => {
  const { deps, updates } = fakeDeps({
    listQueuedSyncJobs: async () => [job('listenbrainz_sync', 'sync-2')],
  });
  const report = await runScheduledSlice(40, deps);
  assert.equal(report.sync, 'completed');
  assert.equal(updates[updates.length - 1].patch.status, 'completed');
});

test('SD-4: without a configured username the sync job fails with a clear message', async () => {
  const { deps, updates } = fakeDeps({
    listQueuedSyncJobs: async () => [job('listenbrainz_sync', 'sync-3')],
    listenbrainzUsername: () => '',
  });
  const report = await runScheduledSlice(40, deps);
  assert.equal(report.sync, 'failed');
  assert.equal(updates[updates.length - 1].patch.status, 'failed');
});

test('SD-5: enrichment is skipped, not started, when the budget cannot cover one job', async () => {
  const { deps, updates, calls } = fakeDeps({
    listQueuedSyncJobs: async () => [job('metadata_enrichment', 'enrich-1')],
  });
  const report = await runScheduledSlice(0, deps); // budget 0 cannot cover a job's reserve
  assert.equal(report.enrichment, 'skipped_budget');
  assert.equal(calls.enrichment, 0);
  assert.equal(updates.length, 0, 'the queued enrichment job must stay queued');
});

test('SD-6: an enrichment slice within budget completes its tracking job', async () => {
  const { deps, updates, calls } = fakeDeps({
    listQueuedSyncJobs: async () => [job('metadata_enrichment', 'enrich-2')],
  });
  const report = await runScheduledSlice(40, deps);
  assert.equal(report.enrichment, 'completed');
  assert.equal(calls.enrichment, 1);
  assert.equal(updates[updates.length - 1].patch.status, 'completed');
});
