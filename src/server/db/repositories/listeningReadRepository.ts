import type {
  AlbumEntity,
  AppSettings,
  ArtistEntity,
  BookletAvailablePeriodsResponse,
  BookletPeriodMetadata,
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
  DashboardSummary,
  DataQueryConfig,
  DataQueryResult,
  DataStatusSummary,
  DistributionStat,
  QueryFilter,
  FlowLink,
  HierarchyNode,
  MetadataStatus,
  MultidimensionalSeries,
  NormalizedScrobble,
  PaginatedScrobblesResult,
  QueryDataPoint,
  ScrobbleHistoryQuery,
  SourceType,
  SyncJob,
  TimePreset,
} from '../../../shared/types.ts';
import type {
  AlbumRow,
  ArtistRow,
  DbQueryable,
  NormalizedScrobbleRow,
} from '../types.ts';
import {
  BOOKLET_TIMEZONE,
  getIsoWeeksInYear,
  getMakassarZonedParts,
} from '../../domain/booklet/bookletPeriodService.ts';
import { buildFallbackColorKey, normalizeIdentityText } from '../../../client/viz/color/identity.ts';

const HOUR_MS = 3_600_000;
const HALF_HOUR_MS = 1_800_000;
const MAX_TZ_CACHE_SIZE = 64;
const MAX_TZ_OFFSET_CACHE_SIZE = 1024;
const ISO_UTC_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/;
const FORMAT_EN_CA_RE = /^(\d{4})-(\d{2})-(\d{2})[, ]\s*(\d{2}):(\d{2}):(\d{2})$/;
const MBID_RE = /^[0-9a-f-]{36}$/i;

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

const validTzCache = new Map<string, string>();
const zonedFormatterCache = new Map<string, Intl.DateTimeFormat>();
const tzOffsetCache = new Map<string, number>();
const shortDateFormatter = new Intl.DateTimeFormat('en-US', {
  month: 'short',
  day: 'numeric',
  timeZone: 'UTC',
});
const baseCollator = new Intl.Collator(undefined, { sensitivity: 'base' });

function toIsoFast(value: string | Date): string {
  if (typeof value === 'string' && ISO_UTC_RE.test(value)) return value;
  return new Date(value).toISOString();
}

function pad2(n: number): string {
  return n < 10 ? `0${n}` : String(n);
}

