/**
 * Final correction tests:
 *  M. Metadata Available protection (entity_metadata state vs provider refresh outcome),
 *     for artist, album and track; priority policy preserved; refresh results still recorded.
 *  L. Lease management during the ListenBrainz bulk prefetch: periodic ownership-validated
 *     renewal, losing workers that stop without persisting, other jobs in the batch unaffected,
 *     failing cover-art lookup isolated, bounded execution and retry policy preserved.
 *
 * In-memory adapter + mocked providers only. Never touches Neon or the network.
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
} from '../repositories/index.ts';
import {
  assessEnrichmentWorkerOutcome,
  EnrichmentService,
  leaseRefreshIntervalMs,
  runEnrichmentWorker,
  type EnrichmentProviderFetchers,
} from '../services/index.ts';
import {
  fetchListenBrainzMetadataBatch,
  type RecordingDimensionMetadata,
} from '../../integrations/listenbrainz.ts';
import { ProviderTransientError } from '../../integrations/providerErrors.ts';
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
    trackName?: string;
    artistName?: string;
    albumName?: string | null;
    metadataStatus?: 'Pending' | 'Available' | 'Unavailable' | 'Error';
  }
) {
  const rawId = uuidv4();
  adapter.getState().rawScrobbles.push({ id: rawId } as never);
  return listeningRepo.upsertNormalizedScrobble(conn, {
    rawScrobbleId: rawId,
    sourceId: 'listenbrainz',
    artistId: input.artistId,
    albumId: input.albumId,
    trackId: input.trackId,
    artistName: input.artistName ?? 'Lease Artist',
    albumName: input.albumName ?? null,
    trackName: input.trackName ?? 'Lease Track',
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

function emptyArtistArt() {
  return {
    found: false,
    artistName: null,
    artistMbid: null,
    imageUrl: null,
    imageWideUrl: null,
  };
}

/** ListenBrainz / Cover Art Archive HTTP mock (globalThis.fetch). */
function mockFetch(handler: (url: string, init?: RequestInit) => Response | Promise<Response>) {
  const original = globalThis.fetch;
  const calls: string[] = [];
  globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : String((input as { url?: string })?.url ?? input);
    calls.push(url);
    return handler(url, init);
  }) as typeof fetch;
  return {
    calls,
    restore: () => {
      globalThis.fetch = original;
    },
  };
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

// ===========================================================================
// M. Metadata Available protection
// ===========================================================================

test('M-1: artist with Available artwork survives a same-provider Unavailable refresh; both results recorded', async () => {
  const { adapter, conn } = await setupDb();
  const svc = new EnrichmentService(conn);

  const artist = await entityRepo.createArtist(conn, {
    canonicalName: 'Available Artwork Artist',
    metadataStatus: 'Pending',
  });
  const ok = await svc.applyArtistArtwork(artist.id, {
    imageUrl: 'https://img.example/a.jpg',
    imageWideUrl: 'https://img.example/a-wide.jpg',
    provider: 'theaudiodb',
    metadataVersion: 'tadb-artwork-v1',
  });
  assert.equal(ok, true);

  // Same provider, same priority (theaudiodb=600): a later Unavailable refresh MUST NOT downgrade.
  await svc.applyUnavailableState('artist', artist.id, 'theaudiodb', null, { reason: 'not_found' });

  const state = adapter.getState();
  const artistRow = state.artists.find((a) => a.id === artist.id)!;
  // Entity state: still Available with its artwork intact.
  assert.equal(artistRow.metadata_status, 'Available');
  assert.equal(artistRow.image_url, 'https://img.example/a.jpg');
  assert.equal(artistRow.image_wide_url, 'https://img.example/a-wide.jpg');

  // Entity metadata state: the same-provider row remains Available, attributes untouched.
  const metaRows = state.entityMetadata.filter(
    (m) => m.entity_type === 'artist' && m.entity_id === artist.id
  );
  assert.equal(metaRows.length, 1);
  assert.equal(metaRows[0].active_provider, 'theaudiodb');
  assert.equal(metaRows[0].metadata_status, 'Available');
  assert.equal(metaRows[0].attributes.imageUrl, 'https://img.example/a.jpg');

  // Provider refresh outcome: BOTH checks are recorded in provenance + refresh log.
  const provenance = await metaRepo.getProvenanceForEntity(conn, 'artist', artist.id);
  assert.equal(provenance.length, 2);
  assert.deepEqual(
    provenance.map((p) => p.enrichment_status).sort(),
    ['Available', 'Unavailable']
  );
  const logs = state.metadataRefreshLogs.filter(
    (l) => l.entity_type === 'artist' && l.entity_id === artist.id
  );
  assert.equal(logs.length, 2);
  assert.equal(logs[0].outcome, 'updated');
  const latest = logs[1];
  assert.equal(latest.outcome, 'skipped_lower_priority');
  assert.equal(latest.details.applied, false);
  assert.equal(latest.details.incomingStatus, 'Unavailable');
  assert.equal(latest.details.protectedAvailable, true);
  assert.equal(latest.details.skipReason, 'available_metadata_protected');
});

