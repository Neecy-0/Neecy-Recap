import test from 'node:test';
import assert from 'node:assert/strict';
import { v4 as uuidv4 } from 'uuid';
import { DatabaseConnection } from '../connection.ts';
import { MigrationManager } from '../migrationManager.ts';
import { ApplicationRepository, SyncRepository } from '../repositories/index.ts';
import {
  CURRENT_NORMALIZATION_VERSION,
  EnrichmentService,
  EntityResolutionService,
  NormalizationService,
  RawIngestionService,
} from '../services/index.ts';
import { InMemoryPostgresAdapter } from './testPostgresAdapter.ts';

async function setupDb() {
  const adapter = new InMemoryPostgresAdapter();
  const conn = new DatabaseConnection(
    () => ({ connectionString: 'postgres://test:secret@localhost:5432/neecap_test' }),
    () => adapter
  );
  await new MigrationManager(conn).runPendingMigrations();
  return { adapter, conn };
}

test('REC-001: Simulated Raw ingestion DB write failure rolls back BOTH Raw batch AND sync checkpoint atomically', async () => {
  const { adapter, conn } = await setupDb();
  const rawSvc = new RawIngestionService(conn);

  // Inject DB failure specifically when advancing checkpoint after raw insert
  adapter.setFailTrigger((sql) =>
    sql.includes('INSERT INTO sync_checkpoints')
      ? new Error('simulated connection drop during checkpoint advance')
      : null
  );

  await assert.rejects(
    () =>
      rawSvc.ingestBatch({
        sourceId: 'listenbrainz',
        batchType: 'atomic_checkpoint_test',
        items: [
          {
            sourceId: 'listenbrainz',
            sourceEventId: 'user:1700000900:track1',
            rawPayload: { listened_at: 1700000900, track: 'Atomic Test' },
          },
        ],
        checkpointAdvance: {
          provider: 'listenbrainz',
          accountKey: 'user',
          newestTs: 1700000900,
          oldestTs: 1700000900,
        },
      }),
    /simulated connection drop/
  );

  adapter.setFailTrigger(null);

  // Because transaction rolled back, ZERO raw rows, ZERO batches, and ZERO checkpoints were persisted!
  assert.equal(adapter.getState().rawScrobbles.length, 0);
  assert.equal(adapter.getState().syncCheckpoints.length, 0);
  assert.equal(adapter.getState().ingestionBatches.length, 0);
});

test('REC-002: Stalled sync worker lease recovery & enrichment dead-letter without starving healthy items', async () => {
  const { adapter, conn } = await setupDb();
  const syncRepo = new SyncRepository();
  const enrichSvc = new EnrichmentService(conn);

  // 1. Stalled sync job with expired lease recovers back to queued
  const job = await syncRepo.createSyncJob(conn, {
    type: 'listenbrainz_sync',
    message: 'stalled job',
    workerId: 'dead-worker-1',
  });
  const storedJob = adapter.getState().syncJobs.find((j) => j.id === job.id)!;
  storedJob.lease_expires_at = new Date(Date.now() - 60_000).toISOString();

  const recovered = await syncRepo.recoverStalledSyncJobs(conn);
  assert.equal(recovered, 1);
  assert.equal(storedJob.status, 'queued');
  assert.equal(storedJob.worker_id, null);

  // 2. Failing enrichment job must enter exponential backoff and NEVER starve healthy queued items
  const failingId = uuidv4();
  const healthyId = uuidv4();
  await enrichSvc.enqueue(conn, {
    entityType: 'track',
    entityId: failingId,
    targetProvider: 'musicbrainz',
    priority: 1,
    maxAttempts: 2,
  });
  await enrichSvc.enqueue(conn, {
    entityType: 'track',
    entityId: healthyId,
    targetProvider: 'musicbrainz',
    priority: 100,
    maxAttempts: 2,
  });

  // Claim both, fail the high-priority one
  const claim1 = await enrichSvc.claimBatch('worker-1', 1);
  assert.equal(claim1[0].entity_id, failingId);
  await enrichSvc.markFailed(claim1[0], 'worker-1', { code: 503, msg: 'upstream busy' });

  // Healthy item MUST be claimed next immediately (since failing item is deferred by next_run_at)
  const claim2 = await enrichSvc.claimBatch('worker-2', 5);
  assert.equal(claim2.length, 1);
  assert.equal(claim2[0].entity_id, healthyId);
  await enrichSvc.markSucceeded(claim2[0], 'worker-2', { ok: true });

  // Simulate backoff elapsing and failing one final time -> moves to dead_letter
  const failRowBefore = adapter.getState().enrichmentJobs.find((j) => j.id === claim1[0].id)!;
  failRowBefore.next_run_at = new Date(Date.now() - 1000).toISOString();
  const claim3 = await enrichSvc.claimBatch('worker-3', 5);
  assert.equal(claim3.length, 1);
  await enrichSvc.markFailed(claim3[0], 'worker-3', { code: 404, msg: 'permanent miss' });

  const failRowAfter = adapter.getState().enrichmentJobs.find((j) => j.id === claim1[0].id)!;
  assert.equal(failRowAfter.status, 'dead_letter');
  assert.equal(adapter.getState().enrichmentAttempts.length, 3);
});

