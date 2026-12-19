import { canSpendSubrequests, SubrequestBudgetExceeded } from '../../platform/subrequestBudget.ts';

/** Worst-case subrequests per job: provider request plus up to two retries. Used as the pre-claim reserve. */
export const SUBREQUEST_PER_JOB_RESERVE = 3;
import { hostname } from 'node:os';
import { v4 as uuidv4 } from 'uuid';
import type { NormalizedScrobble } from '../../../shared/types.ts';
import type { RecordingDimensionMetadata } from '../../integrations/listenbrainz.ts';
import { fetchListenBrainzMetadataBatch } from '../../integrations/listenbrainz.ts';
import { lookupCoverArt, lookupMusicBrainzRecording } from '../../integrations/musicbrainz.ts';
import {
  ProviderPermanentError,
  ProviderTransientError,
} from '../../integrations/providerErrors.ts';
import {
  lookupTheAudioDbAlbumCover,
  lookupTheAudioDbArtistImage,
  type TheAudioDbAlbumArtwork,
  type TheAudioDbArtistArtwork,
} from '../../integrations/theaudiodb.ts';
import type { DatabaseConnection } from '../connection.ts';
import type { EnrichmentJobRow } from '../types.ts';
import { EnrichmentService, isUuidLike, type EnrichmentEntityKind } from './enrichmentService.ts';

export type MusicBrainzRecordingLookup = Awaited<ReturnType<typeof lookupMusicBrainzRecording>>;

/** ListenBrainz bulk metadata endpoint accepts at most 50 recording MBIDs per request. */
export const LISTENBRAINZ_METADATA_BATCH_LIMIT = 50;

/**
 * Provider access used by the worker. Defaults call the real integrations with
 * `throwOnTransient` enabled so HTTP 429/5xx/network failures surface as retryable errors
 * (HTTP 401/403/400 as permanent configuration/authorization/request errors) instead of
 * looking like definitive "Unavailable" results.
 */
export interface EnrichmentProviderFetchers {
  fetchRecordingMetadataBatch(
    recordingMbids: string[]
  ): Promise<Map<string, RecordingDimensionMetadata>>;
  lookupRecording(scrobble: NormalizedScrobble): Promise<MusicBrainzRecordingLookup>;
  lookupCoverArt(releaseMbid: string): Promise<string | null>;
  lookupArtistImage(artistName: string, mbid?: string | null): Promise<TheAudioDbArtistArtwork>;
  lookupAlbumCover(artistName: string, albumTitle: string): Promise<TheAudioDbAlbumArtwork>;
}

export const defaultEnrichmentFetchers: EnrichmentProviderFetchers = {
  fetchRecordingMetadataBatch: (mbids) =>
    fetchListenBrainzMetadataBatch(mbids, { throwOnTransient: true }),
  lookupRecording: (scrobble) => lookupMusicBrainzRecording(scrobble),
  lookupCoverArt: (mbid) => lookupCoverArt(mbid, { throwOnTransient: true }),
  lookupArtistImage: (name, mbid) =>
    lookupTheAudioDbArtistImage(name, mbid, { throwOnTransient: true }),
  lookupAlbumCover: (artist, album) =>
    lookupTheAudioDbAlbumCover(artist, album, { throwOnTransient: true }),
};

export interface EnrichmentWorkerConfig {
  workerId: string;
  maxJobs: number;
  batchSize: number;
  maxDurationMs: number;
  leaseSeconds: number;
}

function clampInt(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.min(max, Math.max(min, Math.floor(value)));
}

function readIntEnv(
  env: NodeJS.ProcessEnv,
  name: string,
  fallback: number,
  min: number,
  max: number
): number {
  const raw = env[name];
  if (raw === undefined || raw.trim() === '') return fallback;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed)) return fallback;
  return clampInt(parsed, min, max);
}

/**
 * Bounded-by-default worker configuration with safe clamps.
 *  ENRICHMENT_MAX_JOBS         default 25   (1..500)
 *  ENRICHMENT_BATCH_SIZE       default 5    (1..50, capped by maxJobs)
 *  ENRICHMENT_MAX_DURATION_MS  default 120s (1s..15min) — checked before each job/claim
 *  ENRICHMENT_LEASE_SECONDS    default 120s (30..3600) — renewed before every persist
 *  ENRICHMENT_WORKER_ID        optional explicit worker identity
 */
