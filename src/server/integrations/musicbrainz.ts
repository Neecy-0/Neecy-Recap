import { budgetedFetch } from '../platform/budgetedFetch.ts';
import { rethrowIfBudgetExhausted } from './providerErrors.ts';
import type { MetadataStatus, NormalizedScrobble } from '../../shared/types.ts';
import { deriveMainAndSubGenre, type RawGenreTag } from '../domain/genreClassifier.ts';
import {
  providerErrorForHttpStatus,
  providerTimeoutSignal,
  ProviderPermanentError,
  ProviderTransientError,
} from './providerErrors.ts';

interface MusicBrainzRecordingSearchResponse {
  recordings?: {
    id: string;
    title: string;
    score?: number;
    'first-release-date'?: string;
    'artist-credit'?: { artist?: { id: string; name: string } }[];
    releases?: { id: string; title: string; date?: string }[];
    tags?: { name: string; count: number }[];
  }[];
}

interface MusicBrainzArtistResponse {
  id?: string;
  name?: string;
  country?: string;
  area?: { name?: string };
  'begin-area'?: { name?: string };
  genres?: { name: string; count?: number }[];
  tags?: { name: string; count?: number }[];
}

function parseYearFromDate(dateStr?: string | null): number | null {
  if (!dateStr) return null;
  const m = /^(\d{4})/.exec(dateStr.trim());
  if (!m) return null;
  const yr = Number(m[1]);
  return yr >= 1900 && yr <= 2100 ? yr : null;
}

const coverArtCache = new Map<string, string | null>();

export async function lookupCoverArt(
  releaseMbid: string | null,
  options: { throwOnTransient?: boolean } = {}
): Promise<string | null> {
  if (!releaseMbid) return null;
  if (coverArtCache.has(releaseMbid)) {
    return coverArtCache.get(releaseMbid) ?? null;
  }
  const headers = {
    Accept: 'application/json',
    'User-Agent': 'NeecapMusic/2.0 (https://github.com/Neecy-0/Neecap-2.0)',
  };
  try {
    const url = `https://coverartarchive.org/release/${encodeURIComponent(releaseMbid)}`;
    for (let attempt = 0; attempt < 2; attempt++) {
      const res = await budgetedFetch(url, { headers, signal: providerTimeoutSignal() });
      if (!res.ok) {
        // 404 = Cover Art Archive has no art for this release (definitive "no data").
        const classified = providerErrorForHttpStatus('Cover Art Archive', res.status);
        if (!classified) {
          coverArtCache.set(releaseMbid, null);
          return null;
        }
        if (classified instanceof ProviderTransientError && attempt === 0) {
          await new Promise((r) => setTimeout(r, 1000));
          continue;
        }
        if (options.throwOnTransient) throw classified;
        if (classified instanceof ProviderPermanentError) coverArtCache.set(releaseMbid, null);
        return null;
      }
      const data = (await res.json()) as {
        images?: {
          front?: boolean;
          thumbnails?: { '250'?: string; '500'?: string };
          image?: string;
        }[];
      };
      const frontImg = data.images?.find((img) => img.front) || data.images?.[0];
      const artUrl =
        frontImg?.thumbnails?.['250'] ||
        frontImg?.thumbnails?.['500'] ||
        frontImg?.image ||
        null;
      coverArtCache.set(releaseMbid, artUrl);
      return artUrl;
    }
  } catch (err) {
    rethrowIfBudgetExhausted(err);
    if (err instanceof ProviderTransientError || err instanceof ProviderPermanentError) {
      if (options.throwOnTransient) throw err;
      return null;
    }
    if (options.throwOnTransient) {
      throw new ProviderTransientError(
        err instanceof Error ? err.message : 'Cover Art Archive request failed'
      );
    }
    coverArtCache.set(releaseMbid, null);
    return null;
  }
  const exhausted = new ProviderTransientError('Cover Art Archive API error after retries');
  if (options.throwOnTransient) throw exhausted;
  return null;
}

export interface MusicBrainzRecordingLookupResult {
  metadataStatus: MetadataStatus;
  recordingMbid: string | null;
  artistMbid: string | null;
  releaseMbid: string | null;
  releaseYear: number | null;
  area: string | null;
  mainGenre: string | null;
  subGenre: string | null;
  tags: string[];
  coverArtUrl: string | null;
  /** True when the failure is permanent (401 configuration / 403 authorization / 400 request). */
  permanent?: boolean;
  /** Classified provider error code when `permanent` is true (or 'provider_transient_error'). */
  errorCode?: string | null;
}

