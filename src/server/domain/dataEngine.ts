import type {
  AlbumEntity,
  ArtistEntity,
  DashboardSummary,
  DataQueryConfig,
  DataQueryResult,
  DataStatusSummary,
  DistributionStat,
  FlowLink,
  HierarchyNode,
  MultidimensionalSeries,
  NormalizedScrobble,
  PaginatedScrobblesResult,
  QueryDataPoint,
  ScrobbleHistoryQuery,
  SourceType,
  TimePreset,
} from '../../shared/types.ts';
import { store } from '../persistence/store.ts';
import { deriveMainAndSubGenreFromNames } from './genreClassifier.ts';
import {
  buildFallbackColorKey,
  buildScrobbleColorIdentity,
} from '../../client/viz/color/identity.ts';

function identityPriorityRank(idKey: string): number {
  if (idKey.includes(':mbid:')) return 4;
  if (idKey.includes(':id:')) return 3;
  if (idKey.includes(':composite:') || idKey.includes(':name:')) return 2;
  if (idKey.includes(':__unavailable__')) return 0;
  return 1;
}

function pickPreferredIdentity(prev: string | undefined, next: string): string {
  if (!prev) return next;
  const rPrev = identityPriorityRank(prev);
  const rNext = identityPriorityRank(next);
  if (rNext > rPrev) return next;
  if (rPrev > rNext) return prev;
  return next < prev ? next : prev;
}

const MAX_TZ_CACHE_SIZE = 64;
const MAX_TZ_OFFSET_CACHE_SIZE = 1024;
const HALF_HOUR_MS = 1_800_000;
const HOUR_MS = 3_600_000;

/** Zones with fixed UTC offsets and no DST observance. */
const FIXED_TZ_OFFSET_MS: Readonly<Record<string, number>> = {
  UTC: 0,
  'Etc/UTC': 0,
  'Asia/Makassar': 8 * HOUR_MS,
  'Asia/Singapore': 8 * HOUR_MS,
  'Asia/Shanghai': 8 * HOUR_MS,
  'Asia/Hong_Kong': 8 * HOUR_MS,
  'Asia/Taipei': 8 * HOUR_MS,
  'Asia/Kuala_Lumpur': 8 * HOUR_MS,
  'Asia/Manila': 8 * HOUR_MS,
  'Asia/Jakarta': 7 * HOUR_MS,
  'Asia/Bangkok': 7 * HOUR_MS,
  'Asia/Ho_Chi_Minh': 7 * HOUR_MS,
  'Asia/Tokyo': 9 * HOUR_MS,
  'Asia/Seoul': 9 * HOUR_MS,
};

const FORMAT_EN_CA_RE = /^(\d{4})-(\d{2})-(\d{2})[, ]\s*(\d{2}):(\d{2}):(\d{2})$/;

const validTzCache = new Map<string, string>();
const zonedFormatterCache = new Map<string, Intl.DateTimeFormat>();
const tzOffsetCache = new Map<string, number>();
const shortDateFormatter = new Intl.DateTimeFormat('en-US', {
  month: 'short',
  day: 'numeric',
  timeZone: 'UTC',
});
const baseCollator = new Intl.Collator(undefined, { sensitivity: 'base' });

function pad2(n: number): string {
  return n < 10 ? `0${n}` : String(n);
}

function compareLexical(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function getMinMaxTimestamp(scrobbles: NormalizedScrobble[]): {
  min: number | null;
  max: number | null;
} {
  let min: number | null = null;
  let max: number | null = null;
  for (let i = 0; i < scrobbles.length; i++) {
    const t = Date.parse(scrobbles[i].listenedAtUtc);
    if (Number.isNaN(t)) continue;
    if (min === null || t < min) min = t;
    if (max === null || t > max) max = t;
  }
  return { min, max };
}

function getZonedFormatter(timeZone: string): Intl.DateTimeFormat {
  let fmt = zonedFormatterCache.get(timeZone);
  if (fmt) return fmt;
  if (zonedFormatterCache.size >= MAX_TZ_CACHE_SIZE) {
    zonedFormatterCache.clear();
  }
  fmt = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  });
  zonedFormatterCache.set(timeZone, fmt);
  return fmt;
}

function safeTimeZone(tz?: string): string {
  if (!tz) return 'UTC';
  if (Object.prototype.hasOwnProperty.call(FIXED_TZ_OFFSET_MS, tz)) return tz;
  const cached = validTzCache.get(tz);
  if (cached) return cached;
  try {
    getZonedFormatter(tz);
    if (validTzCache.size >= MAX_TZ_CACHE_SIZE) {
      validTzCache.clear();
    }
    validTzCache.set(tz, tz);
    return tz;
  } catch {
    return 'UTC';
  }
}

interface ZonedParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
  dayIso: string;
  monthIso: string;
}

function buildZonedPartsFromShiftedUtc(shiftedMs: number): ZonedParts {
  const d = new Date(shiftedMs);
  const year = d.getUTCFullYear();
  const month = d.getUTCMonth() + 1;
  const day = d.getUTCDate();
  const hour = d.getUTCHours();
  const minute = d.getUTCMinutes();
  const second = d.getUTCSeconds();
  const monthIso = `${year}-${pad2(month)}`;
  return {
    year,
    month,
    day,
    hour,
    minute,
    second,
    dayIso: `${monthIso}-${pad2(day)}`,
    monthIso,
  };
}

function getZonedPartsWithFormatter(date: Date, timeZone: string): ZonedParts {
  const fmt = getZonedFormatter(timeZone);
  const formatted = fmt.format(date);
  const match = FORMAT_EN_CA_RE.exec(formatted);
  if (match) {
    const year = Number(match[1]);
    const month = Number(match[2]);
    const day = Number(match[3]);
    const hour = Number(match[4]) % 24;
    const minute = Number(match[5]);
    const second = Number(match[6]);
    return {
      year,
      month,
      day,
      hour,
      minute,
      second,
      dayIso: `${match[1]}-${match[2]}-${match[3]}`,
      monthIso: `${match[1]}-${match[2]}`,
    };
  }
  let yearStr = '1970';
  let monthStr = '01';
  let dayStr = '01';
  let hourStr = '00';
  let minuteStr = '00';
  let secondStr = '00';
  for (const p of fmt.formatToParts(date)) {
    if (p.type === 'year') yearStr = p.value;
    else if (p.type === 'month') monthStr = p.value;
    else if (p.type === 'day') dayStr = p.value;
    else if (p.type === 'hour') hourStr = p.value;
    else if (p.type === 'minute') minuteStr = p.value;
    else if (p.type === 'second') secondStr = p.value;
  }
  return {
    year: Number(yearStr),
    month: Number(monthStr),
    day: Number(dayStr),
    hour: Number(hourStr) % 24,
    minute: Number(minuteStr),
    second: Number(secondStr),
    dayIso: `${yearStr}-${monthStr}-${dayStr}`,
    monthIso: `${yearStr}-${monthStr}`,
  };
}

function getZonedPartsFromMs(ms: number, timeZone: string): ZonedParts {
  const fixedOffset = FIXED_TZ_OFFSET_MS[timeZone];
  if (fixedOffset !== undefined) {
    return buildZonedPartsFromShiftedUtc(ms + fixedOffset);
  }
  const bucket = Math.floor(ms / HALF_HOUR_MS);
  const key = `${timeZone}|${bucket}`;
  const cachedOffset = tzOffsetCache.get(key);
  if (cachedOffset !== undefined) {
    return buildZonedPartsFromShiftedUtc(ms + cachedOffset);
  }
  const parts = getZonedPartsWithFormatter(new Date(ms), timeZone);
  const zonedAsUtc = Date.UTC(
    parts.year,
    parts.month - 1,
    parts.day,
    parts.hour,
    parts.minute,
    parts.second,
    ((ms % 1000) + 1000) % 1000
  );
  if (tzOffsetCache.size >= MAX_TZ_OFFSET_CACHE_SIZE) {
    tzOffsetCache.clear();
  }
  tzOffsetCache.set(key, zonedAsUtc - ms);
  return parts;
}