export function resolveEnrichmentWorkerConfig(
  env: NodeJS.ProcessEnv = process.env
): EnrichmentWorkerConfig {
  const maxJobs = readIntEnv(env, 'ENRICHMENT_MAX_JOBS', 25, 1, 500);
  const batchSize = Math.min(readIntEnv(env, 'ENRICHMENT_BATCH_SIZE', 5, 1, 50), maxJobs);
  const maxDurationMs = readIntEnv(env, 'ENRICHMENT_MAX_DURATION_MS', 120_000, 1_000, 900_000);
  const leaseSeconds = readIntEnv(env, 'ENRICHMENT_LEASE_SECONDS', 120, 30, 3600);
  const workerId =
    env.ENRICHMENT_WORKER_ID?.trim() ||
    `enrichment-${hostname()}-${process.pid}-${uuidv4().slice(0, 8)}`;
  return { workerId, maxJobs, batchSize, maxDurationMs, leaseSeconds };
}

export interface EnrichmentWorkerErrorEntry {
  jobId: string;
  entityType: string;
  entityId: string;
  targetProvider: string;
  permanent: boolean;
  code: string;
  message: string;
}

export interface EnrichmentWorkerSummary {
  workerId: string;
  /** Jobs claimed by this worker during the run (includes deferred/skipped ones). */
  claimed: number;
  /** Jobs that reached Available metadata/artwork. */
  completed: number;
  /** Jobs where the provider was checked successfully but had no data. */
  unavailable: number;
  /** Transient failures scheduled for retry with exponential backoff. */
  retried: number;
  /** Jobs moved to dead_letter (permanent error or retries exhausted). */
  deadLettered: number;
  /** Jobs whose claim/lease was lost to another worker (nothing was persisted). */
  lostClaims: number;
  /** Claimed jobs not processed because the run budget (duration/max jobs) ended. */
  deferred: number;
  /** Same as deferred: claimed jobs intentionally left for lease-expiry recovery. */
  skipped: number;
  /** Failures while persisting entity metadata/provenance after the job transition succeeded. */
  stateUpdateErrors: number;
  stoppedReason: 'drained' | 'max_jobs' | 'max_duration' | 'subrequest_budget';
  durationMs: number;
  errors: EnrichmentWorkerErrorEntry[];
}

export interface EnrichmentOutcomeAssessment {
  exitCode: 0 | 1;
  operationalFailures: string[];
}

/**
 * Exit-code policy for the worker run (job-level failures -> exit 1; retries and healthy
 * processing -> exit 0). Worker-level fatal errors (missing DB / thrown exception) are handled
 * by the entry point with exit code 2.
 */
export function assessEnrichmentWorkerOutcome(
  summary: Pick<
    EnrichmentWorkerSummary,
    'deadLettered' | 'lostClaims' | 'stateUpdateErrors' | 'errors' | 'retried' | 'completed' | 'unavailable'
  >
): EnrichmentOutcomeAssessment {
  const operationalFailures: string[] = [];
  if (summary.stateUpdateErrors > 0) {
    operationalFailures.push(`state_update_errors=${summary.stateUpdateErrors}`);
  }
  if (summary.lostClaims > 0) {
    operationalFailures.push(`lost_claims=${summary.lostClaims}`);
  }
  if (summary.deadLettered > 0) {
    const configurationErrors = summary.errors.filter(
      (e) => e.code === 'provider_configuration_error' || e.code === 'provider_authorization_error'
    ).length;
    operationalFailures.push(
      `dead_lettered=${summary.deadLettered}` +
        (configurationErrors > 0 ? ` (provider_config_errors=${configurationErrors})` : '')
    );
  }
  return { exitCode: operationalFailures.length > 0 ? 1 : 0, operationalFailures };
}

export interface RunEnrichmentWorkerOptions {
  connection: DatabaseConnection;
  workerId?: string;
  maxJobs?: number;
  batchSize?: number;
  maxDurationMs?: number;
  leaseSeconds?: number;
  /**
   * Override the lease renewal cadence used by the bulk-prefetch lease keeper (ms).
   * Defaults to a third of `leaseSeconds` (min 1s); intended for tests.
   */
  leaseRefreshIntervalMs?: number;
  fetchers?: Partial<EnrichmentProviderFetchers>;
  service?: EnrichmentService;
  now?: () => number;
  onProgress?: (summary: EnrichmentWorkerSummary) => Promise<void> | void;
}

class EnrichmentPermanentError extends Error {
  public readonly code: string;
  public readonly markErrorState: boolean;

  constructor(message: string, code: string, options: { markErrorState?: boolean } = {}) {
    super(message);
    this.name = 'EnrichmentPermanentError';
    this.code = code;
    this.markErrorState = options.markErrorState !== false;
  }
}

/** Thrown when the worker can no longer prove it owns an active lease for the job. */
class LeaseLostError extends Error {
  public readonly code = 'lease_lost';

  constructor(jobId: string) {
    super(`Claim/lease lost for enrichment job ${jobId}; processing aborted without persisting state`);
    this.name = 'LeaseLostError';
  }
}