test('REC-003: Raw reprocessing with new normalization version preserves immutable raw_payload & updates normalized_scrobbles', async () => {
  const { adapter, conn } = await setupDb();
  const rawSvc = new RawIngestionService(conn);
  const normSvc = new NormalizationService(conn);

  const rawBatch = await rawSvc.ingestBatch({
    sourceId: 'listenbrainz',
    batchType: 'reprocess_test',
    items: [
      {
        sourceId: 'listenbrainz',
        sourceEventId: 'rp:1',
        rawPayload: {
          listened_at: 1700020000,
          track_metadata: {
            track_name: 'Everything In Its Right Place',
            artist_name: 'Radiohead',
            release_name: 'Kid A',
          },
        },
      },
    ],
  });

  const v1 = await normSvc.normalizePendingRawScrobbles({
    normalizationVersion: CURRENT_NORMALIZATION_VERSION,
  });
  assert.equal(v1.normalized, 1);
  const origRawSnapshot = JSON.stringify(adapter.getState().rawScrobbles[0].raw_payload);

  const v2 = await normSvc.normalizePendingRawScrobbles({
    reprocessAll: true,
    normalizationVersion: 'norm-v2.1-reprocessed',
  });
  assert.equal(v2.normalized, 1);
  assert.equal(adapter.getState().normalizedScrobbles.length, 1);
  assert.equal(adapter.getState().normalizedScrobbles[0].normalization_version, 'norm-v2.1-reprocessed');
  assert.equal(JSON.stringify(adapter.getState().rawScrobbles[0].raw_payload), origRawSnapshot);
  void rawBatch;
});

test('CONC-001: Concurrent duplicate batch ingestion, concurrent entity creation, SKIP LOCKED job claims, and optimistic workspace locking', async () => {
  const { adapter, conn } = await setupDb();
  const rawSvc = new RawIngestionService(conn);
  const entitySvc = new EntityResolutionService();
  const enrichSvc = new EnrichmentService(conn);
  const appRepo = new ApplicationRepository();

  // 1. Concurrent identical Raw batch submissions -> strictly 1 inserted, 0 duplicates leaked
  const identicalBatch = {
    sourceId: 'listenbrainz' as const,
    batchType: 'concurrent_ingest',
    items: [
      {
        sourceId: 'listenbrainz' as const,
        sourceEventId: 'conc:1700030000:recA',
        rawPayload: { listened_at: 1700030000, track_name: 'Concurrent Track', artist_name: 'Concurrent Artist' },
      },
    ],
  };
  const [bA, bB, bC] = await Promise.all([
    rawSvc.ingestBatch(identicalBatch),
    rawSvc.ingestBatch(identicalBatch),
    rawSvc.ingestBatch(identicalBatch),
  ]);
  assert.equal(bA.inserted + bB.inserted + bC.inserted, 1);
  assert.equal(adapter.getState().rawScrobbles.length, 1);

  // 2. Concurrent entity resolution for the same artist -> strictly 1 canonical entity created
  const entityResults = await Promise.all([
    conn.withTransaction((tx) =>
      entitySvc.resolveOrCreateArtist(tx, { name: 'Boards of Canada', mbid: 'mbid-boc' })
    ),
    conn.withTransaction((tx) =>
      entitySvc.resolveOrCreateArtist(tx, { name: 'Boards of Canada', mbid: 'mbid-boc' })
    ),
    conn.withTransaction((tx) =>
      entitySvc.resolveOrCreateArtist(tx, { name: 'Boards of Canada', mbid: 'mbid-boc' })
    ),
  ]);
  const distinctArtistIds = new Set(entityResults.map((r) => r.artist.id));
  assert.equal(distinctArtistIds.size, 1);

  // 3. Concurrent enrichment worker claims -> zero overlapping claims across workers
  for (let i = 0; i < 6; i++) {
    await enrichSvc.enqueue(conn, {
      entityType: 'artist',
      entityId: uuidv4(),
      targetProvider: 'theaudiodb',
    });
  }
  const [w1Claims, w2Claims, w3Claims] = await Promise.all([
    enrichSvc.claimBatch('worker-A', 2),
    enrichSvc.claimBatch('worker-B', 2),
    enrichSvc.claimBatch('worker-C', 2),
  ]);
  const claimedIds = [...w1Claims, ...w2Claims, ...w3Claims].map((j) => j.id);
  assert.equal(claimedIds.length, 6);
  assert.equal(new Set(claimedIds).size, 6, 'SKIP LOCKED must guarantee zero duplicate job claims');

  // 4. Concurrent optimistic workspace saves -> exactly one succeeds at expectedVersion=1, the other returns 409 conflict without losing updates
  const ws = await appRepo.createWorkspace(conn, { name: 'Shared Canvas' });
  const [saveA, saveB] = await Promise.all([
    conn.withTransaction((tx) =>
      appRepo.saveWorkspaceWithRevision(tx, ws.id, {
        name: 'Edit A',
        expectedVersion: 1,
        canvas: ws.canvas,
        blocks: [],
      })
    ),
    conn.withTransaction((tx) =>
      appRepo.saveWorkspaceWithRevision(tx, ws.id, {
        name: 'Edit B',
        expectedVersion: 1,
        canvas: ws.canvas,
        blocks: [],
      })
    ),
  ]);
  const successes = [saveA, saveB].filter((r) => r.ok);
  const conflicts = [saveA, saveB].filter((r) => !r.ok && r.reason === 'conflict');
  assert.equal(successes.length, 1);
  assert.equal(conflicts.length, 1);
});