function getZonedParts(date: Date, timeZone: string): ZonedParts {
  return getZonedPartsFromMs(date.getTime(), timeZone);
}

function zonedDateTimeToUtc(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
  second: number,
  ms: number,
  timeZone: string
): Date {
  const guess = Date.UTC(year, month - 1, day, hour, minute, second, ms);
  if (timeZone === 'UTC') return new Date(guess);
  const zoned = getZonedParts(new Date(guess), timeZone);
  const zonedAsUtc = Date.UTC(
    zoned.year,
    zoned.month - 1,
    zoned.day,
    zoned.hour,
    zoned.minute,
    zoned.second,
    ms
  );
  return new Date(guess - (zonedAsUtc - guess));
}

function shiftCalendarDayIso(dayIso: string, deltaDays: number): string {
  const [y, m, d] = dayIso.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + deltaDays));
  return dt.toISOString().slice(0, 10);
}

function enumerateCalendarDays(startDayIso: string, endDayIso: string, maxDays = 366): string[] {
  const out: string[] = [];
  let cur = startDayIso;
  for (let i = 0; i < maxDays; i++) {
    if (cur > endDayIso) break;
    out.push(cur);
    cur = shiftCalendarDayIso(cur, 1);
  }
  return out;
}

function dayIsoToStartUtc(dayIso: string, timeZone: string): Date {
  const [y, m, d] = dayIso.split('-').map(Number);
  return zonedDateTimeToUtc(y, m, d, 0, 0, 0, 0, timeZone);
}

function dayIsoToEndUtc(dayIso: string, timeZone: string): Date {
  const [y, m, d] = dayIso.split('-').map(Number);
  return zonedDateTimeToUtc(y, m, d, 23, 59, 59, 999, timeZone);
}

function resolveTimeBounds(
  preset: TimePreset,
  customStart?: string,
  customEnd?: string,
  rawTimeZone?: string
): { start: Date; end: Date; startDayIso: string; endDayIso: string; timeZone: string } {
  const timeZone = safeTimeZone(rawTimeZone);
  const todayIso = getZonedParts(new Date(), timeZone).dayIso;
  const endToday = dayIsoToEndUtc(todayIso, timeZone);

  if (preset === 'custom' && (customStart || customEnd)) {
    const startIso = customStart || shiftCalendarDayIso(todayIso, -6);
    const endIso = customEnd || todayIso;
    if (startIso > endIso) {
      return {
        start: dayIsoToStartUtc(endIso, timeZone),
        end: dayIsoToEndUtc(startIso, timeZone),
        startDayIso: endIso,
        endDayIso: startIso,
        timeZone,
      };
    }
    return {
      start: dayIsoToStartUtc(startIso, timeZone),
      end: dayIsoToEndUtc(endIso, timeZone),
      startDayIso: startIso,
      endDayIso: endIso,
      timeZone,
    };
  }

  const daysMap: Record<string, number> = {
    '1d': 1,
    '3d': 3,
    '5d': 5,
    '7d': 7,
    '14d': 14,
    '30d': 30,
    '12m': 365,
  };

  if (preset === 'all') {
    const all = store.getNormalizedScrobbles();
    if (all.length === 0) {
      const startIso = shiftCalendarDayIso(todayIso, -6);
      return {
        start: dayIsoToStartUtc(startIso, timeZone),
        end: endToday,
        startDayIso: startIso,
        endDayIso: todayIso,
        timeZone,
      };
    }
    const minTs = getMinMaxTimestamp(all).min;
    const minIso = getZonedParts(new Date(minTs ?? Date.now()), timeZone).dayIso;
    return {
      start: dayIsoToStartUtc(minIso, timeZone),
      end: endToday,
      startDayIso: minIso,
      endDayIso: todayIso,
      timeZone,
    };
  }

  const days = daysMap[preset] ?? 7;
  const startIso = shiftCalendarDayIso(todayIso, -(days - 1));
  return {
    start: dayIsoToStartUtc(startIso, timeZone),
    end: endToday,
    startDayIso: startIso,
    endDayIso: todayIso,
    timeZone,
  };
}

interface EntityLookups {
  artists: Map<string, ArtistEntity>;
  albums: Map<string, AlbumEntity>;
}

interface ResolvedScrobbleDims {
  releaseYear: number | null;
  mainGenre: string | null;
  subGenre: string | null;
  area: string | null;
}

function resolveScrobbleDimensions(
  s: NormalizedScrobble,
  lookups: EntityLookups,
  cache?: WeakMap<NormalizedScrobble, ResolvedScrobbleDims>
): ResolvedScrobbleDims {
  if (cache) {
    const cached = cache.get(s);
    if (cached) return cached;
  }

  const artist = s.artistId ? lookups.artists.get(s.artistId) : undefined;
  const album = s.albumId ? lookups.albums.get(s.albumId) : undefined;

  const releaseYear = s.releaseYear ?? album?.releaseYear ?? null;
  const area = s.area ?? artist?.area ?? artist?.country ?? null;
  let mainGenre = s.mainGenre ?? album?.mainGenre ?? artist?.mainGenre ?? null;
  let subGenre = s.subGenre ?? album?.subGenre ?? artist?.subGenre ?? null;

  if (!mainGenre && s.tags && s.tags.length > 0) {
    const derived = deriveMainAndSubGenreFromNames(s.tags);
    mainGenre = derived.mainGenre;
    subGenre = subGenre ?? derived.subGenre;
  }

  const result: ResolvedScrobbleDims = { releaseYear, mainGenre, subGenre, area };
  if (cache) {
    cache.set(s, result);
  }
  return result;
}

function getBucketKey(
  s: NormalizedScrobble,
  dim: DataQueryConfig['dimension'],
  lookups: EntityLookups,
  timeZone: string,
  dimsCache?: WeakMap<NormalizedScrobble, ResolvedScrobbleDims>,
  precomputedZoned?: ZonedParts
): { key: string; label: string } {
  switch (dim) {
    case 'time_day': {
      const zoned = precomputedZoned ?? getZonedParts(new Date(s.listenedAtUtc), timeZone);
      return { key: zoned.dayIso, label: zoned.dayIso };
    }
    case 'time_hour': {
      const zoned = precomputedZoned ?? getZonedParts(new Date(s.listenedAtUtc), timeZone);
      const hr = String(zoned.hour).padStart(2, '0');
      return { key: hr, label: `${hr}:00` };
    }
    case 'time_week': {
      const zoned = precomputedZoned ?? getZonedParts(new Date(s.listenedAtUtc), timeZone);
      const d = new Date(Date.UTC(zoned.year, zoned.month - 1, zoned.day));
      const dayNum = d.getUTCDay() || 7;
      d.setUTCDate(d.getUTCDate() + 4 - dayNum);
      const yearStart = new Date(Date.UTC(d.getUTCFullYear(), 0, 1));
      const weekNo = Math.ceil(((d.getTime() - yearStart.getTime()) / 86400_000 + 1) / 7);
      const wk = `${d.getUTCFullYear()}-W${String(weekNo).padStart(2, '0')}`;
      return { key: wk, label: wk };
    }
    case 'time_month': {
      const zoned = precomputedZoned ?? getZonedParts(new Date(s.listenedAtUtc), timeZone);
      return { key: zoned.monthIso, label: zoned.monthIso };
    }
    case 'time_year': {
      const zoned = precomputedZoned ?? getZonedParts(new Date(s.listenedAtUtc), timeZone);
      const yr = String(zoned.year);
      return { key: yr, label: yr };
    }
    case 'time_decade': {
      const zoned = precomputedZoned ?? getZonedParts(new Date(s.listenedAtUtc), timeZone);
      const dec = `${Math.floor(zoned.year / 10) * 10}s`;
      return { key: dec, label: dec };
    }
    case 'artist':
      return { key: s.artistName, label: s.artistName };
    case 'album':
      return { key: s.albumName || '(No Album)', label: s.albumName || 'Missing Album' };
    case 'track':
      return { key: `${s.trackName} — ${s.artistName}`, label: s.trackName };
    case 'release_year': {
      const { releaseYear } = resolveScrobbleDimensions(s, lookups, dimsCache);
      return releaseYear
        ? { key: String(releaseYear), label: String(releaseYear) }
        : { key: '__unavailable__', label: 'Unavailable' };
    }
    case 'release_decade': {
      const { releaseYear } = resolveScrobbleDimensions(s, lookups, dimsCache);
      if (!releaseYear) return { key: '__unavailable__', label: 'Unavailable' };
      const dec = `${Math.floor(releaseYear / 10) * 10}s`;
      return { key: dec, label: dec };
    }
    case 'genre_main': {
      const { mainGenre } = resolveScrobbleDimensions(s, lookups, dimsCache);
      return mainGenre
        ? { key: mainGenre, label: mainGenre }
        : { key: '__unavailable__', label: 'Unavailable' };
    }
    case 'genre_sub': {
      const { subGenre, mainGenre } = resolveScrobbleDimensions(s, lookups, dimsCache);
      const val = subGenre || mainGenre;
      return val
        ? { key: val, label: val }
        : { key: '__unavailable__', label: 'Unavailable' };
    }
    case 'area': {
      const { area } = resolveScrobbleDimensions(s, lookups, dimsCache);
      return area
        ? { key: area, label: area }
        : { key: '__unavailable__', label: 'Unavailable' };
    }
    case 'source':
      return { key: s.sourceId, label: s.sourceId };
    case 'metadata_status':
      return { key: s.metadataStatus, label: s.metadataStatus };
  }
}