type HandlerOutcome =
  | { kind: 'succeeded'; providerResponse: Record<string, unknown> }
  | {
      kind: 'unavailable';
      providerResponse: Record<string, unknown>;
      externalId?: string | null;
    };

type LoadedTrackContext = Awaited<ReturnType<EnrichmentService['loadTrackContext']>>;

/** Result of the per-batch ListenBrainz bulk prefetch for one job. */
export type PreloadedListenBrainz =
  | { kind: 'meta'; meta: RecordingDimensionMetadata; trackContext?: LoadedTrackContext }
  | { kind: 'missing'; trackContext?: LoadedTrackContext }
  | { kind: 'error'; error: unknown }
  /** Lease ownership was lost while the bulk prefetch was in flight; the job must not be persisted. */
  | { kind: 'lost' };

interface JobContext {
  workerId: string;
  service: EnrichmentService;
  fetchers: EnrichmentProviderFetchers;
  entityId: string;
  provider: string;
  /**
   * Atomically renews this worker's lease for the job (validating job id, worker id, status and
   * lease validity in one UPDATE). Throws LeaseLostError when ownership was lost.
   */
  assertOwnership: () => Promise<void>;
  preloadedListenBrainz?: PreloadedListenBrainz;
}

type EnrichmentHandler = (job: EnrichmentJobRow, ctx: JobContext) => Promise<HandlerOutcome>;

function entityKindOf(entityType: string): EnrichmentEntityKind | null {
  return entityType === 'track' || entityType === 'album' || entityType === 'artist'
    ? entityType
    : null;
}

const trackListenBrainzHandler: EnrichmentHandler = async (_job, ctx) => {
  const preloaded = ctx.preloadedListenBrainz;
  const cachedCtx =
    preloaded && (preloaded.kind === 'meta' || preloaded.kind === 'missing')
      ? preloaded.trackContext
      : undefined;
  const trackCtx = cachedCtx !== undefined ? cachedCtx : await ctx.service.loadTrackContext(ctx.entityId);
  if (!trackCtx) {
    throw new EnrichmentPermanentError(`Track entity ${ctx.entityId} not found`, 'entity_not_found', {
      markErrorState: false,
    });
  }
  const recordingMbid = trackCtx.recordingMbid;
  if (!recordingMbid) {
    throw new EnrichmentPermanentError(
      'Track has no MusicBrainz recording MBID; listenbrainz metadata enrichment is not applicable',
      'missing_recording_mbid'
    );
  }

  // Prefer the per-batch bulk prefetch result (one ListenBrainz call for up to 50 recordings);
  // fall back to a single-record fetch when the job is processed outside a batch prefetch.
  let meta: RecordingDimensionMetadata | undefined;
  if (preloaded) {
    if (preloaded.kind === 'lost') throw new LeaseLostError(ctx.entityId);
    if (preloaded.kind === 'error') throw preloaded.error;
    if (preloaded.kind === 'meta') meta = preloaded.meta;
  } else {
    const metaMap = await ctx.fetchers.fetchRecordingMetadataBatch([recordingMbid]);
    meta = metaMap.get(recordingMbid);
  }

  if (!meta) {
    return {
      kind: 'unavailable',
      externalId: recordingMbid,
      providerResponse: {
        provider: 'listenbrainz',
        recordingMbid,
        reason: 'no_metadata_returned',
      },
    };
  }

  // Ownership + lease must still be valid before persisting metadata.
  await ctx.assertOwnership();
  const appliedScrobbles = await ctx.service.applyBulkRecordingMetadata(
    new Map([[recordingMbid, meta]]),
    'listenbrainz'
  );
  return {
    kind: 'succeeded',
    providerResponse: {
      provider: 'listenbrainz',
      recordingMbid,
      appliedScrobbles,
      releaseYear: meta.releaseYear,
      mainGenre: meta.mainGenre,
      subGenre: meta.subGenre,
      area: meta.area,
      releaseMbid: meta.releaseMbid,
      coverArtUrl: meta.coverArtUrl ?? null,
    },
  };
};

