import type {
  AlbumEntity,
  ArtistEntity,
  ContinuityFlowDataset,
  ContinuityFlowDimensionDefinition,
  ContinuityFlowDimensionId,
  ContinuityFlowEntity,
  ContinuityFlowMetricDefinition,
  ContinuityFlowMetricId,
  ContinuityFlowObservation,
  ContinuityFlowPeriodInput,
  ContinuityFlowRelationObservation,
  ContinuityFlowRequest,
  NormalizedScrobble,
  QueryFilter,
} from '../../shared/types.ts';
import { store } from '../persistence/store.ts';
import { normalizeIdentityText } from '../../client/viz/color/identity.ts';

export const CONTINUITY_FLOW_DIMENSIONS: Record<
  ContinuityFlowDimensionId,
  ContinuityFlowDimensionDefinition
> = {
  artist: { id: 'artist', label: 'Artist', shortLabel: 'ART' },
  album: { id: 'album', label: 'Album', shortLabel: 'ALB' },
  track: { id: 'track', label: 'Track', shortLabel: 'TRK' },
  genre_main: { id: 'genre_main', label: 'Genre (Main)', shortLabel: 'GEN' },
  genre_sub: { id: 'genre_sub', label: 'Genre (Sub)', shortLabel: 'SUB' },
  area: { id: 'area', label: 'Area / Origin', shortLabel: 'ARE' },
  release_year: { id: 'release_year', label: 'Release Year', shortLabel: 'YR' },
  release_decade: { id: 'release_decade', label: 'Release Decade', shortLabel: 'DEC' },
  source: { id: 'source', label: 'Source', shortLabel: 'SRC' },
  metadata_status: { id: 'metadata_status', label: 'Metadata Status', shortLabel: 'STA' },
};

export const CONTINUITY_FLOW_METRICS: Record<
  ContinuityFlowMetricId,
  ContinuityFlowMetricDefinition
> = {
  total_scrobbles: {
    id: 'total_scrobbles',
    label: 'Scrobbles',
    unit: 'plays',
    unitComparableAcrossDimensions: true,
    description: 'Count of normalized listening events within each period.',
  },
  unique_tracks: {
    id: 'unique_tracks',
    label: 'Unique Tracks',
    unit: 'tracks',
    unitComparableAcrossDimensions: true,
    description: 'Distinct tracks associated with the entity in each period.',
  },
  unique_albums: {
    id: 'unique_albums',
    label: 'Unique Albums',
    unit: 'albums',
    unitComparableAcrossDimensions: true,
    description: 'Distinct albums associated with the entity in each period.',
  },
  unique_artists: {
    id: 'unique_artists',
    label: 'Unique Artists',
    unit: 'artists',
    unitComparableAcrossDimensions: false,
    description: 'Distinct artists associated with the entity in each period.',
  },
  listening_days: {
    id: 'listening_days',
    label: 'Active Days',
    unit: 'days',
    unitComparableAcrossDimensions: true,
    description: 'Distinct calendar days with normalized activity in each period.',
  },
};

export const VALID_CONTINUITY_DIMENSIONS = new Set<string>(
  Object.keys(CONTINUITY_FLOW_DIMENSIONS)
);
export const VALID_CONTINUITY_METRICS = new Set<string>(Object.keys(CONTINUITY_FLOW_METRICS));