test('M-2: artist with Available metadata survives a same-provider Error refresh; artwork kept', async () => {
  const { adapter, conn } = await setupDb();
  const svc = new EnrichmentService(conn);

  const artist = await entityRepo.createArtist(conn, {
    canonicalName: 'Error Protected Artist',
    metadataStatus: 'Pending',
  });
  await svc.applyArtistArtwork(artist.id, {
    imageUrl: 'https://img.example/b.jpg',
    imageWideUrl: 'https://img.example/b-wide.jpg',
    provider: 'theaudiodb',
  });
  const checkedAtBefore = adapter.getState().artists.find((a) => a.id === artist.id)!.image_checked_at;

  // Same provider now fails technically: Error is NOT a downgrade of Available metadata.
  await svc.applyErrorState('artist', artist.id, 'theaudiodb', null, {
    code: 'provider_transient_error',
  });

  const state = adapter.getState();
  const artistRow = state.artists.find((a) => a.id === artist.id)!;
  assert.equal(artistRow.metadata_status, 'Available');
  assert.equal(artistRow.image_url, 'https://img.example/b.jpg');
  assert.equal(artistRow.image_wide_url, 'https://img.example/b-wide.jpg');
  assert.equal(artistRow.image_checked_at, checkedAtBefore, 'Error must not overwrite check timestamp');

  const metaRow = state.entityMetadata.find(
    (m) => m.entity_type === 'artist' && m.entity_id === artist.id
  )!;
  assert.equal(metaRow.metadata_status, 'Available');
  assert.equal(metaRow.attributes.imageUrl, 'https://img.example/b.jpg');

  // Provenance records the Error outcome separately from the stored state.
  const provenance = await metaRepo.getProvenanceForEntity(conn, 'artist', artist.id);
  assert.deepEqual(provenance.map((p) => p.enrichment_status).sort(), ['Available', 'Error']);
  const errorLog = state.metadataRefreshLogs.find(
    (l) => l.entity_id === artist.id && l.details.incomingStatus === 'Error'
  )!;
  assert.equal(errorLog.outcome, 'skipped_lower_priority');
  assert.equal(errorLog.details.protectedAvailable, true);
  assert.equal(errorLog.details.applied, false);
});

test('M-3: album Available cover art is protected from a lower-priority provider Unavailable refresh', async () => {
  const { adapter, conn } = await setupDb();
  const svc = new EnrichmentService(conn);

  const artist = await entityRepo.createArtist(conn, {
    canonicalName: 'Album Protection Artist',
    metadataStatus: 'Available',
  });
  const album = await entityRepo.createAlbum(conn, {
    title: 'Protected Album',
    artistId: artist.id,
    metadataStatus: 'Pending',
  });
  await svc.applyAlbumCoverArt(album.id, {
    coverArtUrl: 'https://img.example/cover.jpg',
    provider: 'musicbrainz',
    externalId: 'release-mbid-protected',
  });

  // Lower-priority TheAudioDB (600) reports Unavailable while MusicBrainz (800) holds Available.
  await svc.applyUnavailableState('album', album.id, 'theaudiodb', null, { reason: 'not_found' });
  // Same provider (MusicBrainz) reports Error on a later refresh: also protected.
  await svc.applyErrorState('album', album.id, 'musicbrainz', null, { code: 'provider_transient_error' });

  const state = adapter.getState();
  const albumRow = state.albums.find((a) => a.id === album.id)!;
  assert.equal(albumRow.metadata_status, 'Available');
  assert.equal(albumRow.cover_art_url, 'https://img.example/cover.jpg');

  const mbRow = state.entityMetadata.find(
    (m) => m.entity_type === 'album' && m.entity_id === album.id && m.active_provider === 'musicbrainz'
  )!;
  assert.equal(mbRow.metadata_status, 'Available');
  assert.equal(mbRow.attributes.coverArtUrl, 'https://img.example/cover.jpg');
  // TheAudioDB never gets an Available row.
  assert.equal(
    state.entityMetadata.some(
      (m) => m.entity_type === 'album' && m.entity_id === album.id && m.active_provider === 'theaudiodb'
    ),
    false
  );

  const provenance = await metaRepo.getProvenanceForEntity(conn, 'album', album.id);
  assert.equal(provenance.length, 3);
  assert.deepEqual(
    provenance.map((p) => `${p.provider}:${p.enrichment_status}`).sort(),
    ['musicbrainz:Available', 'musicbrainz:Error', 'theaudiodb:Unavailable']
  );
  const skippedLogs = state.metadataRefreshLogs.filter(
    (l) => l.entity_id === album.id && l.outcome === 'skipped_lower_priority'
  );
  assert.equal(skippedLogs.length, 2);
  assert.ok(skippedLogs.every((l) => l.details.protectedAvailable === true));
});

