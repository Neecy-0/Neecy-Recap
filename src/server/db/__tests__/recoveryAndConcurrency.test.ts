import test from 'node:test';
import assert from 'node:assert/strict';
import { v4 as uuidv4 } from 'uuid';
import { DatabaseConnection } from '../connection.ts';
import { MigrationManager } from '../migrationManager.ts';
import { ApplicationRepository, MusicEntityRepository, SyncRepository } from '../repositories/index.ts';
import {
  CURRENT_NORMALIZATION_VERSION,
  EnrichmentService,
  EntityResolutionService,
  NormalizationService,
  RawIngestionService,
} from '../services/index.ts';
import { LegacyMigrator } from '../legacy/legacyMigrator.ts';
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

test('TRACK-RACE-001: resolveOrCreateTrack adopts winning track when linkExternalId conflicts on recording MBID', async () => {
  const { adapter, conn } = await setupDb();
  const entityRepo = new MusicEntityRepository();
  const entitySvc = new EntityResolutionService(entityRepo);

  const { artist } = await entitySvc.resolveOrCreateArtist(conn, {
    name: 'Queen',
    mbid: '0383dadf-2a4e-4d10-a46a-e9e041da8eb3',
  });
  const recordingMbid = 'b107f66c-42d2-4d2e-8354-5ed0eef7858a';

  // 1. Concurrent resolveOrCreateTrack for same MBID -> strictly 1 canonical track row
  const concResults = await Promise.all([
    conn.withTransaction((tx) =>
      entitySvc.resolveOrCreateTrack(tx, {
        title: 'Under Pressure',
        artistId: artist.id,
        albumId: null,
        recordingMbid,
      })
    ),
    conn.withTransaction((tx) =>
      entitySvc.resolveOrCreateTrack(tx, {
        title: 'Under Pressure',
        artistId: artist.id,
        albumId: null,
        recordingMbid,
      })
    ),
    conn.withTransaction((tx) =>
      entitySvc.resolveOrCreateTrack(tx, {
        title: 'Under Pressure',
        artistId: artist.id,
        albumId: null,
        recordingMbid,
      })
    ),
  ]);
  assert.equal(new Set(concResults.map((r) => r.track.id)).size, 1);
  assert.equal(adapter.getState().tracks.length, 1);
  const winner = concResults[0].track;
  const winnerLink = adapter
    .getState()
    .externalEntityIds.find((e) => e.entity_type === 'recording' && e.external_id === recordingMbid)!;
  const winnerLinkUpdatedAt = winnerLink.updated_at;

  // 2. Simulated READ COMMITTED race after createTrack: lookup misses, linkExternalId hits winner
  const origFindByExt = entityRepo.findEntityUuidByExternalId.bind(entityRepo);
  const origFindByTitle = entityRepo.findTracksByArtistAndTitle.bind(entityRepo);
  entityRepo.findEntityUuidByExternalId = async () => null;
  entityRepo.findTracksByArtistAndTitle = async () => [];
  try {
    const raceCreated = await conn.withTransaction((tx) =>
      entitySvc.resolveOrCreateTrack(tx, {
        title: 'Under Pressure',
        artistId: artist.id,
        albumId: null,
        recordingMbid,
      })
    );
    assert.equal(raceCreated.track.id, winner.id, 'must return winning track on MBID conflict');
    assert.equal(raceCreated.created, false);
    assert.equal(raceCreated.externalMbid, recordingMbid);
    assert.equal(adapter.getState().tracks.length, 1, 'freshly-created loser track must be removed');
    assert.equal(winnerLink.entity_uuid, winner.id);
    assert.equal(winnerLink.updated_at, winnerLinkUpdatedAt, 'conflict must not mutate winning link metadata');
  } finally {
    entityRepo.findEntityUuidByExternalId = origFindByExt;
    entityRepo.findTracksByArtistAndTitle = origFindByTitle;
  }

  // 3. Simulated race on existing unlinked matched track: return winner without deleting existing row
  const unlinkedExisting = await entityRepo.createTrack(conn, {
    title: 'Under Pressure',
    artistId: artist.id,
    albumId: null,
    metadataStatus: 'Pending',
  });
  entityRepo.findEntityUuidByExternalId = async () => null;
  entityRepo.findTracksByArtistAndTitle = async () => [unlinkedExisting];
  try {
    const raceMatched = await conn.withTransaction((tx) =>
      entitySvc.resolveOrCreateTrack(tx, {
        title: 'Under Pressure',
        artistId: artist.id,
        albumId: null,
        recordingMbid,
      })
    );
    assert.equal(raceMatched.track.id, winner.id, 'must return winning track when link conflicts');
    assert.equal(raceMatched.created, false);
    assert.ok(
      adapter.getState().tracks.some((t) => t.id === unlinkedExisting.id),
      'pre-existing unlinked track must not be deleted on conflict'
    );
  } finally {
    entityRepo.findEntityUuidByExternalId = origFindByExt;
    entityRepo.findTracksByArtistAndTitle = origFindByTitle;
  }
});

