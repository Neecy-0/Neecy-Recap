/**
 * Correction tests D, E, F:
 *  D. Provider failure classification (mocked fetch only; never hits the network):
 *     200+data, 200 empty, 404, 429, 401, 403, 400, 500, timeout, network error
 *  E. Worker / GitHub Actions behaviour (dead-letter exit code, lost claim, state update
 *     failure, healthy jobs still processed, bounded batch, workflow independence)
 *  F. ListenBrainz bulk metadata (single, many, partial, missing recording, request failure,
 *     per-recording job mapping, ≤50 MBIDs per request)
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { v4 as uuidv4 } from 'uuid';
import type { NormalizedScrobble } from '../../../../src/shared/types.ts';
import { DatabaseConnection } from '../connection.ts';
import { MigrationManager } from '../migrationManager.ts';
import { ListeningRepository, MusicEntityRepository } from '../repositories/index.ts';
import {
  assessEnrichmentWorkerOutcome,
  EnrichmentService,
  LISTENBRAINZ_METADATA_BATCH_LIMIT,
  runEnrichmentWorker,
  type EnrichmentProviderFetchers,
} from '../services/index.ts';
import {
  fetchListenBrainzMetadataBatch,
  type RecordingDimensionMetadata,
} from '../../integrations/listenbrainz.ts';
import { lookupMusicBrainzRecording } from '../../integrations/musicbrainz.ts';
import {
  lookupTheAudioDbAlbumCover,
  lookupTheAudioDbArtistImage,
} from '../../integrations/theaudiodb.ts';
import {
  isTransientHttpStatus,
  providerErrorForHttpStatus,
  providerRequestTimeoutMs,
  ProviderPermanentError,
  ProviderTransientError,
} from '../../integrations/providerErrors.ts';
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

async function seedTrackWithRecording(
  adapter: InMemoryPostgresAdapter,
  conn: DatabaseConnection,
  input: { title: string; artistName: string; recordingMbid: string | null }
) {
  const artist = await entityRepo.createArtist(conn, {
    canonicalName: input.artistName,
    metadataStatus: 'Pending',
  });
  const track = await entityRepo.createTrack(conn, {
    title: input.title,
    artistId: artist.id,
    albumId: null,
    metadataStatus: 'Pending',
  });
  if (input.recordingMbid) {
    await entityRepo.linkExternalId(conn, {
      provider: 'musicbrainz',
      entityType: 'recording',
      externalId: input.recordingMbid,
      entityUuid: track.id,
    });
  }
  const scrobble = await seedScrobble(adapter, conn, {
    artistId: artist.id,
    albumId: null,
    trackId: track.id,
    artistName: input.artistName,
    albumName: null,
    trackName: input.title,
  });
  return { artist, track, scrobble };
}

function metaFor(recordingMbid: string, releaseYear: number): RecordingDimensionMetadata {
  return {
    recordingMbid,
    artistMbid: null,
    releaseMbid: null,
    releaseYear,
    area: 'Test Area',
    mainGenre: 'Rock',
    subGenre: null,
    tags: ['rock'],
    coverArtUrl: null,
  };
}

const emptyArtistArt = {
  found: false,
  artistName: null,
  artistMbid: null,
  imageUrl: null,
  imageWideUrl: null,
};

const unavailableRecording = {
  metadataStatus: 'Unavailable' as const,
  recordingMbid: null,
  artistMbid: null,
  releaseMbid: null,
  releaseYear: null,
  area: null,
  mainGenre: null,
  subGenre: null,
  tags: [],
  coverArtUrl: null,
};

function baseFetchers(overrides: Partial<EnrichmentProviderFetchers> = {}): EnrichmentProviderFetchers {
  return {
    fetchRecordingMetadataBatch: async () => new Map(),
    lookupRecording: async () => unavailableRecording,
    lookupCoverArt: async () => null,
    lookupArtistImage: async () => emptyArtistArt,
    lookupAlbumCover: async () => ({ found: false, albumName: null, coverArtUrl: null }),
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
// D. Provider failure classification (mocked fetch)
// ---------------------------------------------------------------------------

function mockFetch(handler: (url: string, init?: RequestInit) => Response | Promise<Response>) {
  const original = globalThis.fetch;
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : String((input as { url?: string })?.url ?? input);
    calls.push({ url, init });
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

function baseScrobble(overrides: Partial<NormalizedScrobble> = {}): NormalizedScrobble {
  return {
    id: uuidv4(),
    rawScrobbleId: uuidv4(),
    sourceId: 'listenbrainz',
    trackId: uuidv4(),
    artistId: uuidv4(),
    albumId: null,
    trackName: 'Classification Song',
    artistName: 'Classification Artist',
    albumName: null,
    listenedAtUtc: '2026-01-01T00:00:00.000Z',
    originalTimestamp: '1767225600',
    normalizedAt: '2026-01-01T00:00:01.000Z',
    processingStatus: 'Normalized',
    metadataStatus: 'Pending',
    recordingMbid: null,
    artistMbid: null,
    releaseMbid: null,
    releaseYear: null,
    mainGenre: null,
    subGenre: null,
    area: null,
    tags: [],
    coverArtUrl: null,
    ...overrides,
  };
}

test('D-1: pure HTTP classification table (200+data/empty, 404, 429, 401, 403, 400, 500)', () => {
  // 404 is not an error: definitive "no data" (Unavailable) is decided by the caller.
  assert.equal(providerErrorForHttpStatus('p', 404), null);
  // Retryable
  for (const status of [408, 429, 500, 502, 503]) {
    const err = providerErrorForHttpStatus('p', status);
    assert.ok(err instanceof ProviderTransientError, `${status} must be transient`);
    assert.equal(err!.retryable, true);
    assert.equal(isTransientHttpStatus(status), true);
  }
  // 401 -> configuration error
  const unauth = providerErrorForHttpStatus('p', 401);
  assert.ok(unauth instanceof ProviderPermanentError);
  assert.equal(unauth!.code, 'provider_configuration_error');
  assert.equal(unauth!.retryable, false);
  // 403 -> authorization error
  const forbidden = providerErrorForHttpStatus('p', 403);
  assert.ok(forbidden instanceof ProviderPermanentError);
  assert.equal(forbidden!.code, 'provider_authorization_error');
  assert.equal(forbidden!.retryable, false);
  // 400 -> request error
  const badRequest = providerErrorForHttpStatus('p', 400);
  assert.ok(badRequest instanceof ProviderPermanentError);
  assert.equal(badRequest!.code, 'provider_request_error');
  assert.equal(badRequest!.retryable, false);
  assert.equal(isTransientHttpStatus(404), false);
  assert.equal(isTransientHttpStatus(401), false);
});

test('D-2: MusicBrainz recording lookup classifies 200+data, 200 empty, 404, 429, 401, 403, 400, 500', async () => {
  const recordingId = uuidv4();

  // 200 + data -> Available
  let mock = mockFetch(() =>
    jsonResponse({
      recordings: [
        {
          id: recordingId,
          score: 97,
          title: 'Classification Song',
          'first-release-date': '2001-05-01',
        },
      ],
    })
  );
  try {
    const res = await lookupMusicBrainzRecording(baseScrobble());
    assert.equal(res.metadataStatus, 'Available');
    assert.equal(res.recordingMbid, recordingId);
    assert.equal(res.releaseYear, 2001);
    assert.equal(mock.calls.length, 1);
  } finally {
    mock.restore();
  }

  // 200 + empty -> Unavailable (definitive no data, not an error)
  mock = mockFetch(() => jsonResponse({ recordings: [] }));
  try {
    const res = await lookupMusicBrainzRecording(baseScrobble());
    assert.equal(res.metadataStatus, 'Unavailable');
    assert.equal(res.permanent, undefined);
  } finally {
    mock.restore();
  }

  // 404 -> Unavailable (no match)
  mock = mockFetch(() => jsonResponse({ error: 'not found' }, 404));
  try {
    const res = await lookupMusicBrainzRecording(baseScrobble());
    assert.equal(res.metadataStatus, 'Unavailable');
  } finally {
    mock.restore();
  }

  // 429 / 500 -> retryable Error
  for (const status of [429, 500]) {
    mock = mockFetch(() => jsonResponse({ error: 'x' }, status));
    try {
      const res = await lookupMusicBrainzRecording(baseScrobble());
      assert.equal(res.metadataStatus, 'Error');
      assert.equal(res.permanent, false);
      assert.equal(res.errorCode, 'provider_transient_error');
    } finally {
      mock.restore();
    }
  }

  // 401 -> permanent configuration error, 403 -> authorization, 400 -> request error
  const permanentCases: Array<[number, string]> = [
    [401, 'provider_configuration_error'],
    [403, 'provider_authorization_error'],
    [400, 'provider_request_error'],
  ];
  for (const [status, code] of permanentCases) {
    mock = mockFetch(() => jsonResponse({ error: 'x' }, status));
    try {
      const res = await lookupMusicBrainzRecording(baseScrobble());
      assert.equal(res.metadataStatus, 'Error');
      assert.equal(res.permanent, true, `${status} must be permanent`);
      assert.equal(res.errorCode, code);
    } finally {
      mock.restore();
    }
  }
});

test('D-3: TheAudioDB classifies data/empty/404/429/401/403/500/timeout/network + passes explicit timeout signal', async () => {
  // 200 + data
  let mock = mockFetch(() =>
    jsonResponse({
      artists: [
        {
          strArtist: 'DA Data Artist 1',
          strArtistThumb: 'http://img.example/thumb.jpg',
          strArtistWideThumb: 'https://img.example/wide.jpg',
        },
      ],
    })
  );
  try {
    const art = await lookupTheAudioDbArtistImage('DA Data Artist 1', null, {
      skipRateLimitWait: true,
      throwOnTransient: true,
    });
    assert.equal(art.found, true);
    assert.equal(art.imageUrl, 'https://img.example/thumb.jpg');
    assert.equal(art.imageWideUrl, 'https://img.example/wide.jpg');
    assert.equal(mock.calls.length, 1);
    // Explicit per-request timeout signal must be attached to the fetch call.
    const signal = mock.calls[0].init?.signal;
    assert.ok(signal instanceof AbortSignal, 'fetch must receive an AbortSignal');
  } finally {
    mock.restore();
  }

  // 200 + empty list -> found false (Unavailable)
  mock = mockFetch(() => jsonResponse({ artists: [] }));
  try {
    const art = await lookupTheAudioDbArtistImage('DA Empty Artist 2', null, {
      skipRateLimitWait: true,
      throwOnTransient: true,
    });
    assert.equal(art.found, false);
  } finally {
    mock.restore();
  }

  // 404 -> empty result, NOT an error (Unavailable)
  mock = mockFetch(() => jsonResponse({}, 404));
  try {
    const art = await lookupTheAudioDbArtistImage('DA Missing Artist 3', null, {
      skipRateLimitWait: true,
      throwOnTransient: true,
    });
    assert.equal(art.found, false);
    const cover = await lookupTheAudioDbAlbumCover('DA Missing Artist 3', 'Missing Album 3', {
      skipRateLimitWait: true,
      throwOnTransient: true,
    });
    assert.equal(cover.found, false);
  } finally {
    mock.restore();
  }

  // 429 / 500 -> retryable ProviderTransientError (even with throwOnTransient)
  for (const status of [429, 500]) {
    mock = mockFetch(() => jsonResponse({}, status));
    try {
      await assert.rejects(
        () =>
          lookupTheAudioDbArtistImage(`DA Transient Artist ${status}`, null, {
            skipRateLimitWait: true,
            throwOnTransient: true,
          }),
        (err: unknown) => {
          assert.ok(err instanceof ProviderTransientError);
          assert.equal(err.retryable, true);
          assert.equal(err.status, status);
          return true;
        }
      );
    } finally {
      mock.restore();
    }
  }

  // 401 -> permanent configuration error (never retried unboundedly)
  mock = mockFetch(() => jsonResponse({}, 401));
  try {
    await assert.rejects(
      () =>
        lookupTheAudioDbArtistImage('DA Unauth Artist 4', null, {
          skipRateLimitWait: true,
          throwOnTransient: true,
        }),
      (err: unknown) => {
        assert.ok(err instanceof ProviderPermanentError);
        assert.equal(err.code, 'provider_configuration_error');
        assert.equal(err.retryable, false);
        return true;
      }
    );
  } finally {
    mock.restore();
  }

  // 403 -> authorization error
  mock = mockFetch(() => jsonResponse({}, 403));
  try {
    await assert.rejects(
      () =>
        lookupTheAudioDbAlbumCover('DA Forbidden Artist 5', 'Forbidden Album 5', {
          skipRateLimitWait: true,
          throwOnTransient: true,
        }),
      (err: unknown) => {
        assert.ok(err instanceof ProviderPermanentError);
        assert.equal(err.code, 'provider_authorization_error');
        return true;
      }
    );
  } finally {
    mock.restore();
  }

  // Timeout (AbortSignal.timeout rejects with a TimeoutError) -> retryable transient error
  mock = mockFetch(() => {
    const timeoutErr = new Error('The operation was aborted due to timeout');
    timeoutErr.name = 'TimeoutError';
    throw timeoutErr;
  });
  try {
    await assert.rejects(
      () =>
        lookupTheAudioDbArtistImage('DA Timeout Artist 6', null, {
          skipRateLimitWait: true,
          throwOnTransient: true,
        }),
      (err: unknown) => {
        assert.ok(err instanceof ProviderTransientError);
        assert.equal(err.retryable, true);
        return true;
      }
    );
  } finally {
    mock.restore();
  }

  // Network failure -> retryable transient error
  mock = mockFetch(() => {
    throw new TypeError('fetch failed');
  });
  try {
    await assert.rejects(
      () =>
        lookupTheAudioDbArtistImage('DA Network Artist 7', null, {
          skipRateLimitWait: true,
          throwOnTransient: true,
        }),
      (err: unknown) => {
        assert.ok(err instanceof ProviderTransientError);
        assert.equal(err.retryable, true);
        return true;
      }
    );
  } finally {
    mock.restore();
  }
});

test('D-4: PROVIDER_REQUEST_TIMEOUT_MS is read with safe clamps (default 15000, 1000..60000)', () => {
  const previous = process.env.PROVIDER_REQUEST_TIMEOUT_MS;
  try {
    delete process.env.PROVIDER_REQUEST_TIMEOUT_MS;
    assert.equal(providerRequestTimeoutMs(), 15_000);
    process.env.PROVIDER_REQUEST_TIMEOUT_MS = '2500';
    assert.equal(providerRequestTimeoutMs(), 2_500);
    process.env.PROVIDER_REQUEST_TIMEOUT_MS = '10';
    assert.equal(providerRequestTimeoutMs(), 1_000);
    process.env.PROVIDER_REQUEST_TIMEOUT_MS = '999999';
    assert.equal(providerRequestTimeoutMs(), 60_000);
    process.env.PROVIDER_REQUEST_TIMEOUT_MS = 'not-a-number';
    assert.equal(providerRequestTimeoutMs(), 15_000);
    process.env.PROVIDER_REQUEST_TIMEOUT_MS = '2500';
    assert.equal(providerRequestTimeoutMs(4_500), 2_500);
  } finally {
    if (previous === undefined) delete process.env.PROVIDER_REQUEST_TIMEOUT_MS;
    else process.env.PROVIDER_REQUEST_TIMEOUT_MS = previous;
  }
});

test('D-5: ListenBrainz metadata batch classifies 429 (transient) and 401 (permanent configuration error)', async () => {
  const mbids = [uuidv4(), uuidv4()];

  let mock = mockFetch(() => jsonResponse({}, 429));
  try {
    await assert.rejects(
      () => fetchListenBrainzMetadataBatch(mbids, { throwOnTransient: true }),
      (err: unknown) => {
        assert.ok(err instanceof ProviderTransientError);
        assert.equal(err.status, 429);
        return true;
      }
    );
  } finally {
    mock.restore();
  }

  mock = mockFetch(() => jsonResponse({}, 401));
  try {
    await assert.rejects(
      () => fetchListenBrainzMetadataBatch(mbids, { throwOnTransient: true }),
      (err: unknown) => {
        assert.ok(err instanceof ProviderPermanentError);
        assert.equal(err.code, 'provider_configuration_error');
        return true;
      }
    );
  } finally {
    mock.restore();
  }
});

test('D-6: fetchListenBrainzMetadataBatch sends at most 50 MBIDs per request and splits larger inputs', async () => {
  const mbids = Array.from({ length: 120 }, () => uuidv4());
  const mock = mockFetch(() => jsonResponse({}));
  try {
    const result = await fetchListenBrainzMetadataBatch(mbids, { throwOnTransient: true });
    assert.equal(result.size, 0);
    assert.equal(mock.calls.length, 3);
    const chunkSizes = mock.calls.map((c) => {
      const url = new URL(c.url);
      return (url.searchParams.get('recording_mbids') ?? '').split(',').filter(Boolean).length;
    });
    assert.deepEqual(chunkSizes, [50, 50, 20]);
    const seen = new Set<string>();
    for (const c of mock.calls) {
      const url = new URL(c.url);
      const ids = (url.searchParams.get('recording_mbids') ?? '').split(',').filter(Boolean);
      assert.ok(ids.length <= 50);
      for (const id of ids) seen.add(id);
      assert.ok(c.init?.signal instanceof AbortSignal);
    }
    assert.equal(seen.size, 120);
  } finally {
    mock.restore();
  }
});

// ---------------------------------------------------------------------------
// E. Worker + GitHub Actions behaviour
// ---------------------------------------------------------------------------

test('E-1: provider configuration error dead-letters (exit 1, error visible) while healthy jobs still complete', async () => {
  const { adapter, conn } = await setupDb();
  const svc = new EnrichmentService(conn);

  const broken = await entityRepo.createArtist(conn, {
    canonicalName: 'Broken Config Artist',
    metadataStatus: 'Pending',
  });
  const healthy = await entityRepo.createArtist(conn, {
    canonicalName: 'Healthy Artist',
    metadataStatus: 'Pending',
  });
  await svc.enqueue(conn, {
    entityType: 'artist',
    entityId: broken.id,
    targetProvider: 'theaudiodb',
    priority: 1,
    maxAttempts: 5,
  });
  await svc.enqueue(conn, {
    entityType: 'artist',
    entityId: healthy.id,
    targetProvider: 'theaudiodb',
    priority: 2,
    maxAttempts: 5,
  });

  const summary = await runEnrichmentWorker({
    connection: conn,
    workerId: 'worker-e1',
    maxJobs: 10,
    batchSize: 10,
    leaseSeconds: 60,
    fetchers: baseFetchers({
      lookupArtistImage: async (name) => {
        if (name === 'Broken Config Artist') {
          throw new ProviderPermanentError(
            'TheAudioDB API authentication failed (401): credentials missing or invalid',
            'provider_configuration_error',
            401
          );
        }
        return {
          found: true,
          artistName: name,
          artistMbid: null,
          imageUrl: 'https://img.example/healthy.jpg',
          imageWideUrl: 'https://img.example/healthy-wide.jpg',
        };
      },
    }),
  });

  assert.equal(summary.claimed, 2);
  assert.equal(summary.completed, 1);
  assert.equal(summary.deadLettered, 1);
  assert.equal(summary.retried, 0);
  assert.equal(summary.lostClaims, 0);
  assert.equal(summary.skipped, 0);
  assert.equal(summary.stateUpdateErrors, 0);
  assert.equal(summary.stoppedReason, 'drained');
  assert.ok(typeof summary.durationMs === 'number');

  const outcome = assessEnrichmentWorkerOutcome(summary);
  assert.equal(outcome.exitCode, 1);
  assert.ok(outcome.operationalFailures.some((f) => f.includes('dead_lettered=1')));
  assert.ok(outcome.operationalFailures.some((f) => f.includes('provider_config_errors=1')));
  const configError = summary.errors.find((e) => e.code === 'provider_configuration_error');
  assert.ok(configError, 'configuration error must be visible in the worker summary');
  assert.equal(configError!.permanent, true);

  const state = adapter.getState();
  const brokenJob = state.enrichmentJobs.find((j) => j.entity_id === broken.id)!;
  // Permanent error: dead-lettered on attempt 1, never retried unboundedly.
  assert.equal(brokenJob.status, 'dead_letter');
  assert.equal(brokenJob.attempts, 1);
  assert.equal(brokenJob.claimed_by, null);
  assert.equal((brokenJob.last_error as { code?: string }).code, 'provider_configuration_error');
  const brokenArtist = state.artists.find((a) => a.id === broken.id)!;
  assert.equal(brokenArtist.metadata_status, 'Error');
  assert.equal(brokenArtist.image_checked_at, null);
  assert.equal(brokenArtist.image_url, null);

  const healthyJob = state.enrichmentJobs.find((j) => j.entity_id === healthy.id)!;
  assert.equal(healthyJob.status, 'completed');
  const healthyArtist = state.artists.find((a) => a.id === healthy.id)!;
  assert.equal(healthyArtist.metadata_status, 'Available');
  assert.equal(healthyArtist.image_url, 'https://img.example/healthy.jpg');
  assert.ok(healthyArtist.image_checked_at);
  assert.equal(
    state.entityMetadata.find((m) => m.entity_id === healthy.id)!.metadata_status,
    'Available'
  );
  // Each job has exactly one attempt row.
  assert.equal(state.enrichmentAttempts.length, 2);
});

test('E-2: lost claim (lease expired + taken over) aborts without persisting; counted as operational failure', async () => {
  const { adapter, conn } = await setupDb();
  const svc = new EnrichmentService(conn);

  const artist = await entityRepo.createArtist(conn, {
    canonicalName: 'Takeover Artist',
    metadataStatus: 'Pending',
  });
  await svc.enqueue(conn, {
    entityType: 'artist',
    entityId: artist.id,
    targetProvider: 'theaudiodb',
    maxAttempts: 5,
  });

  const summary = await runEnrichmentWorker({
    connection: conn,
    workerId: 'worker-e2',
    maxJobs: 5,
    batchSize: 5,
    leaseSeconds: 30,
    fetchers: baseFetchers({
      lookupArtistImage: async (name) => {
        // While this worker is "calling the provider", its lease expires and another worker
        // takes over the job.
        const job = adapter.getState().enrichmentJobs[0];
        job.lease_expires_at = new Date(Date.now() - 1_000).toISOString();
        const takeover = await svc.claimBatch('worker-B', 1, 60);
        assert.equal(takeover.length, 1);
        assert.equal(takeover[0].claimed_by, 'worker-B');
        return {
          found: true,
          artistName: name,
          artistMbid: null,
          imageUrl: 'https://img.example/late.jpg',
          imageWideUrl: 'https://img.example/late-wide.jpg',
        };
      },
    }),
  });

  assert.equal(summary.claimed, 1);
  assert.equal(summary.completed, 0);
  assert.equal(summary.lostClaims, 1);
  assert.equal(summary.deadLettered, 0);
  assert.equal(summary.retried, 0);
  assert.equal(summary.stateUpdateErrors, 0);
  assert.equal(summary.errors.some((e) => e.code === 'lease_lost'), true);

  const outcome = assessEnrichmentWorkerOutcome(summary);
  assert.equal(outcome.exitCode, 1);
  assert.ok(outcome.operationalFailures.some((f) => f.includes('lost_claims=1')));

  const state = adapter.getState();
  const job = state.enrichmentJobs[0];
  // The new owner still holds the claim; the losing worker did not touch the job or entity.
  assert.equal(job.status, 'claimed');
  assert.equal(job.claimed_by, 'worker-B');
  assert.equal(job.attempts, 0);
  assert.equal(state.enrichmentAttempts.length, 0);
  assert.equal(state.entityMetadata.length, 0);
  assert.equal(state.metadataProvenance.length, 0);
  const artistRow = state.artists.find((a) => a.id === artist.id)!;
  assert.equal(artistRow.metadata_status, 'Pending');
  assert.equal(artistRow.image_url, null);
  assert.equal(artistRow.image_checked_at, null);
});

test('E-3: state update error after job transition is counted and yields a non-zero exit code', async () => {
  const { adapter, conn } = await setupDb();
  const svc = new EnrichmentService(conn);

  const artist = await entityRepo.createArtist(conn, {
    canonicalName: 'State Update Failure Artist',
    metadataStatus: 'Pending',
  });
  await svc.enqueue(conn, {
    entityType: 'artist',
    entityId: artist.id,
    targetProvider: 'theaudiodb',
    maxAttempts: 5,
  });

  // Provider returned a definitive "no art" (job completes as unavailable); persisting the
  // entity state update then fails.
  adapter.setFailTrigger((sql) =>
    sql.trim().startsWith('UPDATE artists') ? new Error('simulated state update failure') : null
  );
  let summary;
  try {
    summary = await runEnrichmentWorker({
      connection: conn,
      workerId: 'worker-e3',
      maxJobs: 5,
      batchSize: 5,
      leaseSeconds: 60,
      fetchers: baseFetchers({
        lookupArtistImage: async () => ({ ...emptyArtistArt }),
      }),
    });
  } finally {
    adapter.setFailTrigger(null);
  }

  assert.equal(summary.unavailable, 1);
  assert.equal(summary.completed, 0);
  assert.equal(summary.stateUpdateErrors, 1);
  assert.equal(summary.errors.some((e) => e.code === 'state_update_failed'), true);

  const outcome = assessEnrichmentWorkerOutcome(summary);
  assert.equal(outcome.exitCode, 1);
  assert.ok(outcome.operationalFailures.some((f) => f.includes('state_update_errors=1')));

  // The job transition itself happened (unavailable), the entity state update was rolled back.
  const state = adapter.getState();
  const job = state.enrichmentJobs[0];
  assert.equal(job.status, 'completed');
  assert.equal(job.attempts, 1);
  const artistRow = state.artists.find((a) => a.id === artist.id)!;
  assert.equal(artistRow.metadata_status, 'Pending');
  assert.equal(artistRow.image_checked_at, null);
});

test('E-4: retryable provider failure -> retried + exit 0; healthy job in same batch still completes', async () => {
  const { adapter, conn } = await setupDb();
  const svc = new EnrichmentService(conn);

  const transient = await entityRepo.createArtist(conn, {
    canonicalName: 'Transient Failure Artist',
    metadataStatus: 'Pending',
  });
  const healthy = await entityRepo.createArtist(conn, {
    canonicalName: 'Healthy Retry Batch Artist',
    metadataStatus: 'Pending',
  });
  await svc.enqueue(conn, {
    entityType: 'artist',
    entityId: transient.id,
    targetProvider: 'theaudiodb',
    priority: 1,
    maxAttempts: 5,
  });
  await svc.enqueue(conn, {
    entityType: 'artist',
    entityId: healthy.id,
    targetProvider: 'theaudiodb',
    priority: 2,
    maxAttempts: 5,
  });

  const summary = await runEnrichmentWorker({
    connection: conn,
    workerId: 'worker-e4',
    maxJobs: 10,
    batchSize: 10,
    leaseSeconds: 60,
    fetchers: baseFetchers({
      lookupArtistImage: async (name) => {
        if (name === 'Transient Failure Artist') {
          throw new ProviderTransientError('TheAudioDB API error (503)', 503);
        }
        return {
          found: true,
          artistName: name,
          artistMbid: null,
          imageUrl: 'https://img.example/ok.jpg',
          imageWideUrl: 'https://img.example/ok-wide.jpg',
        };
      },
    }),
  });

  assert.equal(summary.claimed, 2);
  assert.equal(summary.completed, 1);
  assert.equal(summary.retried, 1);
  assert.equal(summary.deadLettered, 0);
  assert.equal(assessEnrichmentWorkerOutcome(summary).exitCode, 0);
  assert.deepEqual(assessEnrichmentWorkerOutcome(summary).operationalFailures, []);

  const state = adapter.getState();
  const failedJob = state.enrichmentJobs.find((j) => j.entity_id === transient.id)!;
  assert.equal(failedJob.status, 'failed');
  assert.equal(failedJob.attempts, 1);
  assert.equal(failedJob.claimed_by, null);
  assert.ok(new Date(failedJob.next_run_at).getTime() > Date.now(), 'backoff must be scheduled');
  assert.equal((failedJob.last_error as { code?: string }).code, 'provider_transient_error');
  const attempts = state.enrichmentAttempts.filter((a) => a.enrichment_job_id === failedJob.id);
  assert.equal(attempts.length, 1);
  assert.equal(attempts[0].status, 'failed');
  assert.equal(state.artists.find((a) => a.id === transient.id)!.metadata_status, 'Pending');

  const healthyJob = state.enrichmentJobs.find((j) => j.entity_id === healthy.id)!;
  assert.equal(healthyJob.status, 'completed');
  assert.equal(state.artists.find((a) => a.id === healthy.id)!.metadata_status, 'Available');
});

test('E-5: bounded batch (maxJobs) stops cleanly and remaining jobs stay queued', async () => {
  const { adapter, conn } = await setupDb();
  const svc = new EnrichmentService(conn);

  const ids: string[] = [];
  for (let i = 0; i < 5; i++) {
    const artist = await entityRepo.createArtist(conn, {
      canonicalName: `Bounded Artist ${i}`,
      metadataStatus: 'Pending',
    });
    ids.push(artist.id);
    await svc.enqueue(conn, {
      entityType: 'artist',
      entityId: artist.id,
      targetProvider: 'theaudiodb',
      priority: i,
      maxAttempts: 5,
    });
  }

  const fetchers = baseFetchers({
    lookupArtistImage: async (name) => ({
      found: true,
      artistName: name,
      artistMbid: null,
      imageUrl: 'https://img.example/bounded.jpg',
      imageWideUrl: 'https://img.example/bounded-wide.jpg',
    }),
  });

  const first = await runEnrichmentWorker({
    connection: conn,
    workerId: 'worker-e5-a',
    maxJobs: 2,
    batchSize: 50, // clamped by maxJobs
    leaseSeconds: 60,
    fetchers,
  });
  assert.equal(first.claimed, 2);
  assert.equal(first.completed, 2);
  assert.equal(first.skipped, 0);
  assert.equal(first.stoppedReason, 'max_jobs');
  assert.equal(assessEnrichmentWorkerOutcome(first).exitCode, 0);

  const state = adapter.getState();
  assert.equal(state.enrichmentJobs.filter((j) => j.status === 'completed').length, 2);
  assert.equal(state.enrichmentJobs.filter((j) => j.status === 'queued').length, 3);

  const second = await runEnrichmentWorker({
    connection: conn,
    workerId: 'worker-e5-b',
    maxJobs: 10,
    batchSize: 10,
    leaseSeconds: 60,
    fetchers,
  });
  assert.equal(second.claimed, 3);
  assert.equal(second.completed, 3);
  assert.equal(second.stoppedReason, 'drained');
  assert.equal(
    adapter.getState().enrichmentJobs.filter((j) => j.status === 'completed').length,
    5
  );
});

test('E-6: maxDuration stops the worker; already-claimed but skipped jobs recover via lease expiry with history intact', async () => {
  const { adapter, conn } = await setupDb();
  const svc = new EnrichmentService(conn);

  for (let i = 0; i < 3; i++) {
    const artist = await entityRepo.createArtist(conn, {
      canonicalName: `Duration Artist ${i}`,
      metadataStatus: 'Pending',
    });
    await svc.enqueue(conn, {
      entityType: 'artist',
      entityId: artist.id,
      targetProvider: 'theaudiodb',
      priority: i,
      maxAttempts: 5,
    });
  }

  let clock = 1_000_000;
  const summary = await runEnrichmentWorker({
    connection: conn,
    workerId: 'worker-e6',
    maxJobs: 10,
    batchSize: 3,
    maxDurationMs: 1_000,
    leaseSeconds: 60,
    now: () => clock,
    onProgress: () => {
      // Advance the clock after the first processed job so the budget is exhausted mid-batch.
      clock += 2_000;
    },
    fetchers: baseFetchers({
      lookupArtistImage: async (name) => ({
        found: true,
        artistName: name,
        artistMbid: null,
        imageUrl: 'https://img.example/duration.jpg',
        imageWideUrl: 'https://img.example/duration-wide.jpg',
      }),
    }),
  });

  assert.equal(summary.claimed, 1);
  assert.equal(summary.completed, 1);
  assert.equal(summary.skipped, 2);
  assert.equal(summary.deferred, 2);
  assert.equal(summary.stoppedReason, 'max_duration');
  assert.equal(assessEnrichmentWorkerOutcome(summary).exitCode, 0);

  const state = adapter.getState();
  const leftBehind = state.enrichmentJobs.filter((j) => j.status === 'claimed');
  assert.equal(leftBehind.length, 2);
  // Simulate a previous attempt history + lease expiry for the skipped claims.
  for (const j of leftBehind) {
    j.attempts = 1;
    j.lease_expires_at = new Date(Date.now() - 1_000).toISOString();
  }

  const recovered = await runEnrichmentWorker({
    connection: conn,
    workerId: 'worker-e6-recovery',
    maxJobs: 10,
    batchSize: 10,
    leaseSeconds: 60,
    fetchers: baseFetchers({
      lookupArtistImage: async (name) => ({
        found: true,
        artistName: name,
        artistMbid: null,
        imageUrl: 'https://img.example/recovered.jpg',
        imageWideUrl: 'https://img.example/recovered-wide.jpg',
      }),
    }),
  });
  assert.equal(recovered.claimed, 2);
  assert.equal(recovered.completed, 2);
  assert.equal(assessEnrichmentWorkerOutcome(recovered).exitCode, 0);
  for (const j of leftBehind) {
    const fresh = adapter.getState().enrichmentJobs.find((x) => x.id === j.id)!;
    assert.equal(fresh.status, 'completed');
    // Attempts were preserved through recovery (1 prior + 1 current).
    assert.equal(fresh.attempts, 2);
  }
});

test('E-7: GitHub Actions workflows stay independent, bounded and route to their own entry points', () => {
  const syncPath = path.resolve(process.cwd(), '.github/workflows/scrobble-sync.yml');
  const enrichPath = path.resolve(process.cwd(), '.github/workflows/metadata-enrichment.yml');
  const syncYml = fs.readFileSync(syncPath, 'utf-8');
  const enrichYml = fs.readFileSync(enrichPath, 'utf-8');

  // Distinct entry scripts.
  assert.ok(syncYml.includes('scripts/scrobble-sync.ts'));
  assert.ok(enrichYml.includes('scripts/metadata-enrichment.ts'));
  assert.equal(syncYml.includes('scripts/metadata-enrichment.ts'), false);
  assert.equal(enrichYml.includes('scripts/scrobble-sync.ts'), false);

  // Independent triggers: no workflow_run / workflow_call chaining between them.
  // (Comment lines are ignored: the workflow explains in a comment that it is NOT chained.)
  const withoutComments = (y: string) =>
    y
      .split('\n')
      .filter((line) => !line.trim().startsWith('#'))
      .join('\n');
  for (const rawYml of [syncYml, enrichYml]) {
    const yml = withoutComments(rawYml);
    assert.equal(yml.includes('workflow_run'), false);
    assert.equal(yml.includes('workflow_call'), false);
    assert.ok(yml.includes('workflow_dispatch'));
    assert.ok(yml.includes('schedule:'));
    assert.ok(yml.includes('cron:'));
    assert.ok(yml.includes('DATABASE_URL: ${{ secrets.DATABASE_URL }}'));
    assert.ok(yml.includes('permissions:'));
    assert.ok(yml.includes('contents: read'));
    assert.ok(yml.includes('concurrency:'));
    assert.ok(yml.includes('cancel-in-progress: false'));
    assert.ok(yml.includes('timeout-minutes:'));
  }

  // No tabs in YAML (indentation must be spaces); starts with a top-level name: line.
  for (const yml of [syncYml, enrichYml]) {
    assert.equal(/^\t/m.test(yml), false, 'YAML must not contain tab indentation');
    assert.ok(yml.startsWith('name: '));
    assert.ok(yml.includes('\non:'));
    assert.ok(yml.includes('\njobs:\n'));
  }

  // The metadata worker entry point maps summary -> exit code through the shared assessment.
  const entry = fs.readFileSync(path.resolve(process.cwd(), 'scripts/metadata-enrichment.ts'), 'utf-8');
  assert.ok(entry.includes('assessEnrichmentWorkerOutcome(worker)'));
  assert.ok(entry.includes('return outcome.exitCode'));
  assert.ok(entry.includes('return 2'));
  // No hard-coded silent success.
  assert.equal(/return\s+0\s*;/.test(entry), false);
});

// ---------------------------------------------------------------------------
// F. ListenBrainz bulk metadata
// ---------------------------------------------------------------------------

test('F-1: bulk prefetch makes ONE ListenBrainz request for a batch and maps each recording to its own job', async () => {
  const { adapter, conn } = await setupDb();
  const svc = new EnrichmentService(conn);

  const count = 6;
  const seeds: Array<{ recordingMbid: string; trackId: string; scrobbleId: string; expectedYear: number }> = [];
  for (let i = 0; i < count; i++) {
    const recordingMbid = uuidv4();
    const seed = await seedTrackWithRecording(adapter, conn, {
      title: `Bulk Track ${i}`,
      artistName: `Bulk Artist ${i}`,
      recordingMbid,
    });
    seeds.push({
      recordingMbid,
      trackId: seed.track.id,
      scrobbleId: seed.scrobble.id,
      expectedYear: 2000 + i,
    });
    await svc.enqueue(conn, {
      entityType: 'track',
      entityId: seed.track.id,
      targetProvider: 'listenbrainz',
      priority: i,
      maxAttempts: 5,
    });
  }

  const batchCalls: string[][] = [];
  const summary = await runEnrichmentWorker({
    connection: conn,
    workerId: 'worker-f1',
    maxJobs: 10,
    batchSize: 10,
    leaseSeconds: 60,
    fetchers: baseFetchers({
      fetchRecordingMetadataBatch: async (mbids) => {
        batchCalls.push([...mbids]);
        const map = new Map<string, RecordingDimensionMetadata>();
        for (const mbid of mbids) {
          const seed = seeds.find((s) => s.recordingMbid === mbid);
          if (seed) map.set(mbid, metaFor(mbid, seed.expectedYear));
        }
        return map;
      },
    }),
  });

  assert.equal(batchCalls.length, 1, 'one bulk request for the whole batch');
  assert.equal(batchCalls[0].length, count);
  assert.ok(batchCalls[0].length <= LISTENBRAINZ_METADATA_BATCH_LIMIT);
  assert.equal(summary.claimed, count);
  assert.equal(summary.completed, count);
  assert.equal(summary.unavailable, 0);
  assert.equal(summary.retried, 0);
  assert.equal(summary.deadLettered, 0);
  assert.equal(assessEnrichmentWorkerOutcome(summary).exitCode, 0);

  const state = adapter.getState();
  for (const seed of seeds) {
    const track = state.tracks.find((t) => t.id === seed.trackId)!;
    assert.equal(track.metadata_status, 'Available');
    const scrobble = state.normalizedScrobbles.find((n) => n.id === seed.scrobbleId)!;
    assert.equal(scrobble.metadata_status, 'Available');
    // Per-recording mapping: each track receives the metadata of ITS OWN recording MBID.
    assert.equal(scrobble.release_year, seed.expectedYear);
    assert.equal(scrobble.area_name, 'Test Area');
    const meta = state.entityMetadata.find(
      (m) => m.entity_type === 'track' && m.entity_id === seed.trackId
    )!;
    assert.equal(meta.metadata_status, 'Available');
    assert.equal(meta.attributes.releaseYear, seed.expectedYear);
    const job = state.enrichmentJobs.find((j) => j.entity_id === seed.trackId)!;
    assert.equal(job.status, 'completed');
  }
});

test('F-2: partial metadata + missing recording MBID are isolated per job (Unavailable vs permanent Error)', async () => {
  const { adapter, conn } = await setupDb();
  const svc = new EnrichmentService(conn);

  const hasMetaA = uuidv4();
  const hasMetaB = uuidv4();
  const missingMeta = uuidv4();

  const seedA = await seedTrackWithRecording(adapter, conn, {
    title: 'Partial Track A',
    artistName: 'Partial Artist A',
    recordingMbid: hasMetaA,
  });
  const seedB = await seedTrackWithRecording(adapter, conn, {
    title: 'Partial Track B',
    artistName: 'Partial Artist B',
    recordingMbid: hasMetaB,
  });
  const seedMissing = await seedTrackWithRecording(adapter, conn, {
    title: 'Partial Track Missing Meta',
    artistName: 'Partial Artist C',
    recordingMbid: missingMeta,
  });
  const seedNoMbid = await seedTrackWithRecording(adapter, conn, {
    title: 'Partial Track No MBID',
    artistName: 'Partial Artist D',
    recordingMbid: null,
  });

  const allSeeds = [seedA, seedB, seedMissing, seedNoMbid];
  for (let i = 0; i < allSeeds.length; i++) {
    await svc.enqueue(conn, {
      entityType: 'track',
      entityId: allSeeds[i].track.id,
      targetProvider: 'listenbrainz',
      priority: i,
      maxAttempts: 5,
    });
  }

  const requested: string[][] = [];
  const summary = await runEnrichmentWorker({
    connection: conn,
    workerId: 'worker-f2',
    maxJobs: 10,
    batchSize: 10,
    leaseSeconds: 60,
    fetchers: baseFetchers({
      fetchRecordingMetadataBatch: async (mbids) => {
        requested.push([...mbids]);
        const map = new Map<string, RecordingDimensionMetadata>();
        if (mbids.includes(hasMetaA)) map.set(hasMetaA, metaFor(hasMetaA, 1999));
        if (mbids.includes(hasMetaB)) map.set(hasMetaB, metaFor(hasMetaB, 2005));
        // missingMeta is deliberately absent from the response.
        return map;
      },
    }),
  });

  assert.equal(requested.length, 1);
  assert.equal(requested[0].length, 3, 'jobs without recording MBID are not part of the bulk request');
  assert.equal(requested[0].includes(missingMeta), true);

  assert.equal(summary.claimed, 4);
  assert.equal(summary.completed, 2);
  assert.equal(summary.unavailable, 1);
  assert.equal(summary.deadLettered, 1);
  assert.equal(summary.retried, 0);

  const state = adapter.getState();
  // Available jobs
  for (const [seed, year] of [
    [seedA, 1999],
    [seedB, 2005],
  ] as const) {
    assert.equal(state.tracks.find((t) => t.id === seed.track.id)!.metadata_status, 'Available');
    assert.equal(
      state.normalizedScrobbles.find((n) => n.id === seed.scrobble.id)!.release_year,
      year
    );
    assert.equal(state.enrichmentJobs.find((j) => j.entity_id === seed.track.id)!.status, 'completed');
  }
  // Missing from bulk response -> definitive Unavailable, job completed + unavailable attempt
  const missingTrack = state.tracks.find((t) => t.id === seedMissing.track.id)!;
  assert.equal(missingTrack.metadata_status, 'Unavailable');
  assert.equal(
    state.normalizedScrobbles.find((n) => n.id === seedMissing.scrobble.id)!.metadata_status,
    'Unavailable'
  );
  const missingJob = state.enrichmentJobs.find((j) => j.entity_id === seedMissing.track.id)!;
  assert.equal(missingJob.status, 'completed');
  const missingAttempt = state.enrichmentAttempts.find((a) => a.enrichment_job_id === missingJob.id)!;
  assert.equal(missingAttempt.status, 'unavailable');
  assert.equal(
    state.entityMetadata.find(
      (m) => m.entity_type === 'track' && m.entity_id === seedMissing.track.id
    )!.metadata_status,
    'Unavailable'
  );

  // No recording MBID -> permanent error, dead-lettered, Error state (not Unavailable)
  const noMbidTrack = state.tracks.find((t) => t.id === seedNoMbid.track.id)!;
  assert.equal(noMbidTrack.metadata_status, 'Error');
  const noMbidJob = state.enrichmentJobs.find((j) => j.entity_id === seedNoMbid.track.id)!;
  assert.equal(noMbidJob.status, 'dead_letter');
  assert.equal((noMbidJob.last_error as { code?: string }).code, 'missing_recording_mbid');
  const noMbidAttempt = state.enrichmentAttempts.find(
    (a) => a.enrichment_job_id === noMbidJob.id
  )!;
  assert.equal(noMbidAttempt.status, 'failed');
});

test('F-3: a failed bulk request marks every job in the batch independently for retry (no dead-letter, exit 0)', async () => {
  const { adapter, conn } = await setupDb();
  const svc = new EnrichmentService(conn);

  const seeds: Array<{ recordingMbid: string; seed: Awaited<ReturnType<typeof seedTrackWithRecording>> }> = [];
  for (let i = 0; i < 5; i++) {
    const recordingMbid = uuidv4();
    const seed = await seedTrackWithRecording(adapter, conn, {
      title: `Failing Bulk Track ${i}`,
      artistName: `Failing Bulk Artist ${i}`,
      recordingMbid,
    });
    seeds.push({ recordingMbid, seed });
    await svc.enqueue(conn, {
      entityType: 'track',
      entityId: seed.track.id,
      targetProvider: 'listenbrainz',
      priority: i,
      maxAttempts: 5,
    });
  }

  let calls = 0;
  const failingSummary = await runEnrichmentWorker({
    connection: conn,
    workerId: 'worker-f3-a',
    maxJobs: 10,
    batchSize: 10,
    leaseSeconds: 60,
    fetchers: baseFetchers({
      fetchRecordingMetadataBatch: async () => {
        calls++;
        throw new ProviderTransientError('ListenBrainz metadata API error (503)', 503);
      },
    }),
  });

  assert.equal(calls, 1);
  assert.equal(failingSummary.claimed, 5);
  assert.equal(failingSummary.retried, 5);
  assert.equal(failingSummary.completed, 0);
  assert.equal(failingSummary.deadLettered, 0);
  assert.equal(assessEnrichmentWorkerOutcome(failingSummary).exitCode, 0);

  const state = adapter.getState();
  for (const { seed } of seeds) {
    const job = state.enrichmentJobs.find((j) => j.entity_id === seed.track.id)!;
    assert.equal(job.status, 'failed');
    assert.equal(job.attempts, 1);
    assert.equal((job.last_error as { code?: string }).code, 'provider_transient_error');
    const attempts = state.enrichmentAttempts.filter((a) => a.enrichment_job_id === job.id);
    assert.equal(attempts.length, 1);
    assert.equal(attempts[0].attempt_number, 1);
    // Entity state untouched by a technical failure (remains Pending, not Unavailable/Error).
    assert.equal(state.tracks.find((t) => t.id === seed.track.id)!.metadata_status, 'Pending');
  }

  // Make the retry immediately eligible and run with a healthy provider: each job succeeds
  // independently and attempt history becomes 2.
  for (const job of state.enrichmentJobs) {
    job.next_run_at = new Date(Date.now() - 1_000).toISOString();
  }
  const retrySummary = await runEnrichmentWorker({
    connection: conn,
    workerId: 'worker-f3-b',
    maxJobs: 10,
    batchSize: 10,
    leaseSeconds: 60,
    fetchers: baseFetchers({
      fetchRecordingMetadataBatch: async (mbids) => {
        const map = new Map<string, RecordingDimensionMetadata>();
        for (const mbid of mbids) {
          const found = seeds.find((s) => s.recordingMbid === mbid);
          if (found) map.set(mbid, metaFor(mbid, 2010));
        }
        return map;
      },
    }),
  });
  assert.equal(retrySummary.claimed, 5);
  assert.equal(retrySummary.completed, 5);
  assert.equal(assessEnrichmentWorkerOutcome(retrySummary).exitCode, 0);
  const finalState = adapter.getState();
  for (const { seed } of seeds) {
    const job = finalState.enrichmentJobs.find((j) => j.entity_id === seed.track.id)!;
    assert.equal(job.status, 'completed');
    assert.equal(job.attempts, 2);
    assert.equal(finalState.tracks.find((t) => t.id === seed.track.id)!.metadata_status, 'Available');
  }
});

test('F-4: worker processes batches of 50; one failing chunk does not block the next chunk', async () => {
  const { adapter, conn } = await setupDb();
  const svc = new EnrichmentService(conn);

  const total = 52;
  const tracks: Array<{ recordingMbid: string; trackId: string }> = [];
  for (let i = 0; i < total; i++) {
    const recordingMbid = uuidv4();
    const seed = await seedTrackWithRecording(adapter, conn, {
      title: `Chunk Track ${i}`,
      artistName: `Chunk Artist ${i}`,
      recordingMbid,
    });
    tracks.push({ recordingMbid, trackId: seed.track.id });
    await svc.enqueue(conn, {
      entityType: 'track',
      entityId: seed.track.id,
      targetProvider: 'listenbrainz',
      priority: i,
      maxAttempts: 5,
    });
  }

  const requestedChunks: string[][] = [];
  const summary = await runEnrichmentWorker({
    connection: conn,
    workerId: 'worker-f4',
    maxJobs: total,
    batchSize: 50, // max allowed; second chunk holds the remaining 2
    leaseSeconds: 60,
    fetchers: baseFetchers({
      fetchRecordingMetadataBatch: async (mbids) => {
        requestedChunks.push([...mbids]);
        if (requestedChunks.length === 1) {
          throw new ProviderTransientError('ListenBrainz metadata API error (503)', 503);
        }
        const map = new Map<string, RecordingDimensionMetadata>();
        for (const mbid of mbids) map.set(mbid, metaFor(mbid, 2020));
        return map;
      },
    }),
  });

  assert.equal(requestedChunks.length, 2);
  assert.equal(requestedChunks[0].length, 50);
  assert.equal(requestedChunks[1].length, 2);
  assert.ok(requestedChunks.every((c) => c.length <= LISTENBRAINZ_METADATA_BATCH_LIMIT));

  assert.equal(summary.claimed, total);
  assert.equal(summary.retried, 50);
  assert.equal(summary.completed, 2);
  assert.equal(summary.deadLettered, 0);
  assert.equal(summary.stoppedReason, 'max_jobs');
  assert.equal(assessEnrichmentWorkerOutcome(summary).exitCode, 0);

  const state = adapter.getState();
  assert.equal(
    state.enrichmentJobs.filter((j) => j.status === 'failed').length,
    50,
    'jobs from the failed chunk retry independently'
  );
  assert.equal(state.enrichmentJobs.filter((j) => j.status === 'completed').length, 2);
  // Each recording was requested exactly once across the two chunks.
  const requestedIds = new Set(requestedChunks.flat());
  assert.equal(requestedIds.size, total);
});