export function validateContinuityFlowRequest(raw: unknown): {
  ok: true;
  request: ContinuityFlowRequest;
} | {
  ok: false;
  error: string;
} {
  if (!raw || typeof raw !== 'object') {
    return { ok: false, error: 'Request body must be a JSON object.' };
  }
  const body = raw as Partial<ContinuityFlowRequest>;
  if (!Array.isArray(body.dimensions) || body.dimensions.length === 0) {
    return { ok: false, error: 'At least one dimension is required.' };
  }
  const dimensions: ContinuityFlowDimensionId[] = [];
  for (const d of body.dimensions) {
    if (typeof d !== 'string' || !VALID_CONTINUITY_DIMENSIONS.has(d)) {
      return { ok: false, error: `Unsupported dimension: ${String(d)}` };
    }
    if (!dimensions.includes(d as ContinuityFlowDimensionId)) {
      dimensions.push(d as ContinuityFlowDimensionId);
    }
  }
  if (typeof body.metric !== 'string' || !VALID_CONTINUITY_METRICS.has(body.metric)) {
    return { ok: false, error: `Unsupported metric: ${String(body.metric)}` };
  }
  if (!Array.isArray(body.periods) || body.periods.length === 0) {
    return { ok: false, error: 'At least one period window is required.' };
  }
  if (body.periods.length > 60) {
    return { ok: false, error: 'Period count cannot exceed 60 windows per query.' };
  }

  const periods: ContinuityFlowRequest['periods'] = [];
  const seenIds = new Set<string>();
  for (let i = 0; i < body.periods.length; i++) {
    const p = body.periods[i];
    if (!p || typeof p.id !== 'string' || !p.id.trim()) {
      return { ok: false, error: `Period at index ${i} is missing a valid id.` };
    }
    if (seenIds.has(p.id)) {
      return { ok: false, error: `Duplicate period id: ${p.id}` };
    }
    seenIds.add(p.id);
    const startMs = Date.parse(p.startUtc);
    const endMs = Date.parse(p.endUtcExclusive);
    if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs) {
      return { ok: false, error: `Period ${p.id} has invalid UTC bounds.` };
    }
    periods.push({
      id: p.id.trim(),
      label: typeof p.label === 'string' && p.label.trim() ? p.label.trim() : p.id.trim(),
      shortLabel:
        typeof p.shortLabel === 'string' && p.shortLabel.trim()
          ? p.shortLabel.trim()
          : p.id.trim(),
      order: typeof p.order === 'number' && Number.isFinite(p.order) ? p.order : i,
      startUtc: new Date(startMs).toISOString(),
      endUtcExclusive: new Date(endMs).toISOString(),
      durationDays:
        typeof p.durationDays === 'number' && p.durationDays > 0
          ? p.durationDays
          : Math.max(1, Math.round((endMs - startMs) / 86_400_000)),
    });
  }

  periods.sort((a, b) => a.order - b.order);
  for (let i = 1; i < periods.length; i++) {
    const prevEnd = Date.parse(periods[i - 1].endUtcExclusive);
    const curStart = Date.parse(periods[i].startUtc);
    if (curStart < prevEnd) {
      return {
        ok: false,
        error: `Overlapping periods detected between ${periods[i - 1].id} and ${periods[i].id}.`,
      };
    }
  }

  const relations: ContinuityFlowRequest['relations'] = [];
  if (Array.isArray(body.relations)) {
    for (const rel of body.relations) {
      if (
        !rel ||
        typeof rel.sourceDimensionId !== 'string' ||
        typeof rel.targetDimensionId !== 'string'
      ) {
        continue;
      }
      if (
        !VALID_CONTINUITY_DIMENSIONS.has(rel.sourceDimensionId) ||
        !VALID_CONTINUITY_DIMENSIONS.has(rel.targetDimensionId) ||
        rel.sourceDimensionId === rel.targetDimensionId
      ) {
        continue;
      }
      if (
        dimensions.includes(rel.sourceDimensionId as ContinuityFlowDimensionId) &&
        dimensions.includes(rel.targetDimensionId as ContinuityFlowDimensionId)
      ) {
        relations.push({
          sourceDimensionId: rel.sourceDimensionId as ContinuityFlowDimensionId,
          targetDimensionId: rel.targetDimensionId as ContinuityFlowDimensionId,
        });
      }
    }
  }

  const filters: QueryFilter[] = Array.isArray(body.filters) ? body.filters : [];
  const timeZone = typeof body.timeZone === 'string' && body.timeZone.trim() ? body.timeZone.trim() : 'UTC';

  return {
    ok: true,
    request: {
      dimensions,
      metric: body.metric as ContinuityFlowMetricId,
      periods,
      relations,
      timeZone,
      filters,
    },
  };
}

