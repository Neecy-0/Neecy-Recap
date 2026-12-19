import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { v4 as uuidv4 } from 'uuid';
import { DatabaseConnection } from '../connection.ts';
import { MigrationManager } from '../migrationManager.ts';
import {
  ApplicationRepository,
  APP_SETTINGS_PREFERENCES_KEY,
  ListeningRepository,
  MusicEntityRepository,
  SyncRepository,
} from '../repositories/index.ts';
import { RawRecoveryService } from '../services/rawRecoveryService.ts';
import * as services from '../services/index.ts';
import { NeonPersistenceGateway } from '../../persistence/neonPersistenceGateway.ts';
import { PersistenceStore } from '../../persistence/store.ts';
import {
  assertRawArchiveDeletionBlocked,
  assertRawArchiveUpdateAllowed,
  RawArchivePolicyError,
  RAW_ARCHIVE_IMMUTABLE_COLUMNS,
  RAW_ARCHIVE_OPERATIONAL_COLUMNS,
} from '../rawArchivePolicy.ts';
import {
  ExternalEntityIdentityError,
  resolveExternalEntityTargetTable,
  validateExternalEntityLinkShape,
} from '../externalEntityPolicy.ts';
import type { RawScrobbleRow } from '../types.ts';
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

function listSourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (full.includes(`${path.sep}__tests__`)) continue;
    if (entry.isDirectory()) out.push(...listSourceFiles(full));
    else if (/\.(ts|tsx)$/.test(entry.name)) out.push(full);
  }
  return out;
}

function runtimeSourceFiles(): string[] {
  const root = process.cwd();
  const serverRoot = path.join(root, 'src', 'server');
  const files = [
    path.join(root, 'server.ts'),
    path.join(serverRoot, 'app.ts'),
    ...listSourceFiles(path.join(root, 'src', 'shared')),
    ...listSourceFiles(path.join(root, 'src', 'client', 'lib')),
  ];
  for (const rel of ['db/repositories', 'db/services', 'persistence', 'integrations', 'domain']) {
    files.push(...listSourceFiles(path.join(serverRoot, rel)));
  }
  for (const name of [
    'connection.ts',
    'transaction.ts',
    'rawArchivePolicy.ts',
    'externalEntityPolicy.ts',
    'types.ts',
  ]) {
    files.push(path.join(serverRoot, 'db', name));
  }
  return files.filter((f) => fs.existsSync(f));
}

function stripComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');
}

function fakeGateway() {
  return {
    isConfigured: () => true,
    isConnected: () => false,
    initializeAndVerify: async () => false,
    getHealthStatus: () => ({
      configured: true,
      connected: false,
      transport: 'custom_adapter',
      mode: 'neon_relational',
      lastCheckedAt: null,
      lastWriteAt: null,
      appliedMigrationVersions: [],
      pendingMigrationVersions: [],
      error: null,
    }),
  } as unknown as NeonPersistenceGateway;
}

