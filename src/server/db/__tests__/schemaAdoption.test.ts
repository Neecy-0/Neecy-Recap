import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { v4 as uuidv4 } from 'uuid';
import { DatabaseConnection } from '../connection.ts';
import { LegacyMigrator } from '../legacy/legacyMigrator.ts';
import { readLegacyMasterStoreFromNeon } from '../legacy/legacyMasterStoreReader.ts';
import { MigrationManager } from '../migrationManager.ts';
import { SchemaReconciler } from '../schemaReconciler.ts';
import { assertLegacyMigrationGate } from '../scripts/migrateLegacy.ts';
import { RawRecoveryService } from '../services/rawRecoveryService.ts';
import { NeonPersistenceGateway } from '../../persistence/neonPersistenceGateway.ts';
import { InMemoryPostgresAdapter } from './testPostgresAdapter.ts';

function seedProductionLikeLegacyDb(options: { duplicateRawEvent?: boolean } = {}) {
  const adapter = new InMemoryPostgresAdapter();
  const state = adapter.getState();

  // 1. Legacy schema_migrations with ONLY (version, applied_at) and '001_initial_cf_neon'
  state.tables.add('schema_migrations');
  state.tableColumns['schema_migrations'] = [
    {
      column_name: 'version',
      data_type: 'character varying',
      udt_name: 'varchar',
      is_nullable: 'NO',
      column_default: null,
    },
    {
      column_name: 'applied_at',
      data_type: 'timestamp with time zone',
      udt_name: 'timestamptz',
      is_nullable: 'NO',
      column_default: 'now()',
    },
  ];
  state.schemaMigrations.push({
    version: '001_initial_cf_neon',
    applied_at: '2026-01-15T10:00:00.000Z',
  });

  // 2. Legacy raw_scrobbles (missing v2 columns like payload_hash, source_event_id, processing_status, received_at)
  state.tables.add('raw_scrobbles');
  state.tableColumns['raw_scrobbles'] = [
    { column_name: 'id', data_type: 'uuid', udt_name: 'uuid', is_nullable: 'NO', column_default: null },
    { column_name: 'source_id', data_type: 'text', udt_name: 'text', is_nullable: 'NO', column_default: null },
    { column_name: 'source_scrobble_id', data_type: 'text', udt_name: 'text', is_nullable: 'NO', column_default: null },
    { column_name: 'raw_payload', data_type: 'jsonb', udt_name: 'jsonb', is_nullable: 'NO', column_default: null },
    { column_name: 'ingested_at', data_type: 'timestamp with time zone', udt_name: 'timestamptz', is_nullable: 'NO', column_default: null },
  ];

  // 3. Legacy normalized_scrobbles (missing v2 metadata columns like release_year, area_id, tags)
  state.tables.add('normalized_scrobbles');
  state.tableColumns['normalized_scrobbles'] = [
    { column_name: 'id', data_type: 'uuid', udt_name: 'uuid', is_nullable: 'NO', column_default: null },
    { column_name: 'raw_scrobble_id', data_type: 'uuid', udt_name: 'uuid', is_nullable: 'NO', column_default: null },
    { column_name: 'source_id', data_type: 'text', udt_name: 'text', is_nullable: 'NO', column_default: null },
    { column_name: 'artist_id', data_type: 'uuid', udt_name: 'uuid', is_nullable: 'YES', column_default: null },
    { column_name: 'album_id', data_type: 'uuid', udt_name: 'uuid', is_nullable: 'YES', column_default: null },
    { column_name: 'track_id', data_type: 'uuid', udt_name: 'uuid', is_nullable: 'YES', column_default: null },
    { column_name: 'artist_name', data_type: 'text', udt_name: 'text', is_nullable: 'NO', column_default: null },
    { column_name: 'album_name', data_type: 'text', udt_name: 'text', is_nullable: 'YES', column_default: null },
    { column_name: 'track_name', data_type: 'text', udt_name: 'text', is_nullable: 'NO', column_default: null },
    { column_name: 'listened_at_utc', data_type: 'timestamp with time zone', udt_name: 'timestamptz', is_nullable: 'NO', column_default: null },
    { column_name: 'original_timestamp', data_type: 'text', udt_name: 'text', is_nullable: 'NO', column_default: null },
    { column_name: 'normalized_at', data_type: 'timestamp with time zone', udt_name: 'timestamptz', is_nullable: 'NO', column_default: 'now()' },
    { column_name: 'processing_status', data_type: 'text', udt_name: 'text', is_nullable: 'NO', column_default: "'Normalized'" },
    { column_name: 'metadata_status', data_type: 'text', udt_name: 'text', is_nullable: 'NO', column_default: "'Pending'" },
  ];

  // Seed exact counts: 3,866 raw_scrobbles and 3,824 normalized_scrobbles -> 42 unmatched raw rows
  const totalRaw = 3866;
  const matchedCount = 3824;
  for (let i = 0; i < totalRaw; i++) {
    const rawId = uuidv4();
    const isBrokenUnmatched = i >= totalRaw - 2; // 2 unparseable unmatched rows, 40 recoverable unmatched rows
    const ts = 1700000000 + i * 180;
    const legacyEventId =
      options.duplicateRawEvent && i === 1 ? 'lb:legacy:0' : `lb:legacy:${i}`;
    const ingestedAt = new Date(ts * 1000).toISOString();

    state.rawScrobbles.push({
      id: rawId,
      ingestion_batch_id: null,
      source_id: 'listenbrainz',
      source_event_id: null,
      payload_hash: '',
      raw_payload: isBrokenUnmatched
        ? { listened_at: 'bad-ts', track_metadata: { track_name: '', artist_name: '' } }
        : {
            listened_at: ts,
            track_metadata: {
              track_name: `Legacy Track ${i}`,
              artist_name: `Legacy Artist ${i % 25}`,
              release_name: `Legacy Album ${i % 50}`,
            },
          },
      received_at: '',
      listened_at_hint: null,
      processing_status: '' as never,
      normalization_attempts: 0,
      last_error: null,
      last_normalized_at: null,
    });
    state.rawLegacyFields[rawId] = {
      source_scrobble_id: legacyEventId,
      ingested_at: ingestedAt,
    };

    if (i < matchedCount) {
      state.normalizedScrobbles.push({
        id: uuidv4(),
        raw_scrobble_id: rawId,
        source_id: 'listenbrainz',
        artist_id: null,
        album_id: null,
        track_id: null,
        artist_name: `Legacy Artist ${i % 25}`,
        album_name: `Legacy Album ${i % 50}`,
        track_name: `Legacy Track ${i}`,
        listened_at_utc: ingestedAt,
        original_timestamp: String(ts),
        normalized_at: ingestedAt,
        normalization_version: 'norm-v1',
        processing_status: 'Normalized',
        metadata_status: 'Pending',
        release_year: null,
        main_genre_id: null,
        sub_genre_id: null,
        area_id: null,
        main_genre_name: null,
        sub_genre_name: null,
        area_name: null,
        tags: [],
        cover_art_url: null,
        error_message: null,
        updated_at: ingestedAt,
      });
    }
  }

  // 4. Legacy neecap_storage.master_store (~1.14 MB archive)
  const bigPadding = 'x'.repeat(1_140_000);
  adapter.seedLegacyMasterStore({
    rawScrobbles: [
      {
        id: uuidv4(),
        sourceId: 'csv',
        sourceScrobbleId: 'archive-only-1',
        rawPayload: { listened_at: 1701000000, track: 'Archive Bonus Track', artist: 'Archive Artist' },
        ingestedAt: '2026-01-10T00:00:00.000Z',
      },
    ],
    normalizedScrobbles: [],
    artists: [{ id: uuidv4(), name: 'Archive Artist', mbid: null, metadataStatus: 'Pending' }],
    albums: [],
    tracks: [],
    workspaces: [],
    syncJobs: [],
    settings: {
      listenbrainzUsername: 'neecap_archive',
      lastSyncAt: '2026-01-10T00:00:00.000Z',
      autoEnrichOnSync: false,
      syncCheckpoints: {},
      archiveBlobNote: bigPadding,
    },
  });

  const conn = new DatabaseConnection(
    () => ({ connectionString: 'postgres://test:secret@localhost:5432/neecap_prod_sim' }),
    () => adapter
  );

  return { adapter, conn };
}