function resolveDayKey(isoUtc: string, timeZone: string): string {
  try {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(new Date(isoUtc));
  } catch {
    return isoUtc.slice(0, 10);
  }
}

function matchesFilters(
  s: NormalizedScrobble,
  artist: ArtistEntity | undefined,
  album: AlbumEntity | undefined,
  filters: QueryFilter[]
): boolean {
  for (const f of filters) {
    const val = f.value?.trim().toLowerCase();
    if (!val) continue;
    let fieldVal = '';
    switch (f.field) {
      case 'artist':
        fieldVal = s.artistName.toLowerCase();
        break;
      case 'album':
        fieldVal = (s.albumName || '').toLowerCase();
        break;
      case 'track':
        fieldVal = s.trackName.toLowerCase();
        break;
      case 'source':
        fieldVal = s.sourceId.toLowerCase();
        break;
      case 'metadata_status':
        fieldVal = s.metadataStatus.toLowerCase();
        break;
      case 'release_year':
        fieldVal = String(s.releaseYear ?? album?.releaseYear ?? 'unavailable').toLowerCase();
        break;
      case 'genre_main':
        fieldVal = (s.mainGenre || album?.mainGenre || artist?.mainGenre || 'unavailable').toLowerCase();
        break;
      case 'genre_sub':
        fieldVal = (s.subGenre || album?.subGenre || artist?.subGenre || 'unavailable').toLowerCase();
        break;
      case 'area':
        fieldVal = (s.area || artist?.area || artist?.country || 'unavailable').toLowerCase();
        break;
    }
    const matched = fieldVal.includes(val);
    if (f.mode === 'exclude' && matched) return false;
    if (f.mode === 'include' && !matched) return false;
  }
  return true;
}