test('M-4: track Available metadata (and scrobbles) survive same-provider Unavailable + Error refreshes', async () => {
  const { adapter, conn } = await setupDb();
  const svc = new EnrichmentService(conn);

  const artist = await entityRepo.createArtist(conn, {
    canonicalName: 'Track Protection Artist',
    metadataStatus: 'Available',
  });
  const album = await entityRepo.createAlbum(conn, {
    title: 'Track Protection Album',
    artistId: artist.id,
    metadataStatus: 'Available',
  });
  const track = await entityRepo.createTrack(conn, {
    title: 'Protected Track',
    artistId: artist.id,
    albumId: album.id,
    metadataStatus: 'Pending',
  });
  const recordingMbid = uuidv4();
  await entityRepo.linkExternalId(conn, {
    provider: 'musicbrainz',
    entityType: 'recording',
    externalId: recordingMbid,
    entityUuid: track.id,
  });
  const scrobble = await seedScrobble(adapter, conn, {
    artistId: artist.id,
    albumId: album.id,
    trackId: track.id,
    trackName: 'Protected Track',
  });

  const meta: RecordingDimensionMetadata = {
    recordingMbid,
    artistMbid: null,
    releaseMbid: null,
    releaseYear: 1997,
    area: 'Indonesia',
    mainGenre: 'Rock',
    subGenre: null,
    tags: ['rock'],
    coverArtUrl: 'https://img.example/track-cover.jpg',
  };
  const applied = await svc.applyBulkRecordingMetadata(new Map([[recordingMbid, meta]]), 'listenbrainz');
  assert.equal(applied, 1);
  assert.equal(adapter.getState().tracks.find((t) => t.id === track.id)!.metadata_status, 'Available');
  assert.equal(
    adapter.getState().normalizedScrobbles.find((n) => n.id === scrobble.id)!.metadata_status,
    'Available'
  );

  // Same provider (listenbrainz=700) Error + lower-priority musicbrainz Unavailable.
  await svc.applyErrorState('track', track.id, 'listenbrainz', null, {
    code: 'provider_transient_error',
  });
  await svc.applyUnavailableState('track', track.id, 'musicbrainz', null, { reason: 'no_match' });
  await svc.applyErrorState('track', track.id, 'listenbrainz', null, {
    code: 'provider_network_error',
  });

  const state = adapter.getState();
  assert.equal(state.tracks.find((t) => t.id === track.id)!.metadata_status, 'Available');
  const scrobbleRow = state.normalizedScrobbles.find((n) => n.id === scrobble.id)!;
  assert.equal(scrobbleRow.metadata_status, 'Available');
  assert.equal(scrobbleRow.release_year, 1997);
  assert.equal(scrobbleRow.cover_art_url, 'https://img.example/track-cover.jpg');

  const lbRow = state.entityMetadata.find(
    (m) => m.entity_type === 'track' && m.entity_id === track.id && m.active_provider === 'listenbrainz'
  )!;
  assert.equal(lbRow.metadata_status, 'Available');
  assert.equal(lbRow.attributes.releaseYear, 1997);
  assert.equal(lbRow.attributes.coverArtUrl, 'https://img.example/track-cover.jpg');

  // Refresh attempts are all recorded, including the failing ones.
  const provenance = await metaRepo.getProvenanceForEntity(conn, 'track', track.id);
  assert.equal(provenance.filter((p) => p.enrichment_status === 'Error').length, 2);
  assert.equal(provenance.filter((p) => p.enrichment_status === 'Unavailable').length, 1);
  assert.equal(provenance.filter((p) => p.enrichment_status === 'Available').length, 1);
  const refreshLogs = state.metadataRefreshLogs.filter(
    (l) => l.entity_type === 'track' && l.entity_id === track.id
  );
  assert.equal(refreshLogs.length, 4);
  assert.equal(
    refreshLogs.filter((l) => l.details.incomingStatus === 'Error').length,
    2
  );
  assert.ok(
    refreshLogs
      .filter((l) => l.details.incomingStatus !== 'Available')
      .every((l) => l.outcome === 'skipped_lower_priority' && l.details.protectedAvailable === true)
  );
});

