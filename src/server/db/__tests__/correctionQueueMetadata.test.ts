/**
 * Correction tests A, B, C:
 *  A. Queue / lease integrity (valid, expired, lost ownership, takeover, concurrent claim,
 *     atomic success/failure, renewal, attempt history preserved)
 *  B. Dashboard is read-only (no direct provider calls) + backlog eligibility for missing art
 *  C. Metadata status consistency for artist/album/track (Available/Unavailable/Pending/Error),
 *     priority protection, and non-destructive metadata updates
 *
 * Uses the in-memory PostgreSQL adapter only. Never touches Neon or any external provider.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { v4 as uuidv4 } from 'uuid';
import { DatabaseConnection } from '../connection.ts';
import { MigrationManager } from '../migrationManager.ts';
import {
  ListeningRepository,
  MetadataRepository,
  MusicEntityRepository,
  SyncRepository,
} from '../repositories/index.ts';
import { EnrichmentService, seedEnrichmentBacklog } from '../services/index.ts';
import { InMemoryPostgresAdapter } from './testPostgresAdapter.ts';

async function setupDb() {
  const adapter = new InMemoryPostgresAdapter();
  const conn = new DatabaseConnection(
    () => ({ connectionString: 'postgres://test:secret@localhost:5432/neecap_test' }),
    () => adapter
  );
  const mig = await new MigrationManager(conn).runPendingMigrations();
  assert.equal(mig.failed, null);
  return { adapter, conn };
}

const entityRepo = new MusicEntityRepository();
const metaRepo = new MetadataRepository();
const listeningRepo = new ListeningRepository();

async function seedScrobble(
  adapter: InMemoryPostgresAdapter,
  conn: DatabaseConnection,
  input: {
    artistId: string | null;
    albumId: string | null;
    trackId: string | null;
    artistName?: string;
    albumName?: string | null;
    trackName?: string;
    metadataStatus?: 'Pending' | 'Available' | 'Unavailable' | 'Error';
  }
) {
  const rawId = uuidv4();
  // Minimal raw row so the normalized_scrobbles FK/existence check passes in the adapter.
  adapter.getState().rawScrobbles.push({ id: rawId } as never);
  return listeningRepo.upsertNormalizedScrobble(conn, {
    rawScrobbleId: rawId,
    sourceId: 'listenbrainz',
    artistId: input.artistId,
    albumId: input.albumId,
    trackId: input.trackId,
    artistName: input.artistName ?? 'Test Artist',
    albumName: input.albumName ?? 'Test Album',
    trackName: input.trackName ?? 'Test Track',
    listenedAtUtc: new Date().toISOString(),
    originalTimestamp: String(Math.floor(Date.now() / 1000)),
    processingStatus: 'Normalized',
    metadataStatus: input.metadataStatus ?? 'Pending',
    releaseYear: null,
    mainGenreName: null,
    areaName: null,
    tags: [],
    coverArtUrl: null,
  });
}

// ---------------------------------------------------------------------------
// A. Queue / lease integrity
// ---------------------------------------------------------------------------

test('A-1: claim, lease renewal and atomic completion require matching job + worker + claimed status + valid lease', async () => {
  const { adapter, conn } = await setupDb();
  const svc = new EnrichmentService(conn);

  const entityId = uuidv4();
  await svc.enqueue(conn, {
    entityType: 'artist',
    entityId,
    targetProvider: 'theaudiodb',
    maxAttempts: 5,
  });

  const claimed = await svc.claimBatch('worker-1', 5, 60);
  assert.equal(claimed.length, 1);
  const job = claimed[0];
  assert.equal(job.status, 'claimed');
  assert.equal(job.claimed_by, 'worker-1');
  assert.equal(job.attempts, 0);
  assert.ok(job.lease_expires_at && new Date(job.lease_expires_at).getTime() > Date.now());

  const leaseBefore = new Date(job.lease_expires_at!).getTime();

  // Renewal by a non-owner is rejected; by the owner succeeds and pushes the lease forward.
  assert.equal(await svc.renewLease(job, 'worker-2', 120), false);
  assert.equal(await svc.renewLease(job, 'worker-1', 120), true);
  const stateRow = adapter.getState().enrichmentJobs.find((j) => j.id === job.id)!;
  assert.ok(new Date(stateRow.lease_expires_at!).getTime() > leaseBefore);

  // Completion by a non-owner is rejected and changes nothing.
  assert.equal(await svc.markSucceeded(job, 'worker-2', { ok: true }), false);
  let row = adapter.getState().enrichmentJobs.find((j) => j.id === job.id)!;
  assert.equal(row.status, 'claimed');
  assert.equal(row.claimed_by, 'worker-1');
  assert.equal(adapter.getState().enrichmentAttempts.length, 0);

  // Completion by the owner succeeds atomically: job completed + exactly one succeeded attempt.
  assert.equal(await svc.markSucceeded(job, 'worker-1', { ok: true }), true);
  row = adapter.getState().enrichmentJobs.find((j) => j.id === job.id)!;
  assert.equal(row.status, 'completed');
  assert.equal(row.claimed_by, null);
  assert.equal(row.lease_expires_at, null);
  assert.equal(row.attempts, 1);
  const attempts = adapter.getState().enrichmentAttempts;
  assert.equal(attempts.length, 1);
  assert.equal(attempts[0].status, 'succeeded');
  assert.equal(attempts[0].attempt_number, 1);

  // A stale completion for the already-completed job is rejected without adding attempts.
  assert.equal(await svc.markSucceeded({ ...job, attempts: 0 }, 'worker-1', { ok: true }), false);
  assert.equal(adapter.getState().enrichmentAttempts.length, 1);
});

test('A-2: expired lease cannot be renewed/completed/failed; recovery by another worker preserves attempt history', async () => {
  const { adapter, conn } = await setupDb();
  const svc = new EnrichmentService(conn);

  const entityId = uuidv4();
  await svc.enqueue(conn, {
    entityType: 'artist',
    entityId,
    targetProvider: 'theaudiodb',
    maxAttempts: 5,
  });

  const claim1 = await svc.claimBatch('worker-1', 5, 30);
  assert.equal(claim1.length, 1);
  const stateRow = adapter.getState().enrichmentJobs.find((j) => j.id === claim1[0].id)!;

  // Simulate prior attempt history (2 failed attempts already recorded) and an expired lease.
  stateRow.attempts = 2;
  stateRow.lease_expires_at = new Date(Date.now() - 5_000).toISOString();
  stateRow.claimed_at = new Date(Date.now() - 60_000).toISOString();

  // Owner with expired lease: renewal, success, unavailable and failure are ALL rejected atomically.
  assert.equal(await svc.renewLease(claim1[0], 'worker-1', 60), false);
  assert.equal(await svc.markSucceeded(claim1[0], 'worker-1', { ok: true }), false);
  assert.equal(await svc.markUnavailable(claim1[0], 'worker-1', { reason: 'x' }), false);
  assert.equal(
    await svc.markFailed(claim1[0], 'worker-1', { code: 'provider_transient_error', message: 'x' }),
    false
  );
  assert.equal(stateRow.status, 'claimed');
  assert.equal(stateRow.claimed_by, 'worker-1');
  assert.equal(stateRow.attempts, 2);
  assert.equal(adapter.getState().enrichmentAttempts.length, 0);

  // Another worker recovers the expired claim. Attempt history is preserved (not reset to 0).
  const claim2 = await svc.claimBatch('worker-2', 5, 30);
  assert.equal(claim2.length, 1);
  assert.equal(claim2[0].id, claim1[0].id);
  assert.equal(claim2[0].claimed_by, 'worker-2');
  assert.equal(claim2[0].status, 'claimed');
  assert.equal(claim2[0].attempts, 2);
  assert.ok(new Date(claim2[0].lease_expires_at!).getTime() > Date.now());

  // The previous owner (stale claim object) can no longer persist anything.
  assert.equal(await svc.renewLease(claim1[0], 'worker-1', 60), false);
  assert.equal(await svc.markSucceeded({ ...claim1[0], attempts: 2 }, 'worker-1', { ok: true }), false);
  const afterTakeover = adapter.getState().enrichmentJobs.find((j) => j.id === claim1[0].id)!;
  assert.equal(afterTakeover.claimed_by, 'worker-2');
  assert.equal(adapter.getState().enrichmentAttempts.length, 0);

  // The new owner records a retryable failure: attempt 3 (continues history), status failed.
  const failed = await svc.markFailed(
    claim2[0],
    'worker-2',
    { code: 'provider_transient_error', message: 'upstream 503' },
    { permanent: false }
  );
  assert.equal(failed, true);
  const failedRow = adapter.getState().enrichmentJobs.find((j) => j.id === claim1[0].id)!;
  assert.equal(failedRow.status, 'failed');
  assert.equal(failedRow.attempts, 3);
  assert.equal(failedRow.claimed_by, null);
  assert.equal(failedRow.claimed_at, null);
  assert.ok(new Date(failedRow.next_run_at).getTime() > Date.now());
  const attempts = adapter.getState().enrichmentAttempts;
  assert.equal(attempts.length, 1);
  assert.equal(attempts[0].attempt_number, 3);
  assert.equal(attempts[0].status, 'failed');
});

test('A-3: takeover — ownership validation prevents the losing worker from overwriting the new owner', async () => {
  const { adapter, conn } = await setupDb();
  const svc = new EnrichmentService(conn);

  const entityId = uuidv4();
  await svc.enqueue(conn, {
    entityType: 'artist',
    entityId,
    targetProvider: 'theaudiodb',
    maxAttempts: 5,
  });

  const claim1 = await svc.claimBatch('worker-old', 5, 30);
  assert.equal(claim1.length, 1);
  const stateRow = adapter.getState().enrichmentJobs.find((j) => j.id === claim1[0].id)!;

  // Lease expires while worker-old is still "processing".
  stateRow.lease_expires_at = new Date(Date.now() - 1_000).toISOString();

  // worker-new takes over.
  const claim2 = await svc.claimBatch('worker-new', 5, 30);
  assert.equal(claim2.length, 1);
  let fresh = adapter.getState().enrichmentJobs.find((j) => j.id === claim1[0].id)!;
  assert.equal(fresh.claimed_by, 'worker-new');

  // worker-old's late completion is rejected; worker-new's succeeds with a fresh attempt number.
  assert.equal(await svc.markSucceeded(claim1[0], 'worker-old', { stale: true }), false);
  fresh = adapter.getState().enrichmentJobs.find((j) => j.id === claim1[0].id)!;
  assert.equal(fresh.status, 'claimed');
  assert.equal(fresh.last_error, null);

  const staleClaim2 = { ...claim2[0] };
  assert.equal(await svc.markSucceeded(claim2[0], 'worker-new', { ok: true }), true);
  fresh = adapter.getState().enrichmentJobs.find((j) => j.id === claim1[0].id)!;
  assert.equal(fresh.status, 'completed');
  assert.equal(fresh.claimed_by, null);
  const attempts = adapter.getState().enrichmentAttempts;
  assert.equal(attempts.length, 1);
  assert.equal(attempts[0].worker_id, 'worker-new');
  assert.deepEqual(attempts[0].provider_response, { ok: true });
  // The stale worker attempt never appears in history.
  assert.equal(attempts.some((a) => a.worker_id === 'worker-old'), false);
  assert.equal(await svc.markFailed(staleClaim2, 'worker-new', { code: 'x', message: 'y' }), false);
});

test('A-4: concurrent claims never hand the same job to two workers', async () => {
  const { adapter, conn } = await setupDb();
  const svc = new EnrichmentService(conn);

  const entityId = uuidv4();
  await svc.enqueue(conn, {
    entityType: 'artist',
    entityId,
    targetProvider: 'theaudiodb',
    maxAttempts: 5,
  });

  const [a, b] = await Promise.all([
    svc.claimBatch('worker-a', 5, 60),
    svc.claimBatch('worker-b', 5, 60),
  ]);
  assert.equal(a.length + b.length, 1);
  const winner = a.length === 1 ? 'worker-a' : 'worker-b';
  const loser = winner === 'worker-a' ? 'worker-b' : 'worker-a';
  const row = adapter.getState().enrichmentJobs.find((j) => j.id === entityId || j.entity_id === entityId)!;
  assert.equal(row.status, 'claimed');
  assert.equal(row.claimed_by, winner);
  assert.equal(row.claimed_by === loser, false);

  // Ownership guard: the losing worker can neither renew nor complete the claim.
  assert.equal(await svc.renewLease(row, loser, 60), false);
  assert.equal(await svc.markSucceeded(row, loser, { ok: true }), false);
  assert.equal(row.status, 'claimed');
  assert.equal(adapter.getState().enrichmentAttempts.length, 0);
});

// ---------------------------------------------------------------------------
// B. Dashboard read-only + backlog eligibility
// ---------------------------------------------------------------------------

test('B-1: GET /api/v1/dashboard performs no provider lookups and no metadata mutations', () => {
  const serverSource = fs.readFileSync(path.resolve(process.cwd(), 'src/server/app.ts'), 'utf-8');

  // No direct provider integration import/call in the server entry point (except the scrobble
  // sync path, which imports ListenBrainz listen fetching).
  assert.equal(serverSource.includes('integrations/theaudiodb'), false);
  assert.equal(serverSource.includes('lookupTheAudioDbArtistImage'), false);
  assert.equal(serverSource.includes('lookupTheAudioDbAlbumCover'), false);
  assert.equal(serverSource.includes('lookupMusicBrainzRecording'), false);
  assert.equal(serverSource.includes('lookupCoverArt'), false);
  assert.equal(serverSource.includes('fetchListenBrainzMetadataBatch'), false);

  // The dashboard route body must be read-only: no writes / provider calls.
  const routeStart = serverSource.indexOf("app.get('/api/v1/dashboard'");
  assert.ok(routeStart >= 0, 'dashboard route must exist');
  const routeEnd = serverSource.indexOf('\n  });', routeStart);
  assert.ok(routeEnd > routeStart);
  const routeBody = serverSource.slice(routeStart, routeEnd);
  for (const forbidden of [
    'fetch(',
    'lookup',
    'updateArtistArtwork',
    'updateAlbumArtwork',
    'enqueue',
    'claim',
    'applyArtistArtwork',
    'applyAlbumCoverArt',
  ]) {
    assert.equal(
      routeBody.includes(forbidden),
      false,
      `dashboard route must not call ${forbidden}`
    );
  }
  assert.ok(routeBody.includes('computeDashboardSummary'));
  assert.ok(routeBody.includes('res.json(summary)'));
});

test('B-2: dashboard response shape is preserved (summary computed and returned unchanged by enrichment)', () => {
  const serverSource = fs.readFileSync(path.resolve(process.cwd(), 'src/server/app.ts'), 'utf-8');
  const routeStart = serverSource.indexOf("app.get('/api/v1/dashboard'");
  const routeEnd = serverSource.indexOf('\n  });', routeStart);
  const routeBody = serverSource.slice(routeStart, routeEnd);
  // Still accepts the same query parameters and returns the same summary object.
  for (const param of ['preset', 'startDate', 'endDate', 'tz']) {
    assert.ok(routeBody.includes(`req.query.${param}`), `dashboard still reads query.${param}`);
  }
  assert.ok(routeBody.includes('computeDashboardSummaryAsync(preset, startDate, endDate, tz)'));
  assert.ok(routeBody.includes('res.json(summary)'));
  assert.equal(routeBody.includes('res.json({'), false);
});

test('B-3: entities without artwork still enter the backlog even if image_checked_at is already set', async () => {
  const { adapter, conn } = await setupDb();

  // Artist A: no artwork, but a previous (failed/older) check stamped image_checked_at.
  const artistA = await entityRepo.createArtist(conn, {
    canonicalName: 'Artist Missing Art Checked',
    metadataStatus: 'Error',
  });
  adapter.getState().artists.find((a) => a.id === artistA.id)!.image_checked_at =
    '2026-01-01T00:00:00.000Z';

  // Artist B: already has artwork -> must not get an artwork job.
  const artistB = await entityRepo.createArtist(conn, {
    canonicalName: 'Artist With Art',
    metadataStatus: 'Available',
  });
  adapter.getState().artists.find((a) => a.id === artistB.id)!.image_url = 'https://img/b.jpg';

  await seedScrobble(adapter, conn, {
    artistId: artistA.id,
    albumId: null,
    trackId: null,
    artistName: 'Artist Missing Art Checked',
  });
  await seedScrobble(adapter, conn, {
    artistId: artistB.id,
    albumId: null,
    trackId: null,
    artistName: 'Artist With Art',
  });

  const summary = await seedEnrichmentBacklog(conn, { batchSize: 50, maxBatches: 5, maxJobs: 50 });
  const artistJobs = adapter
    .getState()
    .enrichmentJobs.filter((j) => j.entity_type === 'artist' && j.target_provider === 'theaudiodb');
  assert.equal(artistJobs.length, 1);
  assert.equal(artistJobs[0].entity_id, artistA.id);
  assert.equal(summary.jobsEnqueued, 1);

  // Re-seeding is idempotent: the existing job prevents duplicates even though art is still missing.
  const again = await seedEnrichmentBacklog(conn, { batchSize: 50, maxBatches: 5, maxJobs: 50 });
  assert.equal(again.jobsEnqueued, 0);
  assert.equal(adapter.getState().enrichmentJobs.length, 1);
});

// ---------------------------------------------------------------------------
// C. Metadata status consistency
// ---------------------------------------------------------------------------

test('C-1: artist Unavailable vs Error are distinct; only a definitive Unavailable stamps image_checked_at', async () => {
  const { adapter, conn } = await setupDb();
  const svc = new EnrichmentService(conn);

  const unavailableArtist = await entityRepo.createArtist(conn, {
    canonicalName: 'No Art Artist',
    metadataStatus: 'Pending',
  });
  await svc.applyUnavailableState('artist', unavailableArtist.id, 'theaudiodb', null, {
    reason: 'not_found',
  });

  const errorArtist = await entityRepo.createArtist(conn, {
    canonicalName: 'Errored Artist',
    metadataStatus: 'Pending',
  });
  await svc.applyErrorState('artist', errorArtist.id, 'theaudiodb', null, {
    code: 'provider_transient_error',
  });

  const state = adapter.getState();
  const aRow = state.artists.find((a) => a.id === unavailableArtist.id)!;
  assert.equal(aRow.metadata_status, 'Unavailable');
  assert.ok(aRow.image_checked_at, 'Unavailable (provider checked, no art) stamps image_checked_at');
  assert.equal(aRow.image_url, null);

  const eRow = state.artists.find((a) => a.id === errorArtist.id)!;
  assert.equal(eRow.metadata_status, 'Error');
  assert.equal(eRow.image_checked_at, null, 'technical Error must NOT stamp image_checked_at');

  const aMeta = state.entityMetadata.find(
    (m) => m.entity_type === 'artist' && m.entity_id === unavailableArtist.id
  )!;
  assert.equal(aMeta.metadata_status, 'Unavailable');
  const eMeta = state.entityMetadata.find(
    (m) => m.entity_type === 'artist' && m.entity_id === errorArtist.id
  )!;
  assert.equal(eMeta.metadata_status, 'Error');

  const aLog = state.metadataRefreshLogs.find(
    (l) => l.entity_id === unavailableArtist.id && l.provider === 'theaudiodb'
  )!;
  assert.equal(aLog.outcome, 'unavailable');
  const eLog = state.metadataRefreshLogs.find(
    (l) => l.entity_id === errorArtist.id && l.provider === 'theaudiodb'
  )!;
  assert.equal(eLog.outcome, 'error');
});

test('C-2: album Unavailable vs Error are distinct; only Unavailable stamps cover_art_checked_at', async () => {
  const { adapter, conn } = await setupDb();
  const svc = new EnrichmentService(conn);

  const artist = await entityRepo.createArtist(conn, {
    canonicalName: 'Album Artist',
    metadataStatus: 'Available',
  });
  const albumA = await entityRepo.createAlbum(conn, {
    title: 'No Cover Album',
    artistId: artist.id,
    metadataStatus: 'Pending',
  });
  const albumB = await entityRepo.createAlbum(conn, {
    title: 'Errored Album',
    artistId: artist.id,
    metadataStatus: 'Pending',
  });

  await svc.applyUnavailableState('album', albumA.id, 'musicbrainz', 'release-mbid-a', {
    reason: 'no_cover_art',
  });
  await svc.applyErrorState('album', albumB.id, 'musicbrainz', null, {
    code: 'provider_transient_error',
  });

  const state = adapter.getState();
  const aRow = state.albums.find((a) => a.id === albumA.id)!;
  assert.equal(aRow.metadata_status, 'Unavailable');
  assert.ok(aRow.cover_art_checked_at);
  assert.equal(aRow.cover_art_url, null);

  const bRow = state.albums.find((a) => a.id === albumB.id)!;
  assert.equal(bRow.metadata_status, 'Error');
  assert.equal(bRow.cover_art_checked_at, null);

  assert.equal(
    state.entityMetadata.find((m) => m.entity_type === 'album' && m.entity_id === albumA.id)!
      .metadata_status,
    'Unavailable'
  );
  assert.equal(
    state.entityMetadata.find((m) => m.entity_type === 'album' && m.entity_id === albumB.id)!
      .metadata_status,
    'Error'
  );
});

test('C-3: track Unavailable vs Error propagate consistently to tracks + normalized_scrobbles', async () => {
  const { adapter, conn } = await setupDb();
  const svc = new EnrichmentService(conn);

  const artist = await entityRepo.createArtist(conn, {
    canonicalName: 'Track Artist',
    metadataStatus: 'Available',
  });
  const album = await entityRepo.createAlbum(conn, {
    title: 'Track Album',
    artistId: artist.id,
    metadataStatus: 'Available',
  });

  const trackA = await entityRepo.createTrack(conn, {
    title: 'Unavailable Track',
    artistId: artist.id,
    albumId: album.id,
    metadataStatus: 'Pending',
  });
  const trackB = await entityRepo.createTrack(conn, {
    title: 'Error Track',
    artistId: artist.id,
    albumId: album.id,
    metadataStatus: 'Pending',
  });
  const scrobbleA = await seedScrobble(adapter, conn, {
    artistId: artist.id,
    albumId: album.id,
    trackId: trackA.id,
    trackName: 'Unavailable Track',
  });
  const scrobbleB = await seedScrobble(adapter, conn, {
    artistId: artist.id,
    albumId: album.id,
    trackId: trackB.id,
    trackName: 'Error Track',
  });

  await svc.applyUnavailableState('track', trackA.id, 'musicbrainz', null, { reason: 'no_match' });
  await svc.applyErrorState('track', trackB.id, 'musicbrainz', null, {
    code: 'provider_transient_error',
  });

  const state = adapter.getState();
  assert.equal(state.tracks.find((t) => t.id === trackA.id)!.metadata_status, 'Unavailable');
  assert.equal(state.normalizedScrobbles.find((n) => n.id === scrobbleA.id)!.metadata_status, 'Unavailable');
  assert.equal(state.tracks.find((t) => t.id === trackB.id)!.metadata_status, 'Error');
  assert.equal(state.normalizedScrobbles.find((n) => n.id === scrobbleB.id)!.metadata_status, 'Error');

  assert.equal(
    state.entityMetadata.find((m) => m.entity_type === 'track' && m.entity_id === trackA.id)!
      .metadata_status,
    'Unavailable'
  );
  assert.equal(
    state.entityMetadata.find((m) => m.entity_type === 'track' && m.entity_id === trackB.id)!
      .metadata_status,
    'Error'
  );
});

test('C-4: Available metadata (entity + scrobbles) is never downgraded by later Unavailable/Error outcomes', async () => {
  const { adapter, conn } = await setupDb();
  const svc = new EnrichmentService(conn);

  const artist = await entityRepo.createArtist(conn, {
    canonicalName: 'Available Artist',
    metadataStatus: 'Available',
  });
  const album = await entityRepo.createAlbum(conn, {
    title: 'Available Album',
    artistId: artist.id,
    metadataStatus: 'Available',
  });
  const track = await entityRepo.createTrack(conn, {
    title: 'Available Track',
    artistId: artist.id,
    albumId: album.id,
    metadataStatus: 'Available',
  });
  const scrobble = await seedScrobble(adapter, conn, {
    artistId: artist.id,
    albumId: album.id,
    trackId: track.id,
    metadataStatus: 'Available',
  });

  await svc.applyUnavailableState('artist', artist.id, 'theaudiodb', null, { reason: 'not_found' });
  await svc.applyUnavailableState('album', album.id, 'theaudiodb', null, { reason: 'not_found' });
  await svc.applyErrorState('track', track.id, 'musicbrainz', null, { code: 'provider_transient_error' });

  const state = adapter.getState();
  assert.equal(state.artists.find((a) => a.id === artist.id)!.metadata_status, 'Available');
  assert.equal(state.artists.find((a) => a.id === artist.id)!.image_checked_at, null);
  assert.equal(state.albums.find((a) => a.id === album.id)!.metadata_status, 'Available');
  assert.equal(state.albums.find((a) => a.id === album.id)!.cover_art_checked_at, null);
  assert.equal(state.tracks.find((t) => t.id === track.id)!.metadata_status, 'Available');
  assert.equal(
    state.normalizedScrobbles.find((n) => n.id === scrobble.id)!.metadata_status,
    'Available'
  );
});

test('C-5: higher-priority Available metadata protects entity status + attributes; empty/lower results never erase metadata', async () => {
  const { adapter, conn } = await setupDb();
  const svc = new EnrichmentService(conn);

  const artist = await entityRepo.createArtist(conn, {
    canonicalName: 'Priority Artist',
    metadataStatus: 'Pending',
  });

  // High-priority MusicBrainz (800) Available metadata.
  const high = await metaRepo.recordWithProvenance(conn, {
    entityType: 'artist',
    entityId: artist.id,
    provider: 'musicbrainz',
    externalId: 'mbid-priority',
    metadataVersion: 'v1',
    enrichmentStatus: 'Available',
    attributes: { area: 'United Kingdom', mainGenre: 'Post-Rock', tags: ['instrumental'] },
  });
  assert.equal(high.applied, true);
  assert.equal(high.outcome, 'updated');
  // Entity row status is aligned with Available metadata.
  adapter.getState().artists.find((a) => a.id === artist.id)!.metadata_status = 'Available';

  // Lower-priority TheAudioDB (600) Unavailable must NOT hide or downgrade MusicBrainz metadata.
  await svc.applyUnavailableState('artist', artist.id, 'theaudiodb', null, { reason: 'not_found' });
  let state = adapter.getState();
  let aRow = state.artists.find((a) => a.id === artist.id)!;
  assert.equal(aRow.metadata_status, 'Available');
  assert.equal(aRow.image_checked_at, null);
  const mbRow = state.entityMetadata.find(
    (m) => m.entity_type === 'artist' && m.entity_id === artist.id && m.active_provider === 'musicbrainz'
  )!;
  assert.equal(mbRow.metadata_status, 'Available');
  assert.deepEqual(mbRow.attributes, {
    area: 'United Kingdom',
    mainGenre: 'Post-Rock',
    tags: ['instrumental'],
  });
  assert.equal(
    state.entityMetadata.some(
      (m) =>
        m.entity_type === 'artist' &&
        m.entity_id === artist.id &&
        m.active_provider === 'theaudiodb' &&
        m.metadata_status === 'Available'
    ),
    false
  );
  // Provenance + refresh log still record what happened (audit trail), nothing deleted.
  assert.ok(
    state.metadataRefreshLogs.some(
      (l) => l.entity_id === artist.id && l.provider === 'theaudiodb' && l.outcome === 'skipped_lower_priority'
    )
  );

  // Lower-priority Available result is audited but skipped.
  const low = await metaRepo.recordWithProvenance(conn, {
    entityType: 'artist',
    entityId: artist.id,
    provider: 'theaudiodb',
    externalId: 'tadb-priority',
    metadataVersion: 'v1',
    enrichmentStatus: 'Available',
    attributes: { area: 'England', mainGenre: 'Rock' },
  });
  assert.equal(low.applied, false);
  assert.equal(low.outcome, 'skipped_lower_priority');
  state = adapter.getState();
  assert.equal(state.entityMetadata.length, 1);

  // An empty/partial result from the same (top-priority) provider must not erase stored attributes.
  const partial = await metaRepo.recordWithProvenance(conn, {
    entityType: 'artist',
    entityId: artist.id,
    provider: 'musicbrainz',
    externalId: 'mbid-priority',
    metadataVersion: 'v2',
    enrichmentStatus: 'Available',
    attributes: { area: null, mainGenre: 'Ambient', tags: [] },
  });
  assert.equal(partial.applied, true);
  state = adapter.getState();
  const mbAfter = state.entityMetadata.find(
    (m) => m.entity_type === 'artist' && m.entity_id === artist.id && m.active_provider === 'musicbrainz'
  )!;
  assert.equal(mbAfter.attributes.area, 'United Kingdom');
  assert.deepEqual(mbAfter.attributes.tags, ['instrumental']);
  assert.equal(mbAfter.attributes.mainGenre, 'Ambient');
  // Old provenance rows are never deleted.
  assert.equal(
    state.metadataProvenance.filter((p) => p.entity_id === artist.id).length,
    4
  );
});

test('C-6: SyncRepository exposes the lease-aware SQL contract (atomic guards in the query)', async () => {
  // Source-level guard: the repository SQL must keep all four guards in one atomic UPDATE.
  const repoSource = fs.readFileSync(
    path.resolve(process.cwd(), 'src/server/db/repositories/syncRepository.ts'),
    'utf-8'
  );
  const renewStart = repoSource.indexOf('public async renewEnrichmentLease');
  assert.ok(renewStart > 0);
  const renewBlock = repoSource.slice(renewStart, renewStart + 1200);
  for (const guard of [
    'claimed_by = $2',
    `status = 'claimed'`,
    'lease_expires_at IS NOT NULL',
    'lease_expires_at > NOW()',
  ]) {
    assert.ok(renewBlock.includes(guard), `renewEnrichmentLease must include guard: ${guard}`);
  }
  const completeStart = repoSource.indexOf('private async completeClaimedEnrichmentJob');
  const completeBlock = repoSource.slice(completeStart, completeStart + 1200);
  for (const guard of [
    'claimed_by = $2',
    `status = 'claimed'`,
    'lease_expires_at IS NOT NULL',
    'lease_expires_at > NOW()',
  ]) {
    assert.ok(completeBlock.includes(guard), `completeClaimedEnrichmentJob must include guard: ${guard}`);
  }
  const failStart = repoSource.indexOf('public async recordEnrichmentFailure');
  const failBlock = repoSource.slice(failStart, failStart + 1600);
  for (const guard of [
    'claimed_by = $6',
    `status = 'claimed'`,
    'lease_expires_at IS NOT NULL',
    'lease_expires_at > NOW()',
  ]) {
    assert.ok(failBlock.includes(guard), `recordEnrichmentFailure must include guard: ${guard}`);
  }
  const claimStart = repoSource.indexOf('public async claimEnrichmentBatch');
  const claimBlock = repoSource.slice(claimStart, claimStart + 1200);
  assert.ok(claimBlock.includes('FOR UPDATE SKIP LOCKED'));
  assert.ok(claimBlock.includes(`status = 'claimed'`));
  assert.ok(claimBlock.includes('lease_expires_at IS NULL OR lease_expires_at < NOW()'));
  // Claim recovery must not reset attempts (attempt history preserved).
  assert.equal(claimBlock.includes('attempts = 0'), false);
});
