import test from 'node:test';
import assert from 'node:assert/strict';
import { v4 as uuidv4 } from 'uuid';
import { DatabaseConnection, sanitizeDatabaseErrorMessage } from '../connection.ts';
import { MigrationManager } from '../migrationManager.ts';
import {
  ApplicationRepository,
  ListeningRepository,
  MetadataRepository,
  MusicEntityRepository,
  StorageRepository,
  SyncRepository,
  computePayloadSha256,
} from '../repositories/index.ts';
import {
  EnrichmentService,
  EntityResolutionService,
  NormalizationService,
  RawIngestionService,
} from '../services/index.ts';
import { InMemoryPostgresAdapter } from './testPostgresAdapter.ts';

async function setupMigratedDb() {
  const adapter = new InMemoryPostgresAdapter();
  const conn = new DatabaseConnection(
    () => ({ connectionString: 'postgres://test:secret@localhost:5432/neecap_test' }),
    () => adapter
  );
  const mm = new MigrationManager(conn);
  const mig = await mm.runPendingMigrations();
  assert.equal(mig.failed, null);
  return { adapter, conn };
}

test('UNIT-001: Connection credential redaction and deterministic payload hashing', () => {
  const rawErr = 'connect failed for postgres://admin:SuperSecretPass123@db.neon.tech/neecap password=AnotherSecret';
  const safe = sanitizeDatabaseErrorMessage(rawErr);
  assert.ok(!safe.includes('SuperSecretPass123'));
  assert.ok(!safe.includes('AnotherSecret'));
  assert.ok(safe.includes('***:***'));

  const h1 = computePayloadSha256({ b: 2, a: { y: 1, x: 0 } });
  const h2 = computePayloadSha256({ a: { x: 0, y: 1 }, b: 2 });
  assert.equal(h1, h2);
  assert.equal(h1.length, 64);
});

test('UNIT-002: Raw scrobble ingestion enforces idempotency (event ID vs payload hash) and payload immutability', async () => {
  const { adapter, conn } = await setupMigratedDb();
  const rawSvc = new RawIngestionService(conn);
  const listeningRepo = new ListeningRepository();

  const batch1 = await rawSvc.ingestBatch({
    sourceId: 'listenbrainz',
    batchType: 'unit_test',
    items: [
      {
        sourceId: 'listenbrainz',
        sourceEventId: 'u:1700000100:rec1',
        rawPayload: { listened_at: 1700000100, track_metadata: { track_name: 'Track A', artist_name: 'Artist A' } },
      },
      {
        sourceId: 'csv',
        sourceEventId: null,
        rawPayload: { line: '1700000200,Artist B,Track B,Album B' },
      },
    ],
  });

  assert.equal(batch1.inserted, 2);
  assert.equal(batch1.duplicates, 0);

  // Re-ingesting identical event ID & identical CSV payload hash must deduplicate without inserting duplicates
  const batch2 = await rawSvc.ingestBatch({
    sourceId: 'listenbrainz',
    batchType: 'unit_test_dup',
    items: [
      {
        sourceId: 'listenbrainz',
        sourceEventId: 'u:1700000100:rec1',
        rawPayload: { listened_at: 1700000100, track_metadata: { track_name: 'Track A', artist_name: 'Artist A' } },
      },
      {
        sourceId: 'csv',
        sourceEventId: null,
        rawPayload: { line: '1700000200,Artist B,Track B,Album B' },
      },
    ],
  });

  assert.equal(batch2.inserted, 0);
  assert.equal(batch2.duplicates, 2);
  assert.equal(adapter.getState().rawScrobbles.length, 2);

  // Verify raw_payload cannot be mutated via SQL
  await assert.rejects(
    () =>
      conn.query(`UPDATE raw_scrobbles SET raw_payload = '{}'::jsonb WHERE id = $1;`, [
        batch1.insertedRows[0].id,
      ]),
    /immutable/i
  );

  // Only operational columns may update
  await listeningRepo.updateRawOperationalStatus(conn, batch1.insertedRows[0].id, 'Error', 'temporary parse issue');
  const reloaded = await listeningRepo.getRawScrobbleById(conn, batch1.insertedRows[0].id);
  assert.equal(reloaded?.processing_status, 'Error');
  assert.deepEqual(reloaded?.raw_payload, batch1.insertedRows[0].raw_payload);
});