export function computeDataStatus(
  _scrobblesInScope?: NormalizedScrobble[],
  zeroDays = 0,
  missingDays = 0,
  dimsCache?: WeakMap<NormalizedScrobble, ResolvedScrobbleDims>,
  precomputedLookups?: EntityLookups
): DataStatusSummary {
  const rawCount = store.getRawScrobbleCount();
  const norm = store.getNormalizedScrobbles();
  const settings = store.getSettings();
  const jobs = store.getJobs();
  const latestJob = jobs[0];

  const sourceCounts = new Map<SourceType, number>();
  let unprocessedCount = 0;
  let errorCount = 0;
  let available = 0;
  let pending = 0;
  let unavailable = 0;
  let metaErr = 0;

  const lookups: EntityLookups = precomputedLookups ?? {
    artists: new Map(store.getArtists().map((a) => [a.id, a])),
    albums: new Map(store.getAlbums().map((a) => [a.id, a])),
  };

  let releaseYearCount = 0;
  let genreCount = 0;
  let areaCount = 0;
  let missingDimensionsCount = 0;
  let earliestTs: number | null = null;
  let latestTs: number | null = null;

  for (const s of norm) {
    sourceCounts.set(s.sourceId, (sourceCounts.get(s.sourceId) ?? 0) + 1);
    if (s.processingStatus === 'Unprocessed') unprocessedCount++;
    if (s.processingStatus === 'Error') errorCount++;
    if (s.metadataStatus === 'Available') available++;
    else if (s.metadataStatus === 'Pending') pending++;
    else if (s.metadataStatus === 'Unavailable') unavailable++;
    else if (s.metadataStatus === 'Error') metaErr++;

    const dims = resolveScrobbleDimensions(s, lookups, dimsCache);
    if (dims.releaseYear) releaseYearCount++;
    if (dims.mainGenre) genreCount++;
    if (dims.area) areaCount++;
    if (!dims.releaseYear || !dims.mainGenre || !dims.area) missingDimensionsCount++;

    const ts = Date.parse(s.listenedAtUtc);
    if (!Number.isNaN(ts)) {
      if (earliestTs === null || ts < earliestTs) earliestTs = ts;
      if (latestTs === null || ts > latestTs) latestTs = ts;
    }
  }

  return {
    rawCount,
    normalizedCount: norm.length,
    unprocessedCount,
    errorCount,
    metadataAvailableCount: available,
    metadataPendingCount: pending,
    metadataUnavailableCount: unavailable,
    metadataErrorCount: metaErr,
    zeroDaysInScope: zeroDays,
    missingDaysInScope: missingDays,
    lastSyncAt: settings.lastSyncAt,
    lastSyncStatus: latestJob
      ? latestJob.status === 'running'
        ? 'running'
        : latestJob.status === 'failed'
        ? 'failed'
        : 'completed'
      : 'idle',
    sources: Array.from(sourceCounts.entries()).map(([sourceId, count]) => ({ sourceId, count })),
    earliestScrobbleAt: earliestTs !== null ? new Date(earliestTs).toISOString() : null,
    latestScrobbleAt: latestTs !== null ? new Date(latestTs).toISOString() : null,
    dimensionCoverage: {
      releaseYearCount,
      genreCount,
      areaCount,
      missingDimensionsCount,
    },
  };
}

