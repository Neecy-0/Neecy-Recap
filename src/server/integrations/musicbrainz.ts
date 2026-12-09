import type { MetadataStatus, NormalizedScrobble } from '../../shared/types.ts';
import { deriveMainAndSubGenre, type RawGenreTag } from '../domain/genreClassifier.ts';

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

export async function lookupCoverArt(releaseMbid: string | null): Promise<string | null> {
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
    const res = await fetch(url, { headers });
    if (res.status === 429 || res.status === 503) {
      await new Promise((r) => setTimeout(r, 1000));
    }
    if (res.ok) {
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
  } catch {
    // ignore
  }
  coverArtCache.set(releaseMbid, null);
  return null;
}

export async function lookupMusicBrainzRecording(scrobble: NormalizedScrobble): Promise<{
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
}> {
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

  try {
    // Step 1: Resolve recording if MBID or releaseYear is missing
    if (!recordingMbid || !releaseYear) {
      const query = `recording:"${scrobble.trackName.replace(/"/g, '')}" AND artist:"${scrobble.artistName.replace(/"/g, '')}"`;
      const url = `https://musicbrainz.org/ws/2/recording/?query=${encodeURIComponent(query)}&limit=1&fmt=json`;
      const res = await fetch(url, { headers });

      if (res.status === 503 || res.status === 429) {
        return {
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
        };
      }

      if (res.ok) {
        const data = (await res.json()) as MusicBrainzRecordingSearchResponse;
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
    }

    // Step 1b: Fetch Cover Art Archive if releaseMbid exists and coverArtUrl is missing
    if (releaseMbid && !coverArtUrl) {
      coverArtUrl = await lookupCoverArt(releaseMbid);
    }

    // Step 2: Fetch Artist Area & Genres if artistMbid exists and area or genre is missing
    if (artistMbid && (!area || !scrobble.mainGenre)) {
      await new Promise((r) => setTimeout(r, 1100));
      const artistUrl = `https://musicbrainz.org/ws/2/artist/${encodeURIComponent(artistMbid)}?inc=genres+tags&fmt=json`;
      const aRes = await fetch(artistUrl, { headers });
      if (aRes.ok) {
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
  } catch {
    return {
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
    };
  }
}