test('UNIT-003: Normalization runs independently from Raw ingestion, quarantines invalid items without deleting Raw, and retries', async () => {
  const { adapter, conn } = await setupMigratedDb();
  const rawSvc = new RawIngestionService(conn);
  const normSvc = new NormalizationService(conn);

  const rawBatch = await rawSvc.ingestBatch({
    sourceId: 'listenbrainz',
    batchType: 'independent_norm',
    items: [
      {
        sourceId: 'listenbrainz',
        sourceEventId: 'u:1700000300:ok',
        rawPayload: {
          listened_at: 1700000300,
          track_metadata: {
            track_name: 'Teardrop',
            artist_name: 'Massive Attack',
            release_name: 'Mezzanine',
            mbid_mapping: {
              recording_mbid: 'rec-mbid-1',
              artist_mbids: ['art-mbid-1'],
              release_mbid: 'rel-mbid-1',
            },
          },
        },
      },
      {
        sourceId: 'csv',
        sourceEventId: 'bad-row-1',
        rawPayload: {
          listened_at: 'not-a-timestamp',
          track_metadata: { track_name: '', artist_name: 'Unknown' },
        },
      },
    ],
  });

  // Raw stored permanently before normalization runs
  assert.equal(rawBatch.inserted, 2);
  assert.equal(adapter.getState().normalizedScrobbles.length, 0);

  // Run independent normalization
  const run1 = await normSvc.normalizePendingRawScrobbles();
  assert.equal(run1.processed, 2);
  assert.equal(run1.normalized, 1);
  assert.equal(run1.failed, 1);
  assert.equal(adapter.getState().rawScrobbles.length, 2, 'Failed Raw record must NEVER be deleted');

  const badRaw = adapter.getState().rawScrobbles.find((r) => r.source_event_id === 'bad-row-1')!;
  assert.equal(badRaw.processing_status, 'Error');

  // Retry failed item with override hint
  const run2 = await normSvc.normalizePendingRawScrobbles({
    statuses: ['Error'],
    hintsByRawId: new Map([
      [
        badRaw.id,
        {
          trackName: 'Recovered Track',
          artistName: 'Recovered Artist',
          listenedAtUtc: '2026-12-01T10:00:00.000Z',
          originalTimestamp: 'recovered',
        },
      ],
    ]),
  });

  assert.equal(run2.normalized, 1);
  assert.equal(run2.failed, 0);
  assert.equal(adapter.getState().normalizedScrobbles.length, 2);
});

test('UNIT-004: UUID-first entity resolution prevents conflating distinct artists sharing the same name', async () => {
  const { adapter, conn } = await setupMigratedDb();
  const entitySvc = new EntityResolutionService();

  // Create Artist 1 ("Genesis", UK prog rock) with MBID A
  const res1 = await entitySvc.resolveOrCreateArtist(conn, {
    name: 'Genesis',
    mbid: 'mbid-genesis-uk',
    areaName: 'United Kingdom',
    mainGenre: 'Progressive Rock',
  });

  // Resolve Artist 2 ("Genesis", Brazilian band) with MBID B -> MUST NOT merge with Artist 1!
  const res2 = await entitySvc.resolveOrCreateArtist(conn, {
    name: 'Genesis',
    mbid: 'mbid-genesis-br',
    areaName: 'Brazil',
    mainGenre: 'Pop',
  });

  assert.notEqual(res1.artist.id, res2.artist.id);
  assert.equal(adapter.getState().artists.length, 2);

  // Create MBID-less Artist 3 ("Nujabes") and later reconcile with an MBID
  const res3 = await entitySvc.resolveOrCreateArtist(conn, { name: 'Nujabes' });
  const res3WithMbid = await entitySvc.resolveOrCreateArtist(conn, {
    name: 'Nujabes',
    mbid: 'mbid-nujabes-jp',
    areaName: 'Japan',
  });
  assert.equal(res3WithMbid.artist.id, res3.artist.id, 'Unmapped matching artist safely links MBID');
});