test('FINAL-001: App settings are stored and read strictly through app_settings key/value (app_preferences)', async () => {
  const { adapter, conn } = await setupMigratedDb();
  const appRepo = new ApplicationRepository();

  // Empty table: defaults are returned without any legacy column fallback
  const initial = await appRepo.getSettings(conn);
  assert.equal(initial.listenbrainzUsername, process.env.LISTENBRAINZ_USERNAME ?? '');
  assert.equal(initial.lastSyncAt, null);
  assert.equal(initial.autoEnrichOnSync, false);
  assert.deepEqual(initial.syncCheckpoints, {});

  // First save inserts the key/value row
  const settings = {
    listenbrainzUsername: 'neecap_listener',
    lastSyncAt: '2026-12-18T10:00:00.000Z',
    autoEnrichOnSync: true,
    syncCheckpoints: {
      neecap_listener: {
        username: 'neecap_listener',
        newestTs: 1700001000,
        oldestTs: 1700000100,
        historyExhausted: false,
        updatedAt: '2026-12-18T10:00:00.000Z',
      },
    },
  };
  await appRepo.saveSettings(conn, settings);

  const rows = adapter.getState().appSettings;
  assert.equal(rows.length, 1);
  assert.equal(rows[0].key, APP_SETTINGS_PREFERENCES_KEY);
  assert.deepEqual(rows[0].value, settings, 'JSON shape and value types are preserved');

  // A row that only looks like the legacy column layout must never be read as settings
  adapter.getState().appSettings.push({
    key: 'legacy_shape_row',
    value: {
      listenbrainz_username: 'legacy_wrong_user',
      last_sync_at: '2020-01-01T00:00:00.000Z',
      auto_enrich_on_sync: true,
    },
    updated_at: '2020-01-01T00:00:00.000Z',
  });

  const loaded = await appRepo.getSettings(conn);
  assert.equal(loaded.listenbrainzUsername, 'neecap_listener');
  assert.equal(loaded.lastSyncAt, '2026-12-18T10:00:00.000Z');
  assert.equal(loaded.autoEnrichOnSync, true);
  assert.equal(loaded.syncCheckpoints?.neecap_listener.newestTs, 1700001000);

  // Update path only touches the app_preferences row; the unrelated row stays untouched
  await appRepo.saveSettings(conn, { ...settings, autoEnrichOnSync: false });
  const after = adapter.getState().appSettings;
  assert.equal(after.length, 2);
  const prefsRow = after.find((r) => r.key === APP_SETTINGS_PREFERENCES_KEY);
  assert.equal((prefsRow?.value as { autoEnrichOnSync: boolean }).autoEnrichOnSync, false);
  assert.equal(after.filter((r) => r.key === APP_SETTINGS_PREFERENCES_KEY).length, 1);
});

test('FINAL-002: ListenBrainz configuration and sync checkpoints keep working via key-value settings and sync_checkpoints', async () => {
  const { adapter, conn } = await setupMigratedDb();
  const gateway = new NeonPersistenceGateway(conn);

  const saved = await gateway.updateSettings({
    listenbrainzUsername: 'NeecapUser',
    lastSyncAt: null,
    autoEnrichOnSync: true,
    syncCheckpoints: {},
  });
  assert.equal(saved.listenbrainzUsername, 'NeecapUser');
  assert.equal(adapter.getState().appSettings[0].key, 'app_preferences');

  // Sync batch ingestion advances the relational checkpoint atomically with Raw persistence
  const ingest = await gateway.ingestRawBatch({
    sourceId: 'listenbrainz',
    batchType: 'listenbrainz_forward_sync',
    items: [
      {
        sourceId: 'listenbrainz',
        sourceScrobbleId: 'neecapuser:1700001500:rec-1',
        rawPayload: {
          listened_at: 1700001500,
          track_metadata: { track_name: 'Teardrop', artist_name: 'Massive Attack' },
        },
        trackName: 'Teardrop',
        artistName: 'Massive Attack',
        albumName: 'Mezzanine',
        listenedAtUtc: '2023-11-14T22:25:00.000Z',
        originalTimestamp: '1700001500',
      },
    ],
    checkpointAdvance: {
      provider: 'listenbrainz',
      accountKey: 'NeecapUser',
      newestTs: 1700001500,
      oldestTs: 1700001500,
    },
  });
  assert.equal(ingest.inserted, 1);
  assert.equal(ingest.errors, 0);
  assert.equal(adapter.getState().normalizedScrobbles.length, 0);

  await gateway.updateSettings({ ...saved, lastSyncAt: '2026-12-18T11:00:00.000Z' });

  const projection = await gateway.loadHydratedProjection();
  assert.equal(projection.settings.listenbrainzUsername, 'NeecapUser');
  assert.equal(projection.settings.lastSyncAt, '2026-12-18T11:00:00.000Z');
  assert.equal(projection.settings.autoEnrichOnSync, true);
  const checkpointKey = 'neecapuser';
  assert.equal(projection.settings.syncCheckpoints?.[checkpointKey]?.newestTs, 1700001500);
  assert.equal(projection.settings.syncCheckpoints?.[checkpointKey]?.oldestTs, 1700001500);
  assert.equal(adapter.getState().syncCheckpoints.length, 1);
  assert.equal(adapter.getState().syncCheckpoints[0].account_key, checkpointKey);

  // A later settings save must not erase the checkpoint stored in sync_checkpoints
  await gateway.updateSettings({ ...projection.settings, syncCheckpoints: {} });
  const reloaded = await gateway.loadHydratedProjection();
  assert.equal(reloaded.settings.syncCheckpoints?.[checkpointKey]?.newestTs, 1700001500);
});

