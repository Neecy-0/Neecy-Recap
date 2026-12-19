import type { MetadataStatus } from '../../shared/types.ts';
import { deriveMainAndSubGenre, type RawGenreTag } from '../domain/genreClassifier.ts';
import { budgetedFetch } from '../platform/budgetedFetch.ts';
import { lookupCoverArt } from './musicbrainz.ts';
import {
  rethrowIfBudgetExhausted,
  providerErrorForHttpStatus,
  providerTimeoutSignal,
  ProviderPermanentError,
  ProviderTransientError,
} from './providerErrors.ts';

interface ListenBrainzListen {
  listened_at: number;
  recording_msid?: string;
  track_metadata?: {
    artist_name?: string;
    track_name?: string;
    release_name?: string;
    mbid_mapping?: {
      recording_mbid?: string;
      release_mbid?: string;
      artist_mbids?: string[];
    };
    additional_info?: {
      recording_mbid?: string;
      release_mbid?: string;
      artist_mbids?: string[];
      tags?: string[];
    };
  };
}

interface ListenBrainzResponse {
  payload?: {
    count?: number;
    latest_listen_ts?: number;
    listens?: ListenBrainzListen[];
    user_id?: string;
  };
}

export interface NormalizedListenInput {
  sourceId: 'listenbrainz';
  sourceScrobbleId: string | null;
  rawPayload: Record<string, unknown>;
  trackName: string;
  artistName: string;
  albumName: string | null;
  listenedAtUtc: string;
  originalTimestamp: string;
  recordingMbid: string | null;
  artistMbid: string | null;
  releaseMbid: string | null;
  metadataStatus: MetadataStatus;
  tags: string[];
  listenedAtTs: number | null;
}

export interface ListenBrainzPageResult {
  listens: NormalizedListenInput[];
  rawCount: number;
  newestTs: number | null;
  oldestTs: number | null;
  rateLimitRemaining: number | null;
  rateLimitResetIn: number | null;
}