function extractEntityFromNormalized(
  s: NormalizedScrobble,
  dim: ContinuityFlowDimensionId,
  artist: ArtistEntity | undefined,
  album: AlbumEntity | undefined
): {
  identityKey: string;
  stableId: string | null;
  displayLabel: string;
  sourceId: string;
  skip: boolean;
} {
  const sourceId = s.sourceId || 'normalized';
  switch (dim) {
    case 'artist': {
      const label = s.artistName?.trim() || '';
      if (!label) return { identityKey: '', stableId: null, displayLabel: '', sourceId, skip: true };
      const stableId = s.artistMbid || s.artistId || null;
      const identityKey = stableId
        ? `artist:id:${normalizeIdentityText(stableId)}`
        : `artist:name:${normalizeIdentityText(label)}`;
      return { identityKey, stableId, displayLabel: label, sourceId, skip: false };
    }
    case 'album': {
      const label = s.albumName?.trim() || '';
      if (!label) return { identityKey: '', stableId: null, displayLabel: '', sourceId, skip: true };
      const stableId = s.releaseMbid || album?.mbid || s.albumId || null;
      const artistNorm = normalizeIdentityText(s.artistName || '');
      const identityKey = stableId
        ? `album:id:${normalizeIdentityText(stableId)}`
        : `album:name:${artistNorm}::${normalizeIdentityText(label)}`;
      return { identityKey, stableId, displayLabel: label, sourceId, skip: false };
    }
    case 'track': {
      const label = s.trackName?.trim() || '';
      if (!label) return { identityKey: '', stableId: null, displayLabel: '', sourceId, skip: true };
      const stableId = s.recordingMbid || s.trackId || null;
      const artistNorm = normalizeIdentityText(s.artistName || '');
      const identityKey = stableId
        ? `track:id:${normalizeIdentityText(stableId)}`
        : `track:name:${artistNorm}::${normalizeIdentityText(label)}`;
      return { identityKey, stableId, displayLabel: label, sourceId, skip: false };
    }
    case 'genre_main': {
      const label = (s.mainGenre || album?.mainGenre || artist?.mainGenre || '').trim();
      if (!label) return { identityKey: '', stableId: null, displayLabel: '', sourceId, skip: true };
      return {
        identityKey: `genre_main:name:${normalizeIdentityText(label)}`,
        stableId: null,
        displayLabel: label,
        sourceId,
        skip: false,
      };
    }
    case 'genre_sub': {
      const label = (s.subGenre || album?.subGenre || artist?.subGenre || '').trim();
      if (!label) return { identityKey: '', stableId: null, displayLabel: '', sourceId, skip: true };
      return {
        identityKey: `genre_sub:name:${normalizeIdentityText(label)}`,
        stableId: null,
        displayLabel: label,
        sourceId,
        skip: false,
      };
    }
    case 'area': {
      const label = (s.area || artist?.area || artist?.country || '').trim();
      if (!label) return { identityKey: '', stableId: null, displayLabel: '', sourceId, skip: true };
      return {
        identityKey: `area:name:${normalizeIdentityText(label)}`,
        stableId: null,
        displayLabel: label,
        sourceId,
        skip: false,
      };
    }
    case 'release_year': {
      const yr = s.releaseYear ?? album?.releaseYear ?? null;
      if (!yr) return { identityKey: '', stableId: null, displayLabel: '', sourceId, skip: true };
      const label = String(yr);
      return {
        identityKey: `release_year:name:${label}`,
        stableId: null,
        displayLabel: label,
        sourceId,
        skip: false,
      };
    }
    case 'release_decade': {
      const yr = s.releaseYear ?? album?.releaseYear ?? null;
      if (!yr) return { identityKey: '', stableId: null, displayLabel: '', sourceId, skip: true };
      const dec = `${Math.floor(yr / 10) * 10}s`;
      return {
        identityKey: `release_decade:name:${dec}`,
        stableId: null,
        displayLabel: dec,
        sourceId,
        skip: false,
      };
    }
    case 'source': {
      const label = s.sourceId || 'unknown';
      return {
        identityKey: `source:name:${normalizeIdentityText(label)}`,
        stableId: null,
        displayLabel: label,
        sourceId,
        skip: false,
      };
    }
    case 'metadata_status': {
      const label = s.metadataStatus || 'Pending';
      return {
        identityKey: `metadata_status:name:${normalizeIdentityText(label)}`,
        stableId: null,
        displayLabel: label,
        sourceId,
        skip: false,
      };
    }
  }
}

/**
 * Pure normalized JS fallback adapter for local_fallback mode.
 * Reads ONLY normalized_scrobbles + entity lookup tables; never accesses RAW payloads.
 */