const trackMusicBrainzHandler: EnrichmentHandler = async (_job, ctx) => {
  const trackCtx = await ctx.service.loadTrackContext(ctx.entityId);
  if (!trackCtx) {
    throw new EnrichmentPermanentError(`Track entity ${ctx.entityId} not found`, 'entity_not_found', {
      markErrorState: false,
    });
  }
  const lookup = await ctx.fetchers.lookupRecording(trackCtx.representative);
  if (lookup.permanent) {
    throw new EnrichmentPermanentError(
      `MusicBrainz recording lookup failed permanently: ${lookup.errorCode ?? 'provider_request_error'}`,
      lookup.errorCode ?? 'provider_request_error'
    );
  }
  if (lookup.metadataStatus === 'Error') {
    throw new Error('MusicBrainz recording lookup returned an error state (transient upstream failure)');
  }
  if (lookup.metadataStatus === 'Unavailable') {
    return {
      kind: 'unavailable',
      externalId: trackCtx.recordingMbid,
      providerResponse: {
        provider: 'musicbrainz',
        reason: 'no_confident_match',
        trackName: trackCtx.representative.trackName,
        artistName: trackCtx.representative.artistName,
      },
    };
  }
  await ctx.assertOwnership();
  await ctx.service.applyTrackFallbackMetadata(ctx.entityId, {
    provider: 'musicbrainz',
    metadataStatus: 'Available',
    recordingMbid: lookup.recordingMbid,
    artistMbid: lookup.artistMbid,
    releaseMbid: lookup.releaseMbid,
    releaseYear: lookup.releaseYear,
    area: lookup.area,
    mainGenre: lookup.mainGenre,
    subGenre: lookup.subGenre,
    tags: lookup.tags,
    coverArtUrl: lookup.coverArtUrl,
  });
  return {
    kind: 'succeeded',
    providerResponse: {
      provider: 'musicbrainz',
      recordingMbid: lookup.recordingMbid,
      artistMbid: lookup.artistMbid,
      releaseMbid: lookup.releaseMbid,
      releaseYear: lookup.releaseYear,
      mainGenre: lookup.mainGenre,
      area: lookup.area,
      coverArtUrl: lookup.coverArtUrl,
    },
  };
};

const albumMusicBrainzHandler: EnrichmentHandler = async (_job, ctx) => {
  const albumCtx = await ctx.service.loadAlbumContext(ctx.entityId);
  if (!albumCtx) {
    throw new EnrichmentPermanentError(`Album entity ${ctx.entityId} not found`, 'entity_not_found', {
      markErrorState: false,
    });
  }
  if (albumCtx.album.cover_art_url) {
    return {
      kind: 'succeeded',
      providerResponse: {
        provider: 'musicbrainz',
        alreadySatisfied: true,
        coverArtUrl: albumCtx.album.cover_art_url,
      },
    };
  }
  if (!albumCtx.releaseMbid) {
    throw new EnrichmentPermanentError(
      'Album has no MusicBrainz release MBID; musicbrainz cover art enrichment is not applicable',
      'missing_release_mbid'
    );
  }
  const coverArtUrl = await ctx.fetchers.lookupCoverArt(albumCtx.releaseMbid);
  if (!coverArtUrl) {
    return {
      kind: 'unavailable',
      externalId: albumCtx.releaseMbid,
      providerResponse: {
        provider: 'musicbrainz',
        releaseMbid: albumCtx.releaseMbid,
        reason: 'no_cover_art',
      },
    };
  }
  await ctx.assertOwnership();
  await ctx.service.applyAlbumCoverArt(ctx.entityId, {
    coverArtUrl,
    provider: 'musicbrainz',
    externalId: albumCtx.releaseMbid,
    metadataVersion: 'mb-coverart-v1',
  });
  return {
    kind: 'succeeded',
    providerResponse: {
      provider: 'musicbrainz',
      releaseMbid: albumCtx.releaseMbid,
      coverArtUrl,
    },
  };
};

const albumTheAudioDbHandler: EnrichmentHandler = async (_job, ctx) => {
  const albumCtx = await ctx.service.loadAlbumContext(ctx.entityId);
  if (!albumCtx) {
    throw new EnrichmentPermanentError(`Album entity ${ctx.entityId} not found`, 'entity_not_found', {
      markErrorState: false,
    });
  }
  if (albumCtx.album.cover_art_url) {
    return {
      kind: 'succeeded',
      providerResponse: {
        provider: 'theaudiodb',
        alreadySatisfied: true,
        coverArtUrl: albumCtx.album.cover_art_url,
      },
    };
  }
  const artistName = albumCtx.artist?.canonical_name?.trim() ?? '';
  if (!artistName) {
    throw new EnrichmentPermanentError(
      'Album has no artist name; TheAudioDB cover lookup is not applicable',
      'missing_artist_name'
    );
  }
  const art = await ctx.fetchers.lookupAlbumCover(artistName, albumCtx.album.title);
  if (!art.found || !art.coverArtUrl) {
    return {
      kind: 'unavailable',
      providerResponse: {
        provider: 'theaudiodb',
        found: false,
        artistName,
        albumName: albumCtx.album.title,
      },
    };
  }
  await ctx.assertOwnership();
  await ctx.service.applyAlbumCoverArt(ctx.entityId, {
    coverArtUrl: art.coverArtUrl,
    provider: 'theaudiodb',
    metadataVersion: 'tadb-v1',
  });
  return {
    kind: 'succeeded',
    providerResponse: {
      provider: 'theaudiodb',
      found: true,
      coverArtUrl: art.coverArtUrl,
    },
  };
};