test('TRACK-LOCK-001: resolveOrCreateTrack acquires deterministic advisory locks before lookup', async () => {
  const { conn } = await setupDb();
  const entityRepo = new MusicEntityRepository();
  const entitySvc = new EntityResolutionService(entityRepo);

  const { artist } = await entitySvc.resolveOrCreateArtist(conn, {
    name: 'Pearl Jam',
    mbid: '83b9cbe7-9857-49e2-ab8e-b57b01038103',
  });

  const events: string[] = [];
  const origLock = entityRepo.acquireTransactionLock.bind(entityRepo);
  const origFindByExt = entityRepo.findEntityUuidByExternalId.bind(entityRepo);
  const origFindByTitle = entityRepo.findTracksByArtistAndTitle.bind(entityRepo);

  entityRepo.acquireTransactionLock = async (db, key) => {
    events.push(`lock:${key}`);
    return origLock(db, key);
  };
  entityRepo.findEntityUuidByExternalId = async (db, provider, entityType, extId) => {
    events.push(`findExt:${extId}`);
    return origFindByExt(db, provider, entityType, extId);
  };
  entityRepo.findTracksByArtistAndTitle = async (db, artistId, normTitle) => {
    events.push(`findTitle:${normTitle}`);
    return origFindByTitle(db, artistId, normTitle);
  };

  try {
    const mbid = 'aa7c7010-0f95-4f9a-9d98-ef7675a091f3';
    await conn.withTransaction((tx) =>
      entitySvc.resolveOrCreateTrack(tx, {
        title: '  Yellow   Ledbetter ',
        artistId: artist.id,
        albumId: null,
        recordingMbid: mbid,
      })
    );
    assert.deepEqual(events, [
      `lock:track:mbid:musicbrainz:${mbid}`,
      `lock:track:name:${artist.id}:yellow ledbetter`,
      `findExt:${mbid}`,
      'findTitle:yellow ledbetter',
    ]);

    events.length = 0;
    await conn.withTransaction((tx) =>
      entitySvc.resolveOrCreateTrack(tx, {
        title: 'Yellow Ledbetter',
        artistId: artist.id,
        albumId: null,
        recordingMbid: null,
      })
    );
    assert.deepEqual(events, [
      `lock:track:name:${artist.id}:yellow ledbetter`,
      'findTitle:yellow ledbetter',
    ]);
  } finally {
    entityRepo.acquireTransactionLock = origLock;
    entityRepo.findEntityUuidByExternalId = origFindByExt;
    entityRepo.findTracksByArtistAndTitle = origFindByTitle;
  }
});