export function buildContinuityFlowFromNormalized(
  req: ContinuityFlowRequest,
  scrobbles: NormalizedScrobble[],
  artists: ArtistEntity[],
  albums: AlbumEntity[]
): ContinuityFlowDataset {
  const timeZone = req.timeZone || 'UTC';
  const filters = req.filters || [];
  const metricDef = CONTINUITY_FLOW_METRICS[req.metric];
  const dimensionDefs = req.dimensions.map((d) => CONTINUITY_FLOW_DIMENSIONS[d]);

  const artistById = new Map<string, ArtistEntity>();
  const artistByName = new Map<string, ArtistEntity>();
  for (const a of artists) {
    artistById.set(a.id, a);
    artistByName.set(normalizeIdentityText(a.name), a);
  }
  const albumById = new Map<string, AlbumEntity>();
  for (const al of albums) {
    albumById.set(al.id, al);
  }

  const periodRanges = req.periods.map((p) => ({
    ...p,
    startMs: Date.parse(p.startUtc),
    endMs: Date.parse(p.endUtcExclusive),
    count: 0,
  }));

  const globalMinMs = Math.min(...periodRanges.map((p) => p.startMs));
  const globalMaxMs = Math.max(...periodRanges.map((p) => p.endMs));

  const entityMap = new Map<string, ContinuityFlowEntity>();

  interface BucketAgg {
    periodId: string;
    dimensionId: string;
    identityKey: string;
    displayLabel: string;
    rawCount: number;
    uniqueTracks: Set<string>;
    uniqueAlbums: Set<string>;
    uniqueArtists: Set<string>;
    uniqueDays: Set<string>;
  }
  const obsBuckets = new Map<string, BucketAgg>();

  interface RelAgg {
    periodId: string;
    relationType: string;
    sourceDimensionId: string;
    sourceIdentityKey: string;
    targetDimensionId: string;
    targetIdentityKey: string;
    rawCount: number;
    uniqueTracks: Set<string>;
    uniqueAlbums: Set<string>;
    uniqueArtists: Set<string>;
    uniqueDays: Set<string>;
  }
  const relBuckets = new Map<string, RelAgg>();

  let totalMatched = 0;

  for (const s of scrobbles) {
    const tsMs = Date.parse(s.listenedAtUtc);
    if (!Number.isFinite(tsMs) || tsMs < globalMinMs || tsMs >= globalMaxMs) continue;

    // Locate period (contiguous non-overlapping)
    const period = periodRanges.find((p) => tsMs >= p.startMs && tsMs < p.endMs);
    if (!period) continue;

    const artist =
      (s.artistId ? artistById.get(s.artistId) : undefined) ||
      artistByName.get(normalizeIdentityText(s.artistName));
    const album = s.albumId ? albumById.get(s.albumId) : undefined;

    if (!matchesFilters(s, artist, album, filters)) continue;

    period.count += 1;
    totalMatched += 1;

    const dayKey =
      req.metric === 'listening_days' ? resolveDayKey(s.listenedAtUtc, timeZone) : '';
    const trackKey = s.trackId || `${normalizeIdentityText(s.artistName)}::${normalizeIdentityText(s.trackName)}`;
    const albumKey = s.albumId || (s.albumName ? `${normalizeIdentityText(s.artistName)}::${normalizeIdentityText(s.albumName)}` : '');
    const artistKey = s.artistId || normalizeIdentityText(s.artistName);

    const extractedByDim = new Map<
      ContinuityFlowDimensionId,
      { identityKey: string; displayLabel: string }
    >();

    for (const dim of req.dimensions) {
      const ext = extractEntityFromNormalized(s, dim, artist, album);
      if (ext.skip) continue;
      extractedByDim.set(dim, { identityKey: ext.identityKey, displayLabel: ext.displayLabel });

      if (!entityMap.has(ext.identityKey)) {
        entityMap.set(ext.identityKey, {
          identityKey: ext.identityKey,
          dimensionId: dim,
          sourceId: ext.sourceId,
          stableId: ext.stableId,
          displayLabel: ext.displayLabel,
        });
      }

      const bKey = `${period.id}|${dim}|${ext.identityKey}`;
      let bucket = obsBuckets.get(bKey);
      if (!bucket) {
        bucket = {
          periodId: period.id,
          dimensionId: dim,
          identityKey: ext.identityKey,
          displayLabel: ext.displayLabel,
          rawCount: 0,
          uniqueTracks: new Set(),
          uniqueAlbums: new Set(),
          uniqueArtists: new Set(),
          uniqueDays: new Set(),
        };
        obsBuckets.set(bKey, bucket);
      }
      bucket.rawCount += 1;
      if (trackKey) bucket.uniqueTracks.add(trackKey);
      if (albumKey) bucket.uniqueAlbums.add(albumKey);
      if (artistKey) bucket.uniqueArtists.add(artistKey);
      if (dayKey) bucket.uniqueDays.add(dayKey);
    }

    for (const rel of req.relations) {
      const src = extractedByDim.get(rel.sourceDimensionId);
      const tgt = extractedByDim.get(rel.targetDimensionId);
      if (!src || !tgt) continue;
      const relationType = `${rel.sourceDimensionId}->${rel.targetDimensionId}`;
      const rKey = `${period.id}|${relationType}|${src.identityKey}|${tgt.identityKey}`;
      let rb = relBuckets.get(rKey);
      if (!rb) {
        rb = {
          periodId: period.id,
          relationType,
          sourceDimensionId: rel.sourceDimensionId,
          sourceIdentityKey: src.identityKey,
          targetDimensionId: rel.targetDimensionId,
          targetIdentityKey: tgt.identityKey,
          rawCount: 0,
          uniqueTracks: new Set(),
          uniqueAlbums: new Set(),
          uniqueArtists: new Set(),
          uniqueDays: new Set(),
        };
        relBuckets.set(rKey, rb);
      }
      rb.rawCount += 1;
      if (trackKey) rb.uniqueTracks.add(trackKey);
      if (albumKey) rb.uniqueAlbums.add(albumKey);
      if (artistKey) rb.uniqueArtists.add(artistKey);
      if (dayKey) rb.uniqueDays.add(dayKey);
    }
  }

  const pickMetricValue = (agg: {
    rawCount: number;
    uniqueTracks: Set<string>;
    uniqueAlbums: Set<string>;
    uniqueArtists: Set<string>;
    uniqueDays: Set<string>;
  }): number => {
    switch (req.metric) {
      case 'unique_tracks':
        return agg.uniqueTracks.size;
      case 'unique_albums':
        return agg.uniqueAlbums.size;
      case 'unique_artists':
        return agg.uniqueArtists.size;
      case 'listening_days':
        return agg.uniqueDays.size;
      case 'total_scrobbles':
      default:
        return agg.rawCount;
    }
  };

  const observations: ContinuityFlowObservation[] = Array.from(obsBuckets.values()).map((b) => ({
    periodId: b.periodId,
    dimensionId: b.dimensionId,
    identityKey: b.identityKey,
    displayLabel: b.displayLabel,
    metricValue: pickMetricValue(b),
    rawCount: b.rawCount,
  }));

  const relations: ContinuityFlowRelationObservation[] = Array.from(relBuckets.values()).map(
    (rb, idx) => ({
      id: `rel:${rb.periodId}:${rb.relationType}:${idx}:${rb.sourceIdentityKey}=>${rb.targetIdentityKey}`,
      periodId: rb.periodId,
      relationType: rb.relationType,
      sourceDimensionId: rb.sourceDimensionId,
      sourceIdentityKey: rb.sourceIdentityKey,
      targetDimensionId: rb.targetDimensionId,
      targetIdentityKey: rb.targetIdentityKey,
      relationValue: pickMetricValue(rb),
    })
  );

  const periods: ContinuityFlowPeriodInput[] = periodRanges.map((p) => ({
    id: p.id,
    label: p.label,
    shortLabel: p.shortLabel,
    order: p.order,
    startUtc: p.startUtc,
    endUtcExclusive: p.endUtcExclusive,
    durationDays: p.durationDays,
    availability: p.count > 0 ? 'available' : 'empty',
  }));

  const warnings: string[] = [];
  if (req.dimensions.length > 1 && !metricDef.unitComparableAcrossDimensions) {
    warnings.push(
      `Metric "${metricDef.label}" is not comparable across dimensions for unified ranking.`
    );
  }

  return {
    adapterId: 'neecap_normalized',
    generatedAtUtc: new Date().toISOString(),
    timeZone,
    metric: metricDef,
    dimensions: dimensionDefs,
    periods,
    entities: Array.from(entityMap.values()),
    observations,
    relations,
    warnings,
    dataAvailability: totalMatched > 0 ? 'available' : 'empty',
    totalNormalizedScrobblesInScope: totalMatched,
  };
}

export async function executeContinuityFlowAsync(
  req: ContinuityFlowRequest
): Promise<ContinuityFlowDataset> {
  const fromDb = await store.getContinuityFlowFromDb(req);
  if (fromDb) return fromDb;
  return buildContinuityFlowFromNormalized(
    req,
    store.getNormalizedScrobbles(),
    store.getArtists(),
    store.getAlbums()
  );
}