export async function fetchListenBrainzListens(
  username: string,
  options: { count?: number; maxTs?: number; minTs?: number } = {}
): Promise<ListenBrainzPageResult> {
  const cleanUser = username.trim();
  if (!cleanUser) {
    throw new Error('ListenBrainz username is required.');
  }

  const requestedCount = Math.min(Math.max(options.count ?? 200, 1), 1000);
  const params = new URLSearchParams({ count: String(requestedCount) });
  if (options.maxTs !== undefined) params.set('max_ts', String(options.maxTs));
  if (options.minTs !== undefined) params.set('min_ts', String(options.minTs));

  const url = `https://api.listenbrainz.org/1/user/${encodeURIComponent(cleanUser)}/listens?${params.toString()}`;

  let lastErr: Error | null = null;
  for (let attempt = 0; attempt < 3; attempt++) {
    const response = await budgetedFetch(url, {
      headers: {
        Accept: 'application/json',
        'User-Agent': 'NeecapMusic/2.0 (personal-scrobble-explorer)',
      },
      signal: providerTimeoutSignal(),
    });

    if (response.status === 429) {
      const resetHeader = Number(response.headers.get('X-RateLimit-Reset-In'));
      const waitMs =
        !Number.isNaN(resetHeader) && resetHeader > 0
          ? Math.min(10000, (resetHeader + 1) * 1000)
          : 1500 * Math.pow(2, attempt);
      await new Promise((r) => setTimeout(r, waitMs));
      continue;
    }

    if (response.status === 404) {
      throw new Error(`ListenBrainz user "${cleanUser}" was not found.`);
    }

    if (!response.ok) {
      lastErr =
        providerErrorForHttpStatus('ListenBrainz', response.status) ??
        new Error(`ListenBrainz API error (${response.status})`);
      break;
    }

    const remainingHdr = response.headers.get('X-RateLimit-Remaining');
    const resetHdr = response.headers.get('X-RateLimit-Reset-In');
    const rateLimitRemaining = remainingHdr !== null ? Number(remainingHdr) : null;
    const rateLimitResetIn = resetHdr !== null ? Number(resetHdr) : null;

    const data = (await response.json()) as ListenBrainzResponse;
    const rawListens = data.payload?.listens ?? [];

    let newestTs: number | null = null;
    let oldestTs: number | null = null;

    const listens: NormalizedListenInput[] = rawListens
      .filter((l): l is ListenBrainzListen => Boolean(l && typeof l === 'object' && !Array.isArray(l)))
      .map((l) => {
        const meta = l.track_metadata;
        const hasValidTs = typeof l.listened_at === 'number' && Number.isFinite(l.listened_at) && l.listened_at > 0;
        if (hasValidTs) {
          newestTs = newestTs === null ? l.listened_at : Math.max(newestTs, l.listened_at);
          oldestTs = oldestTs === null ? l.listened_at : Math.min(oldestTs, l.listened_at);
        }

        const dt = hasValidTs ? new Date(l.listened_at * 1000) : null;
        const iso = dt && !Number.isNaN(dt.getTime()) ? dt.toISOString() : '';

        const recordingMbid =
          meta?.mbid_mapping?.recording_mbid ||
          meta?.additional_info?.recording_mbid ||
          null;
        const releaseMbid =
          meta?.mbid_mapping?.release_mbid ||
          meta?.additional_info?.release_mbid ||
          null;
        const artistMbid =
          meta?.mbid_mapping?.artist_mbids?.[0] ||
          meta?.additional_info?.artist_mbids?.[0] ||
          null;

        const eventPart = l.recording_msid || meta?.track_name || '';
        const sourceScrobbleId = hasValidTs && eventPart ? `${cleanUser}:${l.listened_at}:${eventPart}` : null;

        return {
          sourceId: 'listenbrainz' as const,
          sourceScrobbleId,
          rawPayload: l as unknown as Record<string, unknown>,
          trackName: typeof meta?.track_name === 'string' ? meta.track_name : '',
          artistName: typeof meta?.artist_name === 'string' ? meta.artist_name : '',
          albumName: typeof meta?.release_name === 'string' && meta.release_name ? meta.release_name : null,
          listenedAtUtc: iso,
          originalTimestamp: l.listened_at !== undefined && l.listened_at !== null ? String(l.listened_at) : '',
          recordingMbid,
          artistMbid,
          releaseMbid,
          metadataStatus: (recordingMbid || artistMbid ? 'Available' : 'Pending') as MetadataStatus,
          tags: meta?.additional_info?.tags ?? [],
          listenedAtTs: hasValidTs ? l.listened_at : null,
        };
      });

    return {
      listens,
      rawCount: rawListens.length,
      newestTs,
      oldestTs,
      rateLimitRemaining: Number.isNaN(rateLimitRemaining) ? null : rateLimitRemaining,
      rateLimitResetIn: Number.isNaN(rateLimitResetIn) ? null : rateLimitResetIn,
    };
  }

  throw lastErr || new Error('Failed to fetch from ListenBrainz after retries.');
}

export interface RecordingDimensionMetadata {
  recordingMbid: string;
  artistMbid: string | null;
  releaseMbid: string | null;
  releaseYear: number | null;
  area: string | null;
  mainGenre: string | null;
  subGenre: string | null;
  tags: string[];
  coverArtUrl?: string | null;
}

interface ListenBrainzBulkMetadataEntry {
  artist?: {
    name?: string;
    artists?: {
      area?: string;
      artist_mbid?: string;
      name?: string;
    }[];
  };
  release?: {
    mbid?: string;
    name?: string;
    year?: number;
  };
  tag?: {
    artist?: { tag: string; count?: number; genre_mbid?: string }[];
    release_group?: { tag: string; count?: number; genre_mbid?: string }[];
    recording?: { tag: string; count?: number; genre_mbid?: string }[];
  };
}

/** Runs an async mapper over items with a fixed concurrency bound (order-independent results). */
async function mapWithConcurrency<T>(
  items: T[],
  limit: number,
  worker: (item: T) => Promise<void>
): Promise<void> {
  let cursor = 0;
  const runners = Array.from({ length: Math.min(Math.max(1, limit), items.length) }, async () => {
    while (cursor < items.length) {
      const index = cursor++;
      await worker(items[index]);
    }
  });
  await Promise.all(runners);
}