export async function lookupMusicBrainzRecording(
  scrobble: NormalizedScrobble
): Promise<MusicBrainzRecordingLookupResult> {
  const headers = {
    Accept: 'application/json',
    'User-Agent': 'NeecapMusic/2.0 (https://github.com/Neecy-0/Neecap-2.0)',
  };

  let recordingMbid = scrobble.recordingMbid ?? null;
  let artistMbid = scrobble.artistMbid ?? null;
  let releaseMbid = scrobble.releaseMbid ?? null;
  let releaseYear = scrobble.releaseYear ?? null;
  let area = scrobble.area ?? null;
  let coverArtUrl = scrobble.coverArtUrl ?? null;
  let metadataStatus: MetadataStatus = scrobble.metadataStatus;
  const collectedTags: RawGenreTag[] = [];

  const errorState = (
    classified?: ProviderTransientError | ProviderPermanentError | null
  ): MusicBrainzRecordingLookupResult => ({
    metadataStatus: 'Error',
    recordingMbid,
    artistMbid,
    releaseMbid,
    releaseYear,
    area,
    mainGenre: scrobble.mainGenre ?? null,
    subGenre: scrobble.subGenre ?? null,
    tags: scrobble.tags ?? [],
    coverArtUrl,
    permanent: classified instanceof ProviderPermanentError,
    errorCode:
      classified instanceof ProviderPermanentError ? classified.code : 'provider_transient_error',
  });

  try {
    // Step 1: Resolve recording if MBID or releaseYear is missing
    if (!recordingMbid || !releaseYear) {
      const query = `recording:"${scrobble.trackName.replace(/"/g, '')}" AND artist:"${scrobble.artistName.replace(/"/g, '')}"`;
      const url = `https://musicbrainz.org/ws/2/recording/?query=${encodeURIComponent(query)}&limit=1&fmt=json`;
      const res = await budgetedFetch(url, { headers, signal: providerTimeoutSignal() });

      if (!res.ok) {
        // 429/5xx/408 -> retryable Error; 401/403/400 -> permanent Error; 404 -> no match.
        const classified = providerErrorForHttpStatus('MusicBrainz', res.status);
        if (classified) return errorState(classified);
      }

      const data: MusicBrainzRecordingSearchResponse = res.ok
        ? ((await res.json()) as MusicBrainzRecordingSearchResponse)
        : { recordings: [] };
      const match = data.recordings?.[0];

      if (!match || (match.score !== undefined && match.score < 85)) {
        if (!recordingMbid && !artistMbid) {
          return {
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
          };
        }
      } else {
        metadataStatus = 'Available';
        recordingMbid = recordingMbid || match.id || null;
        artistMbid = artistMbid || match['artist-credit']?.[0]?.artist?.id || null;
        releaseMbid = releaseMbid || match.releases?.[0]?.id || null;
        if (!releaseYear) {
          releaseYear =
            parseYearFromDate(match['first-release-date']) ??
            parseYearFromDate(match.releases?.[0]?.date);
        }
        for (const t of match.tags ?? []) {
          collectedTags.push({ name: t.name, count: t.count, isGenre: false });
        }
      }
    }

    // Step 1b: Fetch Cover Art Archive if releaseMbid exists and coverArtUrl is missing
    if (releaseMbid && !coverArtUrl) {
      coverArtUrl = await lookupCoverArt(releaseMbid, { throwOnTransient: true });
    }

    // Step 2: Fetch Artist Area & Genres if artistMbid exists and area or genre is missing
    if (artistMbid && (!area || !scrobble.mainGenre)) {
      await new Promise((r) => setTimeout(r, 1100));
      const artistUrl = `https://musicbrainz.org/ws/2/artist/${encodeURIComponent(artistMbid)}?inc=genres+tags&fmt=json`;
      const aRes = await budgetedFetch(artistUrl, { headers, signal: providerTimeoutSignal() });
      if (!aRes.ok) {
        const classified = providerErrorForHttpStatus('MusicBrainz', aRes.status);
        if (classified) return errorState(classified);
        // 404: no artist data available; keep whatever the recording search resolved.
      } else {
        const aData = (await aRes.json()) as MusicBrainzArtistResponse;
        area =
          area ||
          aData.area?.name ||
          aData['begin-area']?.name ||
          aData.country ||
          null;
        for (const g of aData.genres ?? []) {
          collectedTags.push({ name: g.name, count: g.count ?? 1, isGenre: true });
        }
        for (const t of aData.tags ?? []) {
          collectedTags.push({ name: t.name, count: t.count ?? 1, isGenre: false });
        }
      }
    }

    const { mainGenre, subGenre, cleanTags } = deriveMainAndSubGenre(collectedTags);

    return {
      metadataStatus: metadataStatus === 'Pending' ? 'Available' : metadataStatus,
      recordingMbid,
      artistMbid,
      releaseMbid,
      releaseYear,
      area,
      mainGenre: mainGenre ?? scrobble.mainGenre ?? null,
      subGenre: subGenre ?? scrobble.subGenre ?? null,
      tags: cleanTags.length > 0 ? cleanTags : scrobble.tags ?? [],
      coverArtUrl,
    };
  } catch (err) {
    rethrowIfBudgetExhausted(err);
    // Network failure / timeout (and other unexpected upstream failures) are retryable Error states.
    return errorState(err instanceof ProviderPermanentError ? err : null);
  }
}