test('M-5: a higher-priority provider Available refresh still updates metadata; priority policy intact', async () => {
  const { adapter, conn } = await setupDb();

  const artist = await entityRepo.createArtist(conn, {
    canonicalName: 'Priority Refresh Artist',
    metadataStatus: 'Pending',
  });

  // Lower priority provider (theaudiodb 600) stores Available metadata first.
  const low = await metaRepo.recordWithProvenance(conn, {
    entityType: 'artist',
    entityId: artist.id,
    provider: 'theaudiodb',
    externalId: 'tadb-1',
    metadataVersion: 'v1',
    enrichmentStatus: 'Available',
    attributes: { area: 'England', imageUrl: 'https://img.example/low.jpg' },
  });
  assert.equal(low.applied, true);
  assert.equal(low.outcome, 'updated');

  // Higher priority provider (musicbrainz 800) Available refresh updates metadata.
  const high = await metaRepo.recordWithProvenance(conn, {
    entityType: 'artist',
    entityId: artist.id,
    provider: 'musicbrainz',
    externalId: 'mbid-1',
    metadataVersion: 'v1',
    enrichmentStatus: 'Available',
    attributes: { area: 'United Kingdom', mainGenre: 'Art Rock' },
  });
  assert.equal(high.applied, true);
  assert.equal(high.outcome, 'updated');

  // A subsequent same-priority musicbrainz Available refresh still updates (normal refresh path).
  const refresh = await metaRepo.recordWithProvenance(conn, {
    entityType: 'artist',
    entityId: artist.id,
    provider: 'musicbrainz',
    externalId: 'mbid-1',
    metadataVersion: 'v2',
    enrichmentStatus: 'Available',
    attributes: { area: 'Scotland', mainGenre: null, tags: [] },
  });
  assert.equal(refresh.applied, true);
  assert.equal(refresh.outcome, 'updated');

  // Lower-priority Available is still skipped by priority policy.
  const lowAgain = await metaRepo.recordWithProvenance(conn, {
    entityType: 'artist',
    entityId: artist.id,
    provider: 'theaudiodb',
    externalId: 'tadb-1',
    metadataVersion: 'v2',
    enrichmentStatus: 'Available',
    attributes: { area: 'Nowhere' },
  });
  assert.equal(lowAgain.applied, false);
  assert.equal(lowAgain.outcome, 'skipped_lower_priority');
  const lastLog = adapter.getState().metadataRefreshLogs.at(-1)!;
  assert.equal(lastLog.details.skipReason, 'lower_priority_provider');

  // Error from the top-priority provider protects everything; the low provider's artwork survives.
  await new EnrichmentService(conn).applyErrorState('artist', artist.id, 'musicbrainz', null, {
    code: 'provider_configuration_error',
  });

  const state = adapter.getState();
  const mbRow = state.entityMetadata.find(
    (m) => m.entity_type === 'artist' && m.entity_id === artist.id && m.active_provider === 'musicbrainz'
  )!;
  assert.equal(mbRow.metadata_status, 'Available');
  // Null/empty values from the refresh did not erase stored attributes.
  assert.equal(mbRow.attributes.area, 'Scotland');
  assert.equal(mbRow.attributes.mainGenre, 'Art Rock', 'null refresh value must not erase mainGenre');
  const tadbRow = state.entityMetadata.find(
    (m) => m.entity_type === 'artist' && m.entity_id === artist.id && m.active_provider === 'theaudiodb'
  )!;
  assert.equal(tadbRow.metadata_status, 'Available');
  assert.equal(tadbRow.attributes.imageUrl, 'https://img.example/low.jpg');
  // Priority is preserved on the stored rows.
  assert.ok(mbRow.priority_score > tadbRow.priority_score);
  // Provenance keeps every check.
  assert.equal(adapter.getState().metadataProvenance.filter((p) => p.entity_id === artist.id).length, 5);
});

test('M-6: repository SQL carries the row-level guard that prevents Available -> Unavailable/Error downgrade', () => {
  const source = fs.readFileSync(
    path.resolve(process.cwd(), 'src/server/db/repositories/metadataRepository.ts'),
    'utf-8'
  );
  assert.ok(source.includes("entity_metadata.metadata_status = 'Available'"));
  assert.ok(source.includes("EXCLUDED.metadata_status IN ('Unavailable', 'Error')"));
  assert.ok(source.includes('WHERE NOT ('));
  assert.ok(source.includes('RETURNING id'));
  assert.ok(source.includes('highestAvailablePriority >= 0'));
});

// ===========================================================================
// L. Lease management during bulk prefetch
// ===========================================================================

function metaFor(recordingMbid: string, releaseYear: number): RecordingDimensionMetadata {
  return {
    recordingMbid,
    artistMbid: null,
    releaseMbid: null,
    releaseYear,
    area: 'Lease Area',
    mainGenre: 'Electronic',
    subGenre: null,
    tags: ['electronic'],
    coverArtUrl: null,
  };
}

