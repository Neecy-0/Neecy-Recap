import type {
  DataReconciliationReport,
  DbQueryable,
  LegacyMigrationCounts,
} from '../types.ts';
import {
  computeLegacySnapshotCounts,
  type LegacyMasterStoreSnapshot,
} from './legacyMasterStoreReader.ts';

export async function queryNeonRelationalCounts(db: DbQueryable): Promise<LegacyMigrationCounts> {
  const res = await db.query<{
    raw_count: string | number;
    norm_count: string | number;
    artist_count: string | number;
    album_count: string | number;
    track_count: string | number;
    ext_count: string | number;
    cp_count: string | number;
    job_count: string | number;
    ws_count: string | number;
    booklet_count: string | number;
  }>(
    `SELECT
       (SELECT COUNT(*) FROM raw_scrobbles) AS raw_count,
       (SELECT COUNT(*) FROM normalized_scrobbles) AS norm_count,
       (SELECT COUNT(*) FROM artists) AS artist_count,
       (SELECT COUNT(*) FROM albums) AS album_count,
       (SELECT COUNT(*) FROM tracks) AS track_count,
       (SELECT COUNT(*) FROM external_entity_ids) AS ext_count,
       (SELECT COUNT(*) FROM sync_checkpoints) AS cp_count,
       (SELECT COUNT(*) FROM sync_jobs) AS job_count,
       (SELECT COUNT(*) FROM workspaces WHERE deleted_at IS NULL) AS ws_count,
       (SELECT COUNT(*) FROM booklets) AS booklet_count;`
  );

  const row = res.rows[0];
  return {
    rawScrobbles: Number(row?.raw_count ?? 0),
    normalizedScrobbles: Number(row?.norm_count ?? 0),
    artists: Number(row?.artist_count ?? 0),
    albums: Number(row?.album_count ?? 0),
    tracks: Number(row?.track_count ?? 0),
    externalEntityIds: Number(row?.ext_count ?? 0),
    syncCheckpoints: Number(row?.cp_count ?? 0),
    syncJobs: Number(row?.job_count ?? 0),
    workspaces: Number(row?.ws_count ?? 0),
    booklets: Number(row?.booklet_count ?? 0),
  };
}

