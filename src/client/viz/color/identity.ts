import type { DimensionKey, NormalizedScrobble } from '../../../shared/types.ts';
import { COLOR_ALGORITHM_VERSION } from './palettes.ts';

export type IdentityNamespace =
  | 'artist'
  | 'album'
  | 'track'
  | 'genre'
  | 'area'
  | 'source'
  | 'metadata_status'
  | 'release_year'
  | 'release_decade'
  | 'time'
  | 'entity';

const MAX_NORMALIZE_CACHE_SIZE = 2048;
const normalizeTextCache = new Map<string, string>();

/**
 * Unicode NFC normalization + trim + collapsed internal spaces + lowercase.
 */
export function normalizeIdentityText(raw: string | null | undefined): string {
  if (!raw) return '';
  if (raw.length <= 128) {
    const cached = normalizeTextCache.get(raw);
    if (cached !== undefined) return cached;
  }
  const normalized = raw
    .normalize('NFC')
    .trim()
    .replace(/\s+/g, ' ')
    .toLowerCase();
  if (raw.length <= 128) {
    if (normalizeTextCache.size >= MAX_NORMALIZE_CACHE_SIZE) {
      normalizeTextCache.clear();
    }
    normalizeTextCache.set(raw, normalized);
  }
  return normalized;
}

export function isSemanticMissingKey(keyOrLabel: string | null | undefined): boolean {
  const norm = normalizeIdentityText(keyOrLabel);
  return (
    norm === '' ||
    norm === '__unavailable__' ||
    norm === '__missing__' ||
    norm === 'unavailable' ||
    norm === 'missing' ||
    norm === 'missing album' ||
    norm === '(no album)'
  );
}

export function isSemanticOtherKey(keyOrLabel: string | null | undefined): boolean {
  return normalizeIdentityText(keyOrLabel) === '__other_tiles__';
}

export function mapDimensionToNamespace(dim?: DimensionKey | string): IdentityNamespace {
  switch (dim) {
    case 'artist':
      return 'artist';
    case 'album':
      return 'album';
    case 'track':
      return 'track';
    case 'genre_main':
    case 'genre_sub':
    case 'genre':
      return 'genre';
    case 'area':
      return 'area';
    case 'source':
      return 'source';
    case 'metadata_status':
      return 'metadata_status';
    case 'release_year':
      return 'release_year';
    case 'release_decade':
      return 'release_decade';
    case 'time_day':
    case 'time_hour':
    case 'time_week':
    case 'time_month':
    case 'time_year':
    case 'time_decade':
    case 'time':
      return 'time';
    default:
      return 'entity';
  }
}

export function buildArtistIdentity(params: {
  artistMbid?: string | null;
  artistId?: string | null;
  artistName?: string | null;
}): string {
  const mbid = normalizeIdentityText(params.artistMbid);
  if (mbid) return `artist:mbid:${mbid}`;
  const id = normalizeIdentityText(params.artistId);
  if (id) return `artist:id:${id}`;
  const name = normalizeIdentityText(params.artistName);
  return name ? `artist:name:${name}` : 'artist:__unavailable__';
}

export function buildAlbumIdentity(params: {
  releaseMbid?: string | null;
  albumId?: string | null;
  albumName?: string | null;
  artistMbid?: string | null;
  artistId?: string | null;
  artistName?: string | null;
}): string {
  const mbid = normalizeIdentityText(params.releaseMbid);
  if (mbid) return `album:mbid:${mbid}`;
  const id = normalizeIdentityText(params.albumId);
  if (id) return `album:id:${id}`;
  const albumNorm = normalizeIdentityText(params.albumName);
  if (!albumNorm || isSemanticMissingKey(albumNorm)) return 'album:__unavailable__';
  const artistCore = buildArtistIdentity({
    artistMbid: params.artistMbid,
    artistId: params.artistId,
    artistName: params.artistName,
  });
  return `album:composite:${artistCore}::${albumNorm}`;
}

export function buildTrackIdentity(params: {
  recordingMbid?: string | null;
  trackId?: string | null;
  trackName?: string | null;
  artistMbid?: string | null;
  artistId?: string | null;
  artistName?: string | null;
}): string {
  const mbid = normalizeIdentityText(params.recordingMbid);
  if (mbid) return `track:mbid:${mbid}`;
  const id = normalizeIdentityText(params.trackId);
  if (id) return `track:id:${id}`;
  const trackNorm = normalizeIdentityText(params.trackName);
  if (!trackNorm || isSemanticMissingKey(trackNorm)) return 'track:__unavailable__';
  const artistCore = buildArtistIdentity({
    artistMbid: params.artistMbid,
    artistId: params.artistId,
    artistName: params.artistName,
  });
  return `track:composite:${artistCore}::${trackNorm}`;
}

