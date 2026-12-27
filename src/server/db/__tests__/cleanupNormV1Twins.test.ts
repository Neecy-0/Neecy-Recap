import test from 'node:test';
import assert from 'node:assert/strict';
import { v4 as uuidv4 } from 'uuid';
import { cleanupNormV1DuplicateTwins } from '../../../../scripts/cleanup-norm-v1-duplicate-twins.ts';
import { BUNDLED_MIGRATION_FILES } from '../bundledMigrations.ts';
import { DatabaseConnection } from '../connection.ts';
import { PglitePostgresAdapter } from './pgliteAdapter.ts';

async function setupPg() {
  const adapter = new PglitePostgresAdapter();
  await adapter.ping();
  for (const mig of BUNDLED_MIGRATION_FILES) {
    await adapter.exec(mig.sql);
  }
  const conn = new DatabaseConnection(
    () => ({ connectionString: 'postgres://test:secret@localhost:5432/neecap_pglite' }),
    () => adapter
  );
  return { adapter, conn };
}

test('CLEANUP-NORM-V1-TWINS-001: Dry-run is read-only and apply deletes only norm-v1 NULL rows with a linked twin while preserving raw_scrobbles', async () => {
  const { adapter, conn } = await setupPg();
  try {
    const artistId = uuidv4();
    const trackId = uuidv4();
    await conn.query(
      `INSERT INTO artists (id, canonical_name, normalized_name, metadata_status)
       VALUES ($1, 'Pearl Jam', 'pearl jam', 'Available');`,
      [artistId]
    );
    await conn.query(
      `INSERT INTO tracks (id, title, normalized_title, artist_id, metadata_status)
       VALUES ($1, 'Yellow Ledbetter', 'yellow ledbetter', $2, 'Available');`,
      [trackId, artistId]
    );

    const rawTwinDup = uuidv4();
    const rawLinked = uuidv4();
    const rawSoloNull = uuidv4();
    const rawLegacy = uuidv4();
    const rawEmptyVer = uuidv4();

    await conn.query(
      `INSERT INTO raw_scrobbles (id, source_id, source_event_id, payload_hash, raw_payload, processing_status)
       VALUES
         ($1, 'listenbrainz', 't1', 'ht1', '{"n":1}'::jsonb, 'Normalized'),
         ($2, 'listenbrainz', 't2', 'ht2', '{"n":2}'::jsonb, 'Normalized'),
         ($3, 'listenbrainz', 't3', 'ht3', '{"n":3}'::jsonb, 'Normalized'),
         ($4, 'listenbrainz', 't4', 'ht4', '{"n":4}'::jsonb, 'Normalized'),
         ($5, 'listenbrainz', 't5', 'ht5', '{"n":5}'::jsonb, 'Normalized');`,
      [rawTwinDup, rawLinked, rawSoloNull, rawLegacy, rawEmptyVer]
    );

    const normTwinDup = uuidv4();
    const normLinked = uuidv4();
    const normSoloNull = uuidv4();
    const normLegacy = uuidv4();
    const normEmptyVer = uuidv4();

    await conn.query(
      `INSERT INTO normalized_scrobbles (
         id, raw_scrobble_id, source_id, artist_id, album_id, track_id,
         artist_name, album_name, track_name, listened_at_utc, original_timestamp,
         normalization_version, processing_status, metadata_status
       ) VALUES
         ($1, $6, 'listenbrainz', NULL, NULL, NULL, 'Pearl Jam', NULL, 'Yellow Ledbetter', '2026-12-05T08:36:32.000Z', '1', 'norm-v1', 'Normalized', 'Available'),
         ($2, $7, 'listenbrainz', $11, NULL, $12, 'Pearl Jam', 'Lost Dogs', 'yellow ledbetter', '2026-12-05T08:36:32.000Z', '1', 'norm-v2.0', 'Normalized', 'Available'),
         ($3, $8, 'listenbrainz', NULL, NULL, NULL, 'Pearl Jam', NULL, 'No Twin Track', '2026-12-05T09:00:00.000Z', '2', 'norm-v1', 'Normalized', 'Pending'),
         ($4, $9, 'listenbrainz', $11, NULL, $12, 'Pearl Jam', NULL, 'Yellow Ledbetter', '2026-12-05T08:36:32.000Z', '1', 'legacy-migrated-v1', 'Normalized', 'Available'),
         ($5, $10, 'listenbrainz', $11, NULL, $12, 'Pearl Jam', NULL, 'Yellow Ledbetter', '2026-12-05T08:36:32.000Z', '1', '', 'Normalized', 'Available');`,
      [
        normTwinDup,
        normLinked,
        normSoloNull,
        normLegacy,
        normEmptyVer,
        rawTwinDup,
        rawLinked,
        rawSoloNull,
        rawLegacy,
        rawEmptyVer,
        artistId,
        trackId,
      ]
    );

    const provId = uuidv4();
    await conn.query(
      `INSERT INTO metadata_provenance (
         id, entity_type, entity_id, provider, metadata_version, enrichment_status
       ) VALUES ($1, 'normalized_scrobble', $2, 'listenbrainz', 'norm-v1', 'Available');`,
      [provId, normTwinDup]
    );

    // 1. Dry-run leaves everything untouched
    const dry = await cleanupNormV1DuplicateTwins(conn, { apply: false, limit: 100 });
    assert.equal(dry.mode, 'dry_run');
    assert.equal(dry.totalMatchingTwins, 1);
    assert.equal(dry.totalUnlinkedWithoutTwin, 1);
    assert.equal(dry.selected, 1);
    assert.equal(dry.deleted, 0);

    const countBefore = await conn.query<{ cnt: string }>(`SELECT COUNT(*) AS cnt FROM normalized_scrobbles;`);
    assert.equal(Number(countBefore.rows[0].cnt), 5);

    // 2. Apply deletes ONLY normTwinDup and its keyed metadata_provenance
    const applied = await cleanupNormV1DuplicateTwins(conn, { apply: true, limit: 100 });
    assert.equal(applied.mode, 'apply');
    assert.equal(applied.deleted, 1);
    assert.equal(applied.remainingEstimate, 0);
    assert.equal(applied.totalUnlinkedWithoutTwin, 1);

    const remainingIds = new Set(
      (await conn.query<{ id: string }>(`SELECT id FROM normalized_scrobbles;`)).rows.map((r) => r.id)
    );
    assert.ok(!remainingIds.has(normTwinDup));
    assert.ok(remainingIds.has(normLinked));
    assert.ok(remainingIds.has(normSoloNull));
    assert.ok(remainingIds.has(normLegacy));
    assert.ok(remainingIds.has(normEmptyVer));

    // raw_scrobbles stays 100% intact
    const rawCount = await conn.query<{ cnt: string }>(`SELECT COUNT(*) AS cnt FROM raw_scrobbles;`);
    assert.equal(Number(rawCount.rows[0].cnt), 5);

    // metadata_provenance keyed to deleted normalized row was removed
    const provCount = await conn.query<{ cnt: string }>(
      `SELECT COUNT(*) AS cnt FROM metadata_provenance WHERE entity_id = $1;`,
      [normTwinDup]
    );
    assert.equal(Number(provCount.rows[0].cnt), 0);
  } finally {
    await adapter.close();
  }
});