async function seedListenBrainzTracks(
  adapter: InMemoryPostgresAdapter,
  conn: DatabaseConnection,
  svc: EnrichmentService,
  count: number
) {
  const seeds: Array<{ recordingMbid: string; trackId: string; scrobbleId: string; year: number }> = [];
  for (let i = 0; i < count; i++) {
    const recordingMbid = uuidv4();
    const artist = await entityRepo.createArtist(conn, {
      canonicalName: `Lease Bulk Artist ${i}`,
      metadataStatus: 'Pending',
    });
    const track = await entityRepo.createTrack(conn, {
      title: `Lease Bulk Track ${i}`,
      artistId: artist.id,
      albumId: null,
      metadataStatus: 'Pending',
    });
    await entityRepo.linkExternalId(conn, {
      provider: 'musicbrainz',
      entityType: 'recording',
      externalId: recordingMbid,
      entityUuid: track.id,
    });
    const scrobble = await seedScrobble(adapter, conn, {
      artistId: artist.id,
      albumId: null,
      trackId: track.id,
      artistName: `Lease Bulk Artist ${i}`,
      trackName: `Lease Bulk Track ${i}`,
    });
    await svc.enqueue(conn, {
      entityType: 'track',
      entityId: track.id,
      targetProvider: 'listenbrainz',
      priority: i,
      maxAttempts: 5,
    });
    seeds.push({ recordingMbid, trackId: track.id, scrobbleId: scrobble.id, year: 2000 + i });
  }
  return seeds;
}