export function buildScrobbleColorIdentity(
  s: NormalizedScrobble,
  dim: DimensionKey,
  bucketKey: string,
  bucketLabel: string,
  resolvedDims?: {
    releaseYear: number | null;
    mainGenre: string | null;
    subGenre: string | null;
    area: string | null;
  },
  albumMbid?: string | null
): string {
  switch (dim) {
    case 'artist':
      return buildArtistIdentity({
        artistMbid: s.artistMbid,
        artistId: s.artistId,
        artistName: s.artistName,
      });
    case 'album':
      return buildAlbumIdentity({
        releaseMbid: s.releaseMbid || albumMbid,
        albumId: s.albumId,
        albumName: s.albumName,
        artistMbid: s.artistMbid,
        artistId: s.artistId,
        artistName: s.artistName,
      });
    case 'track':
      return buildTrackIdentity({
        recordingMbid: s.recordingMbid,
        trackId: s.trackId,
        trackName: s.trackName,
        artistMbid: s.artistMbid,
        artistId: s.artistId,
        artistName: s.artistName,
      });
    case 'genre_main': {
      const val = normalizeIdentityText(resolvedDims?.mainGenre);
      return val ? `genre:${val}` : 'genre:__unavailable__';
    }
    case 'genre_sub': {
      const val = normalizeIdentityText(resolvedDims?.subGenre || resolvedDims?.mainGenre);
      return val ? `genre:${val}` : 'genre:__unavailable__';
    }
    case 'area': {
      const val = normalizeIdentityText(resolvedDims?.area);
      return val ? `area:${val}` : 'area:__unavailable__';
    }
    case 'source':
      return `source:${normalizeIdentityText(s.sourceId)}`;
    case 'metadata_status':
      return `metadata_status:${normalizeIdentityText(s.metadataStatus)}`;
    case 'release_year':
    case 'release_decade': {
      const norm = normalizeIdentityText(bucketKey);
      return norm === '__unavailable__' ? `${dim}:__unavailable__` : `${dim}:${norm}`;
    }
    default:
      return buildFallbackColorKey(dim, bucketKey, bucketLabel);
  }
}

/**
 * Normalizes a label/key fallback into a canonical namespaced identity string.
 */
export function buildFallbackColorKey(
  dim: DimensionKey | string | undefined,
  keyOrLabel: string,
  altLabel?: string
): string {
  const ns = mapDimensionToNamespace(dim);
  const raw = keyOrLabel && !isSemanticMissingKey(keyOrLabel) ? keyOrLabel : altLabel || keyOrLabel;
  const norm = normalizeIdentityText(raw);
  if (!norm || isSemanticMissingKey(norm)) return `${ns}:__unavailable__`;

  // If already prefixed with a valid namespace, normalize remainder cleanly
  if (norm.includes(':')) {
    const firstColon = norm.indexOf(':');
    const prefix = norm.slice(0, firstColon);
    const rest = norm.slice(firstColon + 1);
    if (
      [
        'artist',
        'album',
        'track',
        'genre',
        'area',
        'source',
        'metadata_status',
        'release_year',
        'release_decade',
        'time',
        'entity',
      ].includes(prefix)
    ) {
      return `${prefix}:${rest}`;
    }
  }

  return `${ns}:name:${norm}`;
}

/**
 * Builds the canonical conceptual composite key:
 * palette_id + dimension_namespace + stable_entity_identity + algorithm_version
 */
export function buildConceptualColorKey(
  paletteId: string,
  stableEntityIdentity: string,
  algorithmVersion: string = COLOR_ALGORITHM_VERSION,
  namespaceOverride?: string
): string {
  const normalizedEntity = normalizeIdentityText(stableEntityIdentity);
  const ns = namespaceOverride || mapDimensionToNamespace(normalizedEntity.split(':')[0]);
  return `${normalizeIdentityText(paletteId)}|${ns}|${normalizedEntity}|${algorithmVersion}`;
}

/**
 * Deterministic 64-bit mixing hash (two independent 32-bit FNV-1a lanes + Murmur3 fmix32)
 * Zero Math.random(), zero dependence on runtime or array position.
 */
export function hashStringPair(input: string): { h1: number; h2: number } {
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < input.length; i++) {
    const c = input.charCodeAt(i);
    h1 ^= c;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= c + ((i + 1) & 0xff);
    h2 = Math.imul(h2, 0x85ebca6b);
  }
  // fmix32 avalanche
  h1 ^= h1 >>> 16;
  h1 = Math.imul(h1, 0x85ebca6b);
  h1 ^= h1 >>> 13;
  h1 = Math.imul(h1, 0xc2b2ae35);
  h1 ^= h1 >>> 16;

  h2 ^= h2 >>> 16;
  h2 = Math.imul(h2, 0xc2b2ae35);
  h2 ^= h2 >>> 13;
  h2 = Math.imul(h2, 0x27d4eb2f);
  h2 ^= h2 >>> 16;

  return { h1: h1 >>> 0, h2: h2 >>> 0 };
}

export function deterministicUnitFloats(seedKey: string): {
  u0: number;
  u1: number;
  u2: number;
  u3: number;
  int0: number;
} {
  const { h1, h2 } = hashStringPair(seedKey);
  const h3 = Math.imul(h1 ^ (h2 >>> 5), 0x27d4eb2f) >>> 0;
  const h4 = Math.imul(h2 ^ (h1 << 7), 0x85ebca6b) >>> 0;
  return {
    u0: h1 / 0x100000000,
    u1: h2 / 0x100000000,
    u2: h3 / 0x100000000,
    u3: h4 / 0x100000000,
    int0: h1,
  };
}
