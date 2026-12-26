import test from 'node:test';
import assert from 'node:assert/strict';
import { v4 as uuidv4 } from 'uuid';
import { repairNormV1NullTracks } from '../../../../scripts/repair-norm-v1-null-tracks.ts';
import { BUNDLED_MIGRATION_FILES } from '../bundledMigrations.ts';
import { DatabaseConnection } from '../connection.ts';
import {
  CURRENT_NORMALIZATION_VERSION,
  NormalizationService,
} from '../services/normalizationService.ts';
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

test('NORM-VER-001: Empty or whitespace normalizationVersion falls back to CURRENT_NORMALIZATION_VERSION', async () => {
  const { adapter, conn } = await setupPg();
  try {
    const rawId1 = uuidv4();
    const rawId2 = uuidv4();
    await conn.query(
      `INSERT INTO raw_scrobbles (id, source_id, source_event_id, payload_hash, raw_payload, received_at)
       VALUES
         ($1, 'listenbrainz', 'ev-empty-1', 'hash-empty-1', $3::jsonb, NOW()),
         ($2, 'listenbrainz', 'ev-empty-2', 'hash-empty-2', $4::jsonb, NOW());`,
      [
        rawId1,
        rawId2,
        JSON.stringify({
          listened_at: 1733748906,
          track_metadata: { track_name: 'Track One', artist_name: 'Artist One' },
        }),
        JSON.stringify({
          listened_at: 1733748907,
          track_metadata: { track_name: 'Track Two', artist_name: 'Artist Two' },
        }),
      ]
    );

    const rawRows = (
      await conn.query(`SELECT * FROM raw_scrobbles ORDER BY source_event_id ASC;`)
    ).rows as never[];
    const svc = new NormalizationService(conn);

    const out1 = await conn.withTransaction((tx) =>
      svc.normalizeSingleRawScrobble(tx, rawRows[0], { normalizationVersion: '', useSavepoint: true })
    );
    const out2 = await conn.withTransaction((tx) =>
      svc.normalizeSingleRawScrobble(tx, rawRows[1], {
        normalizationVersion: '   ',
        useSavepoint: true,
      })
    );

    assert.equal(out1.ok, true);
    assert.equal(out2.ok, true);
    if (out1.ok) assert.equal(out1.normalized.normalization_version, CURRENT_NORMALIZATION_VERSION);
    if (out2.ok) assert.equal(out2.normalized.normalization_version, CURRENT_NORMALIZATION_VERSION);
  } finally {
    await adapter.close();
  }
});