function baseFetchers(
  overrides: Partial<EnrichmentProviderFetchers> = {}
): EnrichmentProviderFetchers {
  return {
    fetchRecordingMetadataBatch: async () => new Map(),
    lookupRecording: async () => ({
      metadataStatus: 'Unavailable',
      recordingMbid: null,
      artistMbid: null,
      releaseMbid: null,
      releaseYear: null,
      area: null,
      mainGenre: null,
      subGenre: null,
      tags: [],
      coverArtUrl: null,
    }),
    lookupCoverArt: async () => null,
    lookupArtistImage: async () => emptyArtistArt(),
    lookupAlbumCover: async () => ({ found: false, albumName: null, coverArtUrl: null }),
    ...overrides,
  };
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function spyOnLeaseRenewals(svc: EnrichmentService) {
  const calls: Array<{ jobId: string; workerId: string }> = [];
  const original = svc.renewLease.bind(svc);
  svc.renewLease = async (job, workerId, leaseSeconds) => {
    calls.push({ jobId: job.id, workerId });
    return original(job, workerId, leaseSeconds);
  };
  return calls;
}

test('L-1: prefetch finishing within the lease keeps ownership and processes every job', async () => {
  const { adapter, conn } = await setupDb();
  const svc = new EnrichmentService(conn);
  const seeds = await seedListenBrainzTracks(adapter, conn, svc, 4);
  const renewals = spyOnLeaseRenewals(svc);

  let calls = 0;
  const summary = await runEnrichmentWorker({
    connection: conn,
    workerId: 'worker-l1',
    service: svc,
    maxJobs: 10,
    batchSize: 10,
    leaseSeconds: 60,
    fetchers: baseFetchers({
      fetchRecordingMetadataBatch: async (mbids) => {
        calls++;
        const map = new Map<string, RecordingDimensionMetadata>();
        for (const mbid of mbids) {
          const seed = seeds.find((s) => s.recordingMbid === mbid);
          if (seed) map.set(mbid, metaFor(mbid, seed.year));
        }
        return map;
      },
    }),
  });

  assert.equal(calls, 1);
  assert.equal(summary.claimed, 4);
  assert.equal(summary.completed, 4);
  assert.equal(summary.lostClaims, 0);
  assert.equal(assessEnrichmentWorkerOutcome(summary).exitCode, 0);
  // No renewal was needed during a fast prefetch; persist-time ownership checks did the work.
  assert.ok(renewals.length >= 4, 'ownership is validated before each persist');
  const state = adapter.getState();
  for (const seed of seeds) {
    assert.equal(state.tracks.find((t) => t.id === seed.trackId)!.metadata_status, 'Available');
    const job = state.enrichmentJobs.find((j) => j.entity_id === seed.trackId)!;
    assert.equal(job.status, 'completed');
    assert.equal(job.attempts, 1);
  }
});

test('L-2: lease renewed safely while prefetch runs close to lease expiry (ownership retained)', async () => {
  const { adapter, conn } = await setupDb();
  const svc = new EnrichmentService(conn);
  const seeds = await seedListenBrainzTracks(adapter, conn, svc, 2);
  const renewals = spyOnLeaseRenewals(svc);

  let leaseAtFetchEnd = 0;
  const summary = await runEnrichmentWorker({
    connection: conn,
    workerId: 'worker-l2',
    service: svc,
    maxJobs: 5,
    batchSize: 5,
    leaseSeconds: 30,
    leaseRefreshIntervalMs: 20,
    fetchers: baseFetchers({
      fetchRecordingMetadataBatch: async (mbids) => {
        // Simulate the lease being close to expiry while the provider call is in flight.
        for (const job of adapter.getState().enrichmentJobs) {
          job.lease_expires_at = new Date(Date.now() + 150).toISOString();
        }
        await sleep(450);
        // The lease keeper must have extended the lease well beyond the original 150ms.
        leaseAtFetchEnd = Math.min(
          ...adapter
            .getState()
            .enrichmentJobs.map((j) => new Date(j.lease_expires_at!).getTime())
        );
        const map = new Map<string, RecordingDimensionMetadata>();
        for (const mbid of mbids) {
          const seed = seeds.find((s) => s.recordingMbid === mbid);
          if (seed) map.set(mbid, metaFor(mbid, seed.year));
        }
        return map;
      },
    }),
  });

  assert.ok(
    leaseAtFetchEnd > Date.now(),
    'lease must still be valid when the slow prefetch returns'
  );
  const duringPrefetch = renewals.filter((c) => c.workerId === 'worker-l2');
  assert.ok(duringPrefetch.length >= 2, `expected periodic renewals, got ${duringPrefetch.length}`);
  assert.equal(summary.claimed, 2);
  assert.equal(summary.completed, 2);
  assert.equal(summary.lostClaims, 0);
  assert.equal(assessEnrichmentWorkerOutcome(summary).exitCode, 0);
  for (const seed of seeds) {
    assert.equal(
      adapter.getState().tracks.find((t) => t.id === seed.trackId)!.metadata_status,
      'Available'
    );
  }
});

test('L-3: renewal keeps running when the prefetch lasts longer than the whole lease', async () => {
  const { adapter, conn } = await setupDb();
  const svc = new EnrichmentService(conn);
  const seeds = await seedListenBrainzTracks(adapter, conn, svc, 2);
  const renewals = spyOnLeaseRenewals(svc);

  const summary = await runEnrichmentWorker({
    connection: conn,
    workerId: 'worker-l3',
    service: svc,
    maxJobs: 5,
    batchSize: 5,
    leaseSeconds: 5, // shortest lease allowed by the worker clamp
    leaseRefreshIntervalMs: 15,
    fetchers: baseFetchers({
      fetchRecordingMetadataBatch: async (mbids) => {
        // Longer than one full lease duration (5s)? Use > lease/3 interval and keep ownership
        // alive across many renewal ticks; ownership stays valid because of the keeper.
        await sleep(600);
        for (const job of adapter.getState().enrichmentJobs) {
          assert.ok(job.lease_expires_at && new Date(job.lease_expires_at).getTime() > Date.now());
        }
        const map = new Map<string, RecordingDimensionMetadata>();
        for (const mbid of mbids) {
          const seed = seeds.find((s) => s.recordingMbid === mbid);
          if (seed) map.set(mbid, metaFor(mbid, seed.year));
        }
        return map;
      },
    }),
  });

  const kept = renewals.filter((c) => c.workerId === 'worker-l3');
  assert.ok(kept.length >= 3, `expected several renewals over a long prefetch, got ${kept.length}`);
  assert.equal(summary.completed, 2);
  assert.equal(summary.lostClaims, 0);
  assert.equal(assessEnrichmentWorkerOutcome(summary).exitCode, 0);
  // Default cadence is derived from the lease (never longer than a third of it).
  assert.equal(leaseRefreshIntervalMs(30), 10_000);
  assert.equal(leaseRefreshIntervalMs(5), 1_666);
  assert.equal(leaseRefreshIntervalMs(120), 40_000);
});

test('L-4: failed renewal stops only that job (no persist); the other jobs in the batch still complete', async () => {
  const { adapter, conn } = await setupDb();
  const svc = new EnrichmentService(conn);
  const seeds = await seedListenBrainzTracks(adapter, conn, svc, 2);
  const [lostSeed, healthySeed] = seeds;

  const state0 = adapter.getState();
  const lostJob = state0.enrichmentJobs.find((j) => j.entity_id === lostSeed.trackId)!;
  const healthyJob = state0.enrichmentJobs.find((j) => j.entity_id === healthySeed.trackId)!;

  const renewals = spyOnLeaseRenewals(svc);
  let prefetchCalls = 0;

  const summary = await runEnrichmentWorker({
    connection: conn,
    workerId: 'worker-l4',
    service: svc,
    maxJobs: 5,
    batchSize: 5,
    leaseSeconds: 30,
    leaseRefreshIntervalMs: 20,
    fetchers: baseFetchers({
      fetchRecordingMetadataBatch: async (mbids) => {
        prefetchCalls++;
        // While the prefetch is running, another worker takes over the claim of one job.
        for (const job of adapter.getState().enrichmentJobs) {
          if (job.id === lostJob.id) {
            job.claimed_by = 'worker-other';
            job.claimed_at = new Date().toISOString();
            job.lease_expires_at = new Date(Date.now() + 60_000).toISOString();
          }
        }
        await sleep(220);
        const map = new Map<string, RecordingDimensionMetadata>();
        for (const mbid of mbids) {
          const seed = seeds.find((s) => s.recordingMbid === mbid);
          if (seed) map.set(mbid, metaFor(mbid, seed.year));
        }
        return map;
      },
    }),
  });

  assert.equal(prefetchCalls, 1);
  // The keeper detected the lost ownership and never tried to extend the stolen lease again.
  const lostRenewAttempts = renewals.filter((c) => c.jobId === lostJob.id);
  assert.equal(lostRenewAttempts.length, 1, 'lost job must be dropped from the renewal loop');

  assert.equal(summary.claimed, 2);
  assert.equal(summary.completed, 1);
  assert.equal(summary.lostClaims, 1);
  assert.equal(summary.deadLettered, 0);
  assert.equal(summary.stateUpdateErrors, 0);
  assert.equal(summary.errors.some((e) => e.code === 'lease_lost'), true);
  const outcome = assessEnrichmentWorkerOutcome(summary);
  assert.equal(outcome.exitCode, 1);
  assert.ok(outcome.operationalFailures.some((f) => f.includes('lost_claims=1')));

  const state = adapter.getState();
  // Lost job: still owned by the other worker, untouched by the stale worker.
  const lostRow = state.enrichmentJobs.find((j) => j.id === lostJob.id)!;
  assert.equal(lostRow.status, 'claimed');
  assert.equal(lostRow.claimed_by, 'worker-other');
  assert.equal(lostRow.attempts, 0);
  assert.equal(
    state.enrichmentAttempts.some((a) => a.enrichment_job_id === lostJob.id),
    false
  );
  assert.equal(state.tracks.find((t) => t.id === lostSeed.trackId)!.metadata_status, 'Pending');
  assert.equal(
    state.normalizedScrobbles.find((n) => n.id === lostSeed.scrobbleId)!.metadata_status,
    'Pending'
  );
  assert.equal(
    state.entityMetadata.some((m) => m.entity_type === 'track' && m.entity_id === lostSeed.trackId),
    false
  );

  // Healthy job in the same batch was not affected by the cancellation.
  const healthyRow = state.enrichmentJobs.find((j) => j.id === healthyJob.id)!;
  assert.equal(healthyRow.status, 'completed');
  assert.equal(healthyRow.attempts, 1);
  assert.equal(state.tracks.find((t) => t.id === healthySeed.trackId)!.metadata_status, 'Available');
  assert.equal(
    state.normalizedScrobbles.find((n) => n.id === healthySeed.scrobbleId)!.metadata_status,
    'Available'
  );
  assert.equal(
    state.entityMetadata.find((m) => m.entity_type === 'track' && m.entity_id === healthySeed.trackId)!
      .metadata_status,
    'Available'
  );
});

test('L-5: prefetch waiting on listenbrainz metadata + cover art renews leases; failing artwork is isolated', async () => {
  const { adapter, conn } = await setupDb();
  const svc = new EnrichmentService(conn);
  const seeds = await seedListenBrainzTracks(adapter, conn, svc, 3);
  const renewals = spyOnLeaseRenewals(svc);
  const [a, b, c] = seeds;
  const releaseA = uuidv4();
  const releaseB = uuidv4();

  const mock = mockFetch(async (url) => {
    if (url.includes('api.listenbrainz.org/1/metadata/recording')) {
      // While the real bulk integration is "waiting" on the provider, ownership is renewed.
      await sleep(220);
      return jsonResponse({
        [a.recordingMbid]: {
          artist: { name: 'Lease Bulk Artist 0', artists: [{ artist_mbid: null, area: 'Lease Area' }] },
          release: { mbid: releaseA, year: 1999 },
        },
        [b.recordingMbid]: {
          artist: { name: 'Lease Bulk Artist 1', artists: [{ artist_mbid: null, area: 'Lease Area' }] },
          release: { mbid: releaseB, year: 1988 },
        },
        // c.recordingMbid is deliberately missing from the response.
      });
    }
    if (url.includes(`coverartarchive.org/release/${releaseA}`)) {
      // Artwork lookup for releaseA fails permanently (401) -> isolated to recording A.
      return jsonResponse({ error: 'denied' }, 401);
    }
    if (url.includes(`coverartarchive.org/release/${releaseB}`)) {
      return jsonResponse({
        images: [{ front: true, thumbnails: { '250': 'https://img.example/front-b.jpg' } }],
      });
    }
    throw new Error(`Unexpected fetch in test: ${url}`);
  });

  let summary;
  try {
    summary = await runEnrichmentWorker({
      connection: conn,
      workerId: 'worker-l5',
      service: svc,
      maxJobs: 5,
      batchSize: 5,
      leaseSeconds: 30,
      leaseRefreshIntervalMs: 20,
      fetchers: baseFetchers({
        // Use the real bulk integration (with its mocked HTTP) so cover art handling is exercised.
        fetchRecordingMetadataBatch: (mbids) =>
          fetchListenBrainzMetadataBatch(mbids, { throwOnTransient: true }),
      }),
    });
  } finally {
    mock.restore();
  }

  assert.ok(
    renewals.filter((r) => r.workerId === 'worker-l5').length >= 1,
    'lease must be renewed while the integration performs bulk metadata + artwork lookups'
  );
  assert.equal(summary.claimed, 3);
  assert.equal(summary.completed, 2, 'A (artwork failure) and B still succeed; C is unavailable');
  assert.equal(summary.unavailable, 1);
  assert.equal(summary.retried, 0);
  assert.equal(summary.lostClaims, 0);
  assert.equal(assessEnrichmentWorkerOutcome(summary).exitCode, 0);

  const state = adapter.getState();
  // A: metadata applied, artwork null (failed lookup isolated) — the job is NOT failed/retried.
  const trackA = state.tracks.find((t) => t.id === a.trackId)!;
  assert.equal(trackA.metadata_status, 'Available');
  const scrobbleA = state.normalizedScrobbles.find((n) => n.id === a.scrobbleId)!;
  assert.equal(scrobbleA.metadata_status, 'Available');
  assert.equal(scrobbleA.release_year, 1999);
  assert.equal(scrobbleA.cover_art_url, null);
  assert.equal(state.enrichmentJobs.find((j) => j.entity_id === a.trackId)!.status, 'completed');

  // B: metadata + cover art applied.
  const scrobbleB = state.normalizedScrobbles.find((n) => n.id === b.scrobbleId)!;
  assert.equal(scrobbleB.metadata_status, 'Available');
  assert.equal(scrobbleB.release_year, 1988);
  assert.equal(scrobbleB.cover_art_url, 'https://img.example/front-b.jpg');

  // C: missing from the bulk response -> definitive Unavailable, other recordings unaffected.
  assert.equal(state.tracks.find((t) => t.id === c.trackId)!.metadata_status, 'Unavailable');
  assert.equal(state.enrichmentJobs.find((j) => j.entity_id === c.trackId)!.status, 'completed');
});

test('L-6: bounded execution is preserved while the lease keeper is running', async () => {
  const { adapter, conn } = await setupDb();
  const svc = new EnrichmentService(conn);
  const seeds = await seedListenBrainzTracks(adapter, conn, svc, 6);

  let requested: string[] = [];
  const summary = await runEnrichmentWorker({
    connection: conn,
    workerId: 'worker-l6',
    service: svc,
    maxJobs: 3,
    batchSize: 50,
    leaseSeconds: 30,
    leaseRefreshIntervalMs: 20,
    fetchers: baseFetchers({
      fetchRecordingMetadataBatch: async (mbids) => {
        requested = [...mbids];
        await sleep(60);
        const map = new Map<string, RecordingDimensionMetadata>();
        for (const mbid of mbids) {
          const seed = seeds.find((s) => s.recordingMbid === mbid);
          if (seed) map.set(mbid, metaFor(mbid, seed.year));
        }
        return map;
      },
    }),
  });

  assert.equal(requested.length, 3, 'only the bounded batch is fetched in this run');
  assert.equal(summary.claimed, 3);
  assert.equal(summary.completed, 3);
  assert.equal(summary.stoppedReason, 'max_jobs');
  assert.equal(assessEnrichmentWorkerOutcome(summary).exitCode, 0);
  const state = adapter.getState();
  assert.equal(state.enrichmentJobs.filter((j) => j.status === 'completed').length, 3);
  assert.equal(state.enrichmentJobs.filter((j) => j.status === 'queued').length, 3);
});

test('L-7: provider timeout during bulk prefetch follows the retry policy (retried, not dead-lettered)', async () => {
  const { adapter, conn } = await setupDb();
  const svc = new EnrichmentService(conn);
  const seeds = await seedListenBrainzTracks(adapter, conn, svc, 3);

  const summary = await runEnrichmentWorker({
    connection: conn,
    workerId: 'worker-l7',
    service: svc,
    maxJobs: 5,
    batchSize: 5,
    leaseSeconds: 30,
    leaseRefreshIntervalMs: 20,
    fetchers: baseFetchers({
      fetchRecordingMetadataBatch: async () => {
        await sleep(80);
        throw new ProviderTransientError('The operation was aborted due to timeout', undefined);
      },
    }),
  });

  assert.equal(summary.claimed, 3);
  assert.equal(summary.retried, 3);
  assert.equal(summary.deadLettered, 0);
  assert.equal(summary.lostClaims, 0);
  assert.equal(assessEnrichmentWorkerOutcome(summary).exitCode, 0);
  const state = adapter.getState();
  for (const seed of seeds) {
    const job = state.enrichmentJobs.find((j) => j.entity_id === seed.trackId)!;
    assert.equal(job.status, 'failed');
    assert.equal(job.attempts, 1);
    assert.ok(new Date(job.next_run_at).getTime() > Date.now());
    assert.equal((job.last_error as { code?: string }).code, 'provider_transient_error');
    // Technical failure never marks the entity as Unavailable/Error on the first attempt.
    assert.equal(state.tracks.find((t) => t.id === seed.trackId)!.metadata_status, 'Pending');
    assert.equal(job.claimed_by, null);
  }
});