test('FINAL-003: Raw scrobbles cannot be deleted through application services and no production code deletes Raw', async () => {
  // Policy guard always refuses
  assert.throws(() => assertRawArchiveDeletionBlocked(), RawArchivePolicyError);
  assert.throws(() => assertRawArchiveDeletionBlocked('delete'), /permanent source archive/i);

  // Persistence gateway refuses regardless of environment flags or explicit approval
  const store = new PersistenceStore(fakeGateway());
  assert.throws(
    () => store.clearListeningData('DELETE_RAW_AND_NORMALIZED'),
    /permanent source archive/i
  );
  assert.equal((new ListeningRepository() as unknown as Record<string, unknown>).deleteRawScrobble, undefined);

  // No DELETE / TRUNCATE against raw_scrobbles exists anywhere in server code
  const offenders: string[] = [];
  for (const file of listSourceFiles(path.join(process.cwd(), 'src', 'server'))) {
    const code = stripComments(fs.readFileSync(file, 'utf-8'));
    if (/DELETE\s+FROM\s+raw_scrobbles/i.test(code) || /TRUNCATE[^;]*raw_scrobbles/i.test(code)) {
      offenders.push(path.relative(process.cwd(), file));
    }
  }
  assert.deepEqual(offenders, []);
});

test('FINAL-004: Raw source fields are immutable and only operational columns may change', async () => {
  const { adapter, conn } = await setupMigratedDb();
  const rawSvc = new services.RawIngestionService(conn);
  const listeningRepo = new ListeningRepository();

  assert.deepEqual(
    [...RAW_ARCHIVE_IMMUTABLE_COLUMNS],
    ['id', 'raw_payload', 'source_id', 'source_event_id', 'payload_hash', 'received_at']
  );
  for (const immutable of RAW_ARCHIVE_IMMUTABLE_COLUMNS) {
    assert.throws(() => assertRawArchiveUpdateAllowed([immutable]), RawArchivePolicyError);
  }
  assert.doesNotThrow(() => assertRawArchiveUpdateAllowed([...RAW_ARCHIVE_OPERATIONAL_COLUMNS]));
  assert.throws(() => assertRawArchiveUpdateAllowed([]), RawArchivePolicyError);

  const batch = await rawSvc.ingestBatch({
    sourceId: 'listenbrainz',
    batchType: 'finalization_raw',
    items: [
      {
        sourceId: 'listenbrainz',
        sourceEventId: 'final:1700000100:rec1',
        rawPayload: {
          listened_at: 1700000100,
          track_metadata: { track_name: 'Track A', artist_name: 'Artist A' },
        },
      },
    ],
  });
  const original = batch.insertedRows[0];
  const attemptsBefore = original.normalization_attempts;
  const frozen = {
    id: original.id,
    raw_payload: JSON.stringify(original.raw_payload),
    source_id: original.source_id,
    source_event_id: original.source_event_id,
    payload_hash: original.payload_hash,
    received_at: String(original.received_at),
  };

  await listeningRepo.updateRawOperationalStatus(conn, original.id, 'Error', 'transient');
  await listeningRepo.updateRawOperationalStatus(conn, original.id, 'Normalized', null);

  const after = await listeningRepo.getRawScrobbleById(conn, original.id);
  assert.ok(after);
  assert.equal(after.id, frozen.id);
  assert.equal(JSON.stringify(after.raw_payload), frozen.raw_payload);
  assert.equal(after.source_id, frozen.source_id);
  assert.equal(after.source_event_id, frozen.source_event_id);
  assert.equal(after.payload_hash, frozen.payload_hash);
  assert.equal(String(after.received_at), frozen.received_at);
  assert.equal(after.processing_status, 'Normalized');
  assert.equal(after.normalization_attempts, attemptsBefore + 2);

  // Database trigger still rejects direct mutation of source fields
  await assert.rejects(
    () =>
      conn.query(`UPDATE raw_scrobbles SET source_id = 'csv' WHERE id = $1;`, [original.id]),
    /immutable/i
  );
  await assert.rejects(
    () =>
      conn.query(`UPDATE raw_scrobbles SET payload_hash = 'tampered' WHERE id = $1;`, [original.id]),
    /immutable/i
  );
  assert.equal(adapter.getState().rawScrobbles.length, 1);
});