export function computeDashboardSummary(
  preset: TimePreset = '7d',
  startDate?: string,
  endDate?: string,
  rawTimeZone?: string
): DashboardSummary {
  const { start, end, startDayIso, endDayIso, timeZone } = resolveTimeBounds(
    preset,
    startDate,
    endDate,
    rawTimeZone
  );
  const all = store.getNormalizedScrobbles();
  const startMs = start.getTime();
  const endMs = end.getTime();
  const dimsCache = new WeakMap<NormalizedScrobble, ResolvedScrobbleDims>();

  const artistsList = store.getArtists();
  const albumsList = store.getAlbums();
  const lookups: EntityLookups = {
    artists: new Map(artistsList.map((a) => [a.id, a])),
    albums: new Map(albumsList.map((a) => [a.id, a])),
  };

  let earliestAllTs: number | null = null;
  const scoped: NormalizedScrobble[] = [];
  const dayCounts = new Map<string, number>();
  const hourBuckets = new Array<number>(24).fill(0);
  const uniqueDays = new Set<string>();

  const artistMap = new Map<string, { count: number; tracks: Set<string>; status: NormalizedScrobble['metadataStatus']; covers: Map<string, number> }>();
  const trackMap = new Map<string, { name: string; artistName: string; count: number; status: NormalizedScrobble['metadataStatus']; covers: Map<string, number> }>();
  const albumMap = new Map<string, { name: string; artistName: string; count: number; status: NormalizedScrobble['metadataStatus']; covers: Map<string, number> }>();
  const genreMap = new Map<string, { name: string; count: number; artists: Set<string>; covers: Map<string, number> }>();

  const releaseCoverCache = new Map<string, string | null>();
  const getScrobbleCoverArt = (s: NormalizedScrobble): string | null => {
    if (s.coverArtUrl) return s.coverArtUrl;
    const album = s.albumId ? lookups.albums.get(s.albumId) : undefined;
    if (album?.coverArtUrl) return album.coverArtUrl;
    const relMbid = s.releaseMbid || album?.mbid || null;
    if (!relMbid) return null;
    const cached = releaseCoverCache.get(relMbid);
    if (cached !== undefined) return cached;
    const resolved = /^[0-9a-f-]{36}$/i.test(relMbid)
      ? `https://coverartarchive.org/release/${encodeURIComponent(relMbid)}/front-250`
      : null;
    releaseCoverCache.set(relMbid, resolved);
    return resolved;
  };

  const bumpCover = (covers: Map<string, number>, url: string | null) => {
    if (!url) return;
    covers.set(url, (covers.get(url) ?? 0) + 1);
  };

  const rankCovers = (covers: Map<string, number>, extras: string[] = []): string[] => {
    const sorted = Array.from(covers.entries())
      .sort((a, b) => b[1] - a[1])
      .map(([url]) => url);
    const out: string[] = [];
    const seen = new Set<string>();
    for (const url of [...sorted, ...extras]) {
      if (!url || seen.has(url)) continue;
      seen.add(url);
      out.push(url);
      if (out.length >= 12) break;
    }
    return out;
  };

  // Single pass over `all` to compute earliest timestamp, scoped slice, daily/hourly buckets, and top entities
  for (let i = 0; i < all.length; i++) {
    const s = all[i];
    const t = Date.parse(s.listenedAtUtc);
    if (!Number.isNaN(t) && (earliestAllTs === null || t < earliestAllTs)) {
      earliestAllTs = t;
    }
    if (t < startMs || t > endMs) continue;

    scoped.push(s);
    const zoned = getZonedPartsFromMs(t, timeZone);
    dayCounts.set(zoned.dayIso, (dayCounts.get(zoned.dayIso) ?? 0) + 1);
    hourBuckets[zoned.hour]++;
    uniqueDays.add(zoned.dayIso);

    const coverUrl = getScrobbleCoverArt(s);

    let a = artistMap.get(s.artistName);
    if (!a) {
      a = { count: 0, tracks: new Set(), status: s.metadataStatus, covers: new Map() };
      artistMap.set(s.artistName, a);
    }
    a.count++;
    a.tracks.add(s.trackName);
    bumpCover(a.covers, coverUrl);

    const tKey = `${s.trackName}::${s.artistName}`;
    let tr = trackMap.get(tKey);
    if (!tr) {
      tr = { name: s.trackName, artistName: s.artistName, count: 0, status: s.metadataStatus, covers: new Map() };
      trackMap.set(tKey, tr);
    }
    tr.count++;
    bumpCover(tr.covers, coverUrl);

    if (s.albumName) {
      const alKey = `${s.albumName}::${s.artistName}`;
      let al = albumMap.get(alKey);
      if (!al) {
        al = { name: s.albumName, artistName: s.artistName, count: 0, status: s.metadataStatus, covers: new Map() };
        albumMap.set(alKey, al);
      }
      al.count++;
      bumpCover(al.covers, coverUrl);
    }

    const dims = resolveScrobbleDimensions(s, lookups, dimsCache);
    const genreLabel = dims.subGenre || dims.mainGenre;
    if (genreLabel) {
      let g = genreMap.get(genreLabel);
      if (!g) {
        g = { name: genreLabel, count: 0, artists: new Set<string>(), covers: new Map() };
        genreMap.set(genreLabel, g);
      }
      g.count++;
      g.artists.add(s.artistName);
      bumpCover(g.covers, coverUrl);
    }
  }

  const listeningActivity: DashboardSummary['listeningActivity'] = [];
  let zeroDays = 0;
  let missingDays = 0;

  for (const iso of enumerateCalendarDays(startDayIso, endDayIso, 366)) {
    const [y, m, d] = iso.split('-').map(Number);
    const noonUtc = new Date(Date.UTC(y, m - 1, d, 12, 0, 0));
    const dayEndMs = dayIsoToEndUtc(iso, timeZone).getTime();
    const count = dayCounts.get(iso) ?? 0;
    const isBeforeEarliest = earliestAllTs === null || dayEndMs < earliestAllTs;
    const isMissing = count === 0 && isBeforeEarliest;
    const isZero = count === 0 && !isBeforeEarliest;
    if (isZero) zeroDays++;
    if (isMissing) missingDays++;

    listeningActivity.push({
      date: iso,
      label: shortDateFormatter.format(noonUtc),
      count,
      isZero,
      isMissing,
    });
  }

  const activeHours = hourBuckets.map((count, hour) => ({
    hour,
    label: `${String(hour).padStart(2, '0')}:00`,
    count,
    share: scoped.length > 0 ? Number(((count / scoped.length) * 100).toFixed(1)) : 0,
  }));

  const sortedArtists = Array.from(artistMap.entries()).sort((a, b) => b[1].count - a[1].count);
  const sortedTracks = Array.from(trackMap.values()).sort((a, b) => b.count - a.count);
  const sortedAlbums = Array.from(albumMap.values()).sort((a, b) => b.count - a.count);
  const sortedGenres = Array.from(genreMap.values()).sort((a, b) => b.count - a.count);

  const topArtistName = sortedArtists[0]?.[0] ?? null;
  const topTrackEntry = sortedTracks[0] ?? null;
  const topAlbumEntry = sortedAlbums[0] ?? null;
  const topGenreEntry = sortedGenres[0] ?? null;
  const matchingTrackAlbum = topTrackEntry
    ? scoped.find(
        (s) =>
          s.trackName === topTrackEntry.name &&
          s.artistName === topTrackEntry.artistName &&
          s.albumName
      )?.albumName ?? null
    : null;

  // Single pass over `all` to gather fallback covers for all winning entities simultaneously
  const topArtistFallbackMap = new Map<string, number>();
  const topTrackAlbumFallbackMap = new Map<string, number>();
  const topTrackArtistFallbackMap = new Map<string, number>();
  const topAlbumFallbackMap = new Map<string, number>();
  const topGenreFallbackMap = new Map<string, number>();

  if (topArtistName || topTrackEntry || topAlbumEntry || topGenreEntry) {
    for (let i = 0; i < all.length; i++) {
      const s = all[i];
      const matchArtist = topArtistName !== null && s.artistName === topArtistName;
      const matchTrackAlbum =
        topTrackEntry !== null &&
        matchingTrackAlbum !== null &&
        s.albumName === matchingTrackAlbum &&
        s.artistName === topTrackEntry.artistName;
      const matchTrackArtist =
        topTrackEntry !== null && s.artistName === topTrackEntry.artistName;
      const matchAlbum =
        topAlbumEntry !== null &&
        s.albumName === topAlbumEntry.name &&
        s.artistName === topAlbumEntry.artistName;

      let matchGenre = false;
      if (topGenreEntry !== null) {
        const dims = resolveScrobbleDimensions(s, lookups, dimsCache);
        matchGenre = (dims.subGenre || dims.mainGenre) === topGenreEntry.name;
      }

      if (!matchArtist && !matchTrackAlbum && !matchTrackArtist && !matchAlbum && !matchGenre) {
        continue;
      }
      const coverUrl = getScrobbleCoverArt(s);
      if (!coverUrl) continue;
      if (matchArtist) bumpCover(topArtistFallbackMap, coverUrl);
      if (matchTrackAlbum) bumpCover(topTrackAlbumFallbackMap, coverUrl);
      if (matchTrackArtist) bumpCover(topTrackArtistFallbackMap, coverUrl);
      if (matchAlbum) bumpCover(topAlbumFallbackMap, coverUrl);
      if (matchGenre) bumpCover(topGenreFallbackMap, coverUrl);
    }
  }

  const total = scoped.length;
  const artistByName = new Map<string, ArtistEntity>();
  for (const a of artistsList) {
    const k = a.name.trim().toLowerCase();
    const prev = artistByName.get(k);
    if (!prev) {
      artistByName.set(k, a);
    } else {
      artistByName.set(k, {
        ...prev,
        ...a,
        mbid: a.mbid || prev.mbid,
        imageUrl: a.imageUrl || prev.imageUrl || null,
        imageWideUrl: a.imageWideUrl || prev.imageWideUrl || null,
        imageCheckedAt: a.imageCheckedAt || prev.imageCheckedAt || null,
      });
    }
  }
  const albumByTitleAndArtist = new Map<string, AlbumEntity>();
  for (const al of albumsList) {
    const ar = al.artistId ? lookups.artists.get(al.artistId) : undefined;
    const k = `${al.title.trim().toLowerCase()}::${(ar?.name ?? '').trim().toLowerCase()}`;
    const prev = albumByTitleAndArtist.get(k);
    if (!prev) {
      albumByTitleAndArtist.set(k, al);
    } else {
      albumByTitleAndArtist.set(k, {
        ...prev,
        ...al,
        mbid: al.mbid || prev.mbid,
        coverArtUrl: al.coverArtUrl || prev.coverArtUrl || null,
        coverArtCheckedAt: al.coverArtCheckedAt || prev.coverArtCheckedAt || null,
      });
    }
  }

  const dedupeUrls = (urls: (string | null | undefined)[]): string[] => {
    const out: string[] = [];
    const seen = new Set<string>();
    for (const u of urls) {
      if (!u || seen.has(u)) continue;
      seen.add(u);
      out.push(u);
      if (out.length >= 12) break;
    }
    return out;
  };

  const topArtistEntity = sortedArtists[0]
    ? artistByName.get(sortedArtists[0][0].trim().toLowerCase())
    : undefined;
  const topArtistCovers = sortedArtists[0]
    ? dedupeUrls([
        topArtistEntity?.imageWideUrl,
        topArtistEntity?.imageUrl,
      ])
    : [];
  const topArtist = sortedArtists[0]
    ? {
        name: sortedArtists[0][0],
        count: sortedArtists[0][1].count,
        share: total > 0 ? Number(((sortedArtists[0][1].count / total) * 100).toFixed(1)) : 0,
        uniqueTracks: sortedArtists[0][1].tracks.size,
        metadataStatus: sortedArtists[0][1].status,
        coverArtUrl: topArtistCovers[0] ?? null,
        coverArtFallbacks: topArtistCovers.slice(1),
      }
    : null;

  let topTrackCovers: string[] = [];
  if (topTrackEntry) {
    const trackAlbumExtras = matchingTrackAlbum ? rankCovers(topTrackAlbumFallbackMap) : [];
    const trackArtistExtras = rankCovers(topTrackArtistFallbackMap);
    const trackArtistEntity = artistByName.get(topTrackEntry.artistName.trim().toLowerCase());
    topTrackCovers = dedupeUrls([
      ...rankCovers(topTrackEntry.covers, [...trackAlbumExtras, ...trackArtistExtras]),
      trackArtistEntity?.imageWideUrl,
      trackArtistEntity?.imageUrl,
    ]);
  }
  const topTrack = topTrackEntry
    ? {
        name: topTrackEntry.name,
        artistName: topTrackEntry.artistName,
        count: topTrackEntry.count,
        share: total > 0 ? Number(((topTrackEntry.count / total) * 100).toFixed(1)) : 0,
        metadataStatus: topTrackEntry.status,
        coverArtUrl: topTrackCovers[0] ?? null,
        coverArtFallbacks: topTrackCovers.slice(1),
      }
    : null;

  const topAlbumEntity = topAlbumEntry
    ? albumByTitleAndArtist.get(
        `${topAlbumEntry.name.trim().toLowerCase()}::${topAlbumEntry.artistName.trim().toLowerCase()}`
      )
    : undefined;
  const topAlbumCovers = topAlbumEntry
    ? dedupeUrls([
        topAlbumEntity?.coverArtUrl,
        ...rankCovers(topAlbumEntry.covers, rankCovers(topAlbumFallbackMap)),
      ])
    : [];
  const topAlbum = topAlbumEntry
    ? {
        name: topAlbumEntry.name,
        artistName: topAlbumEntry.artistName,
        count: topAlbumEntry.count,
        share: total > 0 ? Number(((topAlbumEntry.count / total) * 100).toFixed(1)) : 0,
        metadataStatus: topAlbumEntry.status,
        coverArtUrl: topAlbumCovers[0] ?? null,
        coverArtFallbacks: topAlbumCovers.slice(1),
      }
    : null;

  const topGenreCovers = topGenreEntry
    ? dedupeUrls([
        ...rankCovers(topGenreEntry.covers, rankCovers(topGenreFallbackMap)),
        ...Array.from(topGenreEntry.artists)
          .map((name) => artistByName.get(name.trim().toLowerCase()))
          .flatMap((a) => [a?.imageWideUrl, a?.imageUrl]),
      ])
    : [];
  const topGenre = topGenreEntry
    ? {
        name: topGenreEntry.name,
        count: topGenreEntry.count,
        share: total > 0 ? Number(((topGenreEntry.count / total) * 100).toFixed(1)) : 0,
        uniqueArtists: topGenreEntry.artists.size,
        coverArtUrl: topGenreCovers[0] ?? null,
        coverArtFallbacks: topGenreCovers.slice(1),
      }
    : null;

  return {
    timeScope: {
      preset,
      startDate: startDayIso,
      endDate: endDayIso,
    },
    totals: {
      scrobbles: total,
      uniqueArtists: artistMap.size,
      uniqueAlbums: albumMap.size,
      uniqueTracks: trackMap.size,
      listeningDays: uniqueDays.size,
    },
    listeningActivity,
    activeHours,
    topArtist,
    topTrack,
    topAlbum,
    topGenre,
    recentListening: scoped.slice(0, 15),
    dataStatus: computeDataStatus(scoped, zeroDays, missingDays, dimsCache, lookups),
  };
}