export async function fetchListenBrainzMetadataBatch(
  recordingMbids: string[],
  options: { throwOnTransient?: boolean } = {}
): Promise<Map<string, RecordingDimensionMetadata>> {
  const result = new Map<string, RecordingDimensionMetadata>();
  const uniqueMbids = Array.from(
    new Set(recordingMbids.map((m) => m.trim()).filter((m) => /^[0-9a-f-]{36}$/i.test(m)))
  );
  if (uniqueMbids.length === 0) return result;

  // ListenBrainz supports up to 50 recording MBIDs per call
  for (let i = 0; i < uniqueMbids.length; i += 50) {
    const chunk = uniqueMbids.slice(i, i + 50);
    const params = new URLSearchParams({
      recording_mbids: chunk.join(','),
      inc: 'artist release tag',
    });
    const url = `https://api.listenbrainz.org/1/metadata/recording/?${params.toString()}`;

    try {
      const response = await budgetedFetch(url, {
        headers: {
          Accept: 'application/json',
          'User-Agent': 'NeecapMusic/2.0 (personal-scrobble-explorer)',
        },
        signal: providerTimeoutSignal(),
      });

      if (response.status === 429) {
        if (options.throwOnTransient) {
          throw new ProviderTransientError('ListenBrainz metadata rate limited (429)', 429);
        }
        await new Promise((r) => setTimeout(r, 2000));
        continue;
      }
      if (!response.ok) {
        // 404 = no metadata for this chunk (definitive "no data"); 401/403/400 are permanent
        // configuration/request errors; 429/5xx/408 are retryable.
        const classified = providerErrorForHttpStatus('ListenBrainz metadata', response.status);
        if (classified) {
          if (options.throwOnTransient) throw classified;
          continue;
        }
        continue;
      }

      const payload = (await response.json()) as Record<string, ListenBrainzBulkMetadataEntry>;
      const releaseMbidsToFetch = Array.from(
        new Set(
          Object.values(payload)
            .map((e) => e?.release?.mbid)
            .filter((m): m is string => Boolean(m && /^[0-9a-f-]{36}$/i.test(m)))
        )
      );
      // Cover Art Archive lookups are isolated per release and bounded in concurrency:
      // a failing artwork request must not discard the recording metadata of the whole chunk
      // (partial result isolation) and must not fail the jobs of the other recordings.
      const coverArtMap = new Map<string, string | null>();
      // Concurrency 2 (was 4): caps the number of in-flight Cover Art Archive requests per invocation
      // so one chunk cannot exhaust the request time budget. The total subrequest count is unchanged.
      await mapWithConcurrency(releaseMbidsToFetch, 2, async (rMbid) => {
        try {
          const art = await lookupCoverArt(rMbid, {
            throwOnTransient: options.throwOnTransient === true,
          });
          coverArtMap.set(rMbid, art);
        } catch (err) {
          rethrowIfBudgetExhausted(err);
          coverArtMap.set(rMbid, null);
        }
      });

      for (const [recMbid, entry] of Object.entries(payload)) {
        if (!entry || typeof entry !== 'object') continue;
        const yearNum = Number(entry.release?.year);
        const releaseYear =
          Number.isInteger(yearNum) && yearNum >= 1900 && yearNum <= 2100 ? yearNum : null;
        const area = entry.artist?.artists?.find((a) => a.area)?.area?.trim() || null;
        const artistMbid = entry.artist?.artists?.[0]?.artist_mbid || null;
        const releaseMbid = entry.release?.mbid || null;
        const coverArtUrl = releaseMbid ? coverArtMap.get(releaseMbid) ?? null : null;

        const rawTags: RawGenreTag[] = [
          ...(entry.tag?.recording ?? []).map((t) => ({
            name: t.tag,
            count: t.count ?? 1,
            isGenre: Boolean(t.genre_mbid),
          })),
          ...(entry.tag?.release_group ?? []).map((t) => ({
            name: t.tag,
            count: t.count ?? 1,
            isGenre: Boolean(t.genre_mbid),
          })),
          ...(entry.tag?.artist ?? []).map((t) => ({
            name: t.tag,
            count: t.count ?? 1,
            isGenre: Boolean(t.genre_mbid),
          })),
        ];

        const { mainGenre, subGenre, cleanTags } = deriveMainAndSubGenre(rawTags);
        result.set(recMbid, {
          recordingMbid: recMbid,
          artistMbid,
          releaseMbid,
          releaseYear,
          area,
          mainGenre,
          subGenre,
          tags: cleanTags,
          coverArtUrl,
        });
      }
    } catch (err) {
      rethrowIfBudgetExhausted(err);
      if (options.throwOnTransient) {
        throw err instanceof ProviderTransientError || err instanceof ProviderPermanentError
          ? err
          : new ProviderTransientError(
              err instanceof Error ? err.message : 'ListenBrainz metadata request failed'
            );
      }
      // Ignore single-chunk transient errors; remaining chunks still proceed
    }

    if (i + 50 < uniqueMbids.length) {
      await new Promise((r) => setTimeout(r, 250));
    }
  }

  return result;
}