const artistTheAudioDbHandler: EnrichmentHandler = async (_job, ctx) => {
  const artistCtx = await ctx.service.loadArtistContext(ctx.entityId);
  if (!artistCtx) {
    throw new EnrichmentPermanentError(`Artist entity ${ctx.entityId} not found`, 'entity_not_found', {
      markErrorState: false,
    });
  }
  if (artistCtx.artist.image_url || artistCtx.artist.image_wide_url) {
    return {
      kind: 'succeeded',
      providerResponse: {
        provider: 'theaudiodb',
        alreadySatisfied: true,
        imageUrl: artistCtx.artist.image_url,
        imageWideUrl: artistCtx.artist.image_wide_url,
      },
    };
  }
  const art = await ctx.fetchers.lookupArtistImage(
    artistCtx.artist.canonical_name,
    artistCtx.artistMbid
  );
  if (!art.found || (!art.imageUrl && !art.imageWideUrl)) {
    return {
      kind: 'unavailable',
      providerResponse: {
        provider: 'theaudiodb',
        found: false,
        artistName: artistCtx.artist.canonical_name,
      },
    };
  }
  await ctx.assertOwnership();
  await ctx.service.applyArtistArtwork(ctx.entityId, {
    imageUrl: art.imageUrl,
    imageWideUrl: art.imageWideUrl,
    mbid: art.artistMbid,
    provider: 'theaudiodb',
    metadataVersion: 'tadb-v1',
  });
  return {
    kind: 'succeeded',
    providerResponse: {
      provider: 'theaudiodb',
      found: true,
      imageUrl: art.imageUrl,
      imageWideUrl: art.imageWideUrl,
    },
  };
};

function resolveHandler(
  entityType: EnrichmentJobRow['entity_type'],
  provider: string
): EnrichmentHandler | null {
  const key = `${entityType}:${provider}`;
  switch (key) {
    case 'track:listenbrainz':
      return trackListenBrainzHandler;
    case 'track:musicbrainz':
      return trackMusicBrainzHandler;
    case 'album:musicbrainz':
      return albumMusicBrainzHandler;
    case 'album:theaudiodb':
      return albumTheAudioDbHandler;
    case 'artist:theaudiodb':
      return artistTheAudioDbHandler;
    default:
      return null;
  }
}

/**
 * Default interval for renewing the batch's leases while a long provider prefetch is in flight.
 * One third of the lease leaves room for at least two renewal attempts before expiry.
 */
export function leaseRefreshIntervalMs(leaseSeconds: number): number {
  return Math.max(1_000, Math.floor((leaseSeconds * 1000) / 3));
}

export interface PrefetchLeaseOptions {
  /** Renewal cadence (ms). Defaults to a third of the lease, with a 1s floor. */
  leaseIntervalMs: number;
  /**
   * Renews the leases of the given jobs with atomic ownership validation and returns the ids of
   * jobs whose lease could NOT be extended (ownership lost). Must never extend a lease for a job
   * that is no longer owned by this worker.
   */
  renewLeases: (jobs: EnrichmentJobRow[]) => Promise<Set<string>>;
}

/**
 * Groups the claimed batch's `track:listenbrainz` jobs by recording MBID and fetches metadata
 * through the bulk endpoint in chunks of at most 50 recordings. Each chunk is isolated: a
 * failure in one chunk only affects the jobs of that chunk, and every recording MBID is mapped
 * back to its own job.
 *
 * While the prefetch is running, a periodic lease keeper renews the lease of every claimed job
 * in the batch with ownership validation (job id + claimed_by + status + unexpired lease). Jobs
 * whose renewal fails are recorded as `lost`: they are excluded from further provider calls and
 * are never persisted. Other jobs in the batch keep processing normally.
 */
