/**
 * Workers lifecycle of PersistenceStore (Cloudflare `handle_cross_request_promise_resolution`):
 * a promise created by a request that has ended can no longer settle. These tests make sure the
 * store never hands an in-flight promise from one request to another.
 *
 *  ST-1. Initialization belongs to the request that needs it: a pending bootstrap from an ended
 *        request is never awaited by the next request, which starts its own inside its own scope.
 *  ST-2. Inside one invocation, initialization and refresh are shared; a failed bootstrap is not
 *        cached and is retried by the next request. Data written by other processes is re-read
 *        from Neon after the refresh TTL.
 *  ST-3. Detached Neon writes (enqueueNeonWrite) run inside the invocation scope and are finished
 *        before the scope closes, instead of chaining on a module-level queue.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { PersistenceStore, WORKER_REFRESH_TTL_MS } from '../store.ts';
import type {
  HydratedRelationalProjection,
  NeonPersistenceGateway,
} from '../neonPersistenceGateway.ts';
import {
  createInvocationScope,
  getInvocationScope,
  runWithInvocationScope,
  runWithSubrequestBudget,
} from '../../platform/subrequestBudget.ts';

function projection(
  username: string,
  rawCount?: number,
  normalizedCount?: number
): HydratedRelationalProjection {
  return {
    rawScrobbles: [],
    ...(rawCount !== undefined ? { rawCount } : {}),
    ...(normalizedCount !== undefined ? { normalizedCount } : {}),
    normalizedScrobbles: [],
    artists: [],
    albums: [],
    tracks: [],
    workspaces: [],
    syncJobs: [],
    settings: {
      listenbrainzUsername: username,
      lastSyncAt: null,
      autoEnrichOnSync: false,
      syncCheckpoints: {},
    },
  };
}

interface FakeGateway {
  gateway: NeonPersistenceGateway;
  state: {
    initCalls: number;
    projectionCalls: number;
    projectionOptions: Array<{ includeRaw?: boolean; includeListening?: boolean } | undefined>;
    initScopes: Array<unknown>;
    connected: boolean;
    settingsWrites: string[];
  };
}

function fakeGateway(handlers: {
  initializeAndVerify: () => Promise<boolean>;
  loadHydratedProjection?: (options?: {
    includeRaw?: boolean;
    includeListening?: boolean;
  }) => Promise<HydratedRelationalProjection>;
  updateSettings?: (settings: { listenbrainzUsername: string }) => Promise<{ listenbrainzUsername: string }>;
}): FakeGateway {
  const state = {
    initCalls: 0,
    projectionCalls: 0,
    projectionOptions: [] as Array<{ includeRaw?: boolean; includeListening?: boolean } | undefined>,
    initScopes: [] as Array<unknown>,
    connected: false,
    settingsWrites: [] as string[],
  };
  const gateway = {
    isConfigured: () => true,
    isConnected: () => state.connected,
    initializeAndVerify: async () => {
      state.initCalls += 1;
      state.initScopes.push(getInvocationScope());
      const ok = await handlers.initializeAndVerify();
      state.connected = ok;
      return ok;
    },
    loadHydratedProjection: async (options?: { includeRaw?: boolean; includeListening?: boolean }) => {
      state.projectionCalls += 1;
      state.projectionOptions.push(options);
      return handlers.loadHydratedProjection
        ? handlers.loadHydratedProjection(options)
        : projection('from-neon');
    },
    updateSettings: async (settings: { listenbrainzUsername: string }) => {
      const saved = handlers.updateSettings ? await handlers.updateSettings(settings) : settings;
      state.settingsWrites.push(saved.listenbrainzUsername);
      return saved;
    },
    getHealthStatus: () => ({
      configured: true,
      connected: state.connected,
      transport: 'pg_workers',
      mode: 'neon_relational',
      lastCheckedAt: null,
      lastWriteAt: null,
      appliedMigrationVersions: [],
      pendingMigrationVersions: [],
      error: null,
    }),
  } as unknown as NeonPersistenceGateway;
  return { gateway, state };
}

test('ST-1: a pending bootstrap from an ended request is never awaited by the next request', async () => {
  let releaseFirst: (ok: boolean) => void = () => undefined;
  const { gateway, state } = fakeGateway({
    initializeAndVerify: () => {
      // The first request's bootstrap never settles while that request is alive.
      if (state.initCalls === 1) {
        return new Promise<boolean>((resolve) => {
          releaseFirst = resolve;
        });
      }
      return Promise.resolve(true);
    },
  });
  const store = new PersistenceStore(gateway);

  // Request A starts initializing, then ends (aborted/timed out) before it settles.
  const scopeA = createInvocationScope(10, 0);
  const fromA = runWithInvocationScope(scopeA, () => store.ensureInitialized());
  assert.equal(state.initCalls, 1);
  await scopeA.close();
  // Silence the abandoned promise (it can never be awaited by another request).
  fromA.catch(() => undefined);

  // Request B must initialize in its own context: it cannot await A's promise.
  await runWithSubrequestBudget(async () => {
    const scopeB = getInvocationScope()!;
    await store.ensureInitialized();
    assert.equal(state.initCalls, 2, 'request B starts its own bootstrap');
    assert.equal(state.initScopes[1], scopeB, 'bootstrap runs inside request B\'s invocation scope');
    assert.notEqual(state.initScopes[1], scopeA);
    const settings = store.getSettings();
    assert.equal(settings.listenbrainzUsername, 'from-neon');
  }, 10);
  assert.equal(state.projectionCalls, 1, 'only the successful bootstrap hydrated the store');

  // The store is hydrated now: the next request reuses the result, not a promise.
  await runWithSubrequestBudget(async () => {
    await store.ensureInitialized();
  }, 10);
  assert.equal(state.initCalls, 2);
  releaseFirst(false);
});

test('ST-2: initialization is shared inside one invocation, failures are retried, refresh follows the TTL', async () => {
  let attempts = 0;
  const { gateway, state } = fakeGateway({
    initializeAndVerify: async () => {
      attempts += 1;
      // First request fails (for example a transient socket error); the next one succeeds.
      return attempts >= 2;
    },
  });
  const store = new PersistenceStore(gateway);

  // Request A: bootstrap fails. Concurrent calls in the same invocation share that one attempt.
  await runWithSubrequestBudget(async () => {
    await Promise.all([store.ensureInitialized(), store.ensureInitialized()]);
  }, 10);
  assert.equal(state.initCalls, 1);
  assert.equal(store.getDbHealthStatus().connected, false);

  // Request B: the failure was not cached — the next request initializes again and hydrates.
  await runWithSubrequestBudget(async () => {
    await Promise.all([store.ensureInitialized(), store.ensureInitialized()]);
    assert.equal(state.initCalls, 2, 'one shared bootstrap inside this invocation');
    assert.equal(state.projectionCalls, 1);
    assert.equal(store.getSettings().listenbrainzUsername, 'from-neon');
  }, 10);

  // Request C right after: no bootstrap, no refresh (TTL not reached).
  await runWithSubrequestBudget(async () => {
    await store.ensureInitialized();
  }, 10);
  assert.equal(state.initCalls, 2);
  assert.equal(state.projectionCalls, 1);

  // Request D after the TTL: the projection is re-read so Neon data written by GitHub Actions or
  // another isolate shows up without restarting the Worker.
  const realNow = Date.now;
  Date.now = () => realNow() + WORKER_REFRESH_TTL_MS + 1;
  try {
    await runWithSubrequestBudget(async () => {
      await Promise.all([store.ensureInitialized(), store.ensureInitialized()]);
    }, 10);
  } finally {
    Date.now = realNow;
  }
  assert.equal(state.initCalls, 2, 'a refresh does not reconnect');
  assert.equal(state.projectionCalls, 2, 'refresh shared inside the invocation, run once');
});

test('ST-3: detached Neon writes run inside the invocation scope and finish before it closes', async () => {
  let releaseWrite: () => void = () => undefined;
  const { gateway, state } = fakeGateway({
    initializeAndVerify: async () => true,
    updateSettings: async (settings) => {
      await new Promise<void>((resolve) => {
        releaseWrite = resolve;
      });
      return settings;
    },
  });
  const store = new PersistenceStore(gateway);

  const scope = createInvocationScope(10, 0);
  await runWithInvocationScope(scope, async () => {
    await store.ensureInitialized();
    // Synchronous mutator: updates memory and schedules the Neon write without awaiting it.
    const updated = store.updateSettings({ listenbrainzUsername: 'saved-in-request' });
    assert.equal(updated.listenbrainzUsername, 'saved-in-request');
  });

  // The response is ready and the scope is closing, but the write has not settled yet.
  const closing = scope.close();
  let closed = false;
  void closing.then(() => {
    closed = true;
  });
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(closed, false, 'close() waits for the tracked write');
  assert.deepEqual(state.settingsWrites, []);

  releaseWrite();
  await closing;
  assert.equal(closed, true);
  assert.deepEqual(state.settingsWrites, ['saved-in-request']);
  assert.equal(scope.closed, true);
});

test('ST-4: refreshFromNeon skips raw_scrobbles, listening arrays, and dedupIndex while keeping counts', async () => {
  const { gateway, state } = fakeGateway({
    initializeAndVerify: async () => true,
    loadHydratedProjection: async (options) => {
      if (options?.includeRaw === false && options?.includeListening === false) {
        return projection('light-neon', 40500, 40120);
      }
      return {
        ...projection('heavy-neon', 1, 1),
        rawScrobbles: [
          {
            id: 'r1',
            sourceId: 'listenbrainz' as const,
            sourceScrobbleId: 'evt-1',
            payloadHash: null,
            rawPayload: { huge: 'payload' },
            ingestedAt: new Date().toISOString(),
          },
        ],
      };
    },
  });
  const store = new PersistenceStore(gateway);

  let rebuildCalls = 0;
  const origRebuild = (store as unknown as { rebuildDedupIndex: () => void }).rebuildDedupIndex;
  (store as unknown as { rebuildDedupIndex: () => void }).rebuildDedupIndex = function () {
    rebuildCalls += 1;
    origRebuild.call(this);
  };

  await runWithSubrequestBudget(async () => {
    await store.ensureInitialized();
  }, 10);

  assert.equal(state.projectionCalls, 1);
  assert.deepEqual(state.projectionOptions[0], { includeRaw: false, includeListening: false });
  assert.equal(store.getRawScrobbles().length, 0, 'raw archive is not loaded into Workers memory');
  assert.equal(store.getNormalizedScrobbles().length, 0, 'listening rows are not loaded into Workers memory');
  assert.equal(store.getRawScrobbleCount(), 40500, 'authoritative DB rawCount is preserved');
  assert.equal(store.getNormalizedScrobbleCount(), 40120, 'authoritative DB normalizedCount is preserved');
  assert.equal(rebuildCalls, 0, 'dedupIndex is not rebuilt in Neon mode');
});