test('FINAL-005: Normalized stays linked to Raw and recovery/re-normalization are idempotent', async () => {
  const { adapter, conn } = await setupMigratedDb();
  const rawSvc = new services.RawIngestionService(conn);
  const normSvc = new services.NormalizationService(conn);
  const recoverySvc = new RawRecoveryService(conn);

  const batch = await rawSvc.ingestBatch({
    sourceId: 'listenbrainz',
    batchType: 'finalization_rel',
    items: [
      {
        sourceId: 'listenbrainz',
        sourceEventId: 'final:1700000300:a',
        rawPayload: {
          listened_at: 1700000300,
          track_metadata: { track_name: 'Teardrop', artist_name: 'Massive Attack', release_name: 'Mezzanine' },
        },
      },
      {
        sourceId: 'listenbrainz',
        sourceEventId: 'final:1700000400:b',
        rawPayload: {
          listened_at: 1700000400,
          track_metadata: { track_name: 'Angel', artist_name: 'Massive Attack', release_name: 'Mezzanine' },
        },
      },
    ],
  });
  const [rawA, rawB] = batch.insertedRows;

  const first = await normSvc.normalizePendingRawScrobbles();
  assert.equal(first.normalized, 2);
  const normBefore = adapter.getState().normalizedScrobbles.map((n) => ({
    id: n.id,
    raw_scrobble_id: n.raw_scrobble_id,
  }));
  assert.equal(normBefore.length, 2);
  assert.notEqual(normBefore[0].raw_scrobble_id, normBefore[1].raw_scrobble_id);

  // Re-normalize everything with a new normalization version: same Normalized rows, same Raw link
  const reprocess = await normSvc.normalizePendingRawScrobbles({
    reprocessAll: true,
    normalizationVersion: 'norm-v2.1-test',
  });
  assert.equal(reprocess.normalized, 2);

  const normAfter = adapter.getState().normalizedScrobbles;
  assert.equal(normAfter.length, 2, 're-normalization must not create duplicate normalized rows');
  for (const before of normBefore) {
    const match = normAfter.find((n) => n.id === before.id);
    assert.ok(match, 'normalized row identity is preserved across re-normalization');
    assert.equal(match?.raw_scrobble_id, before.raw_scrobble_id);
    assert.equal(match?.normalization_version, 'norm-v2.1-test');
  }
  assert.equal(adapter.getState().rawScrobbles.length, 2, 'Raw rows are never removed');
  assert.equal(adapter.getState().rawScrobbles[0].id, rawA.id);
  assert.equal(adapter.getState().rawScrobbles[1].id, rawB.id);

  // Simulate an unmatched Raw row (normalized missing) to exercise recovery idempotency
  const normalizedState = adapter.getState().normalizedScrobbles;
  const removedIndex = normalizedState.findIndex((n) => n.raw_scrobble_id === rawB.id);
  assert.ok(removedIndex >= 0);
  normalizedState.splice(removedIndex, 1);
  const rawImmutableSnapshot = () => {
    const row = adapter.getState().rawScrobbles.find((r: RawScrobbleRow) => r.id === rawB.id);
    assert.ok(row);
    return JSON.stringify({
      id: row.id,
      raw_payload: row.raw_payload,
      source_id: row.source_id,
      source_event_id: row.source_event_id,
      payload_hash: row.payload_hash,
      received_at: row.received_at,
    });
  };
  const rawBeforeRecovery = rawImmutableSnapshot();

  const dry = await recoverySvc.recoverUnmatchedRawScrobbles({ dryRun: true });
  assert.equal(dry.dryRun, true);
  assert.equal(dry.simulation.wouldRecoverCount, 1);
  assert.equal(adapter.getState().normalizedScrobbles.length, 1, 'dry-run must not persist anything');

  const live1 = await recoverySvc.recoverUnmatchedRawScrobbles({ dryRun: false });
  assert.equal(live1.recoveredCount, 1);
  assert.equal(live1.rawTotalBefore, 2);
  assert.equal(live1.rawTotalAfter, 2);
  assert.equal(live1.remainingUnmatchedCount, 0);
  const restored = adapter.getState().normalizedScrobbles.find((n) => n.raw_scrobble_id === rawB.id);
  assert.ok(restored, 'recovered Normalized row points at the same Raw id');
  assert.equal(restored?.raw_scrobble_id, rawB.id);
  assert.equal(adapter.getState().normalizedScrobbles.filter((n) => n.raw_scrobble_id === rawB.id).length, 1);

  // Second recovery pass is a no-op
  const live2 = await recoverySvc.recoverUnmatchedRawScrobbles({ dryRun: false });
  assert.equal(live2.inspectedCount, 0);
  assert.equal(live2.recoveredCount, 0);
  assert.equal(live2.failedCount, 0);
  assert.equal(live2.rawTotalAfter, 2);
  assert.equal(adapter.getState().normalizedScrobbles.length, 2);
  assert.equal(
    rawImmutableSnapshot(),
    rawBeforeRecovery,
    'Raw identity and payload are untouched by recovery'
  );
});

