import test from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import { WorkersPgClientTransportAdapter } from '../../db/connection.ts';
import {
  DEFAULT_INVOCATION_BUDGET,
  FREE_PLAN_SUBREQUEST_LIMIT,
  SubrequestBudgetExceeded,
  canSpendSubrequests,
  getInvocationScope,
  resolveBudgetLimit,
  runWithSubrequestBudget,
  spendSubrequests,
} from '../subrequestBudget.ts';
import { budgetedFetch } from '../budgetedFetch.ts';

const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

test('SB-1: spending within the limit succeeds and the next spend throws', async () => {
  await runWithSubrequestBudget(async () => {
    const scope = getInvocationScope();
    assert.ok(scope);
    spendSubrequests(2);
    assert.equal(scope.used, 2);
    assert.equal(canSpendSubrequests(1), false);
    assert.throws(() => spendSubrequests(1), SubrequestBudgetExceeded);
    assert.equal(scope.remaining(), 0);
  }, 2);
});

test('SB-2: outside a scope every helper is a no-op', () => {
  assert.equal(getInvocationScope(), undefined);
  assert.doesNotThrow(() => spendSubrequests(1000));
  assert.equal(canSpendSubrequests(1000), true);
});

test('SB-3: concurrent scopes keep independent counters', async () => {
  const run = (label: string) =>
    runWithSubrequestBudget(async () => {
      await delay(5);
      spendSubrequests(1);
      await delay(5);
      spendSubrequests(1);
      return label;
    }, 2);
  const results = await Promise.all([run('a'), run('b'), run('c')]);
  assert.deepEqual(results, ['a', 'b', 'c']);
});

test('SB-4: cleanup runs once on close, even when the body throws', async () => {
  let created = 0;
  let closed = 0;
  await assert.rejects(
    runWithSubrequestBudget(async () => {
      const scope = getInvocationScope()!;
      scope.resource('k', () => ++created);
      scope.resource('k', () => ++created);
      scope.onClose(() => {
        closed += 1;
      });
      throw new Error('boom');
    }, 5),
    /boom/
  );
  assert.equal(created, 1);
  assert.equal(closed, 1);
});

test('SB-5: resolveBudgetLimit parses, defaults and caps at the Free limit', () => {
  assert.equal(resolveBudgetLimit(undefined), DEFAULT_INVOCATION_BUDGET);
  assert.equal(resolveBudgetLimit('10'), 10);
  assert.equal(resolveBudgetLimit('0'), DEFAULT_INVOCATION_BUDGET);
  assert.equal(resolveBudgetLimit('-3'), DEFAULT_INVOCATION_BUDGET);
  assert.equal(resolveBudgetLimit('abc'), DEFAULT_INVOCATION_BUDGET);
  assert.equal(resolveBudgetLimit('500'), FREE_PLAN_SUBREQUEST_LIMIT);
  assert.ok(DEFAULT_INVOCATION_BUDGET < FREE_PLAN_SUBREQUEST_LIMIT);
});

test('SB-6: budgetedFetch rejects before the network call once the budget is exhausted', async () => {
  const originalFetch = globalThis.fetch;
  let networkCalls = 0;
  globalThis.fetch = (async () => {
    networkCalls += 1;
    return new Response('ok');
  }) as typeof fetch;
  try {
    await runWithSubrequestBudget(async () => {
      const first = await budgetedFetch('https://example.invalid/a');
      assert.equal(first.status, 200);
      await assert.rejects(budgetedFetch('https://example.invalid/b'), SubrequestBudgetExceeded);
    }, 1);
    assert.equal(networkCalls, 1);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

// --- Workers Postgres adapter: one client per invocation -------------------------------------

type PgProto = typeof pg.Client.prototype;

async function withFakePg(
  body: (state: { connects: number; ends: number; log: string[] }) => Promise<void>
): Promise<void> {
  const original = {
    connect: pg.Client.prototype.connect,
    query: pg.Client.prototype.query,
    end: pg.Client.prototype.end,
  };
  const state = { connects: 0, ends: 0, log: [] as string[] };
  pg.Client.prototype.connect = (async function () {
    state.connects += 1;
  }) as unknown as PgProto['connect'];
  pg.Client.prototype.query = (async function (sql: unknown) {
    state.log.push(String(sql));
    return { rows: [], rowCount: 0 };
  }) as unknown as PgProto['query'];
  pg.Client.prototype.end = (async function () {
    state.ends += 1;
  }) as unknown as PgProto['end'];
  try {
    await body(state);
  } finally {
    pg.Client.prototype.connect = original.connect;
    pg.Client.prototype.query = original.query;
    pg.Client.prototype.end = original.end;
  }
}

const adapterConfig = { connectionString: 'postgres://user:pass@example.invalid/db' };

test('SB-7: all queries in one invocation share a single client and close it at scope end', async () => {
  await withFakePg(async (state) => {
    const adapter = new WorkersPgClientTransportAdapter(adapterConfig);
    await runWithSubrequestBudget(async () => {
      await adapter.query('SELECT 1');
      await adapter.query('SELECT 2');
      await adapter.query('SELECT 3');
      assert.equal(state.connects, 1);
      assert.equal(getInvocationScope()!.used, 1);
    }, 10);
    assert.equal(state.connects, 1);
    assert.equal(state.ends, 1);
    assert.deepEqual(state.log, ['SELECT 1', 'SELECT 2', 'SELECT 3']);
  });
});

test('SB-8: transactions reuse the invocation client and run without interleaving', async () => {
  await withFakePg(async (state) => {
    const adapter = new WorkersPgClientTransportAdapter(adapterConfig);
    await runWithSubrequestBudget(async () => {
      const txRun = adapter.withExclusiveClient!(async (client) => {
        await client.query('BEGIN');
        await client.query('TX-STEP-1');
        await delay(10);
        await client.query('TX-STEP-2');
        await client.query('COMMIT');
      });
      // Issued while the transaction is active: must wait until COMMIT.
      const outside = adapter.query('OUTSIDE');
      await Promise.all([txRun, outside]);
    }, 10);
    assert.equal(state.connects, 1);
    assert.deepEqual(state.log, ['BEGIN', 'TX-STEP-1', 'TX-STEP-2', 'COMMIT', 'OUTSIDE']);
  });
});

test('SB-9: outside an invocation scope each query opens its own short-lived client', async () => {
  await withFakePg(async (state) => {
    const adapter = new WorkersPgClientTransportAdapter(adapterConfig);
    await adapter.query('SELECT 1');
    await adapter.query('SELECT 2');
    assert.equal(state.connects, 2);
    assert.equal(state.ends, 2);
  });
});

test('SB-10: work that outlives its invocation scope never reuses the closed scope client', async () => {
  await withFakePg(async (state) => {
    const adapter = new WorkersPgClientTransportAdapter(adapterConfig);
    await runWithSubrequestBudget(async () => {
      await adapter.query('IN-SCOPE');
    }, 10);
    assert.equal(state.connects, 1);
    assert.equal(state.ends, 1);
    // Late, un-awaited work started from the closed scope.
    await adapter.query('LATE-1');
    await adapter.query('LATE-2');
    assert.equal(state.connects, 3);
    assert.equal(state.ends, 3);
    assert.deepEqual(state.log, ['IN-SCOPE', 'LATE-1', 'LATE-2']);
  });
});