export function executeDataQuery(config: DataQueryConfig): DataQueryResult {
  const { start, end, startDayIso, endDayIso, timeZone } = resolveTimeBounds(
    config.timeScope.preset,
    config.timeScope.startDate,
    config.timeScope.endDate,
    config.timeZone
  );

  const all = store.getNormalizedScrobbles();
  const startMs = start.getTime();
  const endMs = end.getTime();
  const dimsCache = new WeakMap<NormalizedScrobble, ResolvedScrobbleDims>();
  const lookups: EntityLookups = {
    artists: new Map(store.getArtists().map((a) => [a.id, a])),
    albums: new Map(store.getAlbums().map((a) => [a.id, a])),
  };
  const warnings: string[] = [];

  // Scope + Include/Exclude filters (also captures earliest timestamp and parsed ms in the same pass)
  let earliestTs: number | null = null;
  const scoped: NormalizedScrobble[] = [];
  const scopedTs: number[] = [];
  for (let i = 0; i < all.length; i++) {
    const s = all[i];
    const t = Date.parse(s.listenedAtUtc);
    if (!Number.isNaN(t) && (earliestTs === null || t < earliestTs)) {
      earliestTs = t;
    }
    if (t < startMs || t > endMs) continue;

    let excluded = false;
    for (const f of config.filters) {
      if (!f.value.trim()) continue;
      const needle = f.value.trim().toLowerCase();
      let haystack = '';
      if (f.field === 'artist') haystack = s.artistName.toLowerCase();
      else if (f.field === 'album') haystack = (s.albumName || '').toLowerCase();
      else if (f.field === 'track') haystack = s.trackName.toLowerCase();
      else if (f.field === 'source') haystack = s.sourceId.toLowerCase();
      else if (f.field === 'metadata_status') haystack = s.metadataStatus.toLowerCase();
      else {
        const dims = resolveScrobbleDimensions(s, lookups, dimsCache);
        if (f.field === 'release_year') haystack = dims.releaseYear ? String(dims.releaseYear) : 'unavailable';
        else if (f.field === 'genre_main') haystack = (dims.mainGenre || 'unavailable').toLowerCase();
        else if (f.field === 'genre_sub') haystack = (dims.subGenre || 'unavailable').toLowerCase();
        else if (f.field === 'area') haystack = (dims.area || 'unavailable').toLowerCase();
      }

      const matches = haystack.includes(needle);
      if (f.mode === 'include' && !matches) {
        excluded = true;
        break;
      }
      if (f.mode === 'exclude' && matches) {
        excluded = true;
        break;
      }
    }
    if (!excluded) {
      scoped.push(s);
      scopedTs.push(t);
    }
  }

  // Group into buckets
  interface BucketAgg {
    key: string;
    label: string;
    colorKey: string;
    scrobbles: NormalizedScrobble[];
    artists: Set<string>;
    albums: Set<string>;
    tracks: Set<string>;
    genres: Set<string>;
    areas: Set<string>;
    releaseYears: number[];
    coverArtUrl: string | null;
    coverArtPriority: number;
    countryCode: string | null;
    days: Set<string>;
    dailyCounts: Map<string, number>;
    dailyStats: Map<
      string,
      {
        count: number;
        artists: Set<string>;
        albums: Set<string>;
        tracks: Set<string>;
        genres: Set<string>;
        areas: Set<string>;
        releaseYears: number[];
      }
    >;
  }

  const buckets = new Map<string, BucketAgg>();

  const ensureBucket = (key: string, label: string): BucketAgg => {
    let b = buckets.get(key);
    if (!b) {
      b = {
        key,
        label,
        colorKey: buildFallbackColorKey(config.dimension, key, label),
        scrobbles: [],
        artists: new Set(),
        albums: new Set(),
        tracks: new Set(),
        genres: new Set(),
        areas: new Set(),
        releaseYears: [],
        coverArtUrl: null,
        coverArtPriority: 99,
        countryCode: null,
        days: new Set(),
        dailyCounts: new Map(),
        dailyStats: new Map(),
      };
      buckets.set(key, b);
    }
    return b;
  };

  // Pre-fill continuous time buckets for zero-integrity when dimension is time_day or time_hour
  if (config.dimension === 'time_hour') {
    for (let h = 0; h < 24; h++) {
      const k = String(h).padStart(2, '0');
      ensureBucket(k, `${k}:00`);
    }
  } else if (config.dimension === 'time_day') {
    const maxDays = config.timeScope.preset === 'all' ? 36500 : 3650;
    for (const iso of enumerateCalendarDays(startDayIso, endDayIso, maxDays)) {
      ensureBucket(iso, iso);
    }
  }

  const secDim = config.secondaryDimension || (config.dimension === 'artist' ? 'album' : 'artist');
  const needSecZoned = secDim.startsWith('time_');
  const primaryBuckets = new Array<{ key: string; label: string }>(scoped.length);
  const scopedZoned = needSecZoned ? new Array<ZonedParts>(scoped.length) : null;

  for (let i = 0; i < scoped.length; i++) {
    const s = scoped[i];
    const zoned = getZonedPartsFromMs(scopedTs[i], timeZone);
    if (scopedZoned) scopedZoned[i] = zoned;
    const primaryBucket = getBucketKey(s, config.dimension, lookups, timeZone, dimsCache, zoned);
    primaryBuckets[i] = primaryBucket;
    const { key, label } = primaryBucket;
    const b = ensureBucket(key, label);
    b.scrobbles.push(s);
    b.artists.add(s.artistName);
    if (s.albumName) b.albums.add(s.albumName);
    b.tracks.add(s.trackName);

    const dims = resolveScrobbleDimensions(s, lookups, dimsCache);
    const albumEntity = s.albumId ? lookups.albums.get(s.albumId) : undefined;
    const artistEntity = s.artistId ? lookups.artists.get(s.artistId) : undefined;
    if (
      config.dimension === 'artist' ||
      config.dimension === 'album' ||
      config.dimension === 'track'
    ) {
      const candidates: Array<[string | null | undefined, number]> =
        config.dimension === 'artist'
          ? [
              [artistEntity?.imageUrl, 1],
              [artistEntity?.imageWideUrl, 2],
              [albumEntity?.coverArtUrl, 3],
              [s.coverArtUrl, 4],
            ]
          : config.dimension === 'album'
          ? [
              [albumEntity?.coverArtUrl, 1],
              [s.coverArtUrl, 2],
            ]
          : [
              [s.coverArtUrl, 1],
              [albumEntity?.coverArtUrl, 2],
            ];
      for (const [url, priority] of candidates) {
        const trimmed = url?.trim();
        if (trimmed && priority < b.coverArtPriority) {
          b.coverArtUrl = trimmed;
          b.coverArtPriority = priority;
          break;
        }
      }
    } else if (config.dimension === 'area' && !b.countryCode) {
      const cc = artistEntity?.country?.trim();
      if (cc) b.countryCode = cc;
    }
    const scrobbleColorId = buildScrobbleColorIdentity(
      s,
      config.dimension,
      key,
      label,
      dims,
      albumEntity?.mbid
    );
    b.colorKey = pickPreferredIdentity(b.colorKey, scrobbleColorId);

    if (dims.mainGenre) b.genres.add(dims.mainGenre);
    if (dims.area) b.areas.add(dims.area);
    if (dims.releaseYear) b.releaseYears.push(dims.releaseYear);

    const day = zoned.dayIso;
    b.days.add(day);
    b.dailyCounts.set(day, (b.dailyCounts.get(day) ?? 0) + 1);
    let dayStats = b.dailyStats.get(day);
    if (!dayStats) {
      dayStats = {
        count: 0,
        artists: new Set(),
        albums: new Set(),
        tracks: new Set(),
        genres: new Set(),
        areas: new Set(),
        releaseYears: [],
      };
      b.dailyStats.set(day, dayStats);
    }
    dayStats.count += 1;
    dayStats.artists.add(s.artistName);
    if (s.albumName) dayStats.albums.add(s.albumName);
    dayStats.tracks.add(s.trackName);
    if (dims.mainGenre) dayStats.genres.add(dims.mainGenre);
    if (dims.area) dayStats.areas.add(dims.area);
    if (dims.releaseYear) dayStats.releaseYears.push(dims.releaseYear);
  }

  const totalMatched = scoped.length;

  const computeDominantDecade = (years: number[]): number => {
    if (years.length === 0) return 0;
    const counts = new Map<number, number>();
    for (const yr of years) {
      const dec = Math.floor(yr / 10) * 10;
      counts.set(dec, (counts.get(dec) ?? 0) + 1);
    }
    let bestDec = 0;
    let bestCount = -1;
    for (const [dec, c] of counts.entries()) {
      if (c > bestCount) {
        bestCount = c;
        bestDec = dec;
      }
    }
    return bestDec;
  };

  const getDailyMetricValues = (b: BucketAgg): number[] => {
    const stats = Array.from(b.dailyStats.values());
    switch (config.metric) {
      case 'total_scrobbles':
        return stats.map((s) => s.count);
      case 'unique_artists':
        return stats.map((s) => s.artists.size);
      case 'unique_albums':
        return stats.map((s) => s.albums.size);
      case 'unique_tracks':
        return stats.map((s) => s.tracks.size);
      case 'unique_genres':
        return stats.map((s) => s.genres.size);
      case 'unique_areas':
        return stats.map((s) => s.areas.size);
      case 'listening_days':
        return stats.map(() => 1);
      case 'listening_frequency':
        return stats.map((s) => s.count);
      case 'avg_release_year':
        return stats.map((s) =>
          s.releaseYears.length > 0
            ? Math.round(s.releaseYears.reduce((acc, y) => acc + y, 0) / s.releaseYears.length)
            : 0
        );
      case 'decade':
        return stats.map((s) => computeDominantDecade(s.releaseYears));
      case 'share_percent':
        return [];
    }
  };

  const computeBucketMetric = (b: BucketAgg): number => {
    const dailyVals = getDailyMetricValues(b);
    const baseMetric = (() => {
      switch (config.metric) {
        case 'total_scrobbles':
          return b.scrobbles.length;
        case 'unique_artists':
          return b.artists.size;
        case 'unique_albums':
          return b.albums.size;
        case 'unique_tracks':
          return b.tracks.size;
        case 'unique_genres':
          return b.genres.size;
        case 'unique_areas':
          return b.areas.size;
        case 'listening_days':
          return b.days.size;
        case 'listening_frequency':
          return b.days.size > 0 ? Number((b.scrobbles.length / b.days.size).toFixed(2)) : 0;
        case 'share_percent':
          return totalMatched > 0 ? Number(((b.scrobbles.length / totalMatched) * 100).toFixed(2)) : 0;
        case 'avg_release_year':
          return b.releaseYears.length > 0
            ? Math.round(b.releaseYears.reduce((acc, y) => acc + y, 0) / b.releaseYears.length)
            : 0;
        case 'decade':
          return computeDominantDecade(b.releaseYears);
      }
    })();

    if (config.aggregation === 'count') return b.scrobbles.length;
    if (config.aggregation === 'distinct_count') return b.days.size;
    if (dailyVals.length === 0) return baseMetric;

    const sum = dailyVals.reduce((acc, v) => acc + v, 0);
    if (config.aggregation === 'sum') return Number(sum.toFixed(2));
    if (config.aggregation === 'avg') return Number((sum / dailyVals.length).toFixed(2));
    const sorted = [...dailyVals].sort((a, b) => a - b);
    if (config.aggregation === 'median') {
      const mid = Math.floor(sorted.length / 2);
      return sorted.length % 2 !== 0
        ? sorted[mid]
        : Number(((sorted[mid - 1] + sorted[mid]) / 2).toFixed(2));
    }
    if (config.aggregation === 'min') return sorted[0];
    if (config.aggregation === 'max') return sorted[sorted.length - 1];

    return baseMetric;
  };

  let rows: QueryDataPoint[] = Array.from(buckets.values()).map((b) => {
    const value = computeBucketMetric(b);
    const isZero = b.scrobbles.length === 0;
    const isDayBeforeData =
      config.dimension === 'time_day' &&
      isZero &&
      (earliestTs === null || new Date(`${b.key}T23:59:59Z`).getTime() < earliestTs);

    const dominantDecade = computeDominantDecade(b.releaseYears);
    const secondaryLabel =
      config.metric === 'decade'
        ? dominantDecade > 0
          ? `${dominantDecade}s`
          : 'Release year unavailable'
        : config.metric === 'avg_release_year'
        ? value > 0
          ? `Avg year ${value}`
          : 'Release year unavailable'
        : `${b.tracks.size} unique tracks`;

    return {
      key: b.key,
      label: b.label,
      colorKey: b.colorKey,
      value,
      rawCount: b.scrobbles.length,
      share: totalMatched > 0 ? Number(((b.scrobbles.length / totalMatched) * 100).toFixed(1)) : 0,
      secondaryValue: b.tracks.size,
      secondaryLabel,
      isZero: isZero && !isDayBeforeData,
      isMissing: isDayBeforeData || b.key === '__unavailable__',
      metadataStatus: b.scrobbles[0]?.metadataStatus,
      extra: {
        uniqueArtists: b.artists.size,
        uniqueAlbums: b.albums.size,
        uniqueTracks: b.tracks.size,
        uniqueGenres: b.genres.size,
        uniqueAreas: b.areas.size,
        listeningDays: b.days.size,
        ...(b.coverArtUrl ? { coverArtUrl: b.coverArtUrl } : {}),
        ...(b.countryCode ? { countryCode: b.countryCode } : {}),
      },
    };
  });

  // Sort
  rows.sort((a, b) => {
    if (config.sortBy === 'chronological') {
      if (a.key === '__unavailable__' && b.key !== '__unavailable__') return 1;
      if (b.key === '__unavailable__' && a.key !== '__unavailable__') return -1;
      return compareLexical(a.key, b.key);
    }
    if (config.sortBy === 'chronological_desc') {
      if (a.key === '__unavailable__' && b.key !== '__unavailable__') return 1;
      if (b.key === '__unavailable__' && a.key !== '__unavailable__') return -1;
      return compareLexical(b.key, a.key);
    }
    if (config.sortBy === 'label_asc') return baseCollator.compare(a.label, b.label);
    if (config.sortBy === 'label_desc') return baseCollator.compare(b.label, a.label);
    if (config.sortBy === 'value_asc') return a.value - b.value;
    return b.value - a.value;
  });

  if (config.limit > 0 && !config.dimension.startsWith('time_')) {
    rows = rows.slice(0, config.limit);
  }

  // Apply Transformation
  if (config.transformation === 'share_percent') {
    const sum = rows.reduce((acc, r) => acc + r.value, 0);
    rows = rows.map((r) => ({
      ...r,
      value: sum > 0 ? Number(((r.value / sum) * 100).toFixed(2)) : 0,
    }));
  } else if (config.transformation === 'cumulative') {
    let running = 0;
    rows = rows.map((r) => {
      running += r.value;
      return { ...r, value: Number(running.toFixed(2)) };
    });
  } else if (config.transformation === 'difference') {
    rows = rows.map((r, i) => ({
      ...r,
      value: i === 0 ? 0 : Number((r.value - rows[i - 1].value).toFixed(2)),
    }));
  } else if (config.transformation === 'moving_average') {
    const win = 3;
    rows = rows.map((r, i) => {
      const slice = rows.slice(Math.max(0, i - win + 1), i + 1);
      const avg = slice.reduce((acc, x) => acc + x.value, 0) / slice.length;
      return { ...r, value: Number(avg.toFixed(2)) };
    });
  } else if (config.transformation === 'rank') {
    const sorted = [...rows].sort((a, b) => b.value - a.value);
    const rankMap = new Map<string, number>();
    sorted.forEach((r, idx) => rankMap.set(r.key, idx + 1));
    rows = rows.map((r) => ({ ...r, value: rankMap.get(r.key) ?? 0 }));
  }

  // Secondary structures for Flow / Relationship / Hierarchy / Distribution / Multidimensional models
  const linkCounts = new Map<string, number>();
  const linkKeys = new Map<string, { sourceColorKey: string; targetColorKey: string }>();
  const treeMap = new Map<string, Map<string, number>>();
  const treeParentKeys = new Map<string, string>();
  const treeChildKeys = new Map<string, Map<string, string>>();

  for (let i = 0; i < scoped.length; i++) {
    const s = scoped[i];
    const srcBucket = primaryBuckets[i];
    const tgtBucket = getBucketKey(
      s,
      secDim,
      lookups,
      timeZone,
      dimsCache,
      scopedZoned ? scopedZoned[i] : undefined
    );
    const src = srcBucket.label;
    const tgt = tgtBucket.label;
    const dims = resolveScrobbleDimensions(s, lookups, dimsCache);
    const albumMbid = s.albumId ? lookups.albums.get(s.albumId)?.mbid : undefined;
    const srcColorKey = buildScrobbleColorIdentity(
      s,
      config.dimension,
      srcBucket.key,
      srcBucket.label,
      dims,
      albumMbid
    );
    const tgtColorKey = buildScrobbleColorIdentity(
      s,
      secDim,
      tgtBucket.key,
      tgtBucket.label,
      dims,
      albumMbid
    );

    if (src !== tgt) {
      const lk = `${src}|||${tgt}`;
      linkCounts.set(lk, (linkCounts.get(lk) ?? 0) + 1);
      const existing = linkKeys.get(lk);
      linkKeys.set(lk, {
        sourceColorKey: pickPreferredIdentity(existing?.sourceColorKey, srcColorKey),
        targetColorKey: pickPreferredIdentity(existing?.targetColorKey, tgtColorKey),
      });
    }

    if (!treeMap.has(src)) {
      treeMap.set(src, new Map());
      treeChildKeys.set(src, new Map());
    }
    const cm = treeMap.get(src)!;
    const ck = treeChildKeys.get(src)!;
    cm.set(tgt, (cm.get(tgt) ?? 0) + 1);
    treeParentKeys.set(src, pickPreferredIdentity(treeParentKeys.get(src), srcColorKey));
    ck.set(tgt, pickPreferredIdentity(ck.get(tgt), tgtColorKey));
  }
  const links: FlowLink[] = Array.from(linkCounts.entries())
    .sort((a, b) => b[1] - a[1])
    .slice(0, 28)
    .map(([lk, value]) => {
      const [source, target] = lk.split('|||');
      const ids = linkKeys.get(lk);
      return {
        source,
        target,
        sourceColorKey: ids?.sourceColorKey,
        targetColorKey: ids?.targetColorKey,
        value,
      };
    });

  // Hierarchy (Primary -> Secondary)
  const hierarchy: HierarchyNode = {
    name: 'Listening Scope',
    colorKey: 'scope:root',
    value: totalMatched,
    children: Array.from(treeMap.entries())
      .map(([name, children]) => {
        const ckMap = treeChildKeys.get(name);
        return {
          name,
          colorKey: treeParentKeys.get(name),
          value: Array.from(children.values()).reduce((a, b) => a + b, 0),
          children: Array.from(children.entries())
            .sort((a, b) => b[1] - a[1])
            .slice(0, 6)
            .map(([cName, cVal]) => ({
              name: cName,
              colorKey: ckMap?.get(cName),
              value: cVal,
            })),
        };
      })
      .sort((a, b) => b.value - a.value)
      .slice(0, 8),
  };

  // Distributions (Box plot / Histogram over daily or per-bucket counts)
  const distributions: DistributionStat[] = Array.from(buckets.values())
    .filter((b) => b.scrobbles.length > 0)
    .sort((a, b) => b.scrobbles.length - a.scrobbles.length)
    .slice(0, 8)
    .map((b) => {
      const vals = Array.from(b.dailyCounts.values()).sort((x, y) => x - y);
      const q = (p: number) => {
        if (vals.length === 0) return 0;
        const idx = (vals.length - 1) * p;
        const lo = Math.floor(idx);
        const hi = Math.ceil(idx);
        return lo === hi ? vals[lo] : Number((vals[lo] + (vals[hi] - vals[lo]) * (idx - lo)).toFixed(2));
      };
      return {
        category: b.label,
        colorKey: b.colorKey,
        values: vals,
        min: vals[0] ?? 0,
        q1: q(0.25),
        median: q(0.5),
        q3: q(0.75),
        max: vals[vals.length - 1] ?? 0,
      };
    });

  // Multidimensional (Radar / Parallel Coordinates across normalized metrics)
  const topBuckets = Array.from(buckets.values())
    .filter((b) => b.scrobbles.length > 0)
    .sort((a, b) => b.scrobbles.length - a.scrobbles.length)
    .slice(0, 6);

  const maxScrobbles = Math.max(1, ...topBuckets.map((b) => b.scrobbles.length));
  const maxTracks = Math.max(1, ...topBuckets.map((b) => b.tracks.size));
  const maxAlbums = Math.max(1, ...topBuckets.map((b) => b.albums.size));
  const maxDays = Math.max(1, ...topBuckets.map((b) => b.days.size));

  const multidimensional: MultidimensionalSeries[] = topBuckets.map((b) => ({
    label: b.label,
    colorKey: b.colorKey,
    axes: [
      { axis: 'Scrobbles', value: Number(((b.scrobbles.length / maxScrobbles) * 100).toFixed(1)) },
      { axis: 'Unique Tracks', value: Number(((b.tracks.size / maxTracks) * 100).toFixed(1)) },
      { axis: 'Unique Albums', value: Number(((b.albums.size / maxAlbums) * 100).toFixed(1)) },
      { axis: 'Active Days', value: Number(((b.days.size / maxDays) * 100).toFixed(1)) },
      {
        axis: 'Frequency',
        value: Number(
          (
            Math.min(100, (b.scrobbles.length / Math.max(1, b.days.size) / 10) * 100)
          ).toFixed(1)
        ),
      },
    ],
  }));

  if (config.transformation === 'difference' && rows.length > 0) {
    warnings.push('Difference transformation compares each row to the previous ordered bucket; verify sort order.');
  }

  const allArtists = new Set(scoped.map((s) => s.artistName)).size;
  const allAlbums = new Set(scoped.filter((s) => s.albumName).map((s) => s.albumName!)).size;
  const allTracks = new Set(scoped.map((s) => s.trackName)).size;

  return {
    rows,
    links,
    hierarchy,
    distributions,
    multidimensional,
    summary: {
      totalScrobbles: all.length,
      matchedScrobbles: totalMatched,
      uniqueArtists: allArtists,
      uniqueAlbums: allAlbums,
      uniqueTracks: allTracks,
      zeroCount: rows.filter((r) => r.isZero).length,
      missingCount: rows.filter((r) => r.isMissing).length,
      unavailableCount: scoped.filter((s) => s.metadataStatus === 'Unavailable').length,
      unprocessedCount: scoped.filter((s) => s.processingStatus === 'Unprocessed').length,
      errorCount: scoped.filter((s) => s.processingStatus === 'Error' || s.metadataStatus === 'Error').length,
      dateRange: { start: startDayIso, end: endDayIso },
      metricLabel: config.metric.replace(/_/g, ' '),
      dimensionLabel: config.dimension.replace(/_/g, ' '),
      integrityNote: 'Scrobble counts reflect discrete playback events, not listening duration.',
    },
    warnings,
  };
}