test('FINAL-006: External entity IDs validate entity_type, internal UUID and target row before insert/update', async () => {
  const { adapter, conn } = await setupMigratedDb();
  const entityRepo = new MusicEntityRepository();

  const artist = await entityRepo.createArtist(conn, { canonicalName: 'Massive Attack', metadataStatus: 'Available' });
  const otherArtist = await entityRepo.createArtist(conn, { canonicalName: 'Portishead', metadataStatus: 'Available' });
  const album = await entityRepo.createAlbum(conn, { title: 'Mezzanine', artistId: artist.id, metadataStatus: 'Available' });
  const track = await entityRepo.createTrack(conn, {
    title: 'Teardrop',
    artistId: artist.id,
    albumId: album.id,
    metadataStatus: 'Available',
  });

  // Target-table mapping reflects actual schema usage (no recordings/releases/release_groups tables)
  assert.equal(resolveExternalEntityTargetTable('artist'), 'artists');
  assert.equal(resolveExternalEntityTargetTable('album'), 'albums');
  assert.equal(resolveExternalEntityTargetTable('track'), 'tracks');
  assert.equal(resolveExternalEntityTargetTable('release'), 'albums');
  assert.equal(resolveExternalEntityTargetTable('recording'), 'tracks');
  assert.throws(() => resolveExternalEntityTargetTable('release_group'), ExternalEntityIdentityError);

  // Valid links
  const artistLink = await entityRepo.linkExternalId(conn, {
    provider: 'musicbrainz',
    entityType: 'artist',
    externalId: 'mbid-artist-ma',
    entityUuid: artist.id,
  });
  const albumLink = await entityRepo.linkExternalId(conn, {
    provider: 'musicbrainz',
    entityType: 'album',
    externalId: 'mbid-album-mezzanine',
    entityUuid: album.id,
  });
  const trackLink = await entityRepo.linkExternalId(conn, {
    provider: 'musicbrainz',
    entityType: 'track',
    externalId: 'mbid-track-teardrop',
    entityUuid: track.id,
  });
  const releaseLink = await entityRepo.linkExternalId(conn, {
    provider: 'musicbrainz',
    entityType: 'release',
    externalId: 'mbid-release-mezzanine',
    entityUuid: album.id,
  });
  const recordingLink = await entityRepo.linkExternalId(conn, {
    provider: 'musicbrainz',
    entityType: 'recording',
    externalId: 'mbid-recording-teardrop',
    entityUuid: track.id,
  });

  assert.equal(artistLink.entity_uuid, artist.id);
  assert.equal(albumLink.entity_uuid, album.id);
  assert.equal(trackLink.entity_uuid, track.id);
  assert.equal(releaseLink.entity_uuid, album.id);
  assert.equal(recordingLink.entity_uuid, track.id);

  // Rejects provider IDs or non-UUID values placed into entity_uuid
  await assert.rejects(
    () =>
      entityRepo.linkExternalId(conn, {
        provider: 'musicbrainz',
        entityType: 'artist',
        externalId: 'mbid-artist-x',
        entityUuid: 'mbid-artist-x',
      }),
    ExternalEntityIdentityError
  );
  assert.throws(
    () => validateExternalEntityLinkShape({ entityType: 'artist', externalId: artist.id, entityUuid: artist.id }),
    /cannot be mixed/i
  );

  // Rejects a UUID that belongs to a different entity type (album id used as an artist)
  await assert.rejects(
    () =>
      entityRepo.linkExternalId(conn, {
        provider: 'musicbrainz',
        entityType: 'artist',
        externalId: 'mbid-artist-wrong-target',
        entityUuid: album.id,
      }),
    /does not reference an existing artists row/i
  );

  // Rejects a UUID that does not exist in any entity table
  await assert.rejects(
    () =>
      entityRepo.linkExternalId(conn, {
        provider: 'musicbrainz',
        entityType: 'recording',
        externalId: 'mbid-recording-ghost',
        entityUuid: uuidv4(),
      }),
    /does not reference an existing tracks row/i
  );

  // release_group has no internal target table in the Neon schema
  await assert.rejects(
    () =>
      entityRepo.linkExternalId(conn, {
        provider: 'musicbrainz',
        entityType: 'release_group',
        externalId: 'mbid-rg-1',
        entityUuid: album.id,
      }),
    /release_group/i
  );

  // Re-linking the same external ID to another entity must not rewrite the stored identity
  await entityRepo.linkExternalId(conn, {
    provider: 'musicbrainz',
    entityType: 'artist',
    externalId: 'mbid-artist-ma',
    entityUuid: otherArtist.id,
  });
  const stored = adapter
    .getState()
    .externalEntityIds.find((e) => e.provider === 'musicbrainz' && e.external_id === 'mbid-artist-ma');
  assert.equal(stored?.entity_uuid, artist.id, 'stored external identity is not silently reassigned');
  assert.equal(
    adapter.getState().externalEntityIds.length,
    5,
    'rejected links never reach the table'
  );
});