test('UNIT-005: Metadata provenance honors provider priority (higher priority applies, lower priority is audited & skipped)', async () => {
  const { adapter, conn } = await setupMigratedDb();
  const entityRepo = new MusicEntityRepository();
  const metaRepo = new MetadataRepository();

  const artist = await entityRepo.createArtist(conn, {
    canonicalName: 'Radiohead',
    metadataStatus: 'Available',
  });

  // Higher priority MusicBrainz (800) writes first
  const mb = await metaRepo.recordWithProvenance(conn, {
    entityType: 'artist',
    entityId: artist.id,
    provider: 'musicbrainz',
    externalId: 'mbid-rh',
    metadataVersion: '1',
    enrichmentStatus: 'Available',
    attributes: { area: 'United Kingdom', mainGenre: 'Alternative Rock' },
  });
  assert.equal(mb.applied, true);
  assert.equal(mb.outcome, 'updated');

  // Lower priority TheAudioDB (600) MUST NOT overwrite active entity_metadata, yet logs provenance
  const tadb = await metaRepo.recordWithProvenance(conn, {
    entityType: 'artist',
    entityId: artist.id,
    provider: 'theaudiodb',
    externalId: 'tadb-rh',
    metadataVersion: '1',
    enrichmentStatus: 'Available',
    attributes: { area: 'England', mainGenre: 'Rock' },
  });
  assert.equal(tadb.applied, false);
  assert.equal(tadb.outcome, 'skipped_lower_priority');
  assert.equal(adapter.getState().metadataProvenance.length, 2);
  assert.equal(adapter.getState().entityMetadata.length, 1);
  assert.equal(adapter.getState().entityMetadata[0].active_provider, 'musicbrainz');
});

test('UNIT-006: Sync checkpoint monotonic advancement & Cloudflare R2 metadata-only storage repository', async () => {
  const { adapter, conn } = await setupMigratedDb();
  const syncRepo = new SyncRepository();
  const storageRepo = new StorageRepository();

  const cp1 = await syncRepo.advanceCheckpoint(conn, {
    provider: 'listenbrainz',
    accountKey: 'NeecapUser',
    newestTs: 1700001000,
    oldestTs: 1700000500,
    historyExhausted: false,
  });
  assert.equal(cp1.newest_ts, 1700001000);
  assert.equal(cp1.oldest_ts, 1700000500);

  // Regressive update must not shrink newestTs or increase oldestTs
  const cp2 = await syncRepo.advanceCheckpoint(conn, {
    provider: 'listenbrainz',
    accountKey: 'neecapuser',
    newestTs: 1700000800,
    oldestTs: 1700000700,
    historyExhausted: true,
  });
  assert.equal(cp2.newest_ts, 1700001000);
  assert.equal(cp2.oldest_ts, 1700000500);
  assert.equal(cp2.history_exhausted, true);

  // Reject binary payloads in storage metadata
  await assert.rejects(
    () =>
      storageRepo.registerStorageObject(conn, {
        bucket: 'neecap-media',
        objectKey: 'artists/1/thumb.jpg',
        contentType: 'image/jpeg',
        fileSize: 1024,
        checksumSha256: 'abc123',
        assetRole: 'artist_thumb',
        metadata: { base64: 'AAAA' },
      }),
    /Cloudflare R2/i
  );

  const entityId = uuidv4();
  const obj = await storageRepo.registerStorageObject(conn, {
    bucket: 'neecap-media',
    objectKey: 'artists/1/thumb.jpg',
    contentType: 'image/jpeg',
    fileSize: 20480,
    checksumSha256: 'deadbeef',
    assetRole: 'artist_thumb',
    metadata: { sourceUrl: 'https://www.theaudiodb.com/images/thumb.jpg' },
  });
  await storageRepo.linkMediaAsset(conn, {
    storageObjectId: obj.id,
    entityType: 'artist',
    entityId,
    assetRole: 'artist_thumb',
  });
  const linked = await storageRepo.listAssetsForEntity(conn, 'artist', entityId);
  assert.equal(linked.length, 1);

  // Unlinking DB reference preserves R2 storage_objects metadata (never auto-deletes R2)
  await storageRepo.unlinkAssetReferenceOnly(conn, 'artist', entityId, obj.id);
  assert.equal(adapter.getState().storageObjects.length, 1);
  assert.equal((await storageRepo.listAssetsForEntity(conn, 'artist', entityId)).length, 0);

  // Application repository workspace optimistic locking & booklet revisions
  const appRepo = new ApplicationRepository();
  const ws = await appRepo.createWorkspace(conn, { name: 'Editorial Canvas' });
  const saved = await appRepo.saveWorkspaceWithRevision(conn, ws.id, {
    name: 'Editorial Canvas v2',
    expectedVersion: 1,
    canvas: ws.canvas,
    blocks: [],
  });
  assert.equal(saved.ok, true);
  if (saved.ok) {
    assert.equal(saved.workspace.version, 2);
  }
  const revs = await appRepo.listWorkspaceRevisions(conn, ws.id);
  assert.equal(revs.length, 2);
  void EnrichmentService;
});