async function prefetchListenBrainzBatch(
  batch: EnrichmentJobRow[],
  service: EnrichmentService,
  fetchers: EnrichmentProviderFetchers,
  lease: PrefetchLeaseOptions
): Promise<Map<string, PreloadedListenBrainz>> {
  const preloaded = new Map<string, PreloadedListenBrainz>();
  const lostJobIds = new Set<string>();
  const mbidToJobIds = new Map<string, string[]>();

  const trackCtxCache = new Map<string, LoadedTrackContext>();
  const jobIdToEntityId = new Map<string, string>();

  for (const job of batch) {
    const provider = String(job.target_provider ?? '').trim().toLowerCase();
    const entityId = String(job.entity_id ?? '').trim();
    if (job.entity_type !== 'track' || provider !== 'listenbrainz' || !isUuidLike(entityId)) continue;
    try {
      let ctx: LoadedTrackContext;
      if (trackCtxCache.has(entityId)) {
        ctx = trackCtxCache.get(entityId) ?? null;
      } else {
        ctx = await service.loadTrackContext(entityId);
        trackCtxCache.set(entityId, ctx);
      }
      const mbid = ctx?.recordingMbid?.trim();
      if (!mbid) continue;
      jobIdToEntityId.set(job.id, entityId);
      const list = mbidToJobIds.get(mbid) ?? [];
      list.push(job.id);
      mbidToJobIds.set(mbid, list);
    } catch {
      // Leave the job without a preload; the handler will classify/retry it independently.
    }
  }

  // Periodic lease keeper: renews every still-owned job of the batch while provider calls run.
  let renewalChain: Promise<void> = Promise.resolve();
  const renewOnce = async (): Promise<void> => {
    const candidates = batch.filter((j) => !lostJobIds.has(j.id));
    if (candidates.length === 0) return;
    try {
      const lost = await lease.renewLeases(candidates);
      for (const id of lost) lostJobIds.add(id);
    } catch {
      // Renewal errors are transient DB problems; ownership is validated atomically again at
      // persist time (renewLease/markSucceeded/markFailed), so nothing unsafe can be written.
    }
  };
  const timer =
    lease.leaseIntervalMs > 0
      ? setInterval(() => {
          renewalChain = renewalChain.then(renewOnce);
        }, lease.leaseIntervalMs)
      : null;
  // Never keep the process alive just for the lease keeper.
  (timer as { unref?: () => void } | null)?.unref?.();

  try {
    const mbids = Array.from(mbidToJobIds.keys());
    for (let i = 0; i < mbids.length; i += LISTENBRAINZ_METADATA_BATCH_LIMIT) {
      const chunk = mbids.slice(i, i + LISTENBRAINZ_METADATA_BATCH_LIMIT);
      // Jobs whose lease was lost are skipped entirely: no provider call, no persistence.
      const alive = chunk.filter((mbid) =>
        (mbidToJobIds.get(mbid) ?? []).some((jobId) => !lostJobIds.has(jobId))
      );
      if (alive.length === 0) continue;
      try {
        const metaMap = await fetchers.fetchRecordingMetadataBatch(alive);
        for (const mbid of alive) {
          const meta = metaMap.get(mbid);
          for (const jobId of mbidToJobIds.get(mbid) ?? []) {
            if (lostJobIds.has(jobId)) continue;
            const entityId = jobIdToEntityId.get(jobId);
            const trackContext = entityId !== undefined ? trackCtxCache.get(entityId) : undefined;
            preloaded.set(
              jobId,
              meta ? { kind: 'meta', meta, trackContext } : { kind: 'missing', trackContext }
            );
          }
        }
      } catch (error) {
        for (const mbid of alive) {
          for (const jobId of mbidToJobIds.get(mbid) ?? []) {
            if (lostJobIds.has(jobId)) continue;
            preloaded.set(jobId, { kind: 'error', error });
          }
        }
      }
    }
  } finally {
    if (timer) clearInterval(timer);
    // Let an in-flight renewal settle before ownership results are finalised.
    await renewalChain;
  }

  for (const job of batch) {
    if (lostJobIds.has(job.id)) preloaded.set(job.id, { kind: 'lost' });
  }
  return preloaded;
}