test('ADOPT-001: MigrationManager handles legacy schema_migrations (version, applied_at), preserves 001_initial_cf_neon, never swallows SQL failures, and detects conflicts', async () => {
  const { adapter, conn } = seedProductionLikeLegacyDb();
  const mm = new MigrationManager(conn);

  // 1. Inspect legacy tracking without failing on missing v2 columns
  const statusBefore = await mm.getMigrationStatus();
  assert.equal(statusBefore.historyState, 'legacy_only');
  assert.equal(statusBefore.hasLegacyHistory, true);
  assert.equal(statusBefore.hasLegacyTrackingSchemaOnly, true);
  assert.equal(statusBefore.legacyRecords.length, 1);
  assert.equal(statusBefore.legacyRecords[0].version, '001_initial_cf_neon');
  assert.equal(statusBefore.legacyRecords[0].status, 'legacy_applied');
  assert.equal(statusBefore.schemaVerified, false);
  assert.deepEqual(
    statusBefore.pending.map((p) => p.version),
    ['0001', '0002'],
    'Legacy 001_initial_cf_neon must NOT falsely mark v2 migrations 0001/0002 as applied'
  );

  // Caller hinting schemaVerified=true must NEVER override legacy_only state
  const unverifiedGuard = await mm.getMigrationStatus({ schemaVerified: true });
  assert.equal(unverifiedGuard.schemaVerified, false);

  // 2. Database errors MUST NOT silently return []
  adapter.setFailTrigger((sql) =>
    sql.includes('FROM schema_migrations') ? new Error('permission denied for table schema_migrations') : null
  );
  await assert.rejects(() => mm.getAppliedMigrations(), /permission denied for table schema_migrations/);
  adapter.setFailTrigger(null);

  // 3. Refusal to run raw 0001_initial_schema.sql against existing non-empty domain tables
  const blockedRun = await mm.runPendingMigrations();
  assert.equal(blockedRun.failed, '0001');
  assert.match(blockedRun.error ?? '', /existing domain tables/i);
  assert.equal(adapter.getState().rawScrobbles.length, 3866);

  // Check that upgradeTrackingTable preserved 001_initial_cf_neon cleanly
  const afterUpgrade = await mm.inspectTrackingHistory();
  assert.equal(afterUpgrade.hasAllV2Columns, true);
  const preservedLegacy = afterUpgrade.applied.find((r) => r.version === '001_initial_cf_neon');
  assert.ok(preservedLegacy);
  assert.equal(preservedLegacy.status, 'legacy_applied');

  // 4. Version collision / checksum conflict detection
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'neecap-adopt-conflict-'));
  try {
    fs.writeFileSync(path.join(tmpDir, '001_initial_cf_neon.sql'), 'SELECT 1;', 'utf-8');
    const conflictMm = new MigrationManager(conn, tmpDir);
    const conflictStatus = await conflictMm.getMigrationStatus();
    assert.ok(
      conflictStatus.conflicts.some(
        (c) => c.version === '001_initial_cf_neon' && c.reason === 'version_conflict'
      )
    );
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('ADOPT-002: Preflight inspection, dry-run rollback, full schema adoption on 3,866 Raw / 3,824 Normalized / 42 unmatched / 1.14MB master_store', async () => {
  const { adapter, conn } = seedProductionLikeLegacyDb();
  const reconciler = new SchemaReconciler(conn);
  const gateway = new NeonPersistenceGateway(conn);

  // Gateway must reject unverified legacy-only database
  assert.equal(await gateway.initializeAndVerify(), false);
  assert.match(gateway.getHealthStatus().error ?? '', /legacy_only|pending/i);

  // Legacy migration CLI gate must block before schema reconciliation passes
  const gateBefore = await assertLegacyMigrationGate(conn);
  assert.equal(gateBefore.allowed, false);
  assert.match(gateBefore.reason ?? '', /Schema reconciliation has not passed/i);

  // 1. Preflight inspects missing objects & legacy archive read-only
  const preflight = await reconciler.inspectPreflight();
  assert.equal(preflight.readyForOperationalCutover, false);
  assert.equal(preflight.dataSnapshot.rawScrobblesCount, 3866);
  assert.equal(preflight.dataSnapshot.normalizedScrobblesCount, 3824);
  assert.equal(preflight.dataSnapshot.unmatchedRawCount, 42);
  assert.equal(preflight.backfillPlan.sourceEventIdFromSourceScrobbleId, 3866);
  assert.equal(preflight.backfillPlan.payloadHashToCompute, 3866);
  assert.equal(preflight.backfillPlan.receivedAtFromIngestedAt, 3866);
  assert.equal(preflight.legacyArchive.neecapStorageExists, true);
  assert.equal(preflight.legacyArchive.masterStoreExists, true);
  assert.ok((preflight.legacyArchive.masterStoreBytes ?? 0) > 1_100_000);
  assert.ok(preflight.missingTables.includes('artists'));
  assert.ok(preflight.missingTables.includes('legacy_migration_runs'));
  assert.ok(
    preflight.preservedLegacyColumns.some(
      (c) => c.table === 'raw_scrobbles' && c.column === 'source_scrobble_id'
    )
  );

  // 2. Dry-run reconciliation previews changes and rolls back 100% cleanly
  const masterBytesBefore = preflight.legacyArchive.masterStoreBytes;
  const dryRunResult = await reconciler.reconcile({ dryRun: true });
  assert.equal(dryRunResult.dryRun, true);
  assert.equal(dryRunResult.verified, false);
  assert.equal(dryRunResult.preflightAfter.readyForOperationalCutover, true);
  assert.equal(dryRunResult.preservedCounts.rawScrobblesAfter, 3866);
  assert.equal(dryRunResult.preservedCounts.normalizedScrobblesAfter, 3824);
  assert.equal(dryRunResult.preservedCounts.masterStoreBytesAfter, masterBytesBefore);
  assert.equal(adapter.getState().tables.has('artists'), false, 'Dry-run must roll back all DDL');
  assert.equal(adapter.getState().rawScrobbles[0].payload_hash, '', 'Dry-run must roll back backfills');

  // 3. Apply live reconciliation inside transaction
  const applyResult = await reconciler.reconcile({ dryRun: false });
  assert.equal(applyResult.dryRun, false);
  assert.equal(applyResult.verified, true);
  assert.equal(applyResult.deferredConstraints.length, 0);
  assert.equal(applyResult.preservedCounts.rawScrobblesBefore, 3866);
  assert.equal(applyResult.preservedCounts.rawScrobblesAfter, 3866);
  assert.equal(applyResult.preservedCounts.normalizedScrobblesBefore, 3824);
  assert.equal(applyResult.preservedCounts.normalizedScrobblesAfter, 3824);
  assert.equal(applyResult.preservedCounts.masterStoreBytesBefore, masterBytesBefore);
  assert.equal(applyResult.preservedCounts.masterStoreBytesAfter, masterBytesBefore);

  // Legacy source_scrobble_id preserved while source_event_id and payload_hash backfilled cleanly
  const firstRaw = adapter.getState().rawScrobbles[0];
  assert.equal(firstRaw.source_event_id, 'lb:legacy:0');
  assert.equal(adapter.getState().rawLegacyFields[firstRaw.id]?.source_scrobble_id, 'lb:legacy:0');
  assert.equal(firstRaw.payload_hash.length, 64);
  assert.equal(firstRaw.processing_status, 'Normalized');

  const unmatchedRaw = adapter.getState().rawScrobbles[3865];
  assert.equal(unmatchedRaw.processing_status, 'Unprocessed');

  // Legacy tracking record 001_initial_cf_neon preserved alongside adopted 0001 and 0002
  const mmStatusAfter = await new MigrationManager(conn).getMigrationStatus({
    schemaVerified: true,
  });
  assert.equal(mmStatusAfter.historyState, 'mixed_adopted');
  assert.equal(mmStatusAfter.schemaVerified, true);
  assert.equal(mmStatusAfter.legacyRecords.length, 1);
  assert.equal(mmStatusAfter.legacyRecords[0].version, '001_initial_cf_neon');
  assert.deepEqual(mmStatusAfter.pending, []);

  // Gateway & Legacy migration gate both pass only AFTER verified adoption
  assert.equal(await gateway.initializeAndVerify(), true);
  const gateAfter = await assertLegacyMigrationGate(conn);
  assert.equal(gateAfter.allowed, true);
});

test('ADOPT-003: Unmatched 42 Raw inspection, idempotent recovery without deleting Raw, deferred constraint safety, and read-only legacy archive migration', async () => {
  // Verify deferred constraint behavior when duplicate source_event_id exists in existing DB
  const dupSim = seedProductionLikeLegacyDb({ duplicateRawEvent: true });
  const dupReconciler = new SchemaReconciler(dupSim.conn);
  const dupRes = await dupReconciler.reconcile({ dryRun: false });
  assert.equal(dupRes.verified, false, 'Duplicate source_event_id must defer unique index cleanly without deleting rows');
  assert.ok(
    dupRes.deferredConstraints.some((d) => d.name === 'uq_raw_scrobbles_source_event' && d.violationCount === 1)
  );
  assert.equal(dupSim.adapter.getState().rawScrobbles.length, 3866);

  // Clean DB adoption -> inspect and recover the 42 unmatched raw records + run gated LegacyMigrator
  const { adapter, conn } = seedProductionLikeLegacyDb();
  const reconciler = new SchemaReconciler(conn);
  const res = await reconciler.reconcile({ dryRun: false });
  assert.equal(res.verified, true);

  const recoverySvc = new RawRecoveryService(conn);
  const breakdown = await recoverySvc.inspectUnmatchedRaw();
  assert.equal(breakdown.totalRaw, 3866);
  assert.equal(breakdown.totalNormalized, 3824);
  assert.equal(breakdown.unmatchedRawCount, 42);
  assert.equal(breakdown.recoverableCount, 40);
  assert.equal(breakdown.unparseableCount, 2);
  assert.equal(breakdown.foreignKeyViolations.normalizedMissingRaw, 0);
  assert.equal(breakdown.duplicateDiagnostics.rawDuplicateSourceEventIds, 0);

  // Dry-run recovery leaves normalized_scrobbles at 3,824
  const recDry = await recoverySvc.recoverUnmatchedRawScrobbles({ dryRun: true });
  assert.equal(recDry.inspectedCount, 42);
  assert.equal(recDry.recoveredCount, 40);
  assert.equal(recDry.failedCount, 2);
  assert.equal(adapter.getState().normalizedScrobbles.length, 3824);

  // Live recovery normalizes the 40 valid records and quarantines the 2 malformed ones WITHOUT deleting Raw
  const rawPayloadsBefore = adapter.getState().rawScrobbles.slice(3824).map((r) => JSON.stringify(r.raw_payload));
  const recLive = await recoverySvc.recoverUnmatchedRawScrobbles({ dryRun: false });
  assert.equal(recLive.recoveredCount, 40);
  assert.equal(recLive.failedCount, 2);
  assert.equal(recLive.rawTotalAfter, 3866, 'All 3,866 Raw rows MUST be preserved');
  assert.equal(recLive.normalizedTotalAfter, 3864);
  assert.equal(recLive.remainingUnmatchedCount, 2);

  // Verify raw_payload immutability preserved across all recovered/quarantined rows
  const rawPayloadsAfter = adapter.getState().rawScrobbles.slice(3824).map((r) => JSON.stringify(r.raw_payload));
  assert.deepEqual(rawPayloadsAfter, rawPayloadsBefore);

  // Read-only master_store dry-run + live migration
  const archiveRead = await readLegacyMasterStoreFromNeon(conn, 'master_store');
  assert.ok(archiveRead);
  const migrator = new LegacyMigrator(conn);
  const migReport = await migrator.migrateSnapshot(archiveRead.snapshot, {
    sourceKey: archiveRead.sourceLabel,
    dryRun: false,
  });
  assert.equal(migReport.migratedCounts.rawScrobbles, 1);
  assert.equal(migReport.conflictCount, 0);
  assert.equal(adapter.getState().neecapStorage.length, 1);
});