test('LEGACY-TRACK-001: LegacyMigrator reuses existing (artist_id, normalized_title) track when MBID is null and keeps distinct MBIDs separate', async () => {
  const { adapter, conn } = await setupDb();
  const entityRepo = new MusicEntityRepository();
  const migrator = new LegacyMigrator(conn, entityRepo);

  const artistId = uuidv4();
  const existingTrackId = uuidv4();
  const existingMbid = '107af096-2c44-4c6e-8c1e-0f5d42aa0001';
  const otherMbid = 'b69c0eda-2c44-4c6e-8c1e-0f5d42aa0002';

  await conn.withTransaction(async (tx) => {
    await entityRepo.createArtist(tx, {
      id: artistId,
      canonicalName: 'Pearl Jam',
      metadataStatus: 'Available',
    });
    await entityRepo.createTrack(tx, {
      id: existingTrackId,
      title: 'Soldier of Love',
      artistId,
      albumId: null,
      metadataStatus: 'Available',
    });
    await entityRepo.linkExternalId(tx, {
      provider: 'musicbrainz',
      entityType: 'recording',
      externalId: existingMbid,
      entityUuid: existingTrackId,
      isPrimary: true,
    });
  });

  const unlinkedLegacyId = uuidv4();
  const distinctMbidLegacyId = uuidv4();
  const report = await migrator.migrateSnapshot({
    artists: [{ id: artistId, name: 'Pearl Jam', mbid: null, metadataStatus: 'Available' }],
    albums: [],
    tracks: [
      {
        id: unlinkedLegacyId,
        title: '  soldier   of love ',
        artistId,
        albumId: null,
        mbid: null,
        metadataStatus: 'Pending',
      },
      {
        id: distinctMbidLegacyId,
        title: 'Soldier of Love',
        artistId,
        albumId: null,
        mbid: otherMbid,
        metadataStatus: 'Available',
      },
    ],
    rawScrobbles: [],
    normalizedScrobbles: [],
    workspaces: [],
    syncJobs: [],
    settings: { listenbrainzUsername: 'tester', lastSyncAt: null, autoEnrichOnSync: false, syncCheckpoints: {} },
  });

  assert.equal(report.deadLetterCount, 0);
  // Only the distinct-MBID track is created; the MBID-less duplicate reuses existingTrackId.
  assert.equal(report.migratedCounts.tracks, 1);
  assert.equal(adapter.getState().tracks.length, 2);
  assert.ok(adapter.getState().tracks.some((t) => t.id === existingTrackId));
  assert.ok(adapter.getState().tracks.some((t) => t.id === distinctMbidLegacyId));
  assert.ok(!adapter.getState().tracks.some((t) => t.id === unlinkedLegacyId));
});