export async function runEnrichmentWorker(
  options: RunEnrichmentWorkerOptions
): Promise<EnrichmentWorkerSummary> {
  const cfg = resolveEnrichmentWorkerConfig();
  const workerId = options.workerId?.trim() || cfg.workerId;
  const maxJobs = clampInt(options.maxJobs ?? cfg.maxJobs, 1, 500);
  const batchSize = Math.min(clampInt(options.batchSize ?? cfg.batchSize, 1, 50), maxJobs);
  const maxDurationMs = clampInt(options.maxDurationMs ?? cfg.maxDurationMs, 1, 900_000);
  const leaseSeconds = clampInt(options.leaseSeconds ?? cfg.leaseSeconds, 5, 3600);
  const leaseRefreshMs = clampInt(
    options.leaseRefreshIntervalMs ?? leaseRefreshIntervalMs(leaseSeconds),
    0,
    900_000
  );
  const fetchers: EnrichmentProviderFetchers = {
    ...defaultEnrichmentFetchers,
    ...(options.fetchers ?? {}),
  };
  const service = options.service ?? new EnrichmentService(options.connection);
  const now = options.now ?? (() => Date.now());
  const startedAt = now();

  const summary: EnrichmentWorkerSummary = {
    workerId,
    claimed: 0,
    completed: 0,
    unavailable: 0,
    retried: 0,
    deadLettered: 0,
    lostClaims: 0,
    deferred: 0,
    skipped: 0,
    stateUpdateErrors: 0,
    stoppedReason: 'drained',
    durationMs: 0,
    errors: [],
  };

  const applyStateSafely = async (
    job: EnrichmentJobRow,
    action: () => Promise<void>
  ): Promise<void> => {
    try {
      await action();
    } catch (err) {
      summary.stateUpdateErrors++;
      summary.errors.push({
        jobId: job.id,
        entityType: job.entity_type,
        entityId: job.entity_id,
        targetProvider: job.target_provider,
        permanent: false,
        code: 'state_update_failed',
        message: err instanceof Error ? err.message : String(err),
      });
    }
  };

  const failPermanently = async (
    job: EnrichmentJobRow,
    provider: string,
    entityId: string,
    code: string,
    message: string,
    markErrorState: boolean
  ): Promise<void> => {
    const owned = await service.markFailed(
      job,
      workerId,
      { code, message, permanent: true },
      { permanent: true }
    );
    if (!owned) {
      summary.lostClaims++;
      summary.errors.push({
        jobId: job.id,
        entityType: job.entity_type,
        entityId: job.entity_id,
        targetProvider: job.target_provider,
        permanent: true,
        code: 'lease_lost',
        message: 'Lease/ownership lost before the permanent failure could be recorded',
      });
      return;
    }
    summary.deadLettered++;
    summary.errors.push({
      jobId: job.id,
      entityType: job.entity_type,
      entityId: job.entity_id,
      targetProvider: job.target_provider,
      permanent: true,
      code,
      message,
    });
    const kind = entityKindOf(job.entity_type);
    if (markErrorState && kind && isUuidLike(entityId)) {
      await applyStateSafely(job, () =>
        service.applyErrorState(kind, entityId, provider, null, { jobId: job.id, code, message })
      );
    }
  };

  const renewOwnedJobs = async (jobs: EnrichmentJobRow[]): Promise<Set<string>> => {
    const lost = new Set<string>();
    await Promise.all(
      jobs.map(async (job) => {
        try {
          const owned = await service.renewLease(job, workerId, leaseSeconds);
          if (!owned) lost.add(job.id);
        } catch {
          // Transient DB error during background renewal: the atomic ownership check at persist
          // time remains the source of truth.
        }
      })
    );
    return lost;
  };

  const processJob = async (
    job: EnrichmentJobRow,
    preloadedListenBrainz?: PreloadedListenBrainz
  ): Promise<void> => {
    const entityId = String(job.entity_id ?? '').trim();
    const provider = String(job.target_provider ?? '').trim().toLowerCase();

    const recordLostClaim = () => {
      summary.lostClaims++;
      summary.errors.push({
        jobId: job.id,
        entityType: job.entity_type,
        entityId: job.entity_id,
        targetProvider: job.target_provider,
        permanent: false,
        code: 'lease_lost',
        message: 'Claim/lease was lost (expired or taken over by another worker); no state was persisted',
      });
    };

    // Their lease could not be renewed while the batch prefetch was running: stop processing
    // this job entirely without calling the provider again or persisting anything.
    if (preloadedListenBrainz?.kind === 'lost') {
      recordLostClaim();
      return;
    }

    const assertOwnership = async (): Promise<void> => {
      let owned = false;
      try {
        owned = await service.renewLease(job, workerId, leaseSeconds);
      } catch (err) {
        throw new EnrichmentPermanentError(
          `Unable to verify claim ownership: ${err instanceof Error ? err.message : String(err)}`,
          'claim_verification_failed',
          { markErrorState: false }
        );
      }
      if (!owned) throw new LeaseLostError(job.id);
    };

    if (!isUuidLike(entityId)) {
      await failPermanently(
        job,
        provider,
        entityId,
        'invalid_entity_id',
        `entity_id "${String(job.entity_id)}" is not a valid UUID`,
        false
      );
      return;
    }

    const handler = resolveHandler(job.entity_type, provider);
    if (!handler) {
      await failPermanently(
        job,
        provider,
        entityId,
        'unsupported_enrichment_target',
        `Unsupported enrichment target: entity_type="${job.entity_type}", target_provider="${job.target_provider}"`,
        true
      );
      return;
    }

    try {
      const outcome = await handler(job, {
        workerId,
        service,
        fetchers,
        entityId,
        provider,
        assertOwnership,
        preloadedListenBrainz,
      });

      if (outcome.kind === 'succeeded') {
        const owned = await service.markSucceeded(job, workerId, outcome.providerResponse);
        if (!owned) {
          recordLostClaim();
          return;
        }
        summary.completed++;
        return;
      }

      const owned = await service.markUnavailable(job, workerId, outcome.providerResponse);
      if (!owned) {
        recordLostClaim();
        return;
      }
      summary.unavailable++;
      const kind = entityKindOf(job.entity_type);
      if (kind) {
        await applyStateSafely(job, () =>
          service.applyUnavailableState(kind, entityId, provider, outcome.externalId ?? null, {
            jobId: job.id,
            reason: String(outcome.providerResponse.reason ?? 'not_found'),
          })
        );
      }
    } catch (err) {
      if (err instanceof SubrequestBudgetExceeded) {
        // Invocation budget is spent: leave the claim for lease-expiry recovery. Attempts are untouched.
        summary.deferred++;
        return;
      }
      if (err instanceof LeaseLostError) {
        // Ownership was lost before persisting: never touch the job or entity state again.
        recordLostClaim();
        return;
      }
      if (err instanceof EnrichmentPermanentError) {
        await failPermanently(job, provider, entityId, err.code, err.message, err.markErrorState);
        return;
      }
      if (err instanceof ProviderPermanentError) {
        // 401/403/400-class failures: explicit, permanent, not retried unboundedly.
        await failPermanently(job, provider, entityId, err.code, err.message, true);
        return;
      }

      const message = err instanceof Error ? err.message : String(err);
      const code = err instanceof ProviderTransientError ? 'provider_transient_error' : 'provider_error';
      const attemptNumber = job.attempts + 1;
      const exhausted = attemptNumber >= job.max_attempts;
      const details = {
        code,
        message,
        retryable: true,
        attempts: attemptNumber,
        maxAttempts: job.max_attempts,
      };
      const owned = await service.markFailed(job, workerId, details);
      if (!owned) {
        recordLostClaim();
        return;
      }
      summary.errors.push({
        jobId: job.id,
        entityType: job.entity_type,
        entityId: job.entity_id,
        targetProvider: job.target_provider,
        permanent: false,
        code,
        message,
      });
      if (exhausted) {
        summary.deadLettered++;
        const kind = entityKindOf(job.entity_type);
        if (kind) {
          await applyStateSafely(job, () =>
            service.applyErrorState(kind, entityId, provider, null, { jobId: job.id, ...details })
          );
        }
      } else {
        summary.retried++;
      }
    }
  };

  let stop: EnrichmentWorkerSummary['stoppedReason'] | null = null;
  while (stop === null) {
    if (summary.claimed >= maxJobs) {
      stop = 'max_jobs';
      break;
    }
    if (now() - startedAt >= maxDurationMs) {
      stop = 'max_duration';
      break;
    }
    const claimLimit = Math.min(batchSize, maxJobs - summary.claimed);
    // Never claim more than the invocation budget can finish: claimed-but-unfinished jobs wait for lease expiry.
    if (!canSpendSubrequests(claimLimit * SUBREQUEST_PER_JOB_RESERVE)) {
      stop = 'subrequest_budget';
      break;
    }
    const batch = await service.claimBatch(workerId, claimLimit, leaseSeconds);
    if (batch.length === 0) {
      stop = 'drained';
      break;
    }

    // Bulk prefetch: one ListenBrainz request per up-to-50 track:listenbrainz jobs in this batch,
    // with periodic ownership-validated lease renewal for the whole batch while it runs.
    const preloaded = await prefetchListenBrainzBatch(batch, service, fetchers, {
      leaseIntervalMs: leaseRefreshMs,
      renewLeases: renewOwnedJobs,
    });

    for (let i = 0; i < batch.length; i++) {
      if (summary.claimed >= maxJobs) {
        summary.deferred += batch.length - i;
        summary.skipped += batch.length - i;
        stop = 'max_jobs';
        break;
      }
      if (now() - startedAt >= maxDurationMs) {
        // Jobs already claimed in this batch stay 'claimed' until their lease expires,
        // after which the next claim query recovers them for any worker (attempt history intact).
        summary.deferred += batch.length - i;
        summary.skipped += batch.length - i;
        stop = 'max_duration';
        break;
      }
      if (!canSpendSubrequests(SUBREQUEST_PER_JOB_RESERVE)) {
        summary.deferred += batch.length - i;
        summary.skipped += batch.length - i;
        stop = 'subrequest_budget';
        break;
      }
      const job = batch[i];
      summary.claimed++;
      await processJob(job, preloaded.get(job.id));
      if (options.onProgress) {
        await options.onProgress(summary);
      }
    }
  }

  summary.stoppedReason = stop ?? 'drained';
  summary.durationMs = Math.max(0, now() - startedAt);
  return summary;
}