export async function generateReconciliationReport(
  db: DbQueryable,
  legacySnapshot: LegacyMasterStoreSnapshot
): Promise<DataReconciliationReport> {
  const legacyCounts = computeLegacySnapshotCounts(legacySnapshot);
  const neonCounts = await queryNeonRelationalCounts(db);

  const fkRes = await db.query<{
    norm_missing_raw: string | number;
    norm_missing_artist: string | number;
    norm_missing_track: string | number;
    album_missing_artist: string | number;
    track_missing_artist: string | number;
  }>(
    `SELECT
       (SELECT COUNT(*) FROM normalized_scrobbles n LEFT JOIN raw_scrobbles r ON r.id = n.raw_scrobble_id WHERE r.id IS NULL) AS norm_missing_raw,
       (SELECT COUNT(*) FROM normalized_scrobbles n LEFT JOIN artists a ON a.id = n.artist_id WHERE n.artist_id IS NOT NULL AND a.id IS NULL) AS norm_missing_artist,
       (SELECT COUNT(*) FROM normalized_scrobbles n LEFT JOIN tracks t ON t.id = n.track_id WHERE n.track_id IS NOT NULL AND t.id IS NULL) AS norm_missing_track,
       (SELECT COUNT(*) FROM albums al LEFT JOIN artists a ON a.id = al.artist_id WHERE al.artist_id IS NOT NULL AND a.id IS NULL) AS album_missing_artist,
       (SELECT COUNT(*) FROM tracks t LEFT JOIN artists a ON a.id = t.artist_id WHERE t.artist_id IS NOT NULL AND a.id IS NULL) AS track_missing_artist;`
  );
  const fk = fkRes.rows[0];
  const foreignKeyViolations = {
    normalizedMissingRaw: Number(fk?.norm_missing_raw ?? 0),
    normalizedMissingArtist: Number(fk?.norm_missing_artist ?? 0),
    normalizedMissingTrack: Number(fk?.norm_missing_track ?? 0),
    albumMissingArtist: Number(fk?.album_missing_artist ?? 0),
    trackMissingArtist: Number(fk?.track_missing_artist ?? 0),
  };

  const covRes = await db.query<{
    total_norm: string | number;
    with_genre: string | number;
    with_area: string | number;
    with_year: string | number;
    prov_count: string | number;
  }>(
    `SELECT
       (SELECT COUNT(*) FROM normalized_scrobbles) AS total_norm,
       (SELECT COUNT(*) FROM normalized_scrobbles WHERE main_genre_name IS NOT NULL) AS with_genre,
       (SELECT COUNT(*) FROM normalized_scrobbles WHERE area_name IS NOT NULL) AS with_area,
       (SELECT COUNT(*) FROM normalized_scrobbles WHERE release_year IS NOT NULL) AS with_year,
       (SELECT COUNT(*) FROM metadata_provenance) AS prov_count;`
  );
  const cov = covRes.rows[0];
  const metadataCoverage = {
    totalNormalized: Number(cov?.total_norm ?? 0),
    withGenre: Number(cov?.with_genre ?? 0),
    withArea: Number(cov?.with_area ?? 0),
    withReleaseYear: Number(cov?.with_year ?? 0),
    provenanceRecords: Number(cov?.prov_count ?? 0),
  };

  const metrics: Array<{
    key: keyof LegacyMigrationCounts;
    label: string;
    allowDedupReduction?: boolean;
  }> = [
    { key: 'rawScrobbles', label: 'Raw scrobbles', allowDedupReduction: true },
    { key: 'normalizedScrobbles', label: 'Normalized scrobbles', allowDedupReduction: true },
    { key: 'artists', label: 'Artists', allowDedupReduction: true },
    { key: 'albums', label: 'Albums', allowDedupReduction: true },
    { key: 'tracks', label: 'Tracks', allowDedupReduction: true },
    { key: 'externalEntityIds', label: 'External entity IDs', allowDedupReduction: true },
    { key: 'syncCheckpoints', label: 'Sync checkpoints' },
    { key: 'syncJobs', label: 'Sync jobs' },
    { key: 'workspaces', label: 'Workspaces' },
    { key: 'booklets', label: 'Booklets' },
  ];

  const discrepancies: DataReconciliationReport['discrepancies'] = [];
  let unexpectedMismatch = false;

  for (const m of metrics) {
    const legacyValue = legacyCounts[m.key];
    const neonValue = neonCounts[m.key];
    const delta = neonValue - legacyValue;
    if (delta !== 0) {
      let explanation = 'Counts differ unexpectedly.';
      if (delta > 0) {
        explanation = 'Neon contains additional relational records added post-cutover or from prior migrations.';
      } else if (m.allowDedupReduction) {
        explanation =
          'Neon count is lower due to strict deduplication on external IDs / payload hash or dead-letter quarantine of invalid legacy items.';
      } else {
        unexpectedMismatch = true;
      }
      if (delta < 0 && !m.allowDedupReduction) {
        unexpectedMismatch = true;
      }
      discrepancies.push({
        metric: m.label,
        legacyValue,
        neonValue,
        delta,
        explanation,
      });
    }
  }

  const fkTotal =
    foreignKeyViolations.normalizedMissingRaw +
    foreignKeyViolations.normalizedMissingArtist +
    foreignKeyViolations.normalizedMissingTrack +
    foreignKeyViolations.albumMissingArtist +
    foreignKeyViolations.trackMissingArtist;

  if (fkTotal > 0) {
    unexpectedMismatch = true;
  }

  return {
    checkedAt: new Date().toISOString(),
    matched: !unexpectedMismatch && fkTotal === 0,
    legacyCounts,
    neonCounts,
    foreignKeyViolations,
    metadataCoverage,
    discrepancies,
  };
}