test('CONC-002: Normalization uses FOR UPDATE SKIP LOCKED so concurrent workers never claim the same raw row, and SAVEPOINT isolates SQL errors', async () => {
  const { adapter, conn } = await setupDb();
  const rawSvc = new RawIngestionService(conn);
  const normSvcA = new NormalizationService(conn);
  const normSvcB = new NormalizationService(conn);

  const items = Array.from({ length: 6 }, (_, i) => ({
    sourceId: 'listenbrainz' as const,
    sourceEventId: `norm-conc:${i}`,
    rawPayload: {
      listened_at: 1700040000 + i * 60,
      track_metadata: {
        track_name: `Track ${i}`,
        artist_name: `Artist ${i % 2}`,
      },
    },
  }));
  const batch = await rawSvc.ingestBatch({
    sourceId: 'listenbrainz',
    batchType: 'concurrent_norm',
    items,
  });
  assert.equal(batch.inserted, 6);

  // 1. Explicit row-lock test: row 0 is locked by another transaction -> SKIP LOCKED skips it
  const releaseRow0 = adapter.lockRawRowForTest(batch.insertedRows[0].id);
  const whileLocked = await normSvcA.normalizePendingRawScrobbles({ limit: 1 });
  assert.equal(whileLocked.processed, 1);
  assert.equal(whileLocked.normalized, 1);
  assert.notEqual(
    whileLocked.normalizedRows[0].raw_scrobble_id,
    batch.insertedRows[0].id,
    'SKIP LOCKED must skip row locked by another transaction'
  );
  releaseRow0();

  // 2. Concurrent normalizers drain the remaining 5 rows with zero overlap
  const [runA, runB] = await Promise.all([
    normSvcA.normalizePendingRawScrobbles({ limit: 10 }),
    normSvcB.normalizePendingRawScrobbles({ limit: 10 }),
  ]);
  assert.equal(runA.processed + runB.processed, 5);
  assert.equal(runA.normalized + runB.normalized, 5);
  assert.equal(runA.failed + runB.failed, 0);
  assert.equal(adapter.getState().normalizedScrobbles.length, 6);
  for (const raw of adapter.getState().rawScrobbles) {
    assert.equal(raw.processing_status, 'Normalized');
    assert.equal(raw.normalization_attempts, 1, 'each raw row must be processed strictly once');
  }

  // 3. SAVEPOINT isolation: a SQL error inside normalization still records processing_status = 'Error'
  const errBatch = await rawSvc.ingestBatch({
    sourceId: 'listenbrainz',
    batchType: 'savepoint_err',
    items: [
      {
        sourceId: 'listenbrainz',
        sourceEventId: 'norm-err:1',
        rawPayload: {
          listened_at: 1700050000,
          track_metadata: { track_name: 'Boom Track', artist_name: 'Boom Artist' },
        },
      },
    ],
  });
  adapter.setFailTrigger((sql) =>
    sql.includes('INSERT INTO normalized_scrobbles') ? new Error('simulated normalized write failure') : null
  );
  const failRun = await normSvcA.normalizePendingRawScrobbles({ limit: 5 });
  adapter.setFailTrigger(null);

  assert.equal(failRun.processed, 1);
  assert.equal(failRun.normalized, 0);
  assert.equal(failRun.failed, 1);
  const errRow = adapter.getState().rawScrobbles.find((r) => r.id === errBatch.insertedRows[0].id)!;
  assert.equal(errRow.processing_status, 'Error');
  assert.match(String(errRow.last_error), /simulated normalized write failure/);
  assert.equal(errRow.normalization_attempts, 1);

  // Subsequent invocation retries and recovers the failed row cleanly
  const retryRun = await normSvcA.normalizePendingRawScrobbles({ limit: 5 });
  assert.equal(retryRun.normalized, 1);
  assert.equal(retryRun.failed, 0);
  const retriedRow = adapter.getState().rawScrobbles.find((r) => r.id === errBatch.insertedRows[0].id)!;
  assert.equal(retriedRow.processing_status, 'Normalized');
  assert.equal(retriedRow.normalization_attempts, 2);
});
