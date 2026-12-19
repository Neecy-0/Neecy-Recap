import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseConnection } from '../connection.ts';
import {
  readLegacyMasterStoreFromFile,
  readLegacyMasterStoreFromNeon,
} from '../legacy/legacyMasterStoreReader.ts';
import { LegacyMigrator } from '../legacy/legacyMigrator.ts';
import { generateReconciliationReport } from '../legacy/reconcile.ts';
import { MigrationManager } from '../migrationManager.ts';
import { NeonPersistenceGateway } from '../../persistence/neonPersistenceGateway.ts';
import { InMemoryPostgresAdapter } from './testPostgresAdapter.ts';

test('INT-001: Versioned manual migrations record checksums, detect drift, record failures, and refuse startup auto-DDL', async () => {
  const adapter = new InMemoryPostgresAdapter();
  const conn = new DatabaseConnection(
    () => ({ connectionString: 'postgres://test:secret@localhost:5432/neecap_test' }),
    () => adapter
  );

  // Before running migrations, NeonPersistenceGateway MUST NOT auto-create tables!
  const gateway = new NeonPersistenceGateway(conn);
  const readyBefore = await gateway.initializeAndVerify();
  assert.equal(readyBefore, false);
  assert.ok(gateway.getHealthStatus().pendingMigrationVersions.includes('0001'));
  assert.equal(adapter.getState().tables.size, 0);

  // Manual migration execution applies 0001 and 0002 sequentially
  const mm = new MigrationManager(conn);
  const run1 = await mm.runPendingMigrations();
  assert.deepEqual(run1.applied, ['0001', '0002']);
  assert.equal(run1.failed, null);

  // Re-running skips cleanly
  const run2 = await mm.runPendingMigrations();
  assert.deepEqual(run2.applied, []);
  assert.deepEqual(run2.skipped, ['0001', '0002']);

  // Now gateway verifies successfully without touching master_store
  const readyAfter = await gateway.initializeAndVerify();
  assert.equal(readyAfter, true);
  assert.equal(gateway.getHealthStatus().mode, 'neon_relational');
  assert.deepEqual(gateway.getHealthStatus().appliedMigrationVersions, ['0001', '0002']);

  // Drift detection if an already-applied migration SQL file is tampered with
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'neecap-mig-test-'));
  try {
    fs.writeFileSync(path.join(tmpDir, '0001_initial_schema.sql'), '-- tampered sql', 'utf-8');
    const driftedMm = new MigrationManager(conn, tmpDir);
    await assert.rejects(() => driftedMm.runPendingMigrations(), /Checksum mismatch/i);

    // Failed new migration records status='failed' in schema_migrations without advancing
    const failConn = new DatabaseConnection(
      () => ({ connectionString: 'postgres://test:secret@localhost:5432/neecap_test' }),
      () => adapter
    );
    const failAdapter = adapter;
    fs.writeFileSync(
      path.join(tmpDir, '0001_initial_schema.sql'),
      fs.readFileSync(path.resolve(process.cwd(), 'src/server/db/migrations/0001_initial_schema.sql'), 'utf-8'),
      'utf-8'
    );
    fs.writeFileSync(
      path.join(tmpDir, '0002_operational_indexes_and_audit.sql'),
      fs.readFileSync(
        path.resolve(process.cwd(), 'src/server/db/migrations/0002_operational_indexes_and_audit.sql'),
        'utf-8'
      ),
      'utf-8'
    );
    fs.writeFileSync(path.join(tmpDir, '0003_broken_migration.sql'), 'SELECT broken_syntax;', 'utf-8');
    failAdapter.setFailTrigger((sql) =>
      sql.includes('broken_syntax') ? new Error('syntax error at "broken_syntax"') : null
    );
    const brokenMm = new MigrationManager(failConn, tmpDir);
    const failSummary = await brokenMm.runPendingMigrations();
    failAdapter.setFailTrigger(null);
    assert.equal(failSummary.failed, '0003');
    const rec = failAdapter.getState().schemaMigrations.find((m) => m.version === '0003');
    assert.equal(rec?.status, 'failed');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('INT-002: End-to-end Ingestion -> Normalization -> Entity Resolution -> Bulk Enrichment -> Relational Hydration', async () => {
  const adapter = new InMemoryPostgresAdapter();
  const conn = new DatabaseConnection(
    () => ({ connectionString: 'postgres://test:secret@localhost:5432/neecap_test' }),
    () => adapter
  );
  await new MigrationManager(conn).runPendingMigrations();

  const gateway = new NeonPersistenceGateway(conn);
  assert.equal(await gateway.initializeAndVerify(), true);

  const ingestRes = await gateway.ingestRawBatch({
    sourceId: 'listenbrainz',
    batchType: 'integration_sync',
    items: [
      {
        sourceId: 'listenbrainz',
        sourceScrobbleId: 'alice:1700010000:rec-100',
        rawPayload: {
          listened_at: 1700010000,
          track_metadata: {
            track_name: 'Paranoid Android',
            artist_name: 'Radiohead',
            release_name: 'OK Computer',
            mbid_mapping: {
              recording_mbid: 'rec-100',
              artist_mbids: ['art-100'],
              release_mbid: 'rel-100',
            },
          },
        },
        listenedAtUtc: '2026-12-10T12:00:00.000Z',
      },
    ],
    checkpointAdvance: {
      provider: 'listenbrainz',
      accountKey: 'alice',
      newestTs: 1700010000,
      oldestTs: 1700010000,
      historyExhausted: false,
    },
  });

  assert.equal(ingestRes.inserted, 1);
  assert.equal(ingestRes.errors, 0);
  assert.equal(adapter.getState().rawScrobbles.length, 1);
  assert.equal(adapter.getState().normalizedScrobbles.length, 0, 'RAW ingestion must not normalize inline');
  assert.equal(adapter.getState().rawScrobbles[0].processing_status, 'Unprocessed');

  // Independent normalization step processes the stored RAW record
  const normRes = await gateway.reprocessPendingOrAllRaw({ limit: 10 });
  assert.equal(normRes.processed, 1);
  assert.equal(normRes.normalized, 1);
  assert.equal(normRes.failed, 0);
  assert.equal(adapter.getState().normalizedScrobbles.length, 1);

  const metaMap = new Map([
    [
      'rec-100',
      {
        recordingMbid: 'rec-100',
        artistMbid: 'art-100',
        releaseMbid: 'rel-100',
        releaseYear: 1997,
        mainGenre: 'Alternative Rock',
        subGenre: 'Art Rock',
        area: 'United Kingdom',
        tags: ['alternative rock', 'art rock'],
        coverArtUrl: 'https://coverartarchive.org/release/rel-100/front-250',
      },
    ],
  ]);

  const enrichedCount = await gateway.applyBulkRecordingMetadata(metaMap);
  assert.equal(enrichedCount, 1);

  const hydrated = await gateway.loadHydratedProjection();
  assert.equal(hydrated.rawScrobbles.length, 1);
  assert.equal(hydrated.rawCount, 1);
  assert.equal(hydrated.normalizedScrobbles.length, 1);
  assert.equal(hydrated.normalizedScrobbles[0].releaseYear, 1997);
  assert.equal(hydrated.normalizedScrobbles[0].mainGenre, 'Alternative Rock');
  assert.equal(hydrated.normalizedScrobbles[0].area, 'United Kingdom');
  assert.equal(hydrated.settings.syncCheckpoints?.alice?.newestTs, 1700010000);

  const lightHydrated = await gateway.loadHydratedProjection({ includeRaw: false });
  assert.equal(lightHydrated.rawScrobbles.length, 0);
  assert.equal(lightHydrated.rawCount, 1);
  assert.equal(lightHydrated.normalizedScrobbles.length, 1);
});

test('INT-003: Full Legacy Migration from real .neecap-store.json + corrupted dead-letter items, idempotent re-run, and Reconciliation', async () => {
  const realSnapshotFile = path.resolve(process.cwd(), '.neecap-store.json');
  assert.ok(fs.existsSync(realSnapshotFile), '.neecap-store.json test fixture must exist');

  const loaded = readLegacyMasterStoreFromFile('.neecap-store.json');
  assert.ok(loaded);

  // Use a realistic slice + injected corrupt rows to verify dead-letter capture + archival preservation
  const snapshot = {
    ...loaded.snapshot,
    artists: [
      ...loaded.snapshot.artists.slice(0, 20),
      { id: 'bad-artist', name: '', mbid: null, metadataStatus: 'Pending' as const },
    ],
    albums: loaded.snapshot.albums.slice(0, 20),
    tracks: loaded.snapshot.tracks.slice(0, 25),
    rawScrobbles: loaded.snapshot.rawScrobbles.slice(0, 40),
    normalizedScrobbles: [
      ...loaded.snapshot.normalizedScrobbles.slice(0, 40),
      {
        ...loaded.snapshot.normalizedScrobbles[0],
        id: 'orphan-norm-id',
        rawScrobbleId: '00000000-0000-4000-8000-000000009999',
      },
    ],
    syncJobs: loaded.snapshot.syncJobs.slice(0, 5),
    workspaces: loaded.snapshot.workspaces,
  };

  // Normalize orphan raw/norm matching: ensure first 40 normalizedScrobbles match first 40 rawScrobbles
  const rawIdSet = new Set(snapshot.rawScrobbles.map((r) => r.id));
  snapshot.normalizedScrobbles = [
    ...loaded.snapshot.normalizedScrobbles.filter((n) => rawIdSet.has(n.rawScrobbleId)),
    {
      ...loaded.snapshot.normalizedScrobbles[0],
      id: 'orphan-norm-id',
      rawScrobbleId: '00000000-0000-4000-8000-000000009999',
    },
  ];

  const adapter = new InMemoryPostgresAdapter();
  adapter.seedLegacyMasterStore(snapshot);

  const conn = new DatabaseConnection(
    () => ({ connectionString: 'postgres://test:secret@localhost:5432/neecap_test' }),
    () => adapter
  );
  await new MigrationManager(conn).runPendingMigrations();

  // Read legacy archive strictly read-only from mocked neecap_storage
  const neonLegacy = await readLegacyMasterStoreFromNeon(conn, 'master_store');
  assert.ok(neonLegacy);

  const migrator = new LegacyMigrator(conn);

  // 1. Dry-run MUST leave relational tables empty while producing full preview counts
  const dryReport = await migrator.migrateSnapshot(neonLegacy.snapshot, {
    sourceKey: 'neon:neecap_storage:master_store',
    dryRun: true,
  });
  assert.equal(dryReport.dryRun, true);
  assert.equal(dryReport.deadLetterCount, 2);
  assert.equal(adapter.getState().rawScrobbles.length, 0);

  // 2. Execute live migration
  const report1 = await migrator.migrateSnapshot(neonLegacy.snapshot, {
    sourceKey: 'neon:neecap_storage:master_store',
    dryRun: false,
  });
  assert.equal(report1.status, 'completed_with_errors');
  assert.equal(report1.deadLetterCount, 2);
  assert.equal(adapter.getState().legacyMigrationDeadLetter.length, 2);
  assert.equal(adapter.getState().neecapStorage.length, 1, 'master_store archive MUST be preserved untouched');

  // 3. Idempotent re-run must skip already migrated rows and NOT duplicate any data
  const rawCountAfterRun1 = adapter.getState().rawScrobbles.length;
  const normCountAfterRun1 = adapter.getState().normalizedScrobbles.length;
  const report2 = await migrator.migrateSnapshot(neonLegacy.snapshot, {
    sourceKey: 'neon:neecap_storage:master_store',
    dryRun: false,
  });
  assert.equal(adapter.getState().rawScrobbles.length, rawCountAfterRun1);
  assert.equal(adapter.getState().normalizedScrobbles.length, normCountAfterRun1);
  assert.ok(report2.skippedDuplicates > 0);

  // 4. Reconciliation verifies zero FK violations & explains dead-letter quarantine deltas
  const recon = await generateReconciliationReport(conn, neonLegacy.snapshot);
  assert.equal(recon.foreignKeyViolations.normalizedMissingRaw, 0);
  assert.equal(recon.foreignKeyViolations.normalizedMissingArtist, 0);
  assert.equal(recon.foreignKeyViolations.albumMissingArtist, 0);
  assert.equal(recon.foreignKeyViolations.trackMissingArtist, 0);
  assert.equal(recon.matched, true, JSON.stringify(recon, null, 2));
});