export function getPaginatedScrobbles(params: ScrobbleHistoryQuery): PaginatedScrobblesResult {
  const { pageSize, sortBy, sortDir, timeScope, filter } = params;
  const dir = sortDir === 'asc' ? 1 : -1;
  const lookups: EntityLookups = {
    artists: new Map(store.getArtists().map((a) => [a.id, a])),
    albums: new Map(store.getAlbums().map((a) => [a.id, a])),
  };
  const dimsCache = new WeakMap<NormalizedScrobble, ResolvedScrobbleDims>();
  const timeZone = safeTimeZone(timeScope?.timeZone);
  let startMs = -Infinity;
  let endMs = Infinity;
  if (timeScope) {
    const bounds = resolveTimeBounds(
      timeScope.preset,
      timeScope.startDate,
      timeScope.endDate,
      timeScope.timeZone
    );
    startMs = bounds.start.getTime();
    endMs = bounds.end.getTime();
  }

  const all: NormalizedScrobble[] = [];
  for (const s of store.getNormalizedScrobbles()) {
    const t = Date.parse(s.listenedAtUtc);
    if (timeScope && !Number.isNaN(t) && (t < startMs || t > endMs)) continue;
    if (filter) {
      const bucket = getBucketKey(s, filter.dimension, lookups, timeZone, dimsCache);
      if (bucket.key !== filter.value) continue;
    }
    const dims = resolveScrobbleDimensions(s, lookups, dimsCache);
    all.push({
      ...s,
      mainGenre: s.mainGenre ?? dims.mainGenre,
      subGenre: s.subGenre ?? dims.subGenre,
      area: s.area ?? dims.area,
      releaseYear: s.releaseYear ?? dims.releaseYear,
    });
  }

  all.sort((a, b) => {
    let cmp = 0;
    switch (sortBy) {
      case 'timestamp':
        cmp = compareLexical(a.listenedAtUtc, b.listenedAtUtc);
        break;
      case 'track':
        cmp = baseCollator.compare(a.trackName, b.trackName);
        break;
      case 'artist':
        cmp = baseCollator.compare(a.artistName, b.artistName);
        break;
      case 'album':
        cmp = baseCollator.compare(a.albumName || 'Unavailable', b.albumName || 'Unavailable');
        break;
      case 'genre':
        cmp = baseCollator.compare(
          a.subGenre || a.mainGenre || 'Unavailable',
          b.subGenre || b.mainGenre || 'Unavailable'
        );
        break;
      case 'metadata':
        cmp = baseCollator.compare(a.metadataStatus, b.metadataStatus);
        break;
    }
    if (cmp !== 0) return cmp * dir;
    // Deterministic tie-breaker: newest scrobble first
    return compareLexical(b.listenedAtUtc, a.listenedAtUtc);
  });

  const total = all.length;
  const isAll = pageSize === 'all';
  const totalPages = isAll ? 1 : Math.max(1, Math.ceil(total / pageSize));
  const safePage = isAll ? 1 : Math.min(Math.max(1, params.page), totalPages);
  const startIdx = isAll ? 0 : (safePage - 1) * pageSize;

  return {
    items: isAll ? all : all.slice(startIdx, startIdx + pageSize),
    total,
    page: safePage,
    pageSize,
    totalPages,
    sortBy,
    sortDir,
  };
}