test('LEGACY-TRACK-002: LegacyMigrator deletes freshly-created loser row and maps scrobble to winning entity_uuid on linkExternalId conflict', async () => {
  const { adapter, conn } = await setupDb();
  const entityRepo = new MusicEntityRepository();
  const migrator = new LegacyMigrator(conn, entityRepo);

  const artistId = uuidv4();
  const winningTrackId = uuidv4();
  const losingLegacyTrackId = uuidv4();
  const mbid = '404aa836-2c44-4c6e-8c1e-0f5d42aa0003';
  const rawId = uuidv4();
  const normId = uuidv4();

  await conn.withTransaction(async (tx) => {
    await entityRepo.createArtist(tx, {
      id: artistId,
      canonicalName: 'AC/DC',
      metadataStatus: 'Available',
    });
    await entityRepo.createTrack(tx, {
      id: winningTrackId,
      title: 'Walk All Over You',
      artistId,
      albumId: null,
      metadataStatus: 'Available',
    });
    await entityRepo.linkExternalId(tx, {
      provider: 'musicbrainz',
      entityType: 'recording',
      externalId: mbid,
      entityUuid: winningTrackId,
      isPrimary: true,
    });
  });

  // Simulate race: findEntityUuidByExternalId misses on first lookup so createTrack runs,
  // then linkExternalId returns the pre-existing winningTrackId row.
  const origFindByExt = entityRepo.findEntityUuidByExternalId.bind(entityRepo);
  let missedOnce = false;
  entityRepo.findEntityUuidByExternalId = async (db, provider, entityType, externalId) => {
    if (!missedOnce && entityType === 'recording' && externalId === mbid) {
      missedOnce = true;
      return null;
    }
    return origFindByExt(db, provider, entityType, externalId);
  };

  try {
    const report = await migrator.migrateSnapshot({
      artists: [{ id: artistId, name: 'AC/DC', mbid: null, metadataStatus: 'Available' }],
      albums: [],
      tracks: [
        {
          id: losingLegacyTrackId,
          title: 'Walk All Over You (Live)',
          artistId,
          albumId: null,
          mbid,
          metadataStatus: 'Available',
        },
      ],
      rawScrobbles: [
        {
          id: rawId,
          sourceId: 'listenbrainz',
          sourceScrobbleId: 'race-raw-1',
          rawPayload: { track_metadata: { track_name: 'Walk All Over You', artist_name: 'AC/DC' } },
          ingestedAt: '2026-12-09T12:55:46.810Z',
        },
      ],
      normalizedScrobbles: [
        {
          id: normId,
          rawScrobbleId: rawId,
          sourceId: 'listenbrainz',
          trackId: losingLegacyTrackId,
          artistId,
          albumId: null,
          trackName: 'Walk All Over You',
          artistName: 'AC/DC',
          albumName: null,
          listenedAtUtc: '2026-12-09T12:55:46.810Z',
          originalTimestamp: '2026-12-09T12:55:46.810Z',
          normalizedAt: '2026-12-09T12:55:46.810Z',
          processingStatus: 'Normalized',
          metadataStatus: 'Available',
          recordingMbid: mbid,
        },
      ],
      workspaces: [],
      syncJobs: [],
      settings: { listenbrainzUsername: 'tester', lastSyncAt: null, autoEnrichOnSync: false, syncCheckpoints: {} },
    });

    assert.equal(report.deadLetterCount, 0);
    assert.equal(report.migratedCounts.tracks, 0);
    assert.equal(report.migratedCounts.externalEntityIds, 0);
    assert.equal(adapter.getState().tracks.length, 1);
    assert.equal(adapter.getState().tracks[0].id, winningTrackId);
    assert.equal(adapter.getState().normalizedScrobbles[0].track_id, winningTrackId);
  } finally {
    entityRepo.findEntityUuidByExternalId = origFindByExt;
  }
});