test('FINAL-007: Operational code has no master_store, neecap_storage or legacy app_settings column fallback', () => {
  const forbiddenTokens = [
    'master_store',
    'neecap_storage',
    'listenbrainz_username',
    'last_sync_at',
    'auto_enrich_on_sync',
    'ALLOW_RAW_LISTENING_DELETE',
  ];

  const offenders: Array<{ file: string; token: string }> = [];
  for (const file of runtimeSourceFiles()) {
    const code = stripComments(fs.readFileSync(file, 'utf-8'));
    for (const token of forbiddenTokens) {
      if (code.includes(token)) {
        offenders.push({ file: path.relative(process.cwd(), file), token });
      }
    }
  }
  assert.deepEqual(offenders, []);

  // Sanity check: the scanner does see the retained, read-only historical migration tooling
  const legacyReader = fs.readFileSync(
    path.join(process.cwd(), 'src', 'server', 'db', 'legacy', 'legacyMasterStoreReader.ts'),
    'utf-8'
  );
  assert.ok(legacyReader.includes('neecap_storage'));
  assert.ok(legacyReader.includes('master_store'));
  assert.ok(
    !/INSERT\s+INTO\s+neecap_storage|UPDATE\s+neecap_storage|DELETE\s+FROM\s+neecap_storage/i.test(
      stripComments(legacyReader)
    ),
    'historical archive reader stays strictly read-only'
  );
});