export async function computeDataStatusAsync(
  zeroDays = 0,
  missingDays = 0
): Promise<DataStatusSummary> {
  const fromDb = await store.computeDataStatusFromDb({ zeroDays, missingDays });
  if (fromDb) return fromDb;
  return computeDataStatus(undefined, zeroDays, missingDays);
}

export async function computeDashboardSummaryAsync(
  preset: TimePreset = '7d',
  startDate?: string,
  endDate?: string,
  rawTimeZone?: string
): Promise<DashboardSummary> {
  const fromDb = await store.computeDashboardSummaryFromDb({
    preset,
    startDate,
    endDate,
    timeZone: rawTimeZone,
  });
  if (fromDb) return fromDb;
  return computeDashboardSummary(preset, startDate, endDate, rawTimeZone);
}

export async function executeDataQueryAsync(config: DataQueryConfig): Promise<DataQueryResult> {
  const fromDb = await store.executeDataQueryFromDb(config);
  if (fromDb) return fromDb;
  return executeDataQuery(config);
}

export async function getPaginatedScrobblesAsync(
  params: ScrobbleHistoryQuery
): Promise<PaginatedScrobblesResult> {
  const fromDb = await store.getPaginatedScrobblesFromDb(params);
  if (fromDb) return fromDb;
  return getPaginatedScrobbles(params);
}