function compareLexical(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function escapeLikePattern(value: string): string {
  return value.replace(/[\\%_]/g, (ch) => `\\${ch}`);
}

function getZonedFormatter(timeZone: string): Intl.DateTimeFormat {
  let fmt = zonedFormatterCache.get(timeZone);
  if (fmt) return fmt;
  if (zonedFormatterCache.size >= MAX_TZ_CACHE_SIZE) zonedFormatterCache.clear();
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

export function safeSqlTimeZone(tz?: string): string {
  if (!tz) return 'UTC';
  if (Object.prototype.hasOwnProperty.call(FIXED_TZ_OFFSET_MS, tz)) return tz;
  const cached = validTzCache.get(tz);
  if (cached) return cached;
  try {
    getZonedFormatter(tz);
    if (validTzCache.size >= MAX_TZ_CACHE_SIZE) validTzCache.clear();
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
  const monthIso = `${year}-${pad2(month)}`;
  return {
    year,
    month,
    day,
    hour: d.getUTCHours(),
    minute: d.getUTCMinutes(),
    second: d.getUTCSeconds(),
    dayIso: `${monthIso}-${pad2(day)}`,
    monthIso,
  };
}

function getZonedPartsFromMs(ms: number, timeZone: string): ZonedParts {
  const fixedOffset = FIXED_TZ_OFFSET_MS[timeZone];
  if (fixedOffset !== undefined) return buildZonedPartsFromShiftedUtc(ms + fixedOffset);
  const bucket = Math.floor(ms / HALF_HOUR_MS);
  const key = `${timeZone}|${bucket}`;
  const cachedOffset = tzOffsetCache.get(key);
  if (cachedOffset !== undefined) return buildZonedPartsFromShiftedUtc(ms + cachedOffset);

  const fmt = getZonedFormatter(timeZone);
  const formatted = fmt.format(new Date(ms));
  const match = FORMAT_EN_CA_RE.exec(formatted);
  let parts: ZonedParts;
  if (match) {
    parts = {
      year: Number(match[1]),
      month: Number(match[2]),
      day: Number(match[3]),
      hour: Number(match[4]) % 24,
      minute: Number(match[5]),
      second: Number(match[6]),
      dayIso: `${match[1]}-${match[2]}-${match[3]}`,
      monthIso: `${match[1]}-${match[2]}`,
    };
  } else {
    let y = '1970';
    let m = '01';
    let d = '01';
    let h = '00';
    let mi = '00';
    let s = '00';
    for (const p of fmt.formatToParts(new Date(ms))) {
      if (p.type === 'year') y = p.value;
      else if (p.type === 'month') m = p.value;
      else if (p.type === 'day') d = p.value;
      else if (p.type === 'hour') h = p.value;
      else if (p.type === 'minute') mi = p.value;
      else if (p.type === 'second') s = p.value;
    }
    parts = {
      year: Number(y),
      month: Number(m),
      day: Number(d),
      hour: Number(h) % 24,
      minute: Number(mi),
      second: Number(s),
      dayIso: `${y}-${m}-${d}`,
      monthIso: `${y}-${m}`,
    };
  }
  const zonedAsUtc = Date.UTC(
    parts.year,
    parts.month - 1,
    parts.day,
    parts.hour,
    parts.minute,
    parts.second,
    ((ms % 1000) + 1000) % 1000
  );
  if (tzOffsetCache.size >= MAX_TZ_OFFSET_CACHE_SIZE) tzOffsetCache.clear();
  tzOffsetCache.set(key, zonedAsUtc - ms);
  return parts;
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
  const zoned = getZonedPartsFromMs(guess, timeZone);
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
  return new Date(Date.UTC(y, m - 1, d + deltaDays)).toISOString().slice(0, 10);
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

function resolveSqlTimeBounds(
  preset: TimePreset,
  minAtIso: string | null,
  customStart?: string,
  customEnd?: string,
  rawTimeZone?: string
): { start: Date; end: Date; startDayIso: string; endDayIso: string; timeZone: string } {
  const timeZone = safeSqlTimeZone(rawTimeZone);
  const todayIso = getZonedPartsFromMs(Date.now(), timeZone).dayIso;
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

  if (preset === 'all') {
    if (!minAtIso) {
      const startIso = shiftCalendarDayIso(todayIso, -6);
      return {
        start: dayIsoToStartUtc(startIso, timeZone),
        end: endToday,
        startDayIso: startIso,
        endDayIso: todayIso,
        timeZone,
      };
    }
    const minMs = Date.parse(minAtIso);
    const minIso = getZonedPartsFromMs(Number.isNaN(minMs) ? Date.now() : minMs, timeZone).dayIso;
    return {
      start: dayIsoToStartUtc(minIso, timeZone),
      end: endToday,
      startDayIso: minIso,
      endDayIso: todayIso,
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

function dedupeUrls(urls: Array<string | null | undefined>, max = 12): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const u of urls) {
    if (!u || seen.has(u)) continue;
    seen.add(u);
    out.push(u);
    if (out.length >= max) break;
  }
  return out;
}

function coverArtFromMbid(mbid: string | null | undefined): string | null {
  if (!mbid || !MBID_RE.test(mbid)) return null;
  return `https://coverartarchive.org/release/${encodeURIComponent(mbid)}/front-250`;
}

function buildNormalizedJoinSql(): string {
  return `
    FROM normalized_scrobbles n
    LEFT JOIN artists ar ON ar.id = n.artist_id
    LEFT JOIN albums al ON al.id = n.album_id
  `;
}

function dimensionSqlExpr(
  dim: DataQueryConfig['dimension'],
  tzParam: string
): { keyExpr: string; labelExpr: string } {
  const localTs = `(n.listened_at_utc AT TIME ZONE ${tzParam})`;
  const relYearExpr = `COALESCE(n.release_year, al.release_year)`;
  const mainGenreExpr = `NULLIF(COALESCE(n.main_genre_name, al.main_genre_name, ar.main_genre_name), '')`;
  const subGenreExpr = `NULLIF(COALESCE(n.sub_genre_name, al.sub_genre_name, ar.sub_genre_name), '')`;
  const areaExpr = `NULLIF(COALESCE(n.area_name, ar.area_name, ar.country_code), '')`;

  switch (dim) {
    case 'time_day': {
      const expr = `TO_CHAR(${localTs}::date, 'YYYY-MM-DD')`;
      return { keyExpr: expr, labelExpr: expr };
    }
    case 'time_hour': {
      const key = `LPAD(EXTRACT(HOUR FROM ${localTs})::int::text, 2, '0')`;
      return { keyExpr: key, labelExpr: `${key} || ':00'` };
    }
    case 'time_week': {
      const expr = `(EXTRACT(ISOYEAR FROM ${localTs})::int::text || '-W' || LPAD(EXTRACT(WEEK FROM ${localTs})::int::text, 2, '0'))`;
      return { keyExpr: expr, labelExpr: expr };
    }
    case 'time_month': {
      const expr = `TO_CHAR(${localTs}, 'YYYY-MM')`;
      return { keyExpr: expr, labelExpr: expr };
    }
    case 'time_year': {
      const expr = `EXTRACT(YEAR FROM ${localTs})::int::text`;
      return { keyExpr: expr, labelExpr: expr };
    }
    case 'time_decade': {
      const expr = `((FLOOR(EXTRACT(YEAR FROM ${localTs}) / 10)::int * 10)::text || 's')`;
      return { keyExpr: expr, labelExpr: expr };
    }
    case 'artist':
      return { keyExpr: `n.artist_name`, labelExpr: `n.artist_name` };
    case 'album':
      return {
        keyExpr: `COALESCE(NULLIF(n.album_name, ''), '(No Album)')`,
        labelExpr: `COALESCE(NULLIF(n.album_name, ''), 'Missing Album')`,
      };
    case 'track':
      return {
        keyExpr: `(n.track_name || ' — ' || n.artist_name)`,
        labelExpr: `n.track_name`,
      };
    case 'release_year': {
      const key = `COALESCE(${relYearExpr}::text, '__unavailable__')`;
      const label = `COALESCE(${relYearExpr}::text, 'Unavailable')`;
      return { keyExpr: key, labelExpr: label };
    }
    case 'release_decade': {
      const dec = `((FLOOR(${relYearExpr} / 10.0)::int * 10)::text || 's')`;
      return {
        keyExpr: `CASE WHEN ${relYearExpr} IS NOT NULL THEN ${dec} ELSE '__unavailable__' END`,
        labelExpr: `CASE WHEN ${relYearExpr} IS NOT NULL THEN ${dec} ELSE 'Unavailable' END`,
      };
    }
    case 'genre_main':
      return {
        keyExpr: `COALESCE(${mainGenreExpr}, '__unavailable__')`,
        labelExpr: `COALESCE(${mainGenreExpr}, 'Unavailable')`,
      };
    case 'genre_sub': {
      const val = `COALESCE(${subGenreExpr}, ${mainGenreExpr})`;
      return {
        keyExpr: `COALESCE(${val}, '__unavailable__')`,
        labelExpr: `COALESCE(${val}, 'Unavailable')`,
      };
    }
    case 'area':
      return {
        keyExpr: `COALESCE(${areaExpr}, '__unavailable__')`,
        labelExpr: `COALESCE(${areaExpr}, 'Unavailable')`,
      };
    case 'source':
      return { keyExpr: `n.source_id`, labelExpr: `n.source_id` };
    case 'metadata_status':
      return { keyExpr: `n.metadata_status`, labelExpr: `n.metadata_status` };
  }
}

function buildFilterWhereClauses(
  filters: QueryFilter[],
  params: unknown[]
): string[] {
  const clauses: string[] = [];
  for (const f of filters) {
    const trimmed = f.value?.trim().toLowerCase();
    if (!trimmed) continue;

    let expr: string;
    switch (f.field) {
      case 'artist':
        expr = `LOWER(n.artist_name)`;
        break;
      case 'album':
        expr = `LOWER(COALESCE(n.album_name, ''))`;
        break;
      case 'track':
        expr = `LOWER(n.track_name)`;
        break;
      case 'source':
        expr = `LOWER(n.source_id)`;
        break;
      case 'metadata_status':
        expr = `LOWER(n.metadata_status)`;
        break;
      case 'release_year':
        expr = `LOWER(COALESCE(COALESCE(n.release_year, al.release_year)::text, 'unavailable'))`;
        break;
      case 'genre_main':
        expr = `LOWER(COALESCE(NULLIF(COALESCE(n.main_genre_name, al.main_genre_name, ar.main_genre_name), ''), 'unavailable'))`;
        break;
      case 'genre_sub':
        expr = `LOWER(COALESCE(NULLIF(COALESCE(n.sub_genre_name, al.sub_genre_name, ar.sub_genre_name), ''), 'unavailable'))`;
        break;
      case 'area':
        expr = `LOWER(COALESCE(NULLIF(COALESCE(n.area_name, ar.area_name, ar.country_code), ''), 'unavailable'))`;
        break;
      default:
        continue;
    }

    params.push(`%${escapeLikePattern(trimmed)}%`);
    const p = `$${params.length}`;
    if (f.mode === 'exclude') {
      clauses.push(`${expr} NOT LIKE ${p} ESCAPE '\\'`);
    } else {
      clauses.push(`${expr} LIKE ${p} ESCAPE '\\'`);
    }
  }
  return clauses;
}

function quantile(sortedVals: number[], p: number): number {
  if (sortedVals.length === 0) return 0;
  const idx = (sortedVals.length - 1) * p;
  const lo = Math.floor(idx);
  const hi = Math.ceil(idx);
  if (lo === hi) return sortedVals[lo];
  return Number((sortedVals[lo] + (sortedVals[hi] - sortedVals[lo]) * (idx - lo)).toFixed(2));
}

function toEntityMbidMap(
  rows: Array<{ entity_type: string; entity_uuid: string; external_id: string; is_primary: boolean }>
): Map<string, string> {
  const map = new Map<string, string>();
  for (const ext of rows) {
    const key = `${ext.entity_type}:${ext.entity_uuid}`;
    if (!map.has(key) || ext.is_primary) {
      map.set(key, ext.external_id);
    }
  }
  return map;
}

function mapNormalizedRow(
  n: NormalizedScrobbleRow,
  mbidByEntity: Map<string, string>
): NormalizedScrobble {
  return {
    id: n.id,
    rawScrobbleId: n.raw_scrobble_id,
    sourceId: n.source_id,
    trackId: n.track_id,
    artistId: n.artist_id,
    albumId: n.album_id,
    trackName: n.track_name,
    artistName: n.artist_name,
    albumName: n.album_name,
    listenedAtUtc: toIsoFast(n.listened_at_utc),
    originalTimestamp: n.original_timestamp,
    normalizedAt: toIsoFast(n.normalized_at),
    processingStatus: n.processing_status,
    metadataStatus: n.metadata_status,
    recordingMbid: n.track_id ? mbidByEntity.get(`recording:${n.track_id}`) ?? null : null,
    artistMbid: n.artist_id ? mbidByEntity.get(`artist:${n.artist_id}`) ?? null : null,
    releaseMbid: n.album_id ? mbidByEntity.get(`release:${n.album_id}`) ?? null : null,
    releaseYear: n.release_year,
    mainGenre: n.main_genre_name,
    subGenre: n.sub_genre_name,
    area: n.area_name,
    tags: Array.isArray(n.tags) ? n.tags : [],
    coverArtUrl: n.cover_art_url,
  };
}

export class ListeningReadRepository {
  private async loadMbidsForNormalizedRows(
    db: DbQueryable,
    rows: NormalizedScrobbleRow[]
  ): Promise<Map<string, string>> {
    const ids = new Set<string>();
    for (const r of rows) {
      if (r.artist_id) ids.add(r.artist_id);
      if (r.album_id) ids.add(r.album_id);
      if (r.track_id) ids.add(r.track_id);
    }
    if (ids.size === 0) return new Map();
    const res = await db.query<{
      entity_type: string;
      entity_uuid: string;
      external_id: string;
      is_primary: boolean;
    }>(
      `SELECT entity_type, entity_uuid, external_id, is_primary
       FROM external_entity_ids
       WHERE provider = 'musicbrainz'
         AND entity_uuid = ANY($1::uuid[]);`,
      [Array.from(ids)]
    );
    return toEntityMbidMap(res.rows);
  }

  public async getMinMaxListenedAt(
    db: DbQueryable
  ): Promise<{ minAt: string | null; maxAt: string | null; total: number }> {
    const res = await db.query<{
      min_at: string | Date | null;
      max_at: string | Date | null;
      total: string | number;
    }>(
      `SELECT MIN(listened_at_utc) AS min_at,
              MAX(listened_at_utc) AS max_at,
              COUNT(*)::int AS total
       FROM normalized_scrobbles;`
    );
    const row = res.rows[0];
    return {
      minAt: row?.min_at ? toIsoFast(row.min_at) : null,
      maxAt: row?.max_at ? toIsoFast(row.max_at) : null,
      total: Number(row?.total ?? 0),
    };
  }

  public async getPaginatedScrobbles(
    db: DbQueryable,
    params: ScrobbleHistoryQuery
  ): Promise<PaginatedScrobblesResult> {
    const { pageSize, sortBy, sortDir, timeScope, filter } = params;
    const dir = sortDir === 'asc' ? 'ASC' : 'DESC';

    const whereClauses: string[] = [];
    const whereParams: unknown[] = [];
    let timeZone = safeSqlTimeZone(timeScope?.timeZone);

    if (timeScope) {
      const boundsMeta = await this.getMinMaxListenedAt(db);
      const bounds = resolveSqlTimeBounds(
        timeScope.preset,
        boundsMeta.minAt,
        timeScope.startDate,
        timeScope.endDate,
        timeScope.timeZone
      );
      timeZone = bounds.timeZone;
      whereParams.push(bounds.start.toISOString());
      whereClauses.push(`n.listened_at_utc >= $${whereParams.length}::timestamptz`);
      whereParams.push(bounds.end.toISOString());
      whereClauses.push(`n.listened_at_utc <= $${whereParams.length}::timestamptz`);
    }

    if (filter) {
      let tzParam = `'UTC'`;
      if (filter.dimension.startsWith('time_')) {
        whereParams.push(timeZone);
        tzParam = `$${whereParams.length}::text`;
      }
      const { keyExpr } = dimensionSqlExpr(filter.dimension, tzParam);
      whereParams.push(filter.value);
      whereClauses.push(`(${keyExpr}) = $${whereParams.length}::text`);
    }

    const whereSql = whereClauses.length > 0 ? `WHERE ${whereClauses.join(' AND ')}` : '';
    const genreSortExpr = `LOWER(COALESCE(NULLIF(COALESCE(n.sub_genre_name, al.sub_genre_name, ar.sub_genre_name), ''), NULLIF(COALESCE(n.main_genre_name, al.main_genre_name, ar.main_genre_name), ''), 'Unavailable'))`;

    let orderExpr: string;
    switch (sortBy) {
      case 'track':
        orderExpr = `LOWER(n.track_name) ${dir}, n.listened_at_utc DESC`;
        break;
      case 'artist':
        orderExpr = `LOWER(n.artist_name) ${dir}, n.listened_at_utc DESC`;
        break;
      case 'album':
        orderExpr = `LOWER(COALESCE(NULLIF(n.album_name, ''), 'Unavailable')) ${dir}, n.listened_at_utc DESC`;
        break;
      case 'genre':
        orderExpr = `${genreSortExpr} ${dir}, n.listened_at_utc DESC`;
        break;
      case 'metadata':
        orderExpr = `LOWER(n.metadata_status) ${dir}, n.listened_at_utc DESC`;
        break;
      case 'timestamp':
      default:
        orderExpr = `n.listened_at_utc ${dir}`;
        break;
    }

    const countRes = await db.query<{ total: string | number }>(
      `SELECT COUNT(*)::int AS total ${buildNormalizedJoinSql()} ${whereSql};`,
      whereParams
    );
    const total = Number(countRes.rows[0]?.total ?? 0);
    const isAll = pageSize === 'all';
    const totalPages = isAll ? 1 : Math.max(1, Math.ceil(total / pageSize));
    const safePage = isAll ? 1 : Math.min(Math.max(1, params.page), totalPages);
    const offset = isAll ? 0 : (safePage - 1) * pageSize;

    if (total === 0) {
      return { items: [], total: 0, page: 1, pageSize, totalPages: 1, sortBy, sortDir };
    }

    const dataParams = isAll ? whereParams : [...whereParams, pageSize, offset];
    const limitSql = isAll ? '' : `LIMIT $${whereParams.length + 1} OFFSET $${whereParams.length + 2}`;
    const dataRes = await db.query<
      NormalizedScrobbleRow & {
        effective_main_genre: string | null;
        effective_sub_genre: string | null;
        effective_area: string | null;
        effective_cover_art_url: string | null;
      }
    >(
      `SELECT n.*,
              COALESCE(n.main_genre_name, al.main_genre_name, ar.main_genre_name) AS effective_main_genre,
              COALESCE(n.sub_genre_name, al.sub_genre_name, ar.sub_genre_name) AS effective_sub_genre,
              COALESCE(n.area_name, ar.area_name, ar.country_code) AS effective_area,
              COALESCE(n.cover_art_url, al.cover_art_url) AS effective_cover_art_url
       ${buildNormalizedJoinSql()}
       ${whereSql}
       ORDER BY ${orderExpr}
       ${limitSql};`,
      dataParams
    );
    const mbids = await this.loadMbidsForNormalizedRows(db, dataRes.rows);

    return {
      items: dataRes.rows.map((r) => {
        const mapped = mapNormalizedRow(r, mbids);
        return {
          ...mapped,
          mainGenre: r.effective_main_genre ?? mapped.mainGenre ?? null,
          subGenre: r.effective_sub_genre ?? mapped.subGenre ?? null,
          area: r.effective_area ?? mapped.area ?? null,
          coverArtUrl: r.effective_cover_art_url ?? mapped.coverArtUrl ?? null,
        };
      }),
      total,
      page: safePage,
      pageSize,
      totalPages,
      sortBy,
      sortDir,
    };
  }

  public async computeDataStatus(
    db: DbQueryable,
    opts: {
      settings: AppSettings;
      latestJob?: SyncJob;
      zeroDays?: number;
      missingDays?: number;
    }
  ): Promise<DataStatusSummary> {
    const [aggRes, sourceRes] = await Promise.all([
      db.query<{
        raw_count: string | number;
        normalized_count: string | number;
        unprocessed_count: string | number;
        error_count: string | number;
        meta_available: string | number;
        meta_pending: string | number;
        meta_unavailable: string | number;
        meta_error: string | number;
        release_year_count: string | number;
        genre_count: string | number;
        area_count: string | number;
        missing_dimensions_count: string | number;
        earliest_at: string | Date | null;
        latest_at: string | Date | null;
      }>(
        `SELECT
           (SELECT COUNT(*)::int FROM raw_scrobbles) AS raw_count,
           COUNT(n.id)::int AS normalized_count,
           (SELECT COUNT(*)::int FROM raw_scrobbles WHERE processing_status = 'Unprocessed') AS unprocessed_count,
           COUNT(n.id) FILTER (WHERE n.processing_status = 'Error')::int AS error_count,
           COUNT(n.id) FILTER (WHERE n.metadata_status = 'Available')::int AS meta_available,
           COUNT(n.id) FILTER (WHERE n.metadata_status = 'Pending')::int AS meta_pending,
           COUNT(n.id) FILTER (WHERE n.metadata_status = 'Unavailable')::int AS meta_unavailable,
           COUNT(n.id) FILTER (WHERE n.metadata_status = 'Error')::int AS meta_error,
           COUNT(n.id) FILTER (WHERE COALESCE(n.release_year, al.release_year) IS NOT NULL)::int AS release_year_count,
           COUNT(n.id) FILTER (WHERE NULLIF(COALESCE(n.main_genre_name, al.main_genre_name, ar.main_genre_name), '') IS NOT NULL)::int AS genre_count,
           COUNT(n.id) FILTER (WHERE NULLIF(COALESCE(n.area_name, ar.area_name, ar.country_code), '') IS NOT NULL)::int AS area_count,
           COUNT(n.id) FILTER (
             WHERE COALESCE(n.release_year, al.release_year) IS NULL
                OR NULLIF(COALESCE(n.main_genre_name, al.main_genre_name, ar.main_genre_name), '') IS NULL
                OR NULLIF(COALESCE(n.area_name, ar.area_name, ar.country_code), '') IS NULL
           )::int AS missing_dimensions_count,
           MIN(n.listened_at_utc) AS earliest_at,
           MAX(n.listened_at_utc) AS latest_at
         ${buildNormalizedJoinSql()};`
      ),
      db.query<{ source_id: SourceType; count: string | number }>(
        `SELECT source_id, COUNT(*)::int AS count
         FROM normalized_scrobbles
         GROUP BY source_id
         ORDER BY count DESC;`
      ),
    ]);

    const r = aggRes.rows[0];
    const latestJob = opts.latestJob;
    return {
      rawCount: Number(r?.raw_count ?? 0),
      normalizedCount: Number(r?.normalized_count ?? 0),
      unprocessedCount: Number(r?.unprocessed_count ?? 0),
      errorCount: Number(r?.error_count ?? 0),
      metadataAvailableCount: Number(r?.meta_available ?? 0),
      metadataPendingCount: Number(r?.meta_pending ?? 0),
      metadataUnavailableCount: Number(r?.meta_unavailable ?? 0),
      metadataErrorCount: Number(r?.meta_error ?? 0),
      zeroDaysInScope: opts.zeroDays ?? 0,
      missingDaysInScope: opts.missingDays ?? 0,
      lastSyncAt: opts.settings.lastSyncAt,
      lastSyncStatus: latestJob
        ? latestJob.status === 'running'
          ? 'running'
          : latestJob.status === 'failed'
          ? 'failed'
          : 'completed'
        : 'idle',
      sources: sourceRes.rows.map((s) => ({
        sourceId: s.source_id,
        count: Number(s.count),
      })),
      earliestScrobbleAt: r?.earliest_at ? toIsoFast(r.earliest_at) : null,
      latestScrobbleAt: r?.latest_at ? toIsoFast(r.latest_at) : null,
      dimensionCoverage: {
        releaseYearCount: Number(r?.release_year_count ?? 0),
        genreCount: Number(r?.genre_count ?? 0),
        areaCount: Number(r?.area_count ?? 0),
        missingDimensionsCount: Number(r?.missing_dimensions_count ?? 0),
      },
    };
  }

  public async computeDashboardSummary(
    db: DbQueryable,
    params: {
      preset?: TimePreset;
      startDate?: string;
      endDate?: string;
      timeZone?: string;
      settings: AppSettings;
      latestJob?: SyncJob;
    }
  ): Promise<DashboardSummary> {
    const preset: TimePreset = params.preset ?? '7d';
    const boundsMeta = await this.getMinMaxListenedAt(db);
    const { start, end, startDayIso, endDayIso, timeZone } = resolveSqlTimeBounds(
      preset,
      boundsMeta.minAt,
      params.startDate,
      params.endDate,
      params.timeZone
    );
    const startIso = start.toISOString();
    const endIso = end.toISOString();

    const genreExpr = `NULLIF(COALESCE(n.sub_genre_name, n.main_genre_name, al.sub_genre_name, al.main_genre_name, ar.sub_genre_name, ar.main_genre_name), '')`;

    const [
      totalsRes,
      dayRes,
      hourRes,
      topArtistRes,
      topTrackRes,
      topAlbumRes,
      topGenreRes,
      recentRes,
    ] = await Promise.all([
      db.query<{
        scrobbles: string | number;
        unique_artists: string | number;
        unique_albums: string | number;
        unique_tracks: string | number;
        listening_days: string | number;
      }>(
        `SELECT
           COUNT(*)::int AS scrobbles,
           COUNT(DISTINCT n.artist_name)::int AS unique_artists,
           COUNT(DISTINCT NULLIF(n.album_name, ''))::int AS unique_albums,
           COUNT(DISTINCT (n.track_name || '::' || n.artist_name))::int AS unique_tracks,
           COUNT(DISTINCT TO_CHAR((n.listened_at_utc AT TIME ZONE $3)::date, 'YYYY-MM-DD'))::int AS listening_days
         FROM normalized_scrobbles n
         WHERE n.listened_at_utc >= $1::timestamptz
           AND n.listened_at_utc <= $2::timestamptz;`,
        [startIso, endIso, timeZone]
      ),
      db.query<{ day_iso: string; cnt: string | number }>(
        `SELECT
           TO_CHAR((n.listened_at_utc AT TIME ZONE $3)::date, 'YYYY-MM-DD') AS day_iso,
           COUNT(*)::int AS cnt
         FROM normalized_scrobbles n
         WHERE n.listened_at_utc >= $1::timestamptz
           AND n.listened_at_utc <= $2::timestamptz
         GROUP BY 1;`,
        [startIso, endIso, timeZone]
      ),
      db.query<{ hr: string | number; cnt: string | number }>(
        `SELECT
           EXTRACT(HOUR FROM (n.listened_at_utc AT TIME ZONE $3))::int AS hr,
           COUNT(*)::int AS cnt
         FROM normalized_scrobbles n
         WHERE n.listened_at_utc >= $1::timestamptz
           AND n.listened_at_utc <= $2::timestamptz
         GROUP BY 1;`,
        [startIso, endIso, timeZone]
      ),
      db.query<{
        name: string;
        cnt: string | number;
        unique_tracks: string | number;
        status: MetadataStatus;
      }>(
        `SELECT
           n.artist_name AS name,
           COUNT(*)::int AS cnt,
           COUNT(DISTINCT n.track_name)::int AS unique_tracks,
           MIN(n.metadata_status) AS status
         FROM normalized_scrobbles n
         WHERE n.listened_at_utc >= $1::timestamptz
           AND n.listened_at_utc <= $2::timestamptz
         GROUP BY n.artist_name
         ORDER BY cnt DESC, n.artist_name ASC
         LIMIT 1;`,
        [startIso, endIso]
      ),
      db.query<{
        name: string;
        artist_name: string;
        cnt: string | number;
        status: MetadataStatus;
        album_name: string | null;
      }>(
        `SELECT
           n.track_name AS name,
           n.artist_name,
           COUNT(*)::int AS cnt,
           MIN(n.metadata_status) AS status,
           MAX(NULLIF(n.album_name, '')) AS album_name
         FROM normalized_scrobbles n
         WHERE n.listened_at_utc >= $1::timestamptz
           AND n.listened_at_utc <= $2::timestamptz
         GROUP BY n.track_name, n.artist_name
         ORDER BY cnt DESC, n.track_name ASC
         LIMIT 1;`,
        [startIso, endIso]
      ),
      db.query<{
        name: string;
        artist_name: string;
        cnt: string | number;
        status: MetadataStatus;
      }>(
        `SELECT
           n.album_name AS name,
           n.artist_name,
           COUNT(*)::int AS cnt,
           MIN(n.metadata_status) AS status
         FROM normalized_scrobbles n
         WHERE n.listened_at_utc >= $1::timestamptz
           AND n.listened_at_utc <= $2::timestamptz
           AND n.album_name IS NOT NULL
           AND n.album_name <> ''
         GROUP BY n.album_name, n.artist_name
         ORDER BY cnt DESC, n.album_name ASC
         LIMIT 1;`,
        [startIso, endIso]
      ),
      db.query<{
        name: string;
        cnt: string | number;
        unique_artists: string | number;
      }>(
        `SELECT
           ${genreExpr} AS name,
           COUNT(*)::int AS cnt,
           COUNT(DISTINCT n.artist_name)::int AS unique_artists
         ${buildNormalizedJoinSql()}
         WHERE n.listened_at_utc >= $1::timestamptz
           AND n.listened_at_utc <= $2::timestamptz
           AND ${genreExpr} IS NOT NULL
         GROUP BY 1
         ORDER BY cnt DESC, name ASC
         LIMIT 1;`,
        [startIso, endIso]
      ),
      db.query<NormalizedScrobbleRow>(
        `SELECT n.*
         FROM normalized_scrobbles n
         WHERE n.listened_at_utc >= $1::timestamptz
           AND n.listened_at_utc <= $2::timestamptz
         ORDER BY n.listened_at_utc DESC
         LIMIT 15;`,
        [startIso, endIso]
      ),
    ]);

    const tRow = totalsRes.rows[0];
    const total = Number(tRow?.scrobbles ?? 0);
    const earliestAllTs = boundsMeta.minAt ? Date.parse(boundsMeta.minAt) : null;

    const dayCounts = new Map<string, number>();
    for (const row of dayRes.rows) {
      dayCounts.set(row.day_iso, Number(row.cnt));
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

    const hourBuckets = new Array<number>(24).fill(0);
    for (const row of hourRes.rows) {
      const hr = Number(row.hr);
      if (hr >= 0 && hr < 24) hourBuckets[hr] = Number(row.cnt);
    }
    const activeHours = hourBuckets.map((count, hour) => ({
      hour,
      label: `${pad2(hour)}:00`,
      count,
      share: total > 0 ? Number(((count / total) * 100).toFixed(1)) : 0,
    }));

    const topArtistRow = topArtistRes.rows[0];
    const topTrackRow = topTrackRes.rows[0];
    const topAlbumRow = topAlbumRes.rows[0];
    const topGenreRow = topGenreRes.rows[0];

    const fetchArtistImages = async (artistName: string): Promise<string[]> => {
      const entRes = await db.query<{ image_wide_url: string | null; image_url: string | null }>(
        `SELECT image_wide_url, image_url FROM artists
         WHERE LOWER(TRIM(canonical_name)) = LOWER(TRIM($1))
         LIMIT 3;`,
        [artistName]
      );
      return dedupeUrls(entRes.rows.flatMap((r) => [r.image_wide_url, r.image_url]));
    };

    const fetchTrackCovers = async (trackName: string, artistName: string, albumName: string | null): Promise<string[]> => {
      const [covRes, entRes] = await Promise.all([
        db.query<{ url: string | null; rel_mbid: string | null }>(
          `SELECT COALESCE(NULLIF(n.cover_art_url, ''), NULLIF(al.cover_art_url, '')) AS url,
                  ext.external_id AS rel_mbid
           ${buildNormalizedJoinSql()}
           LEFT JOIN external_entity_ids ext
             ON ext.provider = 'musicbrainz' AND ext.entity_type = 'release' AND ext.entity_uuid = n.album_id AND ext.is_primary = TRUE
           WHERE (n.track_name = $1 AND n.artist_name = $2)
              OR ($3::text IS NOT NULL AND n.album_name = $3 AND n.artist_name = $2)
              OR n.artist_name = $2
           ORDER BY
             CASE
               WHEN n.track_name = $1 AND n.artist_name = $2 THEN 0
               WHEN $3::text IS NOT NULL AND n.album_name = $3 AND n.artist_name = $2 THEN 1
               ELSE 2
             END,
             n.listened_at_utc DESC
           LIMIT 24;`,
          [trackName, artistName, albumName]
        ),
        db.query<{ image_wide_url: string | null; image_url: string | null }>(
          `SELECT image_wide_url, image_url FROM artists
           WHERE LOWER(TRIM(canonical_name)) = LOWER(TRIM($1))
           LIMIT 3;`,
          [artistName]
        ),
      ]);
      return dedupeUrls([
        ...covRes.rows.map((r) => r.url || coverArtFromMbid(r.rel_mbid)),
        ...entRes.rows.flatMap((r) => [r.image_wide_url, r.image_url]),
      ]);
    };

    const fetchAlbumCovers = async (albumName: string, artistName: string): Promise<string[]> => {
      const [entRes, covRes] = await Promise.all([
        db.query<{ cover_art_url: string | null }>(
          `SELECT al.cover_art_url
           FROM albums al
           LEFT JOIN artists ar ON ar.id = al.artist_id
           WHERE LOWER(TRIM(al.title)) = LOWER(TRIM($1))
             AND LOWER(TRIM(COALESCE(ar.canonical_name, ''))) = LOWER(TRIM($2))
           LIMIT 3;`,
          [albumName, artistName]
        ),
        db.query<{ url: string | null; rel_mbid: string | null }>(
          `SELECT COALESCE(NULLIF(n.cover_art_url, ''), NULLIF(al.cover_art_url, '')) AS url,
                  ext.external_id AS rel_mbid
           ${buildNormalizedJoinSql()}
           LEFT JOIN external_entity_ids ext
             ON ext.provider = 'musicbrainz' AND ext.entity_type = 'release' AND ext.entity_uuid = n.album_id AND ext.is_primary = TRUE
           WHERE n.album_name = $1 AND n.artist_name = $2
           ORDER BY n.listened_at_utc DESC
           LIMIT 20;`,
          [albumName, artistName]
        ),
      ]);
      return dedupeUrls([
        ...entRes.rows.map((r) => r.cover_art_url),
        ...covRes.rows.map((r) => r.url || coverArtFromMbid(r.rel_mbid)),
      ]);
    };

    const fetchGenreCovers = async (genreName: string): Promise<string[]> => {
      const covRes = await db.query<{
        url: string | null;
        rel_mbid: string | null;
        image_wide_url: string | null;
        image_url: string | null;
      }>(
        `SELECT COALESCE(NULLIF(n.cover_art_url, ''), NULLIF(al.cover_art_url, '')) AS url,
                ext.external_id AS rel_mbid,
                ar.image_wide_url,
                ar.image_url
         ${buildNormalizedJoinSql()}
         LEFT JOIN external_entity_ids ext
           ON ext.provider = 'musicbrainz' AND ext.entity_type = 'release' AND ext.entity_uuid = n.album_id AND ext.is_primary = TRUE
         WHERE ${genreExpr} = $1
         ORDER BY n.listened_at_utc DESC
         LIMIT 24;`,
        [genreName]
      );
      return dedupeUrls([
        ...covRes.rows.map((r) => r.url || coverArtFromMbid(r.rel_mbid)),
        ...covRes.rows.flatMap((r) => [r.image_wide_url, r.image_url]),
      ]);
    };

    const [topArtistCovers, topTrackCovers, topAlbumCovers, topGenreCovers, recentMbids, dataStatus] =
      await Promise.all([
        topArtistRow ? fetchArtistImages(topArtistRow.name) : Promise.resolve([]),
        topTrackRow
          ? fetchTrackCovers(topTrackRow.name, topTrackRow.artist_name, topTrackRow.album_name)
          : Promise.resolve([]),
        topAlbumRow
          ? fetchAlbumCovers(topAlbumRow.name, topAlbumRow.artist_name)
          : Promise.resolve([]),
        topGenreRow ? fetchGenreCovers(topGenreRow.name) : Promise.resolve([]),
        this.loadMbidsForNormalizedRows(db, recentRes.rows),
        this.computeDataStatus(db, {
          settings: params.settings,
          latestJob: params.latestJob,
          zeroDays,
          missingDays,
        }),
      ]);

    return {
      timeScope: { preset, startDate: startDayIso, endDate: endDayIso },
      totals: {
        scrobbles: total,
        uniqueArtists: Number(tRow?.unique_artists ?? 0),
        uniqueAlbums: Number(tRow?.unique_albums ?? 0),
        uniqueTracks: Number(tRow?.unique_tracks ?? 0),
        listeningDays: Number(tRow?.listening_days ?? 0),
      },
      listeningActivity,
      activeHours,
      topArtist: topArtistRow
        ? {
            name: topArtistRow.name,
            count: Number(topArtistRow.cnt),
            share: total > 0 ? Number(((Number(topArtistRow.cnt) / total) * 100).toFixed(1)) : 0,
            uniqueTracks: Number(topArtistRow.unique_tracks),
            metadataStatus: topArtistRow.status,
            coverArtUrl: topArtistCovers[0] ?? null,
            coverArtFallbacks: topArtistCovers.slice(1),
          }
        : null,
      topTrack: topTrackRow
        ? {
            name: topTrackRow.name,
            artistName: topTrackRow.artist_name,
            count: Number(topTrackRow.cnt),
            share: total > 0 ? Number(((Number(topTrackRow.cnt) / total) * 100).toFixed(1)) : 0,
            metadataStatus: topTrackRow.status,
            coverArtUrl: topTrackCovers[0] ?? null,
            coverArtFallbacks: topTrackCovers.slice(1),
          }
        : null,
      topAlbum: topAlbumRow
        ? {
            name: topAlbumRow.name,
            artistName: topAlbumRow.artist_name,
            count: Number(topAlbumRow.cnt),
            share: total > 0 ? Number(((Number(topAlbumRow.cnt) / total) * 100).toFixed(1)) : 0,
            metadataStatus: topAlbumRow.status,
            coverArtUrl: topAlbumCovers[0] ?? null,
            coverArtFallbacks: topAlbumCovers.slice(1),
          }
        : null,
      topGenre: topGenreRow
        ? {
            name: topGenreRow.name,
            count: Number(topGenreRow.cnt),
            share: total > 0 ? Number(((Number(topGenreRow.cnt) / total) * 100).toFixed(1)) : 0,
            uniqueArtists: Number(topGenreRow.unique_artists),
            coverArtUrl: topGenreCovers[0] ?? null,
            coverArtFallbacks: topGenreCovers.slice(1),
          }
        : null,
      recentListening: recentRes.rows.map((r) => mapNormalizedRow(r, recentMbids)),
      dataStatus,
    };
  }

  public async executeDataQuery(
    db: DbQueryable,
    config: DataQueryConfig
  ): Promise<DataQueryResult> {
    const boundsMeta = await this.getMinMaxListenedAt(db);
    const { start, end, startDayIso, endDayIso, timeZone } = resolveSqlTimeBounds(
      config.timeScope.preset,
      boundsMeta.minAt,
      config.timeScope.startDate,
      config.timeScope.endDate,
      config.timeZone
    );
    const startIso = start.toISOString();
    const endIso = end.toISOString();
    const earliestTs = boundsMeta.minAt ? Date.parse(boundsMeta.minAt) : null;
    const warnings: string[] = [];

    const filterParams: unknown[] = [startIso, endIso];
    const whereClauses: string[] = [
      `n.listened_at_utc >= $1::timestamptz`,
      `n.listened_at_utc <= $2::timestamptz`,
      ...buildFilterWhereClauses(config.filters ?? [], filterParams),
    ];
    const whereSql = whereClauses.join(' AND ');

    const tzParams: unknown[] = [...filterParams, timeZone];
    const tzParam = `$${tzParams.length}::text`;
    const primary = dimensionSqlExpr(config.dimension, tzParam);
    const secDim = config.secondaryDimension || (config.dimension === 'artist' ? 'album' : 'artist');
    const secondary = dimensionSqlExpr(secDim, tzParam);
    const needsTzInPairs = config.dimension.startsWith('time_') || secDim.startsWith('time_');
    const pairParams = needsTzInPairs ? tzParams : filterParams;

    const relYearExpr = `COALESCE(n.release_year, al.release_year)`;
    const mainGenreExpr = `NULLIF(COALESCE(n.main_genre_name, al.main_genre_name, ar.main_genre_name), '')`;
    const areaExpr = `NULLIF(COALESCE(n.area_name, ar.area_name, ar.country_code), '')`;
    const coverArtAggSql =
      config.dimension === 'artist'
        ? `COALESCE(MAX(NULLIF(ar.image_url, '')), MAX(NULLIF(ar.image_wide_url, '')), MAX(NULLIF(al.cover_art_url, '')), MAX(NULLIF(n.cover_art_url, '')))`
        : config.dimension === 'album'
        ? `COALESCE(MAX(NULLIF(al.cover_art_url, '')), MAX(NULLIF(n.cover_art_url, '')))`
        : config.dimension === 'track'
        ? `COALESCE(MAX(NULLIF(n.cover_art_url, '')), MAX(NULLIF(al.cover_art_url, '')))`
        : `NULL::text`;
    const countryCodeAggSql =
      config.dimension === 'area' ? `MAX(NULLIF(ar.country_code, ''))` : `NULL::text`;

    const [summaryRes, bucketRes, dailyBucketRes, linkRes, treeRes] = await Promise.all([
      db.query<{
        matched_scrobbles: string | number;
        unique_artists: string | number;
        unique_albums: string | number;
        unique_tracks: string | number;
        unavailable_count: string | number;
        unprocessed_count: string | number;
        error_count: string | number;
      }>(
        `SELECT
           COUNT(*)::int AS matched_scrobbles,
           COUNT(DISTINCT n.artist_name)::int AS unique_artists,
           COUNT(DISTINCT NULLIF(n.album_name, ''))::int AS unique_albums,
           COUNT(DISTINCT n.track_name)::int AS unique_tracks,
           COUNT(*) FILTER (WHERE n.metadata_status = 'Unavailable')::int AS unavailable_count,
           COUNT(*) FILTER (WHERE n.processing_status = 'Unprocessed')::int AS unprocessed_count,
           COUNT(*) FILTER (WHERE n.processing_status = 'Error' OR n.metadata_status = 'Error')::int AS error_count
         ${buildNormalizedJoinSql()}
         WHERE ${whereSql};`,
        filterParams
      ),
      db.query<{
        b_key: string;
        b_label: string;
        raw_count: string | number;
        unique_artists: string | number;
        unique_albums: string | number;
        unique_tracks: string | number;
        unique_genres: string | number;
        unique_areas: string | number;
        listening_days: string | number;
        avg_release_year: string | number | null;
        dominant_decade: string | number | null;
        meta_status: MetadataStatus | null;
        cover_art_url: string | null;
        country_code: string | null;
      }>(
        `SELECT
           ${primary.keyExpr} AS b_key,
           ${primary.labelExpr} AS b_label,
           COUNT(*)::int AS raw_count,
           COUNT(DISTINCT n.artist_name)::int AS unique_artists,
           COUNT(DISTINCT NULLIF(n.album_name, ''))::int AS unique_albums,
           COUNT(DISTINCT n.track_name)::int AS unique_tracks,
           COUNT(DISTINCT ${mainGenreExpr})::int AS unique_genres,
           COUNT(DISTINCT ${areaExpr})::int AS unique_areas,
           COUNT(DISTINCT TO_CHAR((n.listened_at_utc AT TIME ZONE ${tzParam})::date, 'YYYY-MM-DD'))::int AS listening_days,
           ROUND(AVG(${relYearExpr}))::int AS avg_release_year,
           MODE() WITHIN GROUP (ORDER BY (FLOOR(${relYearExpr} / 10.0)::int * 10)) AS dominant_decade,
           MIN(n.metadata_status) AS meta_status,
           ${coverArtAggSql} AS cover_art_url,
           ${countryCodeAggSql} AS country_code
         ${buildNormalizedJoinSql()}
         WHERE ${whereSql}
         GROUP BY 1, 2;`,
        tzParams
      ),
      db.query<{
        b_key: string;
        day_cnt: string | number;
        day_artists: string | number;
        day_albums: string | number;
        day_tracks: string | number;
        day_genres: string | number;
        day_areas: string | number;
        day_avg_year: string | number | null;
        day_decade: string | number | null;
      }>(
        `SELECT
           ${primary.keyExpr} AS b_key,
           COUNT(*)::int AS day_cnt,
           COUNT(DISTINCT n.artist_name)::int AS day_artists,
           COUNT(DISTINCT NULLIF(n.album_name, ''))::int AS day_albums,
           COUNT(DISTINCT n.track_name)::int AS day_tracks,
           COUNT(DISTINCT ${mainGenreExpr})::int AS day_genres,
           COUNT(DISTINCT ${areaExpr})::int AS day_areas,
           ROUND(AVG(${relYearExpr}))::int AS day_avg_year,
           MODE() WITHIN GROUP (ORDER BY (FLOOR(${relYearExpr} / 10.0)::int * 10)) AS day_decade
         ${buildNormalizedJoinSql()}
         WHERE ${whereSql}
         GROUP BY 1, TO_CHAR((n.listened_at_utc AT TIME ZONE ${tzParam})::date, 'YYYY-MM-DD');`,
        tzParams
      ),
      db.query<{ src: string; tgt: string; cnt: string | number }>(
        `SELECT
           ${primary.labelExpr} AS src,
           ${secondary.labelExpr} AS tgt,
           COUNT(*)::int AS cnt
         ${buildNormalizedJoinSql()}
         WHERE ${whereSql}
           AND ${primary.labelExpr} <> ${secondary.labelExpr}
         GROUP BY 1, 2
         ORDER BY cnt DESC, src ASC, tgt ASC
         LIMIT 28;`,
        pairParams
      ),
      db.query<{ src: string; tgt: string; cnt: string | number }>(
        `WITH pair_counts AS (
           SELECT
             ${primary.labelExpr} AS src,
             ${secondary.labelExpr} AS tgt,
             COUNT(*)::int AS cnt
           ${buildNormalizedJoinSql()}
           WHERE ${whereSql}
           GROUP BY 1, 2
         ),
         top_parents AS (
           SELECT src, SUM(cnt)::int AS parent_total
           FROM pair_counts
           GROUP BY src
           ORDER BY parent_total DESC, src ASC
           LIMIT 8
         ),
         ranked_children AS (
           SELECT
             pc.src,
             pc.tgt,
             pc.cnt,
             tp.parent_total,
             ROW_NUMBER() OVER (PARTITION BY pc.src ORDER BY pc.cnt DESC, pc.tgt ASC) AS rn
           FROM pair_counts pc
           INNER JOIN top_parents tp ON tp.src = pc.src
         )
         SELECT src, tgt, cnt
         FROM ranked_children
         WHERE rn <= 6
         ORDER BY parent_total DESC, src ASC, cnt DESC, tgt ASC;`,
        pairParams
      ),
    ]);

    const sRow = summaryRes.rows[0];
    const totalMatched = Number(sRow?.matched_scrobbles ?? 0);

    interface DailyAgg {
      count: number;
      artists: number;
      albums: number;
      tracks: number;
      genres: number;
      areas: number;
      avgYear: number;
      decade: number;
    }

    const dailyMap = new Map<string, DailyAgg[]>();
    for (const d of dailyBucketRes.rows) {
      let arr = dailyMap.get(d.b_key);
      if (!arr) {
        arr = [];
        dailyMap.set(d.b_key, arr);
      }
      arr.push({
        count: Number(d.day_cnt),
        artists: Number(d.day_artists),
        albums: Number(d.day_albums),
        tracks: Number(d.day_tracks),
        genres: Number(d.day_genres),
        areas: Number(d.day_areas),
        avgYear: d.day_avg_year ? Number(d.day_avg_year) : 0,
        decade: d.day_decade ? Number(d.day_decade) : 0,
      });
    }

    interface BucketEntry {
      key: string;
      label: string;
      colorKey: string;
      rawCount: number;
      uniqueArtists: number;
      uniqueAlbums: number;
      uniqueTracks: number;
      uniqueGenres: number;
      uniqueAreas: number;
      listeningDays: number;
      avgReleaseYear: number;
      dominantDecade: number;
      metaStatus?: MetadataStatus;
      coverArtUrl: string | null;
      countryCode: string | null;
      dailyVals: number[];
      dailyStats: DailyAgg[];
    }

    const bucketMap = new Map<string, BucketEntry>();
    const ensureBucket = (key: string, label: string): BucketEntry => {
      let entry = bucketMap.get(key);
      if (!entry) {
        entry = {
          key,
          label,
          colorKey: buildFallbackColorKey(config.dimension, key, label),
          rawCount: 0,
          uniqueArtists: 0,
          uniqueAlbums: 0,
          uniqueTracks: 0,
          uniqueGenres: 0,
          uniqueAreas: 0,
          listeningDays: 0,
          avgReleaseYear: 0,
          dominantDecade: 0,
          coverArtUrl: null,
          countryCode: null,
          dailyVals: [],
          dailyStats: [],
        };
        bucketMap.set(key, entry);
      }
      return entry;
    };

    if (config.dimension === 'time_hour') {
      for (let h = 0; h < 24; h++) {
        const k = pad2(h);
        ensureBucket(k, `${k}:00`);
      }
    } else if (config.dimension === 'time_day') {
      const maxDays = config.timeScope.preset === 'all' ? 36500 : 3650;
      for (const iso of enumerateCalendarDays(startDayIso, endDayIso, maxDays)) {
        ensureBucket(iso, iso);
      }
    }

    for (const row of bucketRes.rows) {
      const e = ensureBucket(row.b_key, row.b_label);
      e.rawCount = Number(row.raw_count);
      e.uniqueArtists = Number(row.unique_artists);
      e.uniqueAlbums = Number(row.unique_albums);
      e.uniqueTracks = Number(row.unique_tracks);
      e.uniqueGenres = Number(row.unique_genres);
      e.uniqueAreas = Number(row.unique_areas);
      e.listeningDays = Number(row.listening_days);
      e.avgReleaseYear = row.avg_release_year ? Number(row.avg_release_year) : 0;
      e.dominantDecade = row.dominant_decade ? Number(row.dominant_decade) : 0;
      e.metaStatus = row.meta_status ?? undefined;
      e.coverArtUrl = row.cover_art_url ?? null;
      e.countryCode = row.country_code ?? null;
      e.dailyStats = dailyMap.get(row.b_key) ?? [];
      e.dailyVals = e.dailyStats.map((d) => d.count).sort((a, b) => a - b);
    }

    const getDailyMetricValues = (b: BucketEntry): number[] => {
      switch (config.metric) {
        case 'total_scrobbles':
          return b.dailyStats.map((d) => d.count);
        case 'unique_artists':
          return b.dailyStats.map((d) => d.artists);
        case 'unique_albums':
          return b.dailyStats.map((d) => d.albums);
        case 'unique_tracks':
          return b.dailyStats.map((d) => d.tracks);
        case 'unique_genres':
          return b.dailyStats.map((d) => d.genres);
        case 'unique_areas':
          return b.dailyStats.map((d) => d.areas);
        case 'listening_days':
          return b.dailyStats.map(() => 1);
        case 'listening_frequency':
          return b.dailyStats.map((d) => d.count);
        case 'avg_release_year':
          return b.dailyStats.map((d) => d.avgYear);
        case 'decade':
          return b.dailyStats.map((d) => d.decade);
        case 'share_percent':
          return [];
      }
    };

    const computeMetricValue = (b: BucketEntry): number => {
      const baseMetric = (() => {
        switch (config.metric) {
          case 'total_scrobbles':
            return b.rawCount;
          case 'unique_artists':
            return b.uniqueArtists;
          case 'unique_albums':
            return b.uniqueAlbums;
          case 'unique_tracks':
            return b.uniqueTracks;
          case 'unique_genres':
            return b.uniqueGenres;
          case 'unique_areas':
            return b.uniqueAreas;
          case 'listening_days':
            return b.listeningDays;
          case 'listening_frequency':
            return b.listeningDays > 0 ? Number((b.rawCount / b.listeningDays).toFixed(2)) : 0;
          case 'share_percent':
            return totalMatched > 0 ? Number(((b.rawCount / totalMatched) * 100).toFixed(2)) : 0;
          case 'avg_release_year':
            return b.avgReleaseYear;
          case 'decade':
            return b.dominantDecade;
        }
      })();

      if (config.aggregation === 'count') return b.rawCount;
      if (config.aggregation === 'distinct_count') return b.listeningDays;
      const dailyVals = getDailyMetricValues(b);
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

    const entries = Array.from(bucketMap.values());
    let rows: QueryDataPoint[] = entries.map((b) => {
      const value = computeMetricValue(b);
      const isZero = b.rawCount === 0;
      const isDayBeforeData =
        config.dimension === 'time_day' &&
        isZero &&
        (earliestTs === null || new Date(`${b.key}T23:59:59Z`).getTime() < earliestTs);

      const secondaryLabel =
        config.metric === 'decade'
          ? b.dominantDecade > 0
            ? `${b.dominantDecade}s`
            : 'Release year unavailable'
          : config.metric === 'avg_release_year'
          ? value > 0
            ? `Avg year ${value}`
            : 'Release year unavailable'
          : `${b.uniqueTracks} unique tracks`;

      return {
        key: b.key,
        label: b.label,
        colorKey: b.colorKey,
        value,
        rawCount: b.rawCount,
        share: totalMatched > 0 ? Number(((b.rawCount / totalMatched) * 100).toFixed(1)) : 0,
        secondaryValue: b.uniqueTracks,
        secondaryLabel,
        isZero: isZero && !isDayBeforeData,
        isMissing: isDayBeforeData || b.key === '__unavailable__',
        metadataStatus: b.metaStatus,
        extra: {
          uniqueArtists: b.uniqueArtists,
          uniqueAlbums: b.uniqueAlbums,
          uniqueTracks: b.uniqueTracks,
          uniqueGenres: b.uniqueGenres,
          uniqueAreas: b.uniqueAreas,
          listeningDays: b.listeningDays,
          ...(b.coverArtUrl ? { coverArtUrl: b.coverArtUrl } : {}),
          ...(b.countryCode ? { countryCode: b.countryCode } : {}),
        },
      };
    });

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
      if (rows.length > 0) {
        warnings.push(
          'Difference transformation compares each row to the previous ordered bucket; verify sort order.'
        );
      }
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

    const links: FlowLink[] = linkRes.rows.map((l) => ({
      source: l.src,
      target: l.tgt,
      sourceColorKey: buildFallbackColorKey(config.dimension, l.src, l.src),
      targetColorKey: buildFallbackColorKey(secDim, l.tgt, l.tgt),
      value: Number(l.cnt),
    }));

    const parentMap = new Map<string, { total: number; children: HierarchyNode[] }>();
    for (const row of treeRes.rows) {
      let p = parentMap.get(row.src);
      if (!p) {
        p = { total: 0, children: [] };
        parentMap.set(row.src, p);
      }
      const cVal = Number(row.cnt);
      p.total += cVal;
      p.children.push({
        name: row.tgt,
        colorKey: buildFallbackColorKey(secDim, row.tgt, row.tgt),
        value: cVal,
      });
    }
    const hierarchy: HierarchyNode = {
      name: 'Listening Scope',
      colorKey: 'scope:root',
      value: totalMatched,
      children: Array.from(parentMap.entries()).map(([name, info]) => ({
        name,
        colorKey: buildFallbackColorKey(config.dimension, name, name),
        value: info.total,
        children: info.children,
      })),
    };

    const nonEmptySorted = entries
      .filter((b) => b.rawCount > 0)
      .sort((a, b) => b.rawCount - a.rawCount);

    const distributions: DistributionStat[] = nonEmptySorted.slice(0, 8).map((b) => ({
      category: b.label,
      colorKey: b.colorKey,
      values: b.dailyVals,
      min: b.dailyVals[0] ?? 0,
      q1: quantile(b.dailyVals, 0.25),
      median: quantile(b.dailyVals, 0.5),
      q3: quantile(b.dailyVals, 0.75),
      max: b.dailyVals[b.dailyVals.length - 1] ?? 0,
    }));

    const topBuckets = nonEmptySorted.slice(0, 6);
    const maxScrobbles = Math.max(1, ...topBuckets.map((b) => b.rawCount));
    const maxTracks = Math.max(1, ...topBuckets.map((b) => b.uniqueTracks));
    const maxAlbums = Math.max(1, ...topBuckets.map((b) => b.uniqueAlbums));
    const maxDays = Math.max(1, ...topBuckets.map((b) => b.listeningDays));

    const multidimensional: MultidimensionalSeries[] = topBuckets.map((b) => ({
      label: b.label,
      colorKey: b.colorKey,
      axes: [
        { axis: 'Scrobbles', value: Number(((b.rawCount / maxScrobbles) * 100).toFixed(1)) },
        { axis: 'Unique Tracks', value: Number(((b.uniqueTracks / maxTracks) * 100).toFixed(1)) },
        { axis: 'Unique Albums', value: Number(((b.uniqueAlbums / maxAlbums) * 100).toFixed(1)) },
        { axis: 'Active Days', value: Number(((b.listeningDays / maxDays) * 100).toFixed(1)) },
        {
          axis: 'Frequency',
          value: Number(
            Math.min(100, (b.rawCount / Math.max(1, b.listeningDays) / 10) * 100).toFixed(1)
          ),
        },
      ],
    }));

    return {
      rows,
      links,
      hierarchy,
      distributions,
      multidimensional,
      summary: {
        totalScrobbles: boundsMeta.total,
        matchedScrobbles: totalMatched,
        uniqueArtists: Number(sRow?.unique_artists ?? 0),
        uniqueAlbums: Number(sRow?.unique_albums ?? 0),
        uniqueTracks: Number(sRow?.unique_tracks ?? 0),
        zeroCount: rows.filter((r) => r.isZero).length,
        missingCount: rows.filter((r) => r.isMissing).length,
        unavailableCount: Number(sRow?.unavailable_count ?? 0),
        unprocessedCount: Number(sRow?.unprocessed_count ?? 0),
        errorCount: Number(sRow?.error_count ?? 0),
        dateRange: { start: startDayIso, end: endDayIso },
        metricLabel: config.metric.replace(/_/g, ' '),
        dimensionLabel: config.dimension.replace(/_/g, ' '),
        integrityNote: 'Scrobble counts reflect discrete playback events, not listening duration.',
      },
      warnings,
    };
  }

  public async getBookletAvailablePeriods(
    db: DbQueryable,
    now: Date = new Date()
  ): Promise<BookletAvailablePeriodsResponse> {
    const nowParts = getMakassarZonedParts(now);
    const [bounds, yearsRes] = await Promise.all([
      this.getMinMaxListenedAt(db),
      db.query<{ yr: string | number; iso_yr: string | number }>(
        `SELECT DISTINCT
           EXTRACT(YEAR FROM (listened_at_utc AT TIME ZONE $1))::int AS yr,
           EXTRACT(ISOYEAR FROM (listened_at_utc AT TIME ZONE $1))::int AS iso_yr
         FROM normalized_scrobbles;`,
        [BOOKLET_TIMEZONE]
      ),
    ]);

    const yearSet = new Set<number>([nowParts.year, nowParts.isoYear]);
    for (const row of yearsRes.rows) {
      const yr = Number(row.yr);
      const isoYr = Number(row.iso_yr);
      if (Number.isFinite(yr)) yearSet.add(yr);
      if (Number.isFinite(isoYr)) yearSet.add(isoYr);
    }
    const years = Array.from(yearSet).sort((a, b) => b - a);
    const weeksInYear: Record<number, 52 | 53> = {};
    for (const y of years) {
      weeksInYear[y] = getIsoWeeksInYear(y);
    }

    return {
      timezone: BOOKLET_TIMEZONE,
      years,
      defaultYear: nowParts.year,
      currentCalendarYear: nowParts.year,
      currentMonth: nowParts.month,
      currentIsoYear: nowParts.isoYear,
      currentIsoWeek: nowParts.isoWeek,
      weeksInYear,
      earliestScrobbleAtUtc: bounds.minAt,
      latestScrobbleAtUtc: bounds.maxAt,
      totalNormalizedScrobbles: bounds.total,
    };
  }

  public async getBookletWindowData(
    db: DbQueryable,
    period: BookletPeriodMetadata,
    previousPeriod: BookletPeriodMetadata
  ): Promise<{
    periodScrobbles: NormalizedScrobble[];
    previousScrobbles: NormalizedScrobble[];
    priorKnownArtists: Set<string>;
    artists: ArtistEntity[];
    albums: AlbumEntity[];
  }> {
    const [periodRes, prevRes, priorArtistsRes] = await Promise.all([
      db.query<NormalizedScrobbleRow>(
        `SELECT * FROM normalized_scrobbles
         WHERE listened_at_utc >= $1::timestamptz
           AND listened_at_utc < $2::timestamptz
         ORDER BY listened_at_utc DESC;`,
        [period.startUtc, period.endUtcExclusive]
      ),
      db.query<NormalizedScrobbleRow>(
        `SELECT * FROM normalized_scrobbles
         WHERE listened_at_utc >= $1::timestamptz
           AND listened_at_utc < $2::timestamptz
         ORDER BY listened_at_utc DESC;`,
        [previousPeriod.startUtc, previousPeriod.endUtcExclusive]
      ),
      db.query<{ artist_key: string }>(
        `SELECT DISTINCT LOWER(TRIM(artist_name)) AS artist_key
         FROM normalized_scrobbles
         WHERE listened_at_utc < $1::timestamptz;`,
        [period.startUtc]
      ),
    ]);

    const allWindowRows = [...periodRes.rows, ...prevRes.rows];
    const artistIds = Array.from(
      new Set(allWindowRows.map((r) => r.artist_id).filter((id): id is string => Boolean(id)))
    );
    const artistNames = Array.from(
      new Set(allWindowRows.map((r) => r.artist_name.trim().toLowerCase()).filter(Boolean))
    );
    const albumIds = Array.from(
      new Set(allWindowRows.map((r) => r.album_id).filter((id): id is string => Boolean(id)))
    );
    const albumTitles = Array.from(
      new Set(
        allWindowRows
          .map((r) => (r.album_name ? r.album_name.trim().toLowerCase() : ''))
          .filter(Boolean)
      )
    );

    const [mbids, artistRowsRes, albumRowsRes] = await Promise.all([
      this.loadMbidsForNormalizedRows(db, allWindowRows),
      artistIds.length > 0 || artistNames.length > 0
        ? db.query<ArtistRow>(
            `SELECT * FROM artists
             WHERE ($1::uuid[] <> '{}' AND id = ANY($1::uuid[]))
                OR ($2::text[] <> '{}' AND LOWER(TRIM(canonical_name)) = ANY($2::text[]));`,
            [artistIds, artistNames]
          )
        : Promise.resolve({ rows: [] as ArtistRow[] }),
      albumIds.length > 0 || albumTitles.length > 0
        ? db.query<AlbumRow>(
            `SELECT * FROM albums
             WHERE ($1::uuid[] <> '{}' AND id = ANY($1::uuid[]))
                OR ($2::text[] <> '{}' AND LOWER(TRIM(title)) = ANY($2::text[]));`,
            [albumIds, albumTitles]
          )
        : Promise.resolve({ rows: [] as AlbumRow[] }),
    ]);

    const artists: ArtistEntity[] = artistRowsRes.rows.map((a) => ({
      id: a.id,
      name: a.canonical_name,
      mbid: mbids.get(`artist:${a.id}`) ?? null,
      metadataStatus: a.metadata_status,
      country: a.country_code,
      area: a.area_name,
      mainGenre: a.main_genre_name,
      subGenre: a.sub_genre_name,
      tags: a.tags ?? [],
      imageUrl: a.image_url,
      imageWideUrl: a.image_wide_url,
      imageCheckedAt: a.image_checked_at ? toIsoFast(a.image_checked_at) : null,
    }));

    const albums: AlbumEntity[] = albumRowsRes.rows.map((al) => ({
      id: al.id,
      title: al.title,
      artistId: al.artist_id,
      mbid: mbids.get(`release:${al.id}`) ?? null,
      metadataStatus: al.metadata_status,
      releaseYear: al.release_year,
      mainGenre: al.main_genre_name,
      subGenre: al.sub_genre_name,
      coverArtUrl: al.cover_art_url,
      coverArtCheckedAt: al.cover_art_checked_at ? toIsoFast(al.cover_art_checked_at) : null,
    }));

    return {
      periodScrobbles: periodRes.rows.map((r) => mapNormalizedRow(r, mbids)),
      previousScrobbles: prevRes.rows.map((r) => mapNormalizedRow(r, mbids)),
      priorKnownArtists: new Set(priorArtistsRes.rows.map((r) => r.artist_key)),
      artists,
      albums,
    };
  }

  /**
   * Normalized-only source adapter query for Continuity Flow (CON-CF-018).
   * Never reads raw_scrobbles or raw provider payloads.
   */
  public async getContinuityFlowData(
    db: DbQueryable,
    req: ContinuityFlowRequest
  ): Promise<ContinuityFlowDataset> {
    const dimDefs: Record<ContinuityFlowDimensionId, ContinuityFlowDimensionDefinition> = {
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
    const metricDefs: Record<ContinuityFlowMetricId, ContinuityFlowMetricDefinition> = {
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

    const timeZone = safeSqlTimeZone(req.timeZone);
    const metricDef = metricDefs[req.metric];
    const sortedPeriods = [...req.periods].sort((a, b) => a.order - b.order);
    const globalStartUtc = sortedPeriods[0].startUtc;
    const globalEndUtc = sortedPeriods[sortedPeriods.length - 1].endUtcExclusive;

    const filterParams: unknown[] = [globalStartUtc, globalEndUtc];
    const filterClauses = buildFilterWhereClauses(req.filters ?? [], filterParams);
    const extraWhere = filterClauses.length > 0 ? `AND ${filterClauses.join(' AND ')}` : '';

    // Single parameterized SELECT from normalized_scrobbles joined with entity tables
    interface CfNormRow {
      [key: string]: unknown;
      listened_at_utc: string | Date;
      source_id: string;
      artist_id: string | null;
      album_id: string | null;
      track_id: string | null;
      artist_name: string;
      album_name: string | null;
      track_name: string;
      metadata_status: MetadataStatus;
      release_year: number | null;
      main_genre_name: string | null;
      sub_genre_name: string | null;
      area_name: string | null;
      day_key: string;
    }
    const tzParamIdx = filterParams.push(timeZone);
    const rowsRes = await db.query<CfNormRow>(
      `SELECT
         n.listened_at_utc,
         n.source_id,
         n.artist_id,
         n.album_id,
         n.track_id,
         n.artist_name,
         n.album_name,
         n.track_name,
         n.metadata_status,
         COALESCE(n.release_year, al.release_year) AS release_year,
         NULLIF(COALESCE(n.main_genre_name, al.main_genre_name, ar.main_genre_name), '') AS main_genre_name,
         NULLIF(COALESCE(n.sub_genre_name, al.sub_genre_name, ar.sub_genre_name), '') AS sub_genre_name,
         NULLIF(COALESCE(n.area_name, ar.area_name, ar.country_code), '') AS area_name,
         TO_CHAR(n.listened_at_utc AT TIME ZONE $${tzParamIdx}, 'YYYY-MM-DD') AS day_key
       FROM normalized_scrobbles n
       LEFT JOIN artists ar ON ar.id = n.artist_id
       LEFT JOIN albums al ON al.id = n.album_id
       WHERE n.listened_at_utc >= $1::timestamptz
         AND n.listened_at_utc < $2::timestamptz
         ${extraWhere};`,
      filterParams
    );

    const periodRanges = sortedPeriods.map((p) => ({
      ...p,
      startMs: Date.parse(p.startUtc),
      endMs: Date.parse(p.endUtcExclusive),
      count: 0,
    }));

    const entityMap = new Map<string, ContinuityFlowEntity>();
    type AggBucket = {
      rawCount: number;
      uniqueTracks: Set<string>;
      uniqueAlbums: Set<string>;
      uniqueArtists: Set<string>;
      uniqueDays: Set<string>;
    };
    const obsBuckets = new Map<
      string,
      AggBucket & { periodId: string; dimensionId: string; identityKey: string; displayLabel: string }
    >();
    const relBuckets = new Map<
      string,
      AggBucket & {
        periodId: string;
        relationType: string;
        sourceDimensionId: string;
        sourceIdentityKey: string;
        targetDimensionId: string;
        targetIdentityKey: string;
      }
    >();

    const extractDim = (row: CfNormRow, dim: ContinuityFlowDimensionId) => {
      switch (dim) {
        case 'artist': {
          const label = (row.artist_name || '').trim();
          if (!label) return null;
          const stableId = row.artist_id || null;
          return {
            identityKey: stableId
              ? `artist:id:${normalizeIdentityText(stableId)}`
              : `artist:name:${normalizeIdentityText(label)}`,
            stableId,
            displayLabel: label,
          };
        }
        case 'album': {
          const label = (row.album_name || '').trim();
          if (!label) return null;
          const stableId = row.album_id || null;
          const artistNorm = normalizeIdentityText(row.artist_name || '');
          return {
            identityKey: stableId
              ? `album:id:${normalizeIdentityText(stableId)}`
              : `album:name:${artistNorm}::${normalizeIdentityText(label)}`,
            stableId,
            displayLabel: label,
          };
        }
        case 'track': {
          const label = (row.track_name || '').trim();
          if (!label) return null;
          const stableId = row.track_id || null;
          const artistNorm = normalizeIdentityText(row.artist_name || '');
          return {
            identityKey: stableId
              ? `track:id:${normalizeIdentityText(stableId)}`
              : `track:name:${artistNorm}::${normalizeIdentityText(label)}`,
            stableId,
            displayLabel: label,
          };
        }
        case 'genre_main': {
          const label = (row.main_genre_name || '').trim();
          if (!label) return null;
          return {
            identityKey: `genre_main:name:${normalizeIdentityText(label)}`,
            stableId: null,
            displayLabel: label,
          };
        }
        case 'genre_sub': {
          const label = (row.sub_genre_name || '').trim();
          if (!label) return null;
          return {
            identityKey: `genre_sub:name:${normalizeIdentityText(label)}`,
            stableId: null,
            displayLabel: label,
          };
        }
        case 'area': {
          const label = (row.area_name || '').trim();
          if (!label) return null;
          return {
            identityKey: `area:name:${normalizeIdentityText(label)}`,
            stableId: null,
            displayLabel: label,
          };
        }
        case 'release_year': {
          if (!row.release_year) return null;
          const label = String(row.release_year);
          return { identityKey: `release_year:name:${label}`, stableId: null, displayLabel: label };
        }
        case 'release_decade': {
          if (!row.release_year) return null;
          const label = `${Math.floor(row.release_year / 10) * 10}s`;
          return { identityKey: `release_decade:name:${label}`, stableId: null, displayLabel: label };
        }
        case 'source': {
          const label = row.source_id || 'unknown';
          return {
            identityKey: `source:name:${normalizeIdentityText(label)}`,
            stableId: null,
            displayLabel: label,
          };
        }
        case 'metadata_status': {
          const label = row.metadata_status || 'Pending';
          return {
            identityKey: `metadata_status:name:${normalizeIdentityText(label)}`,
            stableId: null,
            displayLabel: label,
          };
        }
      }
    };

    let totalMatched = 0;
    for (const row of rowsRes.rows) {
      const tsMs = new Date(row.listened_at_utc).getTime();
      if (!Number.isFinite(tsMs)) continue;
      const period = periodRanges.find((p) => tsMs >= p.startMs && tsMs < p.endMs);
      if (!period) continue;

      period.count += 1;
      totalMatched += 1;
      const trackKey =
        row.track_id || `${normalizeIdentityText(row.artist_name)}::${normalizeIdentityText(row.track_name)}`;
      const albumKey =
        row.album_id ||
        (row.album_name
          ? `${normalizeIdentityText(row.artist_name)}::${normalizeIdentityText(row.album_name)}`
          : '');
      const artistKey = row.artist_id || normalizeIdentityText(row.artist_name);

      const perDim = new Map<ContinuityFlowDimensionId, { identityKey: string; displayLabel: string }>();
      for (const dim of req.dimensions) {
        const ext = extractDim(row, dim);
        if (!ext) continue;
        perDim.set(dim, { identityKey: ext.identityKey, displayLabel: ext.displayLabel });
        if (!entityMap.has(ext.identityKey)) {
          entityMap.set(ext.identityKey, {
            identityKey: ext.identityKey,
            dimensionId: dim,
            sourceId: row.source_id || 'normalized',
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
        if (row.day_key) bucket.uniqueDays.add(row.day_key);
      }

      for (const rel of req.relations) {
        const src = perDim.get(rel.sourceDimensionId);
        const tgt = perDim.get(rel.targetDimensionId);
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
        if (row.day_key) rb.uniqueDays.add(row.day_key);
      }
    }

    const pickVal = (agg: AggBucket): number => {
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
      metricValue: pickVal(b),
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
        relationValue: pickVal(rb),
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
      dimensions: req.dimensions.map((d) => dimDefs[d]),
      periods,
      entities: Array.from(entityMap.values()),
      observations,
      relations,
      warnings,
      dataAvailability: totalMatched > 0 ? 'available' : 'empty',
      totalNormalizedScrobblesInScope: totalMatched,
    };
  }
}