export function generateSampleArchive(): {
  sourceId: 'sample';
  sourceScrobbleId: string;
  rawPayload: Record<string, unknown>;
  trackName: string;
  artistName: string;
  albumName: string | null;
  listenedAtUtc: string;
  originalTimestamp: string;
  recordingMbid: string | null;
  artistMbid: string | null;
  releaseMbid: string | null;
  metadataStatus: MetadataStatus;
  releaseYear: number | null;
  mainGenre: string | null;
  subGenre: string | null;
  area: string | null;
  tags: string[];
}[] {
  const catalog = [
    { artist: 'Ryuichi Sakamoto', album: '12', track: '20220302 - sarabande', year: 2023, mainGenre: 'Ambient', subGenre: 'Piano', area: 'Japan', tags: ['ambient', 'piano'], status: 'Available' as MetadataStatus },
    { artist: 'Ryuichi Sakamoto', album: 'async', track: 'andata', year: 2017, mainGenre: 'Ambient', subGenre: 'Electronic', area: 'Japan', tags: ['ambient', 'electronic'], status: 'Available' as MetadataStatus },
    { artist: 'Ryuichi Sakamoto', album: 'async', track: 'solari', year: 2017, mainGenre: 'Ambient', subGenre: 'Experimental', area: 'Japan', tags: ['ambient', 'experimental'], status: 'Available' as MetadataStatus },
    { artist: 'Floating Points', album: 'Promises', track: 'Movement 1', year: 2021, mainGenre: 'Electronic', subGenre: 'Jazz', area: 'United Kingdom', tags: ['jazz', 'electronic'], status: 'Available' as MetadataStatus },
    { artist: 'Floating Points', album: 'Promises', track: 'Movement 6', year: 2021, mainGenre: 'Electronic', subGenre: 'Neoclassical', area: 'United Kingdom', tags: ['jazz', 'classical'], status: 'Available' as MetadataStatus },
    { artist: 'Floating Points', album: 'Crush', track: 'LesAlpx', year: 2019, mainGenre: 'Electronic', subGenre: 'IDM', area: 'United Kingdom', tags: ['electronic', 'idm'], status: 'Available' as MetadataStatus },
    { artist: 'Nils Frahm', album: 'All Melody', track: 'Sunson', year: 2018, mainGenre: 'Classical', subGenre: 'Neoclassical', area: 'Germany', tags: ['neoclassical', 'electronic'], status: 'Available' as MetadataStatus },
    { artist: 'Nils Frahm', album: 'Spaces', track: 'Says', year: 2013, mainGenre: 'Classical', subGenre: 'Ambient', area: 'Germany', tags: ['neoclassical', 'ambient'], status: 'Available' as MetadataStatus },
    { artist: 'Alva Noto', album: 'Xerrox Vol. 4', track: 'Xerrox Gregor', year: 2020, mainGenre: 'Electronic', subGenre: 'Glitch', area: 'Germany', tags: ['minimal', 'glitch'], status: 'Unavailable' as MetadataStatus },
    { artist: 'Alva Noto', album: 'UNIEQAV', track: 'Uni Sub', year: 2018, mainGenre: 'Electronic', subGenre: 'Minimal', area: 'Germany', tags: ['minimal', 'electronic'], status: 'Available' as MetadataStatus },
    { artist: 'Broadcast', album: 'Tender Buttons', track: 'Black Cat', year: 2005, mainGenre: 'Electronic', subGenre: 'Indie Pop', area: 'United Kingdom', tags: ['indie', 'electronic'], status: 'Available' as MetadataStatus },
    { artist: 'Broadcast', album: 'Haha Sound', track: 'Pendulum', year: 2003, mainGenre: 'Rock', subGenre: 'Psychedelic Rock', area: 'United Kingdom', tags: ['psychedelic', 'electronic'], status: 'Pending' as MetadataStatus },
    { artist: 'Four Tet', album: 'Three', track: 'Loved', year: 2024, mainGenre: 'Electronic', subGenre: 'Ambient', area: 'United Kingdom', tags: ['electronic', 'ambient'], status: 'Available' as MetadataStatus },
    { artist: 'Four Tet', album: 'There Is Love in You', track: 'Angel Echoes', year: 2010, mainGenre: 'Electronic', subGenre: 'UK Garage', area: 'United Kingdom', tags: ['electronic', 'uk garage'], status: 'Available' as MetadataStatus },
    { artist: 'Arthur Russell', album: 'World of Echo', track: 'Answers Me', year: 1986, mainGenre: 'Experimental', subGenre: 'Avant-Garde', area: 'United States', tags: ['avant-garde', 'cello'], status: 'Unavailable' as MetadataStatus },
    { artist: 'Jon Hassell', album: 'Vernal Equinox', track: 'Toucan Ocean', year: 1977, mainGenre: 'Ambient', subGenre: 'Fourth World', area: 'United States', tags: ['fourth world', 'ambient'], status: 'Pending' as MetadataStatus },
  ];

  const now = new Date();
  const records: ReturnType<typeof generateSampleArchive> = [];

  // Deterministic realistic distribution over the last 30 days, intentionally leaving 2 zero days
  // (day offset 4 and day offset 11) so Dashboard & Explorer accurately demonstrate Zero vs Data days.
  let seq = 0;
  for (let dayOffset = 0; dayOffset < 30; dayOffset++) {
    if (dayOffset === 4 || dayOffset === 11) continue;

    const playsToday = dayOffset < 7 ? 6 + ((dayOffset * 3) % 7) : 3 + ((dayOffset * 5) % 8);
    for (let p = 0; p < playsToday; p++) {
      seq++;
      const entry = catalog[(dayOffset * 3 + p * 2) % catalog.length];
      const dt = new Date(now.getTime() - dayOffset * 86400_000);
      const hour = [8, 9, 10, 14, 15, 19, 20, 21, 22, 23][(dayOffset + p * 3) % 10];
      dt.setUTCHours(hour, (p * 11 + dayOffset * 7) % 60, (seq * 13) % 60, 0);
      const iso = dt.toISOString();

      records.push({
        sourceId: 'sample',
        sourceScrobbleId: `sample-v2-${dayOffset}-${p}`,
        rawPayload: {
          generator: 'neecap-sample-archive',
          listened_at: Math.floor(dt.getTime() / 1000),
          track_metadata: {
            artist_name: entry.artist,
            track_name: entry.track,
            release_name: entry.album,
          },
        },
        trackName: entry.track,
        artistName: entry.artist,
        albumName: entry.album,
        listenedAtUtc: iso,
        originalTimestamp: iso,
        recordingMbid: entry.status === 'Available' ? `sample-rec-${seq}` : null,
        artistMbid: entry.status === 'Available' ? `sample-art-${entry.artist.length}` : null,
        releaseMbid: entry.status === 'Available' ? `sample-rel-${entry.album.length}` : null,
        metadataStatus: entry.status,
        releaseYear: entry.year,
        mainGenre: entry.mainGenre,
        subGenre: entry.subGenre,
        area: entry.area,
        tags: entry.tags,
      });
    }
  }

  return records;
}
