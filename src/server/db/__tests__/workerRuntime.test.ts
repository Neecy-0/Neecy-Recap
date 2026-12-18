/**
 * Cloudflare Worker deployment sanity tests (run in Node, no network, no Neon):
 *  W-1. wrangler.jsonc wires the Worker entry, prebuilt assets, /api/* routing and nodejs_compat.
 *  W-2. Migration SQL bundled for the Worker matches src/server/db/migrations/*.sql byte-for-byte.
 *  W-3. Workers runtime detection, bundled migration source and the per-operation pg transport.
 *  W-4. The shared Express app (src/server/app.ts) serves the API used by server.ts and the Worker.
 *  W-5. worker/index.ts bridges /api/* through cloudflare:node and falls back to the assets binding.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { createApp } from '../../app.ts';
import { BUNDLED_MIGRATION_FILES } from '../bundledMigrations.ts';
import { DatabaseConnection, WorkersPgClientTransportAdapter } from '../connection.ts';
import { MigrationManager } from '../migrationManager.ts';
import { isCloudflareWorkersRuntime } from '../runtime.ts';
import {
  DEFAULT_INVOCATION_BUDGET,
  FREE_PLAN_SUBREQUEST_LIMIT,
  resolveAiReserve,
  resolveBudgetLimit,
} from '../../platform/subrequestBudget.ts';

const root = () => process.cwd();

function sha256(text: string): string {
  return crypto.createHash('sha256').update(text, 'utf-8').digest('hex');
}

function withWorkersUserAgent<T>(fn: () => T): T {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  Object.defineProperty(globalThis, 'navigator', {
    value: { userAgent: 'Cloudflare-Workers' },
    configurable: true,
  });
  try {
    return fn();
  } finally {
    if (original) {
      Object.defineProperty(globalThis, 'navigator', original);
    } else {
      delete (globalThis as { navigator?: unknown }).navigator;
    }
  }
}

test('W-1: wrangler.jsonc targets the Worker entry, prebuilt assets, /api/* routing and nodejs_compat', () => {
  const raw = fs.readFileSync(path.resolve(root(), 'wrangler.jsonc'), 'utf-8');
  // The file only uses full-line `//` comments, so stripping them yields valid JSON.
  const config = JSON.parse(raw.replace(/^\s*\/\/.*$/gm, '')) as {
    name: string;
    main: string;
    compatibility_date: string;
    compatibility_flags: string[];
    assets: {
      directory: string;
      binding?: string;
      not_found_handling?: string;
      run_worker_first?: string[] | boolean;
    };
    secrets?: { required?: string[] };
    r2_buckets?: Array<{ binding: string; bucket_name: string }>;
  };

  // Workspace override vs baseline: the Worker deployed from this repo is named `music-studio`.
  assert.equal(config.name, 'music-studio');
  assert.equal(config.main, 'worker/index.ts');
  assert.ok(fs.existsSync(path.resolve(root(), config.main)), 'Worker entry file must exist');
  assert.ok(
    config.compatibility_flags.includes('nodejs_compat'),
    'nodejs_compat is required for node:http + node:fs + pg sockets'
  );
  // node:http server support in Workers requires a compatibility date after 2025-08-15.
  assert.ok(config.compatibility_date > '2025-08-15');
  assert.equal(config.assets.directory, './dist');
  assert.equal(config.assets.binding, 'ASSETS');
  assert.equal(config.assets.not_found_handling, 'single-page-application');
  assert.deepEqual(config.assets.run_worker_first, ['/api/*']);
  assert.deepEqual(config.secrets?.required, ['DATABASE_URL']);
  // R2 artwork cache binding is declared and uses the name the Worker code reads (env.ARTWORK_STORAGE).
  const artworkBinding = config.r2_buckets?.find((b) => b.binding === 'ARTWORK_STORAGE');
  assert.ok(artworkBinding, 'r2_buckets must declare the ARTWORK_STORAGE binding');
  // R2 bucket names are lowercase letters, digits and hyphens only (Wrangler rejects anything else).
  assert.match(artworkBinding!.bucket_name, /^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/);
});

test('W-2: migration SQL bundled for the Worker matches the .sql migrations byte-for-byte', () => {
  const dir = path.resolve(root(), 'src/server/db/migrations');
  const disk = fs
    .readdirSync(dir)
    .filter((f) => /^\d+_.*\.sql$/i.test(f))
    .sort((a, b) => a.localeCompare(b));

  assert.ok(disk.length > 0);
  assert.deepEqual(
    BUNDLED_MIGRATION_FILES.map((m) => m.filename),
    disk,
    'bundled migration list must match the files on disk (run node scripts/generate-migration-bundle.mjs)'
  );

  for (const filename of disk) {
    const match = /^(\d+)_(.+)\.sql$/i.exec(filename)!;
    const sql = fs.readFileSync(path.join(dir, filename), 'utf-8');
    const bundled = BUNDLED_MIGRATION_FILES.find((m) => m.filename === filename)!;
    assert.equal(bundled.version, match[1]);
    assert.equal(bundled.name, match[2]);
    assert.equal(bundled.sql, sql, `${filename}: bundled SQL differs from the file on disk`);
    assert.equal(sha256(bundled.sql), sha256(sql));
  }
});

test('W-3: Workers runtime uses bundled migrations and the per-operation pg transport', () => {
  assert.equal(isCloudflareWorkersRuntime(), false, 'Node.js test runner is not a Workers runtime');

  const db = new DatabaseConnection(() => ({ connectionString: undefined }));
  const nodeFiles = new MigrationManager(db).loadMigrationFiles();

  const workersFiles = withWorkersUserAgent(() => {
    assert.equal(isCloudflareWorkersRuntime(), true);
    return new MigrationManager(db).loadMigrationFiles();
  });

  assert.equal(workersFiles.length, nodeFiles.length);
  for (let i = 0; i < nodeFiles.length; i++) {
    assert.equal(workersFiles[i].version, nodeFiles[i].version);
    assert.equal(workersFiles[i].name, nodeFiles[i].name);
    assert.equal(workersFiles[i].checksum, nodeFiles[i].checksum);
    assert.equal(workersFiles[i].sql, nodeFiles[i].sql);
    assert.ok(workersFiles[i].filePath.startsWith('bundle://'));
  }

  // No long-lived Pool: every query/transaction opens and closes its own client in Workers.
  const adapter = new WorkersPgClientTransportAdapter({
    connectionString: 'postgres://user:pass@localhost:5432/db',
  });
  assert.equal(adapter.transportKind, 'pg_workers');
  assert.equal(isCloudflareWorkersRuntime(), false);
});

test('W-4: shared Express app serves the API for both server.ts and the Worker', async () => {
  const app = createApp();
  const server = app.listen(0, '127.0.0.1');
  await new Promise<void>((resolve) => server.once('listening', () => resolve()));
  try {
    const address = server.address();
    const port = address && typeof address === 'object' ? address.port : 0;
    assert.ok(port > 0);

    const health = await fetch(`http://127.0.0.1:${port}/api/v1/health`);
    assert.equal(health.status, 200);
    const body = (await health.json()) as { ok: boolean; service: string; version: string };
    assert.equal(body.ok, true);
    assert.equal(body.service, 'neecap-music');
    assert.equal(body.version, '2.0.0');

    const missing = await fetch(`http://127.0.0.1:${port}/api/does-not-exist`);
    assert.equal(missing.status, 404);
    assert.deepEqual(await missing.json(), { error: 'API endpoint not found' });
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test('W-5: worker entry bridges /api/* through cloudflare:node and falls back to the assets binding', () => {
  const src = fs.readFileSync(path.resolve(root(), 'worker/index.ts'), 'utf-8');
  assert.ok(src.includes("from 'cloudflare:node'"));
  assert.ok(src.includes('httpServerHandler'));
  assert.ok(src.includes("from '../src/server/app.ts'"));
  assert.ok(src.includes('pathname.startsWith(\'/api/\')'));
  assert.ok(src.includes('nodeHandler.fetch(request, env, ctx)'));
  assert.ok(src.includes('env.ASSETS.fetch(request)'));
  // The Worker bundle must not pull in the Node/Vite dev entry point or static file serving.
  assert.equal(src.includes('vite'), false);
  const serverSrc = fs.readFileSync(path.resolve(root(), 'server.ts'), 'utf-8');
  assert.ok(serverSrc.includes("from './src/server/app.ts'"));
});

test('W-6: cron lives in GitHub Actions (no Worker Cron Trigger) and the Worker budget reserves room for AI', () => {
  const raw = fs.readFileSync(path.resolve(root(), 'wrangler.jsonc'), 'utf-8');
  const config = JSON.parse(raw.replace(/^\s*\/\/.*$/gm, '')) as { triggers?: { crons?: string[] } };
  // Scheduled work must not spend Worker subrequests: GitHub Actions is the only scheduler.
  assert.equal(config.triggers, undefined, 'wrangler.jsonc must not declare a Cron Trigger');
  for (const name of ['scrobble-sync.yml', 'metadata-enrichment.yml']) {
    const wf = fs.readFileSync(path.resolve(root(), '.github/workflows', name), 'utf-8');
    assert.match(wf, /^\s*schedule:\s*$/m, `${name} stays the scheduled automation`);
  }
  // The scheduled() handler stays exported for an optional trigger, but none is declared.
  const src = fs.readFileSync(path.resolve(root(), 'worker/index.ts'), 'utf-8');
  assert.ok(src.includes('async scheduled('), 'worker keeps the optional scheduled() handler');
  assert.ok(src.includes("from './scheduled.ts'"));

  // Per-request budget: Free-plan ceiling, AI reserve kept inside it, background work kept alive.
  assert.equal(FREE_PLAN_SUBREQUEST_LIMIT, 50);
  assert.ok(DEFAULT_INVOCATION_BUDGET <= FREE_PLAN_SUBREQUEST_LIMIT);
  const maxLimit = resolveBudgetLimit('500');
  assert.ok(maxLimit <= FREE_PLAN_SUBREQUEST_LIMIT);
  const reserve = resolveAiReserve(maxLimit);
  assert.ok(reserve > 0 && reserve < maxLimit, 'AI reserve must be positive and inside the limit');
  assert.ok(maxLimit - reserve <= FREE_PLAN_SUBREQUEST_LIMIT);
  assert.ok(src.includes('resolveBudgetLimit(env.SUBREQUEST_BUDGET)'));
  assert.ok(src.includes('resolveAiReserve(limit)'));
  assert.ok(src.includes('createInvocationScope('));
  assert.ok(src.includes('ctx.waitUntil(finished)'), 'scope close must be handed to waitUntil');

  // API jobs run in the request background instead of waiting for a cron runner that no longer exists.
  const appSrc = fs.readFileSync(path.resolve(root(), 'src/server/app.ts'), 'utf-8');
  assert.equal(appSrc.includes("status: 'queued'"), false, 'sync/enrich must not park jobs as queued');
  assert.equal(appSrc.split('runInBackground(async () => {').length - 1, 2, 'sync + enrichment only');
  assert.equal(/(^|\n)\s*\(async \(\) => \{/.test(appSrc), false, 'no bare fire-and-forget IIFEs');
  assert.ok(appSrc.includes('WORKER_SYNC_MAX_PAGES'));
  assert.ok(appSrc.includes('WORKER_ENRICH_MAX_JOBS'));
});
