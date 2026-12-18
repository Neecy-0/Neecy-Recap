import { budgetedFetch } from '../platform/budgetedFetch.ts';
import { rethrowIfBudgetExhausted } from './providerErrors.ts';
import {
  providerErrorForHttpStatus,
  providerTimeoutSignal,
  ProviderPermanentError,
  ProviderTransientError,
} from './providerErrors.ts';

export interface TheAudioDbArtistArtwork {
  found: boolean;
  artistName: string | null;
  artistMbid: string | null;
  imageUrl: string | null;
  imageWideUrl: string | null;
}

export interface TheAudioDbAlbumArtwork {
  found: boolean;
  albumName: string | null;
  coverArtUrl: string | null;
}

interface TadbArtistRecord {
  strArtist?: string | null;
  strMusicBrainzID?: string | null;
  strArtistThumb?: string | null;
  strArtistWideThumb?: string | null;
  strArtistFanart?: string | null;
  strArtistFanart2?: string | null;
  strArtistBanner?: string | null;
}

interface TadbAlbumRecord {
  strAlbum?: string | null;
  strArtist?: string | null;
  strMusicBrainzID?: string | null;
  strAlbumThumb?: string | null;
  strAlbumThumbHQ?: string | null;
}

const TADB_API_KEY = (process.env.THEAUDIODB_API_KEY || '123').trim() || '123';
const TADB_BASE = `https://www.theaudiodb.com/api/v1/json/${encodeURIComponent(TADB_API_KEY)}`;

const artistCache = new Map<string, TheAudioDbArtistArtwork>();
const albumCache = new Map<string, TheAudioDbAlbumArtwork>();

// Respect TheAudioDB free tier (~30 req/min) without stalling short UI requests
let nextRequestAllowedAt = 0;

async function paceFreeTier(maxWaitMs = 2200): Promise<void> {
  const now = Date.now();
  const waitMs = Math.max(0, nextRequestAllowedAt - now);
  if (waitMs > 0 && waitMs <= maxWaitMs) {
    await new Promise((r) => setTimeout(r, waitMs));
  }
  nextRequestAllowedAt = Math.max(Date.now(), nextRequestAllowedAt) + 2100;
}