test('LEGACY-TRACK-003: LegacyMigrator resolves missing/unmapped scrobble track_id safely without misattributing ambiguous MBID tracks', async () => {
  const { adapter, conn } = await setupDb();
  const entityRepo = new MusicEntityRepository();
  const migrator = new LegacyMigrator(conn, entityRepo);

  const artistId = uuidv4();
  const uniqueTrackId = uuidv4();
  const ambigTrackA = uuidv4();
  const ambigTrackB = uuidv4();
  const mbidA = 'aa7c7010-2c44-4c6e-8c1e-0f5d42aa0010';
  const mbidB = 'ef840396-2c44-4c6e-8c1e-0f5d42aa0011';

  await conn.withTransaction(async (tx) => {
    await entityRepo.createArtist(tx, {
      id: artistId,
      canonicalName: 'Pearl Jam',
      metadataStatus: 'Available',
    });
    await entityRepo.createTrack(tx, {
      id: uniqueTrackId,
      title: 'Black',
      artistId,
      albumId: null,
      metadataStatus: 'Available',
    });
    await entityRepo.createTrack(tx, {
      id: ambigTrackA,
      title: 'Yellow Ledbetter',
      artistId,
      albumId: null,
      metadataStatus: 'Available',
    });
    await entityRepo.linkExternalId(tx, {
      provider: 'musicbrainz',
      entityType: 'recording',
      externalId: mbidA,
      entityUuid: ambigTrackA,
      isPrimary: true,
    });
    await entityRepo.createTrack(tx, {
      id: ambigTrackB,
      title: 'Yellow Ledbetter',
      artistId,
      albumId: null,
      metadataStatus: 'Available',
    });
    await entityRepo.linkExternalId(tx, {
      provider: 'musicbrainz',
      entityType: 'recording',
      externalId: mbidB,
      entityUuid: ambigTrackB,
      isPrimary: true,
    });
  });

  const raw1 = uuidv4();
  const raw2 = uuidv4();
  const raw3 = uuidv4();
  const norm1 = uuidv4();
  const norm2 = uuidv4();
  const norm3 = uuidv4();

  const report = await migrator.migrateSnapshot({
    artists: [{ id: artistId, name: 'Pearl Jam', mbid: null, metadataStatus: 'Available' }],
    albums: [],
    tracks: [],
    rawScrobbles: [
      {
        id: raw1,
        sourceId: 'listenbrainz',
        sourceScrobbleId: 'fb-1',
        rawPayload: { n: 1 },
        ingestedAt: '2026-12-09T12:55:06.963Z',
      },
      {
        id: raw2,
        sourceId: 'listenbrainz',
        sourceScrobbleId: 'fb-2',
        rawPayload: { n: 2 },
        ingestedAt: '2026-12-09T12:55:07.963Z',
      },
      {
        id: raw3,
        sourceId: 'listenbrainz',
        sourceScrobbleId: 'fb-3',
        rawPayload: { n: 3 },
        ingestedAt: '2026-12-09T12:55:08.963Z',
      },
    ],
    normalizedScrobbles: [
      {
        id: norm1,
        rawScrobbleId: raw1,
        sourceId: 'listenbrainz',
        trackId: null,
        artistId,
        albumId: null,
        trackName: 'Black',
        artistName: 'Pearl Jam',
        albumName: null,
        listenedAtUtc: '2026-12-09T12:55:06.963Z',
        originalTimestamp: '2026-12-09T12:55:06.963Z',
        normalizedAt: '2026-12-09T12:55:06.963Z',
        processingStatus: 'Normalized',
        metadataStatus: 'Available',
      },
      {
        id: norm2,
        rawScrobbleId: raw2,
        sourceId: 'listenbrainz',
        trackId: 'missing-legacy-track-id',
        artistId,
        albumId: null,
        trackName: 'Yellow Ledbetter',
        artistName: 'Pearl Jam',
        albumName: null,
        listenedAtUtc: '2026-12-09T12:55:07.963Z',
        originalTimestamp: '2026-12-09T12:55:07.963Z',
        normalizedAt: '2026-12-09T12:55:07.963Z',
        processingStatus: 'Normalized',
        metadataStatus: 'Available',
        recordingMbid: mbidB,
      },
      {
        id: norm3,
        rawScrobbleId: raw3,
        sourceId: 'listenbrainz',
        trackId: null,
        artistId,
        albumId: null,
        trackName: 'Yellow Ledbetter',
        artistName: 'Pearl Jam',
        albumName: null,
        listenedAtUtc: '2026-12-09T12:55:08.963Z',
        originalTimestamp: '2026-12-09T12:55:08.963Z',
        normalizedAt: '2026-12-09T12:55:08.963Z',
        processingStatus: 'Normalized',
        metadataStatus: 'Available',
      },
    ],
    workspaces: [],
    syncJobs: [],
    settings: { listenbrainzUsername: 'tester', lastSyncAt: null, autoEnrichOnSync: false, syncCheckpoints: {} },
  });

  assert.equal(report.deadLetterCount, 0);
  const byId = new Map(adapter.getState().normalizedScrobbles.map((r) => [r.id, r]));
  assert.equal(byId.get(norm1)?.track_id, uniqueTrackId);
  assert.equal(byId.get(norm2)?.track_id, ambigTrackB);
  assert.equal(byId.get(norm3)?.track_id, null);
  assert.equal(report.conflicts.length, 1);
  assert.equal(report.conflicts[0].domain, 'normalized_scrobble');
  assert.equal(report.conflicts[0].legacyId, norm3);
});