test('REPAIR-NORM-V1-001: Dry-run is read-only and apply repairs only norm-v1 rows with track_id IS NULL while reporting twins', async () => {
  const { adapter, conn } = await setupPg();
  try {
    const rawRepairMbid = uuidv4();
    const rawRepairNoMbid = uuidv4();
    const rawTwinSource = uuidv4();
    const rawTwinExisting = uuidv4();
    const rawEmptyVer = uuidv4();
    const rawV2 = uuidv4();

    const normRepairMbid = uuidv4();
    const normRepairNoMbid = uuidv4();
    const normTwinSource = uuidv4();
    const normTwinExisting = uuidv4();
    const normEmptyVer = uuidv4();
    const normV2 = uuidv4();

    const recMbid = '404aa836-2c44-4c6e-8c1e-0f5d42aa0099';
    const existingArtistId = uuidv4();
    const existingTrackId = uuidv4();

    await conn.query(
      `INSERT INTO artists (id, canonical_name, normalized_name, metadata_status)
       VALUES ($1, 'Twin Artist', 'twin artist', 'Available');`,
      [existingArtistId]
    );
    await conn.query(
      `INSERT INTO tracks (id, title, normalized_title, artist_id, metadata_status)
       VALUES ($1, 'Twin Track', 'twin track', $2, 'Available');`,
      [existingTrackId, existingArtistId]
    );

    const payloadMbid = {
      listened_at: 1733748946,
      track_metadata: {
        track_name: 'Walk All Over You',
        artist_name: 'AC/DC',
        release_name: 'Highway to Hell',
        mbid_mapping: { recording_mbid: recMbid },
      },
    };
    const payloadNoMbid = {
      listened_at: 1733748950,
      track_metadata: {
        track_name: 'Plain Song',
        artist_name: 'Plain Artist',
      },
    };
    const payloadTwin = {
      listened_at: 1733748960,
      track_metadata: {
        track_name: 'Twin Track',
        artist_name: 'Twin Artist',
      },
    };

    await conn.query(
      `INSERT INTO raw_scrobbles (id, source_id, source_event_id, payload_hash, raw_payload, processing_status)
       VALUES
         ($1, 'listenbrainz', 'r1', 'h1', $7::jsonb, 'Normalized'),
         ($2, 'listenbrainz', 'r2', 'h2', $8::jsonb, 'Normalized'),
         ($3, 'listenbrainz', 'r3', 'h3', $9::jsonb, 'Normalized'),
         ($4, 'listenbrainz', 'r4', 'h4', $9::jsonb, 'Normalized'),
         ($5, 'listenbrainz', 'r5', 'h5', $8::jsonb, 'Normalized'),
         ($6, 'listenbrainz', 'r6', 'h6', $8::jsonb, 'Normalized');`,
      [
        rawRepairMbid,
        rawRepairNoMbid,
        rawTwinSource,
        rawTwinExisting,
        rawEmptyVer,
        rawV2,
        JSON.stringify(payloadMbid),
        JSON.stringify(payloadNoMbid),
        JSON.stringify(payloadTwin),
      ]
    );

    await conn.query(
      `INSERT INTO normalized_scrobbles (
         id, raw_scrobble_id, source_id, artist_id, album_id, track_id,
         artist_name, album_name, track_name, listened_at_utc, original_timestamp,
         normalization_version, processing_status, metadata_status, release_year
       ) VALUES
         ($1, $7, 'listenbrainz', NULL, NULL, NULL, 'AC/DC', 'Highway to Hell', 'Walk All Over You', '2024-12-09T12:55:46.000Z', '1733748946', 'norm-v1', 'Normalized', 'Available', 1979),
         ($2, $8, 'listenbrainz', NULL, NULL, NULL, 'Plain Artist', NULL, 'Plain Song', '2024-12-09T12:55:50.000Z', '1733748950', 'norm-v1', 'Normalized', 'Pending', NULL),
         ($3, $9, 'listenbrainz', NULL, NULL, NULL, 'Twin Artist', NULL, 'Twin Track', '2024-12-09T12:56:00.000Z', '1733748960', 'norm-v1', 'Normalized', 'Pending', NULL),
         ($4, $10, 'listenbrainz', $13, NULL, $14, 'Twin Artist', NULL, 'Twin Track', '2024-12-09T12:56:00.000Z', '1733748960', 'norm-v2.0', 'Normalized', 'Available', NULL),
         ($5, $11, 'listenbrainz', $13, NULL, $14, 'Plain Artist', NULL, 'Plain Song', '2024-12-09T12:56:10.000Z', '1733748970', '', 'Normalized', 'Available', NULL),
         ($6, $12, 'listenbrainz', $13, NULL, $14, 'Plain Artist', NULL, 'Plain Song', '2024-12-09T12:56:20.000Z', '1733748980', 'norm-v2.0', 'Normalized', 'Available', NULL);`,
      [
        normRepairMbid,
        normRepairNoMbid,
        normTwinSource,
        normTwinExisting,
        normEmptyVer,
        normV2,
        rawRepairMbid,
        rawRepairNoMbid,
        rawTwinSource,
        rawTwinExisting,
        rawEmptyVer,
        rawV2,
        existingArtistId,
        existingTrackId,
      ]
    );

    // 1. Dry-run must leave DB untouched
    const dry = await repairNormV1NullTracks(conn, { apply: false, limit: 100 });
    assert.equal(dry.mode, 'dry_run');
    assert.equal(dry.totalMatching, 3);
    assert.equal(dry.selected, 3);
    assert.equal(dry.hasRecordingMbid, 1);
    assert.equal(dry.missingTrackName, 0);
    assert.equal(dry.repaired, 0);
    assert.equal(dry.samples.length, 3);

    const afterDry = await conn.query<{ cnt: string }>(
      `SELECT COUNT(*) AS cnt FROM normalized_scrobbles WHERE normalization_version = 'norm-v1' AND track_id IS NULL;`
    );
    assert.equal(Number(afterDry.rows[0].cnt), 3);

    // 2. Apply repairs non-twin norm-v1 rows, skips twin accurately, leaves '' and norm-v2.0 untouched
    const applied = await repairNormV1NullTracks(conn, { apply: true, limit: 100 });
    assert.equal(applied.mode, 'apply');
    assert.equal(applied.repaired, 2);
    assert.equal(applied.skippedTwin, 1);
    assert.equal(applied.failed, 0);
    assert.equal(applied.twins[0].rawScrobbleId, rawTwinSource);
    assert.equal(applied.twins[0].twinNormalizedId, normTwinExisting);

    const rows = (
      await conn.query<{
        id: string;
        track_id: string | null;
        artist_id: string | null;
        normalization_version: string;
        metadata_status: string;
        release_year: number | null;
      }>(
        `SELECT id, track_id, artist_id, normalization_version, metadata_status, release_year
         FROM normalized_scrobbles;`
      )
    ).rows;
    const byId = new Map(rows.map((r) => [r.id, r]));

    assert.ok(byId.get(normRepairMbid)?.track_id);
    assert.ok(byId.get(normRepairMbid)?.artist_id);
    assert.equal(byId.get(normRepairMbid)?.normalization_version, CURRENT_NORMALIZATION_VERSION);
    assert.equal(byId.get(normRepairMbid)?.metadata_status, 'Available');
    assert.equal(byId.get(normRepairMbid)?.release_year, 1979);

    assert.ok(byId.get(normRepairNoMbid)?.track_id);
    assert.equal(byId.get(normRepairNoMbid)?.normalization_version, CURRENT_NORMALIZATION_VERSION);

    // Twin row stayed untouched (reported in skippedTwin)
    assert.equal(byId.get(normTwinSource)?.track_id, null);
    assert.equal(byId.get(normTwinSource)?.normalization_version, 'norm-v1');

    // Empty-version and norm-v2.0 rows stayed untouched
    assert.equal(byId.get(normEmptyVer)?.normalization_version, '');
    assert.equal(byId.get(normV2)?.normalization_version, 'norm-v2.0');

    // Verify recording MBID was linked to the repaired track
    const mbidLink = await conn.query<{ entity_uuid: string }>(
      `SELECT entity_uuid FROM external_entity_ids WHERE provider = 'musicbrainz' AND entity_type = 'recording' AND external_id = $1;`,
      [recMbid]
    );
    assert.equal(mbidLink.rows[0]?.entity_uuid, byId.get(normRepairMbid)?.track_id);
  } finally {
    await adapter.close();
  }
});