function cleanUrl(val?: string | null): string | null {
  if (!val || typeof val !== 'string') return null;
  const trimmed = val.trim();
  if (!trimmed.startsWith('http://') && !trimmed.startsWith('https://')) return null;
  return trimmed.replace(/^http:\/\//i, 'https://');
}

function norm(str?: string | null): string {
  return (str ?? '').trim().toLowerCase().replace(/\s+/g, ' ');
}

export async function lookupTheAudioDbArtistImage(
  artistName: string,
  artistMbid?: string | null,
  options?: { skipRateLimitWait?: boolean; throwOnTransient?: boolean }
): Promise<TheAudioDbArtistArtwork> {
  const key = `${norm(artistName)}::${(artistMbid ?? '').trim().toLowerCase()}`;
  const cached = artistCache.get(key);
  if (cached) return cached;

  const empty: TheAudioDbArtistArtwork = {
    found: false,
    artistName: null,
    artistMbid: null,
    imageUrl: null,
    imageWideUrl: null,
  };

  if (!artistName.trim()) return empty;

  try {
    if (!options?.skipRateLimitWait) {
      await paceFreeTier();
    }

    const url = `${TADB_BASE}/search.php?s=${encodeURIComponent(artistName.trim())}`;

    const res = await budgetedFetch(url, {
      headers: {
        Accept: 'application/json',
        'User-Agent': 'NeecapMusic/2.0 (personal-scrobble-explorer)',
      },
      signal: providerTimeoutSignal(4500),
    });

    if (!res.ok) {
      // 404 = artist not present in TheAudioDB (definitive "no data" -> Unavailable).
      // 401/403/400 = permanent configuration/authorization/request errors.
      // 429/5xx/408/network/timeout = retryable transient errors.
      const classified = providerErrorForHttpStatus('TheAudioDB', res.status);
      if (!classified) return empty;
      if (options?.throwOnTransient) throw classified;
      return empty;
    }

    const data = (await res.json()) as { artists?: TadbArtistRecord[] | null };
    const list = Array.isArray(data.artists) ? data.artists : [];
    if (list.length === 0) {
      artistCache.set(key, empty);
      return empty;
    }

    const wantedMbid = (artistMbid ?? '').trim().toLowerCase();
    const wantedName = norm(artistName);

    const match =
      (wantedMbid
        ? list.find((a) => (a.strMusicBrainzID ?? '').trim().toLowerCase() === wantedMbid)
        : undefined) ??
      list.find((a) => norm(a.strArtist) === wantedName);

    if (!match) {
      artistCache.set(key, empty);
      return empty;
    }

    const thumb = cleanUrl(match.strArtistThumb);
    const wide =
      cleanUrl(match.strArtistWideThumb) ??
      cleanUrl(match.strArtistFanart) ??
      cleanUrl(match.strArtistFanart2) ??
      cleanUrl(match.strArtistBanner);

    const result: TheAudioDbArtistArtwork = {
      found: Boolean(thumb || wide),
      artistName: match.strArtist ?? artistName,
      artistMbid: match.strMusicBrainzID || null,
      imageUrl: thumb ?? wide,
      imageWideUrl: wide ?? thumb,
    };

    artistCache.set(key, result);
    return result;
  } catch (err) {
    rethrowIfBudgetExhausted(err);
    if (options?.throwOnTransient) {
      throw err instanceof ProviderTransientError || err instanceof ProviderPermanentError
        ? err
        : new ProviderTransientError(err instanceof Error ? err.message : 'TheAudioDB request failed');
    }
    return empty;
  }
}

export async function lookupTheAudioDbAlbumCover(
  artistName: string,
  albumName: string,
  options?: { skipRateLimitWait?: boolean; throwOnTransient?: boolean }
): Promise<TheAudioDbAlbumArtwork> {
  const key = `${norm(artistName)}::${norm(albumName)}`;
  const cached = albumCache.get(key);
  if (cached) return cached;

  const empty: TheAudioDbAlbumArtwork = {
    found: false,
    albumName: null,
    coverArtUrl: null,
  };

  if (!artistName.trim() || !albumName.trim()) return empty;

  try {
    if (!options?.skipRateLimitWait) {
      await paceFreeTier();
    }

    const url = `${TADB_BASE}/searchalbum.php?s=${encodeURIComponent(
      artistName.trim()
    )}&a=${encodeURIComponent(albumName.trim())}`;

    const res = await budgetedFetch(url, {
      headers: {
        Accept: 'application/json',
        'User-Agent': 'NeecapMusic/2.0 (personal-scrobble-explorer)',
      },
      signal: providerTimeoutSignal(4500),
    });

    if (!res.ok) {
      const classified = providerErrorForHttpStatus('TheAudioDB', res.status);
      if (!classified) return empty;
      if (options?.throwOnTransient) throw classified;
      return empty;
    }

    const data = (await res.json()) as { album?: TadbAlbumRecord[] | null };
    const list = Array.isArray(data.album) ? data.album : [];
    if (list.length === 0) {
      albumCache.set(key, empty);
      return empty;
    }

    const wantedAlbum = norm(albumName);
    const match = list.find((al) => norm(al.strAlbum) === wantedAlbum) ?? list[0];
    const coverArtUrl = cleanUrl(match?.strAlbumThumbHQ) ?? cleanUrl(match?.strAlbumThumb);

    const result: TheAudioDbAlbumArtwork = {
      found: Boolean(coverArtUrl),
      albumName: match?.strAlbum ?? albumName,
      coverArtUrl,
    };

    albumCache.set(key, result);
    return result;
  } catch (err) {
    rethrowIfBudgetExhausted(err);
    if (options?.throwOnTransient) {
      throw err instanceof ProviderTransientError || err instanceof ProviderPermanentError
        ? err
        : new ProviderTransientError(err instanceof Error ? err.message : 'TheAudioDB request failed');
    }
    return empty;
  }
}
