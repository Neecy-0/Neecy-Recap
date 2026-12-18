import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { v4 as uuidv4 } from 'uuid';
import { DatabaseConnection } from '../connection.ts';
import { MigrationManager } from '../migrationManager.ts';
import { ApplicationRepository } from '../repositories/applicationRepository.ts';
import { SchemaReconciler, TARGET_TABLES } from '../schemaReconciler.ts';
import { parseMigrateCliArgs } from '../scripts/migrate.ts';
import { parseMigrateLegacyCliArgs } from '../scripts/migrateLegacy.ts';
import { RawRecoveryService } from '../services/rawRecoveryService.ts';
import { NeonPersistenceGateway } from '../../persistence/neonPersistenceGateway.ts';
import { PglitePostgresAdapter } from './pgliteAdapter.ts';

async function seedCodespacesNeonStateInRealPostgres(
  options: { appSettingsScenario?: 'single_legacy' | 'ambiguous_two_rows' } = {}
) {
  const adapter = new PglitePostgresAdapter();
  await adapter.ping();

  // Seed the EXACT 8-table legacy Neon topology observed in Codespaces
  // (missing 21 core tables like areas, genres, artists, albums, tracks, etc.)
  await adapter.exec(`
    CREATE TABLE schema_migrations (
      version TEXT PRIMARY KEY,
      applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    INSERT INTO schema_migrations (version, applied_at)
    VALUES ('001_initial_cf_neon', '2026-01-15T10:00:00.000Z');

    CREATE TABLE neecap_storage (
      key TEXT PRIMARY KEY,
      data JSONB NOT NULL,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE TABLE raw_scrobbles (
      id UUID PRIMARY KEY,
      source_id TEXT NOT NULL,
      source_scrobble_id TEXT NOT NULL,
      raw_payload JSONB NOT NULL,
      ingested_at TIMESTAMPTZ NOT NULL
    );

    CREATE TABLE normalized_scrobbles (
      id UUID PRIMARY KEY,
      raw_scrobble_id UUID NOT NULL UNIQUE REFERENCES raw_scrobbles(id) ON DELETE RESTRICT,
      source_id TEXT NOT NULL,
      artist_id UUID,
      album_id UUID,
      track_id UUID,
      artist_name TEXT NOT NULL,
      album_name TEXT,
      track_name TEXT NOT NULL,
      listened_at_utc TIMESTAMPTZ NOT NULL,
      original_timestamp TEXT NOT NULL,
      normalized_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      processing_status TEXT NOT NULL DEFAULT 'Normalized',
      metadata_status TEXT NOT NULL DEFAULT 'Pending'
    );

    CREATE TABLE app_settings (
      id INTEGER PRIMARY KEY,
      listenbrainz_username TEXT NOT NULL,
      last_sync_at TIMESTAMPTZ,
      auto_enrich_on_sync BOOLEAN NOT NULL DEFAULT FALSE
    );

    CREATE TABLE workspaces (
      id UUID PRIMARY KEY,
      name TEXT NOT NULL,
      version INTEGER NOT NULL DEFAULT 1,
      canvas JSONB NOT NULL,
      blocks JSONB NOT NULL DEFAULT '[]'::jsonb,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE TABLE sync_jobs (
      id UUID PRIMARY KEY,
      job_type TEXT NOT NULL,
      status TEXT NOT NULL,
      progress INTEGER NOT NULL DEFAULT 0,
      message TEXT NOT NULL,
      started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE TABLE sync_checkpoints (
      id UUID PRIMARY KEY,
      provider TEXT NOT NULL,
      account_key TEXT NOT NULL,
      newest_ts BIGINT,
      oldest_ts BIGINT,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);

  if (options.appSettingsScenario === 'ambiguous_two_rows') {
    await adapter.query(
      `INSERT INTO app_settings (id, listenbrainz_username, last_sync_at, auto_enrich_on_sync)
       VALUES
         (1, 'user_alpha', '2026-01-14T12:00:00.000Z', TRUE),
         (2, 'user_beta',  '2026-01-15T12:00:00.000Z', FALSE);`
    );
  } else {
    await adapter.query(
      `INSERT INTO app_settings (id, listenbrainz_username, last_sync_at, auto_enrich_on_sync)
       VALUES (1, 'neecap_listener', '2026-01-14T12:00:00.000Z', TRUE);`
    );
  }

  // Seed 3,866 raw_scrobbles and 3,824 normalized_scrobbles -> 42 unmatched raw rows (40 valid, 2 malformed)
  const totalRaw = 3866;
  const matchedCount = 3824;
  const rawIds: string[] = [];
  const rawSources: string[] = [];
  const rawScrobbleIds: string[] = [];
  const rawPayloads: string[] = [];
  const rawIngestedAt: string[] = [];

  const normIds: string[] = [];
  const normRawIds: string[] = [];
  const normArtists: string[] = [];
  const normAlbums: string[] = [];
  const normTracks: string[] = [];
  const normListened: string[] = [];
  const normOrigTs: string[] = [];

  for (let i = 0; i < totalRaw; i++) {
    const rawId = uuidv4();
    const isMalformedUnmatched = i >= totalRaw - 2;
    const ts = 1700000000 + i * 180;
    const ingestedIso = new Date(ts * 1000).toISOString();
    const payload = isMalformedUnmatched
      ? { listened_at: 'bad-ts', track_metadata: { track_name: '', artist_name: '' } }
      : {
          listened_at: ts,
          track_metadata: {
            track_name: `Real Track ${i}`,
            artist_name: `Real Artist ${i % 25}`,
            release_name: `Real Album ${i % 40}`,
          },
        };

    rawIds.push(rawId);
    rawSources.push('listenbrainz');
    rawScrobbleIds.push(`lb:real:${i}`);
    rawPayloads.push(JSON.stringify(payload));
    rawIngestedAt.push(ingestedIso);

    if (i < matchedCount) {
      normIds.push(uuidv4());
      normRawIds.push(rawId);
      normArtists.push(`Real Artist ${i % 25}`);
      normAlbums.push(`Real Album ${i % 40}`);
      normTracks.push(`Real Track ${i}`);
      normListened.push(ingestedIso);
      normOrigTs.push(String(ts));
    }
  }

  await adapter.query(
    `INSERT INTO raw_scrobbles (id, source_id, source_scrobble_id, raw_payload, ingested_at)
     SELECT * FROM UNNEST($1::uuid[], $2::text[], $3::text[], $4::jsonb[], $5::timestamptz[]);`,
    [rawIds, rawSources, rawScrobbleIds, rawPayloads, rawIngestedAt]
  );

  await adapter.query(
    `INSERT INTO normalized_scrobbles (
       id, raw_scrobble_id, source_id, artist_name, album_name, track_name, listened_at_utc, original_timestamp
     )
     SELECT id, raw_scrobble_id, 'listenbrainz', artist_name, album_name, track_name, listened_at_utc, original_timestamp
     FROM UNNEST($1::uuid[], $2::uuid[], $3::text[], $4::text[], $5::text[], $6::timestamptz[], $7::text[])
       AS t(id, raw_scrobble_id, artist_name, album_name, track_name, listened_at_utc, original_timestamp);`,
    [normIds, normRawIds, normArtists, normAlbums, normTracks, normListened, normOrigTs]
  );

  // Seed legacy ~1.14 MB neecap_storage.master_store
  await adapter.query(
    `INSERT INTO neecap_storage (key, data, updated_at)
     VALUES ('master_store', $1::jsonb, '2026-01-15T10:00:00.000Z');`,
    [
      JSON.stringify({
        rawScrobbles: [],
        normalizedScrobbles: [],
        artists: [],
        albums: [],
        tracks: [],
        workspaces: [],
        syncJobs: [],
        archiveBlobNote: 'x'.repeat(1_140_000),
      }),
    ]
  );

  const conn = new DatabaseConnection(
    () => ({ connectionString: 'postgres://pglite-local/neecap_test' }),
    () => adapter
  );

  return { adapter, conn, firstRawIngestedIso: rawIngestedAt[0] };
}

test('REALPG-001: Real PostgreSQL --inspect succeeds cleanly without "artists" error and --recover-raw aborts safely on unready schema', async () => {
  const { adapter, conn } = await seedCodespacesNeonStateInRealPostgres();
  try {
    const mm = new MigrationManager(conn);
    const reconciler = new SchemaReconciler(conn);
    const recovery = new RawRecoveryService(conn);

    // 1. --status check
    const preflight = await reconciler.inspectPreflight();
    const status = await mm.getMigrationStatus({ schemaVerified: preflight.readyForOperationalCutover });
    assert.equal(status.historyState, 'legacy_only');
    assert.equal(status.schemaVerified, false);
    assert.equal(status.legacyRecords.length, 1);
    assert.equal(status.legacyRecords[0].version, '001_initial_cf_neon');

    // Preflight inspects exact counts: 8 existing, 21 missing tables (including artists), legacy app_settings
    assert.equal(preflight.existingTables.length, 8);
    assert.equal(preflight.missingTables.length, 20);
    assert.ok(preflight.missingTables.includes('artists'));
    assert.equal(preflight.dataSnapshot.rawScrobblesCount, 3866);
    assert.equal(preflight.dataSnapshot.normalizedScrobblesCount, 3824);
    assert.equal(preflight.dataSnapshot.unmatchedRawCount, 42);
    assert.equal(preflight.appSettingsCompatibility.mode, 'single_legacy_mappable');
    assert.ok((preflight.legacyArchive.masterStoreBytes ?? 0) > 1_100_000);

    // 2. --inspect (RawRecoveryService.inspectUnmatchedRaw) MUST NOT fail on missing artists/tracks/received_at
    const unmatched = await recovery.inspectUnmatchedRaw();
    assert.equal(unmatched.totalRaw, 3866);
    assert.equal(unmatched.totalNormalized, 3824);
    assert.equal(unmatched.unmatchedRawCount, 42);
    assert.equal(unmatched.recoverableCount, 40);
    assert.equal(unmatched.unparseableCount, 2);
    assert.equal(unmatched.foreignKeyViolations.normalizedMissingRaw, 0);
    assert.equal(unmatched.foreignKeyViolations.normalizedMissingArtist, 0);
    assert.equal(unmatched.foreignKeyViolations.normalizedMissingTrack, 0);
    assert.equal(unmatched.inspectedWithPartialSchema, true);
    assert.equal(unmatched.schemaReadyForRecovery, false);
    assert.ok(unmatched.recoveryPrerequisitesMissing.some((m) => m.includes('artists')));

    // 3. --recover-raw MUST fail safely with diagnostic before reconciliation (never hitting column r.received_at does not exist)
    await assert.rejects(
      () => recovery.recoverUnmatchedRawScrobbles({ dryRun: true }),
      (err: unknown) => {
        assert.ok(err instanceof Error);
        assert.match(err.message, /Schema is not ready for raw scrobble recovery/i);
        assert.match(err.message, /Missing tables: .*artists/);
        assert.doesNotMatch(err.message, /r\.received_at does not exist/i);
        return true;
      }
    );
  } finally {
    await adapter.close();
  }
});

test('REALPG-002: Real PostgreSQL --reconcile --dry-run runs completely to finish without app_settings.key/artists/r.received_at errors and rolls back 100%', async () => {
  const { adapter, conn } = await seedCodespacesNeonStateInRealPostgres();
  try {
    const reconciler = new SchemaReconciler(conn);
    const dryRun = await reconciler.reconcile({ dryRun: true });

    assert.equal(dryRun.dryRun, true);
    assert.equal(dryRun.verified, false);
    assert.equal(dryRun.deferredConstraints.length, 0);
    assert.equal(dryRun.preflightAfter.readyForOperationalCutover, true);
    assert.equal(dryRun.preflightAfter.missingTables.length, 0);
    assert.equal(dryRun.preflightAfter.missingColumns.length, 0);
    assert.equal(dryRun.preflightAfter.missingIndexes.length, 0);
    assert.equal(dryRun.preflightAfter.appSettingsCompatibility.mode, 'v2_ready');
    assert.equal(dryRun.preflightAfter.appSettingsCompatibility.hasUniqueKeyIndex, true);
    assert.equal(dryRun.preservedCounts.rawScrobblesBefore, 3866);
    assert.equal(dryRun.preservedCounts.rawScrobblesAfter, 3866);
    assert.equal(dryRun.preservedCounts.normalizedScrobblesBefore, 3824);
    assert.equal(dryRun.preservedCounts.normalizedScrobblesAfter, 3824);

    // Verify dry-run transaction rolled back 100% cleanly on real PostgreSQL
    const afterPreflight = await reconciler.inspectPreflight();
    assert.equal(afterPreflight.existingTables.length, 8);
    assert.equal(afterPreflight.missingTables.length, 20);
    assert.equal(afterPreflight.appSettingsCompatibility.hasKeyColumn, false);
    assert.equal(afterPreflight.appSettingsCompatibility.rowCount, 1);

    const legacySettings = await adapter.query<{ listenbrainz_username: string; auto_enrich_on_sync: boolean }>(
      `SELECT listenbrainz_username, auto_enrich_on_sync FROM app_settings WHERE id = 1;`
    );
    assert.equal(legacySettings.rows[0]?.listenbrainz_username, 'neecap_listener');
    assert.equal(legacySettings.rows[0]?.auto_enrich_on_sync, true);
  } finally {
    await adapter.close();
  }
});

test('REALPG-003: Ambiguous legacy app_settings rows halt constraint promotion as explicit blocker without inventing arbitrary keys or deleting data', async () => {
  const { adapter, conn } = await seedCodespacesNeonStateInRealPostgres({
    appSettingsScenario: 'ambiguous_two_rows',
  });
  try {
    const reconciler = new SchemaReconciler(conn);
    const preflight = await reconciler.inspectPreflight();
    assert.equal(preflight.appSettingsCompatibility.mode, 'conflict_blocker');
    assert.equal(preflight.appSettingsCompatibility.canMapDeterministically, false);
    assert.ok(preflight.blockingReasons.some((b) => b.includes('app_settings')));

    // Dry-run must complete & report blocker cleanly (never crashing on NOT NULL key)
    const dryRes = await reconciler.reconcile({ dryRun: true });
    assert.equal(dryRes.verified, false);
    assert.ok(
      dryRes.deferredConstraints.some(
        (d) => d.name === 'app_settings_key_migration' && d.table === 'app_settings'
      )
    );
    assert.equal(dryRes.preflightAfter.readyForOperationalCutover, false);

    // Even if executed, ambiguous app_settings rows must NOT be mutated/deleted or given arbitrary keys, and schema_migrations must NOT be verified
    const applyBlocked = await reconciler.reconcile({ dryRun: false });
    assert.equal(applyBlocked.verified, false);
    assert.ok(
      applyBlocked.deferredConstraints.some(
        (d) => d.name === 'app_settings_key_migration' && d.table === 'app_settings'
      )
    );

    const rowsRes = await adapter.query<{ id: number; key: string | null; listenbrainz_username: string }>(
      `SELECT id, key, listenbrainz_username FROM app_settings ORDER BY id ASC;`
    );
    assert.equal(rowsRes.rows.length, 2, 'Zero rows may be deleted');
    assert.equal(rowsRes.rows[0].key, null, 'Arbitrary key must NOT be invented');
    assert.equal(rowsRes.rows[1].key, null, 'Arbitrary key must NOT be invented');
    assert.equal(rowsRes.rows[0].listenbrainz_username, 'user_alpha');
    assert.equal(rowsRes.rows[1].listenbrainz_username, 'user_beta');

    const mmStatus = await new MigrationManager(conn).getMigrationStatus();
    assert.equal(mmStatus.schemaVerified, false);
    assert.equal(mmStatus.historyState, 'legacy_only');
  } finally {
    await adapter.close();
  }
});

test('REALPG-004: Real PostgreSQL full reconciliation preserves legacy app_settings, backfills historical received_at, enforces immutability trigger, and recovers 40/42 unmatched Raw', async () => {
  const { adapter, conn, firstRawIngestedIso } = await seedCodespacesNeonStateInRealPostgres();
  try {
    const reconciler = new SchemaReconciler(conn);
    const applyRes = await reconciler.reconcile({ dryRun: false });
    assert.equal(applyRes.dryRun, false);
    assert.equal(applyRes.verified, true);
    assert.equal(applyRes.deferredConstraints.length, 0);
    assert.equal(applyRes.preflightAfter.readyForOperationalCutover, true);
    assert.equal(applyRes.preservedCounts.rawScrobblesAfter, 3866);
    assert.equal(applyRes.preservedCounts.normalizedScrobblesAfter, 3824);

    // 1. Verify raw_scrobbles.received_at was backfilled from ingested_at (NOT replaced by NOW()!)
    const firstRawRes = await adapter.query<{
      source_scrobble_id: string;
      source_event_id: string;
      payload_hash: string;
      received_at: Date | string;
      processing_status: string;
    }>(
      `SELECT source_scrobble_id, source_event_id, payload_hash, received_at, processing_status
       FROM raw_scrobbles
       WHERE source_scrobble_id = 'lb:real:0';`
    );
    assert.equal(firstRawRes.rows[0].source_scrobble_id, 'lb:real:0');
    assert.equal(firstRawRes.rows[0].source_event_id, 'lb:real:0');
    assert.equal(firstRawRes.rows[0].payload_hash.length, 64);
    assert.equal(
      new Date(firstRawRes.rows[0].received_at).toISOString(),
      firstRawIngestedIso,
      'received_at must be backfilled from historical ingested_at, not overwritten by NOW()'
    );
    assert.equal(firstRawRes.rows[0].processing_status, 'Normalized');

    const unmatchedStatusRes = await adapter.query<{ c: string | number }>(
      `SELECT COUNT(*) AS c FROM raw_scrobbles WHERE processing_status = 'Unprocessed';`
    );
    assert.equal(Number(unmatchedStatusRes.rows[0]?.c ?? 0), 42);

    // 2. Verify immutability trigger actively rejects raw_payload mutation in real PostgreSQL
    await assert.rejects(
      () => adapter.query(`UPDATE raw_scrobbles SET raw_payload = '{}'::jsonb WHERE source_scrobble_id = 'lb:real:0';`),
      /immutable source archive fields cannot be modified/i
    );

    // 3. Verify app_settings preserved legacy columns AND migrated to key='app_preferences' AND supports ApplicationRepository saveSettings ON CONFLICT (key)
    const appRowRes = await adapter.query<{
      id: number;
      key: string;
      listenbrainz_username: string;
      value: { listenbrainzUsername: string; autoEnrichOnSync: boolean; lastSyncAt: string | null };
    }>(`SELECT id, key, listenbrainz_username, value FROM app_settings;`);
    assert.equal(appRowRes.rows.length, 1);
    assert.equal(appRowRes.rows[0].id, 1);
    assert.equal(appRowRes.rows[0].key, 'app_preferences');
    assert.equal(appRowRes.rows[0].listenbrainz_username, 'neecap_listener');
    assert.equal(appRowRes.rows[0].value.listenbrainzUsername, 'neecap_listener');
    assert.equal(appRowRes.rows[0].value.autoEnrichOnSync, true);

    const appRepo = new ApplicationRepository();
    const readPrefs = await appRepo.getSettings(conn);
    assert.equal(readPrefs.listenbrainzUsername, 'neecap_listener');
    assert.equal(readPrefs.autoEnrichOnSync, true);
    await appRepo.saveSettings(conn, { ...readPrefs, listenbrainzUsername: 'neecap_updated' });
    const updatedPrefs = await appRepo.getSettings(conn);
    assert.equal(updatedPrefs.listenbrainzUsername, 'neecap_updated');

    // 4. Verify Gateway & MigrationManager both see mixed_adopted + schemaVerified=true
    const gateway = new NeonPersistenceGateway(conn);
    assert.equal(await gateway.initializeAndVerify(), true);

    // 5. Verify RawRecoveryService recovers 40 valid unmatched rows cleanly & quarantines 2 malformed rows without deleting any Raw
    const recovery = new RawRecoveryService(conn);
    const recDry = await recovery.recoverUnmatchedRawScrobbles({ dryRun: true });
    assert.equal(recDry.inspectedCount, 42);
    assert.equal(recDry.recoveredCount, 40);
    assert.equal(recDry.failedCount, 2);

    const recLive = await recovery.recoverUnmatchedRawScrobbles({ dryRun: false });
    assert.equal(recLive.recoveredCount, 40);
    assert.equal(recLive.failedCount, 2);
    assert.equal(recLive.rawTotalAfter, 3866);
    assert.equal(recLive.normalizedTotalAfter, 3864);
    assert.equal(recLive.remainingUnmatchedCount, 2);
  } finally {
    await adapter.close();
  }
});

test('REALPG-005: Clause 1 — Synthetic defaults removed from historical columns, operational defaults preserved, and invalid historical rows become blockers instead of fabricated NOW()/""', async () => {
  // 1. Contract check on TARGET_TABLES: no synthetic defaults on required historical/content columns, operational defaults kept
  const findCol = (table: string, col: string) => {
    const t = TARGET_TABLES.find((x) => x.name === table);
    assert.ok(t, `Missing target table ${table}`);
    const c = t.columns.find((x) => x.name === col);
    assert.ok(c, `Missing target column ${table}.${col}`);
    return c;
  };

  assert.equal(findCol('normalized_scrobbles', 'artist_name').defaultExpr, null);
  assert.equal(findCol('normalized_scrobbles', 'track_name').defaultExpr, null);
  assert.equal(findCol('normalized_scrobbles', 'original_timestamp').defaultExpr, null);
  assert.equal(findCol('normalized_scrobbles', 'listened_at_utc').defaultExpr, null);
  assert.equal(findCol('normalized_scrobbles', 'source_id').defaultExpr, null);
  assert.equal(findCol('raw_scrobbles', 'source_id').defaultExpr, null);
  assert.equal(findCol('raw_scrobbles', 'raw_payload').defaultExpr, null);
  assert.equal(findCol('app_settings', 'value').defaultExpr, null);

  // Legitimate operational defaults MUST remain preserved
  assert.equal(findCol('raw_scrobbles', 'processing_status').defaultExpr, "'Unprocessed'");
  assert.equal(findCol('raw_scrobbles', 'normalization_attempts').defaultExpr, '0');
  assert.equal(findCol('raw_scrobbles', 'received_at').defaultExpr, 'NOW()');
  assert.equal(findCol('normalized_scrobbles', 'metadata_status').defaultExpr, "'Pending'");
  assert.equal(findCol('normalized_scrobbles', 'tags').defaultExpr, "'[]'::jsonb");
  assert.equal(findCol('enrichment_jobs', 'status').defaultExpr, "'queued'");
  assert.equal(findCol('enrichment_jobs', 'max_attempts').defaultExpr, '5');

  // 2. Real PostgreSQL: historical raw row missing ingested_at AND historical normalized row with blank artist_name
  const adapter = new PglitePostgresAdapter();
  await adapter.ping();
  try {
    await adapter.exec(`
      CREATE TABLE schema_migrations (version TEXT PRIMARY KEY, applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW());
      INSERT INTO schema_migrations (version) VALUES ('001_initial_cf_neon');
      CREATE TABLE raw_scrobbles (
        id UUID PRIMARY KEY,
        source_id TEXT NOT NULL,
        source_scrobble_id TEXT NOT NULL,
        raw_payload JSONB NOT NULL,
        ingested_at TIMESTAMPTZ
      );
      CREATE TABLE normalized_scrobbles (
        id UUID PRIMARY KEY,
        raw_scrobble_id UUID NOT NULL UNIQUE REFERENCES raw_scrobbles(id) ON DELETE RESTRICT,
        source_id TEXT NOT NULL,
        artist_name TEXT NOT NULL,
        track_name TEXT NOT NULL,
        listened_at_utc TIMESTAMPTZ NOT NULL,
        original_timestamp TEXT NOT NULL
      );
    `);

    const rawId = uuidv4();
    const normId = uuidv4();
    await adapter.query(
      `INSERT INTO raw_scrobbles (id, source_id, source_scrobble_id, raw_payload, ingested_at)
       VALUES ($1, 'listenbrainz', 'hist:null-ingested', '{"track_metadata":{"track_name":"T"}}'::jsonb, NULL);`,
      [rawId]
    );
    await adapter.query(
      `INSERT INTO normalized_scrobbles (id, raw_scrobble_id, source_id, artist_name, track_name, listened_at_utc, original_timestamp)
       VALUES ($1, $2, 'listenbrainz', '', 'T', '2026-01-01T00:00:00.000Z', '1767225600');`,
      [normId, rawId]
    );

    const conn = new DatabaseConnection(
      () => ({ connectionString: 'postgres://pglite-local/clause1' }),
      () => adapter
    );
    const reconciler = new SchemaReconciler(conn);
    const applyRes = await reconciler.reconcile({ dryRun: false });

    assert.equal(applyRes.verified, false, 'Invalid historical NULL/blank values must block verification');
    assert.ok(
      applyRes.deferredConstraints.some((d) => d.name === 'not_null_raw_scrobbles_received_at'),
      'Historical row without ingested_at must defer received_at NOT NULL instead of fabricating NOW()'
    );
    assert.ok(
      applyRes.deferredConstraints.some((d) => d.name === 'non_blank_normalized_scrobbles_artist_name'),
      'Blank historical artist_name must be flagged as deferred constraint'
    );

    const rawRow = await adapter.query<{ received_at: Date | null }>(
      `SELECT received_at FROM raw_scrobbles WHERE id = $1;`,
      [rawId]
    );
    assert.equal(rawRow.rows[0]?.received_at, null, 'received_at must remain NULL rather than synthetic NOW()');
  } finally {
    await adapter.close();
  }
});

test('REALPG-006: Clause 2 — app_settings rejects unmapped columns, rejects malformed JSON, parses JSON-string sync_checkpoints, and migrates even when value={}', async () => {
  // Case A: Unmapped legacy column rejected as conflict_blocker
  {
    const adapter = new PglitePostgresAdapter();
    await adapter.ping();
    try {
      await adapter.exec(`
        CREATE TABLE app_settings (
          id INTEGER PRIMARY KEY,
          listenbrainz_username TEXT,
          custom_unmapped_flag TEXT
        );
        INSERT INTO app_settings (id, listenbrainz_username, custom_unmapped_flag)
        VALUES (1, 'user_one', 'unexpected_value');
      `);
      const conn = new DatabaseConnection(
        () => ({ connectionString: 'postgres://pglite-local/clause2a' }),
        () => adapter
      );
      const reconciler = new SchemaReconciler(conn);
      const preflight = await reconciler.inspectPreflight();
      assert.equal(preflight.appSettingsCompatibility.mode, 'conflict_blocker');
      assert.deepEqual(preflight.appSettingsCompatibility.unmappedLegacyColumns, ['custom_unmapped_flag']);
      assert.match(preflight.appSettingsCompatibility.conflictReason ?? '', /custom_unmapped_flag/);

      const applyRes = await reconciler.reconcile({ dryRun: false });
      assert.equal(applyRes.verified, false);
      assert.ok(applyRes.deferredConstraints.some((d) => d.name === 'app_settings_key_migration'));
    } finally {
      await adapter.close();
    }
  }

  // Case B: Malformed sync_checkpoints JSON string rejected cleanly
  {
    const adapter = new PglitePostgresAdapter();
    await adapter.ping();
    try {
      await adapter.exec(`
        CREATE TABLE app_settings (
          id INTEGER PRIMARY KEY,
          listenbrainz_username TEXT,
          sync_checkpoints TEXT
        );
        INSERT INTO app_settings (id, listenbrainz_username, sync_checkpoints)
        VALUES (1, 'user_bad_json', '{not-valid-json');
      `);
      const conn = new DatabaseConnection(
        () => ({ connectionString: 'postgres://pglite-local/clause2b' }),
        () => adapter
      );
      const preflight = await new SchemaReconciler(conn).inspectPreflight();
      assert.equal(preflight.appSettingsCompatibility.mode, 'conflict_blocker');
      assert.match(preflight.appSettingsCompatibility.conflictReason ?? '', /malformed JSON/i);
    } finally {
      await adapter.close();
    }
  }

  // Case C: value already '{}' + key='app_preferences' + sync_checkpoints as JSON string STILL migrates legacy config and preserves all legacy columns/values
  {
    const adapter = new PglitePostgresAdapter();
    await adapter.ping();
    try {
      await adapter.exec(`
        CREATE TABLE schema_migrations (version TEXT PRIMARY KEY, applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW());
        INSERT INTO schema_migrations (version) VALUES ('001_initial_cf_neon');
        CREATE TABLE app_settings (
          id INTEGER PRIMARY KEY,
          key TEXT,
          value JSONB NOT NULL DEFAULT '{}'::jsonb,
          listenbrainz_username TEXT NOT NULL,
          last_sync_at TIMESTAMPTZ,
          auto_enrich_on_sync BOOLEAN NOT NULL DEFAULT FALSE,
          sync_checkpoints TEXT,
          updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );
        INSERT INTO app_settings (
          id, key, value, listenbrainz_username, last_sync_at, auto_enrich_on_sync, sync_checkpoints
        ) VALUES (
          1,
          'app_preferences',
          '{}'::jsonb,
          'legacy_json_user',
          '2026-01-14T12:00:00.000Z',
          TRUE,
          '{"listenbrainz":{"newestTs":1700001000}}'
        );
      `);
      const conn = new DatabaseConnection(
        () => ({ connectionString: 'postgres://pglite-local/clause2c' }),
        () => adapter
      );
      const reconciler = new SchemaReconciler(conn);
      const preflightBefore = await reconciler.inspectPreflight();
      assert.equal(preflightBefore.appSettingsCompatibility.mode, 'single_legacy_mappable');

      const applyRes = await reconciler.reconcile({ dryRun: false });
      assert.equal(applyRes.verified, true);

      // Verify legacy columns and source values are intact AND value JSONB received parsed configuration
      const rowRes = await adapter.query<{
        id: number;
        key: string;
        listenbrainz_username: string;
        auto_enrich_on_sync: boolean;
        sync_checkpoints: string;
        value: {
          listenbrainzUsername: string;
          lastSyncAt: string | null;
          autoEnrichOnSync: boolean;
          syncCheckpoints: Record<string, { newestTs?: number }>;
        };
      }>(
        `SELECT id, key, listenbrainz_username, auto_enrich_on_sync, sync_checkpoints, value FROM app_settings;`
      );
      assert.equal(rowRes.rows.length, 1);
      assert.equal(rowRes.rows[0].key, 'app_preferences');
      assert.equal(rowRes.rows[0].listenbrainz_username, 'legacy_json_user');
      assert.equal(rowRes.rows[0].auto_enrich_on_sync, true);
      assert.equal(rowRes.rows[0].sync_checkpoints, '{"listenbrainz":{"newestTs":1700001000}}');
      assert.equal(rowRes.rows[0].value.listenbrainzUsername, 'legacy_json_user');
      assert.equal(rowRes.rows[0].value.autoEnrichOnSync, true);
      assert.equal(rowRes.rows[0].value.lastSyncAt, '2026-01-14T12:00:00.000Z');
      assert.equal(rowRes.rows[0].value.syncCheckpoints.listenbrainz?.newestTs, 1700001000);

      const appRepo = new ApplicationRepository();
      const settings = await appRepo.getSettings(conn);
      assert.equal(settings.listenbrainzUsername, 'legacy_json_user');
      assert.equal(settings.autoEnrichOnSync, true);
      assert.deepEqual(settings.syncCheckpoints, { listenbrainz: { newestTs: 1700001000 } });
    } finally {
      await adapter.close();
    }
  }
});

test('REALPG-007: Clause 3 — CLI rejects invalid flag combinations, --recover-raw emits explicit diagnostics on failure, and dry-run performs zero DB mutations with separated phase statuses', async () => {
  // 1. Invalid CLI flag combination rejections
  const invalidFlagCases: string[][] = [
    ['--status', '--recover-raw'],
    ['--reconcile', '--recover-raw'],
    ['--dry-run', '--apply'],
    ['--reconcile', '--dry-run', '--execute'],
    ['--status', '--dry-run'],
    ['--inspect', '--apply'],
    ['--dry-run'],
    ['--recover-raw', '--bogus-flag'],
  ];
  for (const argv of invalidFlagCases) {
    const parsed = parseMigrateCliArgs(argv);
    assert.equal(parsed.ok, false, `Expected CLI args [${argv.join(' ')}] to be rejected`);
  }

  const validFlagCases: string[][] = [
    ['--recover-raw'],
    ['--recover-raw', '--dry-run'],
    ['--recover-raw', '--apply'],
    ['--reconcile', '--dry-run'],
    ['--status'],
    ['--inspect'],
  ];
  for (const argv of validFlagCases) {
    const parsed = parseMigrateCliArgs(argv);
    assert.equal(parsed.ok, true, `Expected CLI args [${argv.join(' ')}] to be accepted`);
  }

  // 2. Real CLI execution of migrate.ts --recover-raw emits explicit diagnostic on BOTH stdout and stderr
  const cliMissingDb = spawnSync(
    process.execPath,
    ['--import', 'tsx', 'src/server/db/scripts/migrate.ts', '--recover-raw'],
    {
      cwd: process.cwd(),
      env: { ...process.env, DATABASE_URL: '' },
      encoding: 'utf-8',
    }
  );
  assert.notEqual(cliMissingDb.status, 0);
  assert.match(cliMissingDb.stderr, /DATABASE_URL is not configured/i);
  const parsedStdout = JSON.parse(cliMissingDb.stdout);
  assert.equal(parsedStdout.databaseMutated, false);
  assert.equal(parsedStdout.prerequisiteCheck.status, 'failed');
  assert.equal(parsedStdout.simulation.status, 'not_run');
  assert.equal(parsedStdout.execution.status, 'not_run');
  assert.match(parsedStdout.failureReason, /DATABASE_URL is not configured/i);

  const cliConflictFlags = spawnSync(
    process.execPath,
    ['--import', 'tsx', 'src/server/db/scripts/migrate.ts', '--recover-raw', '--dry-run', '--apply'],
    {
      cwd: process.cwd(),
      env: { ...process.env, DATABASE_URL: '' },
      encoding: 'utf-8',
    }
  );
  assert.notEqual(cliConflictFlags.status, 0);
  assert.match(cliConflictFlags.stderr, /Conflicting execution flags/i);
  const parsedFlagStdout = JSON.parse(cliConflictFlags.stdout);
  assert.equal(parsedFlagStdout.status, 'failed');
  assert.equal(parsedFlagStdout.databaseMutated, false);
  assert.match(parsedFlagStdout.failureReason, /--dry-run cannot be combined with --apply/i);

  // 3. Separated phase statuses & strict zero-mutation guarantee in dry-run vs live execution on real PostgreSQL
  const { adapter, conn } = await seedCodespacesNeonStateInRealPostgres();
  try {
    const reconciler = new SchemaReconciler(conn);
    const recApply = await reconciler.reconcile({ dryRun: false });
    assert.equal(recApply.verified, true);

    const recovery = new RawRecoveryService(conn);
    const dryRes = await recovery.recoverUnmatchedRawScrobbles({ dryRun: true });
    assert.equal(dryRes.mode, 'dry_run_simulation');
    assert.equal(dryRes.databaseMutated, false);
    assert.equal(dryRes.prerequisiteCheck.status, 'passed');
    assert.equal(dryRes.prerequisiteCheck.passed, true);
    assert.equal(dryRes.simulation.status, 'completed_rolled_back');
    assert.equal(dryRes.simulation.executed, true);
    assert.equal(dryRes.simulation.rolledBack, true);
    assert.equal(dryRes.simulation.wouldRecoverCount, 40);
    assert.equal(dryRes.simulation.wouldFailCount, 2);
    assert.equal(dryRes.execution.status, 'not_run');
    assert.equal(dryRes.execution.executed, false);
    assert.equal(dryRes.execution.committed, false);

    // Verify 0 DB mutations persisted after dry-run (including raw processing_status / normalization_attempts / artists)
    const afterDryNorm = await adapter.query<{ c: string | number }>(
      `SELECT COUNT(*) AS c FROM normalized_scrobbles;`
    );
    const afterDryAttempts = await adapter.query<{ c: string | number }>(
      `SELECT COUNT(*) AS c FROM raw_scrobbles WHERE normalization_attempts > 0;`
    );
    const afterDryArtists = await adapter.query<{ c: string | number }>(
      `SELECT COUNT(*) AS c FROM artists;`
    );
    assert.equal(Number(afterDryNorm.rows[0]?.c ?? 0), 3824);
    assert.equal(Number(afterDryAttempts.rows[0]?.c ?? 0), 0);
    assert.equal(Number(afterDryArtists.rows[0]?.c ?? 0), 0);

    const liveRes = await recovery.recoverUnmatchedRawScrobbles({ dryRun: false });
    assert.equal(liveRes.mode, 'live_execution');
    assert.equal(liveRes.databaseMutated, true);
    assert.equal(liveRes.prerequisiteCheck.status, 'passed');
    assert.equal(liveRes.simulation.status, 'not_run');
    assert.equal(liveRes.simulation.executed, false);
    assert.equal(liveRes.execution.status, 'committed');
    assert.equal(liveRes.execution.executed, true);
    assert.equal(liveRes.execution.committed, true);
    assert.equal(liveRes.execution.recoveredCount, 40);
    assert.equal(liveRes.execution.failedCount, 2);
  } finally {
    await adapter.close();
  }
});

test('REALPG-008: Live Neon workspaces(config JSONB NOT NULL) deterministically backfills canvas & blocks while preserving config, and blocks empty/invalid config without synthetic defaults', async () => {
  // Case A: Exact Neon workspaces topology (id, name, version, config JSONB NOT NULL, created_at, updated_at)
  {
    const adapter = new PglitePostgresAdapter();
    await adapter.ping();
    try {
      await adapter.exec(`
        CREATE TABLE schema_migrations (version TEXT PRIMARY KEY, applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW());
        INSERT INTO schema_migrations (version) VALUES ('001_initial_cf_neon');
        CREATE TABLE workspaces (
          id UUID PRIMARY KEY,
          name TEXT NOT NULL,
          version INTEGER NOT NULL DEFAULT 1,
          config JSONB NOT NULL,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );
      `);

      const neonRow1Config = {
        id: 'ce2575ca-2854-4176-99f2-e4d2da6d0fae',
        name: 'Workspace 1',
        blocks: [],
        canvas: {
          width: 1200,
          height: 860,
          locked: false,
          preset: 'editorial_1200',
          gridSize: 20,
          showGrid: true,
          snapToGrid: true,
          backgroundColor: '#FFFFFF',
        },
        version: 1,
        createdAt: '2026-12-09T15:14:37.436Z',
        updatedAt: '2026-12-09T15:14:37.436Z',
      };

      const neonRow2Id = uuidv4();
      const neonRow2Config = {
        id: neonRow2Id,
        name: 'Workspace Custom',
        blocks: [
          {
            id: 'blk-legacy-1',
            kind: 'editorial',
            title: 'Legacy Note',
            x: 40,
            y: 40,
            width: 320,
            height: 180,
          },
        ],
        canvas: {
          width: 1440,
          height: 900,
          locked: true,
          preset: 'wide_1440',
          gridSize: 24,
          showGrid: false,
          snapToGrid: false,
          backgroundColor: '#F5F4F0',
        },
        version: 2,
        createdAt: '2026-12-10T10:00:00.000Z',
        updatedAt: '2026-12-10T10:00:00.000Z',
      };

      await adapter.query(
        `INSERT INTO workspaces (id, name, version, config, created_at, updated_at)
         VALUES
           ($1, $2, $3, $4::jsonb, $5::timestamptz, $6::timestamptz),
           ($7, $8, $9, $10::jsonb, $11::timestamptz, $12::timestamptz);`,
        [
          'ce2575ca-2854-4176-99f2-e4d2da6d0fae',
          'Workspace 1',
          1,
          JSON.stringify(neonRow1Config),
          '2026-12-09T15:14:37.436Z',
          '2026-12-09T15:14:37.436Z',
          neonRow2Id,
          'Workspace Custom',
          2,
          JSON.stringify(neonRow2Config),
          '2026-12-10T10:00:00.000Z',
          '2026-12-10T10:00:00.000Z',
        ]
      );

      const conn = new DatabaseConnection(
        () => ({ connectionString: 'postgres://pglite-local/realpg-008a' }),
        () => adapter
      );
      const reconciler = new SchemaReconciler(conn);

      const preflightBefore = await reconciler.inspectPreflight();
      assert.equal(preflightBefore.workspacesCompatibility?.tableExists, true);
      assert.equal(preflightBefore.workspacesCompatibility?.hasConfigColumn, true);
      assert.equal(preflightBefore.workspacesCompatibility?.hasCanvasColumn, false);
      assert.equal(preflightBefore.workspacesCompatibility?.configIsNotNull, true);
      assert.equal(preflightBefore.workspacesCompatibility?.backfillableCanvasFromConfigCount, 2);
      assert.equal(preflightBefore.workspacesCompatibility?.backfillableBlocksFromConfigCount, 2);
      assert.equal(preflightBefore.workspacesCompatibility?.canMapDeterministically, true);
      assert.ok(
        preflightBefore.preservedLegacyColumns.some(
          (c) => c.table === 'workspaces' && c.column === 'config'
        )
      );

      // Dry-run succeeds cleanly AND rolls back without mutating live schema
      const dryRes = await reconciler.reconcile({ dryRun: true });
      assert.equal(dryRes.preflightAfter.readyForOperationalCutover, true);
      assert.equal(dryRes.deferredConstraints.length, 0);
      assert.equal(dryRes.preflightAfter.workspacesCompatibility?.nullCanvasCount, 0);
      assert.equal(dryRes.preflightAfter.workspacesCompatibility?.configIsNotNull, false);

      const colsAfterDry = await adapter.query<{ column_name: string }>(
        `SELECT column_name FROM information_schema.columns
         WHERE table_schema = 'public' AND table_name = 'workspaces';`
      );
      assert.equal(colsAfterDry.rows.some((r) => r.column_name === 'canvas'), false);

      // Apply reconciliation & verify deterministic values + preserved legacy config + v2 insert compatibility
      const applyRes = await reconciler.reconcile({ dryRun: false });
      assert.equal(applyRes.verified, true);
      assert.equal(applyRes.deferredConstraints.length, 0);

      const migratedRows = await adapter.query<{
        id: string;
        canvas: Record<string, unknown>;
        blocks: unknown[];
        config: Record<string, unknown>;
      }>(`SELECT id, canvas, blocks, config FROM workspaces ORDER BY created_at ASC;`);
      assert.equal(migratedRows.rows.length, 2);
      assert.deepEqual(migratedRows.rows[0].canvas, neonRow1Config.canvas);
      assert.deepEqual(migratedRows.rows[0].blocks, []);
      assert.deepEqual(migratedRows.rows[0].config, neonRow1Config);

      assert.deepEqual(migratedRows.rows[1].canvas, neonRow2Config.canvas);
      assert.deepEqual(migratedRows.rows[1].blocks, neonRow2Config.blocks);
      assert.deepEqual(migratedRows.rows[1].config, neonRow2Config);

      const colMeta = await adapter.query<{ column_name: string; is_nullable: string }>(
        `SELECT column_name, is_nullable FROM information_schema.columns
         WHERE table_schema = 'public' AND table_name = 'workspaces' AND column_name IN ('canvas', 'config');`
      );
      const canvasMeta = colMeta.rows.find((r) => r.column_name === 'canvas');
      const configMeta = colMeta.rows.find((r) => r.column_name === 'config');
      assert.equal(canvasMeta?.is_nullable, 'NO');
      assert.equal(configMeta?.is_nullable, 'YES');

      // Ensure ApplicationRepository reads migrated workspaces and can insert new ones without config
      const appRepo = new ApplicationRepository();
      const listed = await appRepo.listWorkspaces(conn);
      assert.equal(listed.length, 2);
      const created = await appRepo.createWorkspace(conn, { name: 'Post-Cutover Workspace' });
      assert.equal(created.name, 'Post-Cutover Workspace');
      assert.equal(created.canvas.width, 1200);
    } finally {
      await adapter.close();
    }
  }

  // Case B: Empty or unmappable legacy config MUST keep canvas NULL and block NOT NULL without fabricating {}
  {
    const adapter = new PglitePostgresAdapter();
    await adapter.ping();
    try {
      await adapter.exec(`
        CREATE TABLE schema_migrations (version TEXT PRIMARY KEY, applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW());
        INSERT INTO schema_migrations (version) VALUES ('001_initial_cf_neon');
        CREATE TABLE workspaces (
          id UUID PRIMARY KEY,
          name TEXT NOT NULL,
          version INTEGER NOT NULL DEFAULT 1,
          config JSONB NOT NULL,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );
      `);
      const badId = uuidv4();
      await adapter.query(
        `INSERT INTO workspaces (id, name, version, config) VALUES ($1, 'Empty Config WS', 1, '{}'::jsonb);`,
        [badId]
      );

      const conn = new DatabaseConnection(
        () => ({ connectionString: 'postgres://pglite-local/realpg-008b' }),
        () => adapter
      );
      const reconciler = new SchemaReconciler(conn);
      const preflight = await reconciler.inspectPreflight();
      assert.equal(preflight.workspacesCompatibility?.canMapDeterministically, false);
      assert.equal(preflight.workspacesCompatibility?.unmappableCanvasCount, 1);
      assert.equal(preflight.readyForOperationalCutover, false);

      const applyRes = await reconciler.reconcile({ dryRun: false });
      assert.equal(applyRes.verified, false);
      assert.ok(applyRes.deferredConstraints.some((d) => d.name === 'workspaces_canvas_backfill'));
      assert.ok(applyRes.deferredConstraints.some((d) => d.name === 'not_null_workspaces_canvas'));

      const rowRes = await adapter.query<{ canvas: unknown; config: Record<string, unknown> }>(
        `SELECT canvas, config FROM workspaces WHERE id = $1;`,
        [badId]
      );
      assert.equal(rowRes.rows[0]?.canvas, null);
      assert.deepEqual(rowRes.rows[0]?.config, {});
    } finally {
      await adapter.close();
    }
  }
});

test('REALPG-009: migrateLegacy.ts rejects invalid CLI flags and always emits structured JSON diagnostics on stdout alongside stderr on failure', async () => {
  assert.equal(parseMigrateLegacyCliArgs(['--source=neon', '--dry-run']).ok, true);
  assert.equal(parseMigrateLegacyCliArgs(['--source=file', '--file=.neecap-store.json', '--execute']).ok, true);
  assert.equal(parseMigrateLegacyCliArgs(['--dry-run', '--execute']).ok, false);
  assert.equal(parseMigrateLegacyCliArgs(['--source=invalid']).ok, false);
  assert.equal(parseMigrateLegacyCliArgs(['--unknown-flag']).ok, false);

  const cliMissingDb = spawnSync(
    process.execPath,
    ['--import', 'tsx', 'src/server/db/scripts/migrateLegacy.ts', '--source=neon', '--dry-run'],
    {
      cwd: process.cwd(),
      env: { ...process.env, DATABASE_URL: '' },
      encoding: 'utf-8',
    }
  );
  assert.notEqual(cliMissingDb.status, 0);
  assert.match(cliMissingDb.stderr, /DATABASE_URL is not configured/i);
  const parsedStdout = JSON.parse(cliMissingDb.stdout);
  assert.equal(parsedStdout.mode, 'dry_run_simulation');
  assert.equal(parsedStdout.dryRun, true);
  assert.equal(parsedStdout.source, 'neon');
  assert.equal(parsedStdout.status, 'failed');
  assert.equal(parsedStdout.databaseMutated, false);
  assert.equal(parsedStdout.gate.allowed, false);
  assert.match(parsedStdout.failureReason, /DATABASE_URL is not configured/i);

  const cliConflict = spawnSync(
    process.execPath,
    ['--import', 'tsx', 'src/server/db/scripts/migrateLegacy.ts', '--source=neon', '--dry-run', '--execute'],
    {
      cwd: process.cwd(),
      env: { ...process.env, DATABASE_URL: '' },
      encoding: 'utf-8',
    }
  );
  assert.notEqual(cliConflict.status, 0);
  assert.match(cliConflict.stderr, /Conflicting execution flags/i);
  const parsedConflict = JSON.parse(cliConflict.stdout);
  assert.equal(parsedConflict.status, 'failed');
  assert.equal(parsedConflict.databaseMutated, false);
  assert.match(parsedConflict.failureReason, /--dry-run cannot be combined with --execute/i);
});