test('FINAL-008: RAW ingestion is strictly decoupled from NormalizationService and preserves incomplete source payloads', async () => {
  const { adapter, conn } = await setupMigratedDb();
  const gateway = new NeonPersistenceGateway(conn);

  // 1. Ingest a mix of complete, incomplete (missing artist/track/album/invalid timestamp), duplicate, and invalid-object items
  const incompletePayload = {
    listened_at: 'not-a-valid-date',
    track_metadata: { raw_note: 'missing artist & track & album' },
  };
  const noEventIdPayload = {
    listened_at: 1700002000,
    track_metadata: { track_name: 'Angel', artist_name: 'Massive Attack' },
  };

  const first = await gateway.ingestRawBatch({
    sourceId: 'listenbrainz',
    batchType: 'separation_test',
    items: [
      {
        sourceId: 'listenbrainz',
        sourceScrobbleId: 'sep:1',
        rawPayload: {
          listened_at: 1700001900,
          track_metadata: { track_name: 'Teardrop', artist_name: 'Massive Attack', release_name: 'Mezzanine' },
        },
        listenedAtUtc: '2023-11-14T22:31:40.000Z',
      },
      {
        sourceId: 'listenbrainz',
        sourceScrobbleId: null,
        rawPayload: incompletePayload,
        listenedAtUtc: 'not-a-valid-date',
      },
      {
        sourceId: 'listenbrainz',
        sourceScrobbleId: null,
        rawPayload: noEventIdPayload,
      },
      // Invalid non-object payload must be rejected cleanly
      {
        sourceId: 'listenbrainz',
        sourceScrobbleId: 'bad-obj',
        rawPayload: ['not', 'an', 'object'] as unknown as Record<string, unknown>,
      },
    ],
    checkpointAdvance: {
      provider: 'listenbrainz',
      accountKey: 'sep_user',
      newestTs: 1700002000,
      oldestTs: 1700001900,
    },
  });

  assert.equal(first.inserted, 3, 'valid and incomplete source objects must both be persisted to RAW');
  assert.equal(first.duplicates, 0);
  assert.equal(first.errors, 1, 'non-object payload must be rejected as RAW validation error');
  assert.equal(first.insertedIds.length, 3);
  assert.equal(adapter.getState().rawScrobbles.length, 3);
  assert.equal(adapter.getState().normalizedScrobbles.length, 0, 'no normalized_scrobbles created during RAW ingest');
  assert.equal(adapter.getState().artists.length, 0, 'no artists created during RAW ingest');
  assert.equal(adapter.getState().albums.length, 0, 'no albums created during RAW ingest');
  assert.equal(adapter.getState().tracks.length, 0, 'no tracks created during RAW ingest');
  assert.ok(adapter.getState().rawScrobbles.every((r) => r.processing_status === 'Unprocessed'));
  assert.equal(adapter.getState().syncCheckpoints[0]?.newest_ts, 1700002000);

  const storedIncomplete = adapter
    .getState()
    .rawScrobbles.find((r) => (r.raw_payload as { listened_at?: unknown }).listened_at === 'not-a-valid-date');
  assert.ok(storedIncomplete, 'incomplete payload must be preserved verbatim in raw_scrobbles');
  assert.deepEqual(storedIncomplete.raw_payload, incompletePayload);
  assert.equal(storedIncomplete.listened_at_hint, null, 'invalid timestamp hint must become null rather than failing RAW insert');

  // 2. Duplicate re-ingest (by source_event_id and by payload_hash) produces 0 new RAW rows
  const dup = await gateway.ingestRawBatch({
    sourceId: 'listenbrainz',
    batchType: 'separation_test_dup',
    items: [
      {
        sourceId: 'listenbrainz',
        sourceScrobbleId: 'sep:1',
        rawPayload: { listened_at: 1700001900 },
      },
      {
        sourceId: 'listenbrainz',
        sourceScrobbleId: null,
        rawPayload: noEventIdPayload,
      },
    ],
  });
  assert.equal(dup.inserted, 0);
  assert.equal(dup.duplicates, 2);
  assert.equal(adapter.getState().rawScrobbles.length, 3);

  // 3. Independent normalization respects batch limit (limit = 1)
  const batch1 = await gateway.reprocessPendingOrAllRaw({ limit: 1 });
  assert.equal(batch1.processed, 1);
  assert.equal(adapter.getState().rawScrobbles.filter((r) => r.processing_status === 'Unprocessed').length, 2);

  // 4. Subsequent independent invocation drains remaining pending rows (valid -> Normalized, incomplete -> Error)
  const batch2 = await gateway.reprocessPendingOrAllRaw({ limit: 10 });
  assert.equal(batch2.processed, 2);
  assert.equal(batch2.normalized, 1);
  assert.equal(batch2.failed, 1);
  assert.equal(adapter.getState().rawScrobbles.length, 3, 'failed row stays permanently in raw_scrobbles');
  assert.equal(adapter.getState().normalizedScrobbles.length, 2);
  assert.equal(
    adapter.getState().rawScrobbles.find((r) => r.id === storedIncomplete.id)?.processing_status,
    'Error'
  );

  // 5. Idempotent reprocessAll never duplicates normalized_scrobbles
  const reprocess = await gateway.reprocessPendingOrAllRaw({ reprocessAll: true, limit: 10 });
  assert.equal(reprocess.processed, 3);
  assert.equal(reprocess.normalized, 2);
  assert.equal(reprocess.failed, 1);
  assert.equal(adapter.getState().normalizedScrobbles.length, 2);

  // 6. Static separation guard: no ingestion path references NormalizationService or inline normalization
  const rawSvcSrc = stripComments(
    fs.readFileSync(path.join(process.cwd(), 'src', 'server', 'db', 'services', 'rawIngestionService.ts'), 'utf-8')
  );
  assert.equal(rawSvcSrc.includes('NormalizationService'), false);
  assert.equal(rawSvcSrc.includes('normalizePendingRawScrobbles'), false);

  const gatewaySrc = stripComments(
    fs.readFileSync(path.join(process.cwd(), 'src', 'server', 'persistence', 'neonPersistenceGateway.ts'), 'utf-8')
  );
  assert.equal(gatewaySrc.includes('ingestBatchAndNormalize'), false);
  const ingestRawBlock = gatewaySrc.slice(
    gatewaySrc.indexOf('public async ingestRawBatch('),
    gatewaySrc.indexOf('public async reprocessPendingOrAllRaw(')
  );
  assert.equal(ingestRawBlock.includes('normalizationService'), false);
  assert.equal(ingestRawBlock.includes('normalizePendingRawScrobbles'), false);

  const storeSrc = stripComments(
    fs.readFileSync(path.join(process.cwd(), 'src', 'server', 'persistence', 'store.ts'), 'utf-8')
  );
  assert.equal(storeSrc.includes('ingestBatchAndNormalize'), false);
  const localBlock = storeSrc.slice(
    storeSrc.indexOf('private ingestScrobbleBatchLocal('),
    storeSrc.indexOf('private resolveOrCreateArtistLocal(')
  );
  assert.equal(localBlock.includes('normalizedScrobbles'), false);
  assert.equal(localBlock.includes('resolveOrCreateArtistLocal'), false);

  // 7. Standalone CLI normalization entrypoint exists and delegates to store.reprocessRawScrobblesAsync
  const cliSrc = fs.readFileSync(path.join(process.cwd(), 'scripts', 'normalize-raw.ts'), 'utf-8');
  assert.ok(cliSrc.includes('store.reprocessRawScrobblesAsync'));
});
