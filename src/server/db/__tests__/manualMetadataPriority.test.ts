import test from 'node:test';
import assert from 'node:assert/strict';
import { v4 as uuidv4 } from 'uuid';
import { BUNDLED_MIGRATION_FILES } from '../bundledMigrations.ts';
import { DatabaseConnection } from '../connection.ts';
import { ListeningRepository } from '../repositories/listeningRepository.ts';
import { MetadataRepository } from '../repositories/metadataRepository.ts';
import { EnrichmentService } from '../services/enrichmentService.ts';
import { NormalizationService } from '../services/normalizationService.ts';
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

test('MANUAL-META-001: Manual edit propagates across same track_id, survives re-normalization & new listens, and blocks lower-priority enrichment', async () => {
  const { adapter, conn } = await setupPg();
  try {
    const recMbid = 'aa7c7010-2c44-4c6e-8c1e-0f5d42aa0100';
    const rawId1 = uuidv4();
    const rawId2 = uuidv4();
    const rawId3 = uuidv4();

    const makePayload = (ts: number) => ({
      listened_at: ts,
      track_metadata: {
        track_name: 'Original Title',
        artist_name: 'Original Artist',
        release_name: 'Original Album',
        mbid_mapping: { recording_mbid: recMbid },
      },
    });

    await conn.query(
      `INSERT INTO raw_scrobbles (id, source_id, source_event_id, payload_hash, raw_payload, received_at)
       VALUES
         ($1, 'listenbrainz', 'mm-1', 'hmm-1', $4::jsonb, NOW()),
         ($2, 'listenbrainz', 'mm-2', 'hmm-2', $5::jsonb, NOW()),
         ($3, 'listenbrainz', 'mm-3', 'hmm-3', $6::jsonb, NOW());`,
      [
        rawId1,
        rawId2,
        rawId3,
        JSON.stringify(makePayload(1734000001)),
        JSON.stringify(makePayload(1734000002)),
        JSON.stringify(makePayload(1734000003)),
      ]
    );

    const rawRows = (
      await conn.query(`SELECT * FROM raw_scrobbles ORDER BY source_event_id ASC;`)
    ).rows as never[];

    const normSvc = new NormalizationService(conn);
    const listeningRepo = new ListeningRepository();
    const metadataRepo = new MetadataRepository();
    const enrichSvc = new EnrichmentService(conn);

    // 1. Normalize first two listens onto the same track_id
    const n1 = await conn.withTransaction((tx) =>
      normSvc.normalizeSingleRawScrobble(tx, rawRows[0], { useSavepoint: true })
    );
    const n2 = await conn.withTransaction((tx) =>
      normSvc.normalizeSingleRawScrobble(tx, rawRows[1], { useSavepoint: true })
    );
    assert.equal(n1.ok, true);
    assert.equal(n2.ok, true);
    if (!n1.ok || !n2.ok) return;

    const trackId = n1.normalized.track_id!;
    assert.equal(n2.normalized.track_id, trackId);

    // 2. Manual edit ONLY on scrobble #1 must propagate to scrobble #2 (same track_id)
    const affected = await conn.withTransaction((tx) =>
      listeningRepo.updateNormalizedScrobblesMetadataByIds(tx, [n1.normalized.id], {
        trackName: 'Manual Title',
        artistName: 'Manual Artist',
        albumName: 'Manual Album',
        mainGenre: 'Shoegaze',
        subGenre: 'Dream Pop',
      })
    );
    assert.equal(affected, 2);

    const checkAfterEdit = (
      await conn.query<{
        id: string;
        track_name: string;
        artist_name: string;
        album_name: string | null;
        main_genre_name: string | null;
        sub_genre_name: string | null;
        main_genre_id: string | null;
        sub_genre_id: string | null;
        metadata_status: string;
      }>(
        `SELECT id, track_name, artist_name, album_name, main_genre_name, sub_genre_name,
                main_genre_id, sub_genre_id, metadata_status
         FROM normalized_scrobbles
         WHERE track_id = $1;`,
        [trackId]
      )
    ).rows;
    assert.equal(checkAfterEdit.length, 2);
    for (const row of checkAfterEdit) {
      assert.equal(row.track_name, 'Manual Title');
      assert.equal(row.artist_name, 'Manual Artist');
      assert.equal(row.album_name, 'Manual Album');
      assert.equal(row.main_genre_name, 'Shoegaze');
      assert.equal(row.sub_genre_name, 'Dream Pop');
      assert.ok(row.main_genre_id);
      assert.ok(row.sub_genre_id);
      assert.equal(row.metadata_status, 'Available');
    }

    // 3. Verify manual priority (1000) recorded in entity_metadata + metadata_provenance
    const provRows = await conn.withTransaction((tx) =>
      metadataRepo.getProvenanceForEntity(tx, 'track', trackId)
    );
    assert.equal(provRows[0]?.provider, 'manual');
    assert.equal(provRows[0]?.priority, 1000);

    // 4. Lower-priority enrichment (musicbrainz 800 & listenbrainz 700 bulk) must NOT overwrite
    await enrichSvc.applyTrackFallbackMetadata(trackId, {
      provider: 'musicbrainz',
      metadataStatus: 'Available',
      mainGenre: 'Pop',
      subGenre: 'Synthpop',
      releaseYear: 1999,
    });
    const bulkMap = new Map([
      [
        recMbid,
        {
          recordingMbid: recMbid,
          artistMbid: null,
          releaseMbid: null,
          releaseYear: 2001,
          mainGenre: 'Metal',
          subGenre: 'Nu Metal',
          area: 'US',
          tags: ['metal'],
          coverArtUrl: null,
        },
      ],
    ]);
    await enrichSvc.applyBulkRecordingMetadata(bulkMap, 'listenbrainz');

    const afterEnrich = (
      await conn.query<{
        main_genre_name: string | null;
        sub_genre_name: string | null;
        release_year: number | null;
      }>(`SELECT main_genre_name, sub_genre_name, release_year FROM normalized_scrobbles WHERE id = $1;`, [
        n1.normalized.id,
      ])
    ).rows[0];
    assert.equal(afterEnrich.main_genre_name, 'Shoegaze');
    assert.equal(afterEnrich.sub_genre_name, 'Dream Pop');
    // Un-edited NULL release_year still enriches cleanly from albums via the fixed PostgreSQL query.
    assert.equal(afterEnrich.release_year, 1999);

    // 5. Re-normalizing scrobble #1 (even with conflicting hint) preserves manual metadata AND keeps same track_id
    const reNorm1 = await conn.withTransaction((tx) =>
      normSvc.normalizeSingleRawScrobble(tx, rawRows[0], {
        hint: { trackName: 'Hint Override', mainGenre: 'Country' },
        useSavepoint: true,
      })
    );
    assert.equal(reNorm1.ok, true);
    if (reNorm1.ok) {
      assert.equal(reNorm1.normalized.track_id, trackId);
      assert.equal(reNorm1.normalized.track_name, 'Manual Title');
      assert.equal(reNorm1.normalized.artist_name, 'Manual Artist');
      assert.equal(reNorm1.normalized.album_name, 'Manual Album');
      assert.equal(reNorm1.normalized.main_genre_name, 'Shoegaze');
      assert.equal(reNorm1.normalized.sub_genre_name, 'Dream Pop');
      assert.equal(reNorm1.normalized.metadata_status, 'Available');
    }

    // 6. Normalizing a brand-new listen (#3) on the same track_id automatically inherits manual overrides
    const n3 = await conn.withTransaction((tx) =>
      normSvc.normalizeSingleRawScrobble(tx, rawRows[2], { useSavepoint: true })
    );
    assert.equal(n3.ok, true);
    if (n3.ok) {
      assert.equal(n3.normalized.track_id, trackId);
      assert.equal(n3.normalized.track_name, 'Manual Title');
      assert.equal(n3.normalized.artist_name, 'Manual Artist');
      assert.equal(n3.normalized.album_name, 'Manual Album');
      assert.equal(n3.normalized.main_genre_name, 'Shoegaze');
      assert.equal(n3.normalized.sub_genre_name, 'Dream Pop');
      assert.equal(n3.normalized.metadata_status, 'Available');
    }

    const totalTracks = Number(
      (await conn.query<{ cnt: string }>(`SELECT COUNT(*) AS cnt FROM tracks;`)).rows[0].cnt
    );
    assert.equal(totalTracks, 1);

    // 7. Subsequent manual edit on sibling scrobble #2 overrides #1 even when re-normalizing #1
    await new Promise((r) => setTimeout(r, 15));
    await conn.withTransaction((tx) =>
      listeningRepo.updateNormalizedScrobblesMetadataByIds(tx, [n2.normalized.id], {
        mainGenre: 'Noise Pop',
      })
    );
    const reNorm1Again = await conn.withTransaction((tx) =>
      normSvc.normalizeSingleRawScrobble(tx, rawRows[0], { useSavepoint: true })
    );
    assert.equal(reNorm1Again.ok, true);
    if (reNorm1Again.ok) {
      assert.equal(reNorm1Again.normalized.main_genre_name, 'Noise Pop');
      assert.equal(reNorm1Again.normalized.track_name, 'Manual Title');
    }
  } finally {
    await adapter.close();
  }
});
