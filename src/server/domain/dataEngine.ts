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
  ScrobbleSortColumn,
  ScrobbleSortDirection,
  SourceType,
  TimePreset,
} from '../../shared/types.ts';
import { store } from '../persistence/store.ts';
import { deriveMainAndSubGenre } from './genreClassifier.ts';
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

function safeTimeZone(tz?: string): string {
  if (!tz) return 'UTC';
  try {
    Intl.DateTimeFormat('en-US', { timeZone: tz });
    return tz;
  } catch {
    return 'UTC';
  }
}

function getZonedParts(date: Date, timeZone: string): {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
  dayIso: string;
  monthIso: string;
} {
  const fmt = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  });
  const map: Record<string, string> = {};
  for (const p of fmt.formatToParts(date)) {
    map[p.type] = p.value;
  }
  const year = Number(map.year);
  const month = Number(map.month);
  const day = Number(map.day);
  const hour = Number(map.hour) % 24;
  const minute = Number(map.minute);
  const second = Number(map.second);
  return {
    year,
    month,
    day,
    hour,
    minute,
    second,
    dayIso: `${map.year}-${map.month}-${map.day}`,
    monthIso: `${map.year}-${map.month}`,
  };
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
    const minTs = Math.min(...all.map((s) => new Date(s.listenedAtUtc).getTime()));
    const minIso = getZonedParts(new Date(minTs), timeZone).dayIso;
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

function resolveScrobbleDimensions(
  s: NormalizedScrobble,
  lookups: EntityLookups
): {
  releaseYear: number | null;
  mainGenre: string | null;
  subGenre: string | null;
  area: string | null;
} {
  const artist = s.artistId ? lookups.artists.get(s.artistId) : undefined;
  const album = s.albumId ? lookups.albums.get(s.albumId) : undefined;

  const releaseYear = s.releaseYear ?? album?.releaseYear ?? null;
  const area = s.area ?? artist?.area ?? artist?.country ?? null;
  let mainGenre = s.mainGenre ?? album?.mainGenre ?? artist?.mainGenre ?? null;
  let subGenre = s.subGenre ?? album?.subGenre ?? artist?.subGenre ?? null;

  if (!mainGenre && s.tags && s.tags.length > 0) {
    const derived = deriveMainAndSubGenre(s.tags.map((name) => ({ name })));
    mainGenre = derived.mainGenre;
    subGenre = subGenre ?? derived.subGenre;
  }

  return { releaseYear, mainGenre, subGenre, area };
}

function getBucketKey(
  s: NormalizedScrobble,
  dim: DataQueryConfig['dimension'],
  lookups: EntityLookups,
  timeZone: string
): { key: string; label: string } {
  const dt = new Date(s.listenedAtUtc);
  const zoned = getZonedParts(dt, timeZone);
  switch (dim) {
    case 'time_day': {
      return { key: zoned.dayIso, label: zoned.dayIso };
    }
    case 'time_hour': {
      const hr = String(zoned.hour).padStart(2, '0');
      return { key: hr, label: `${hr}:00` };
    }
    case 'time_week': {
      const d = new Date(Date.UTC(zoned.year, zoned.month - 1, zoned.day));
      const dayNum = d.getUTCDay() || 7;
      d.setUTCDate(d.getUTCDate() + 4 - dayNum);
      const yearStart = new Date(Date.UTC(d.getUTCFullYear(), 0, 1));
      const weekNo = Math.ceil(((d.getTime() - yearStart.getTime()) / 86400_000 + 1) / 7);
      const wk = `${d.getUTCFullYear()}-W${String(weekNo).padStart(2, '0')}`;
      return { key: wk, label: wk };
    }
    case 'time_month': {
      return { key: zoned.monthIso, label: zoned.monthIso };
    }
    case 'time_year': {
      const yr = String(zoned.year);
      return { key: yr, label: yr };
    }
    case 'time_decade': {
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
      const { releaseYear } = resolveScrobbleDimensions(s, lookups);
      return releaseYear
        ? { key: String(releaseYear), label: String(releaseYear) }
        : { key: '__unavailable__', label: 'Unavailable' };
    }
    case 'release_decade': {
      const { releaseYear } = resolveScrobbleDimensions(s, lookups);
      if (!releaseYear) return { key: '__unavailable__', label: 'Unavailable' };
      const dec = `${Math.floor(releaseYear / 10) * 10}s`;
      return { key: dec, label: dec };
    }
    case 'genre_main': {
      const { mainGenre } = resolveScrobbleDimensions(s, lookups);
      return mainGenre
        ? { key: mainGenre, label: mainGenre }
        : { key: '__unavailable__', label: 'Unavailable' };
    }
    case 'genre_sub': {
      const { subGenre, mainGenre } = resolveScrobbleDimensions(s, lookups);
      const val = subGenre || mainGenre;
      return val
        ? { key: val, label: val }
        : { key: '__unavailable__', label: 'Unavailable' };
    }
    case 'area': {
      const { area } = resolveScrobbleDimensions(s, lookups);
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

export function computeDataStatus(scrobblesInScope?: NormalizedScrobble[], zeroDays = 0, missingDays = 0): DataStatusSummary {
  const raw = store.getRawScrobbles();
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

  const lookups: EntityLookups = {
    artists: new Map(store.getArtists().map((a) => [a.id, a])),
    albums: new Map(store.getAlbums().map((a) => [a.id, a])),
  };

  let releaseYearCount = 0;
  let genreCount = 0;
  let areaCount = 0;
  let missingDimensionsCount = 0;

  for (const s of norm) {
    sourceCounts.set(s.sourceId, (sourceCounts.get(s.sourceId) ?? 0) + 1);
    if (s.processingStatus === 'Unprocessed') unprocessedCount++;
    if (s.processingStatus === 'Error') errorCount++;
    if (s.metadataStatus === 'Available') available++;
    else if (s.metadataStatus === 'Pending') pending++;
    else if (s.metadataStatus === 'Unavailable') unavailable++;
    else if (s.metadataStatus === 'Error') metaErr++;

    const dims = resolveScrobbleDimensions(s, lookups);
    if (dims.releaseYear) releaseYearCount++;
    if (dims.mainGenre) genreCount++;
    if (dims.area) areaCount++;
    if (!dims.releaseYear || !dims.mainGenre || !dims.area) missingDimensionsCount++;
  }

  const timestamps = norm.map((s) => new Date(s.listenedAtUtc).getTime()).filter((n) => !Number.isNaN(n));

  return {
    rawCount: raw.length,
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
    earliestScrobbleAt: timestamps.length > 0 ? new Date(Math.min(...timestamps)).toISOString() : null,
    latestScrobbleAt: timestamps.length > 0 ? new Date(Math.max(...timestamps)).toISOString() : null,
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

  const earliestAllTs =
    all.length > 0 ? Math.min(...all.map((s) => new Date(s.listenedAtUtc).getTime())) : null;

  const scoped = all.filter((s) => {
    const t = new Date(s.listenedAtUtc).getTime();
    return t >= start.getTime() && t <= end.getTime();
  });

  // Daily Listening Activity (explicit Zero vs Missing distinction, in user timezone)
  const dayCounts = new Map<string, number>();
  for (const s of scoped) {
    const day = getZonedParts(new Date(s.listenedAtUtc), timeZone).dayIso;
    dayCounts.set(day, (dayCounts.get(day) ?? 0) + 1);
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
      label: noonUtc.toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' }),
      count,
      isZero,
      isMissing,
    });
  }

  // 24-hour distribution in user timezone
  const hourBuckets = new Array<number>(24).fill(0);
  for (const s of scoped) {
    const hr = getZonedParts(new Date(s.listenedAtUtc), timeZone).hour;
    hourBuckets[hr]++;
  }
  const activeHours = hourBuckets.map((count, hour) => ({
    hour,
    label: `${String(hour).padStart(2, '0')}:00`,
    count,
    share: scoped.length > 0 ? Number(((count / scoped.length) * 100).toFixed(1)) : 0,
  }));

  // Top Artist, Top Track, Top Album, Top Genre
  const lookups: EntityLookups = {
    artists: new Map(store.getArtists().map((a) => [a.id, a])),
    albums: new Map(store.getAlbums().map((a) => [a.id, a])),
  };
  const artistMap = new Map<string, { count: number; tracks: Set<string>; status: NormalizedScrobble['metadataStatus']; covers: Map<string, number> }>();
  const trackMap = new Map<string, { name: string; artistName: string; count: number; status: NormalizedScrobble['metadataStatus']; covers: Map<string, number> }>();
  const albumMap = new Map<string, { name: string; artistName: string; count: number; status: NormalizedScrobble['metadataStatus']; covers: Map<string, number> }>();
  const genreMap = new Map<string, { name: string; count: number; artists: Set<string>; covers: Map<string, number> }>();
  const uniqueDays = new Set<string>();

  const getScrobbleCoverArt = (s: NormalizedScrobble): string | null => {
    if (s.coverArtUrl) return s.coverArtUrl;
    const album = s.albumId ? lookups.albums.get(s.albumId) : undefined;
    if (album?.coverArtUrl) return album.coverArtUrl;
    const relMbid = s.releaseMbid || album?.mbid || null;
    if (relMbid && /^[0-9a-f-]{36}$/i.test(relMbid)) {
      return `https://coverartarchive.org/release/${encodeURIComponent(relMbid)}/front-250`;
    }
    return null;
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

  for (const s of scoped) {
    uniqueDays.add(getZonedParts(new Date(s.listenedAtUtc), timeZone).dayIso);
    const coverUrl = getScrobbleCoverArt(s);

    const a = artistMap.get(s.artistName) ?? { count: 0, tracks: new Set(), status: s.metadataStatus, covers: new Map() };
    a.count++;
    a.tracks.add(s.trackName);
    bumpCover(a.covers, coverUrl);
    artistMap.set(s.artistName, a);

    const tKey = `${s.trackName}::${s.artistName}`;
    const t = trackMap.get(tKey) ?? { name: s.trackName, artistName: s.artistName, count: 0, status: s.metadataStatus, covers: new Map() };
    t.count++;
    bumpCover(t.covers, coverUrl);
    trackMap.set(tKey, t);

    if (s.albumName) {
      const alKey = `${s.albumName}::${s.artistName}`;
      const al = albumMap.get(alKey) ?? { name: s.albumName, artistName: s.artistName, count: 0, status: s.metadataStatus, covers: new Map() };
      al.count++;
      bumpCover(al.covers, coverUrl);
      albumMap.set(alKey, al);
    }

    const dims = resolveScrobbleDimensions(s, lookups);
    const genreLabel = dims.subGenre || dims.mainGenre;
    if (genreLabel) {
      const g = genreMap.get(genreLabel) ?? { name: genreLabel, count: 0, artists: new Set<string>(), covers: new Map() };
      g.count++;
      g.artists.add(s.artistName);
      bumpCover(g.covers, coverUrl);
      genreMap.set(genreLabel, g);
    }
  }

  const sortedArtists = Array.from(artistMap.entries()).sort((a, b) => b[1].count - a[1].count);
  const sortedTracks = Array.from(trackMap.values()).sort((a, b) => b.count - a.count);
  const sortedAlbums = Array.from(albumMap.values()).sort((a, b) => b.count - a.count);
  const sortedGenres = Array.from(genreMap.values()).sort((a, b) => b.count - a.count);

  const collectFallbackCovers = (predicate: (s: NormalizedScrobble) => boolean): string[] => {
    const counts = new Map<string, number>();
    for (const s of all) {
      if (!predicate(s)) continue;
      bumpCover(counts, getScrobbleCoverArt(s));
    }
    return rankCovers(counts);
  };

  const total = scoped.length;
  const artistByName = new Map<string, ReturnType<typeof store.getArtists>[number]>();
  for (const a of store.getArtists()) {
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
  const albumByTitleAndArtist = new Map<string, ReturnType<typeof store.getAlbums>[number]>();
  for (const al of store.getAlbums()) {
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
        ...rankCovers(
          sortedArtists[0][1].covers,
          collectFallbackCovers((s) => s.artistName === sortedArtists[0][0])
        ),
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
  if (sortedTracks[0]) {
    const tt = sortedTracks[0];
    const matchingTrack = scoped.find(
      (s) => s.trackName === tt.name && s.artistName === tt.artistName && s.albumName
    );
    const trackAlbumExtras = matchingTrack?.albumName
      ? collectFallbackCovers(
          (s) => s.albumName === matchingTrack.albumName && s.artistName === tt.artistName
        )
      : [];
    const trackArtistExtras = collectFallbackCovers((s) => s.artistName === tt.artistName);
    const trackArtistEntity = artistByName.get(tt.artistName.trim().toLowerCase());
    topTrackCovers = dedupeUrls([
      ...rankCovers(tt.covers, [...trackAlbumExtras, ...trackArtistExtras]),
      trackArtistEntity?.imageWideUrl,
      trackArtistEntity?.imageUrl,
    ]);
  }
  const topTrack = sortedTracks[0]
    ? {
        name: sortedTracks[0].name,
        artistName: sortedTracks[0].artistName,
        count: sortedTracks[0].count,
        share: total > 0 ? Number(((sortedTracks[0].count / total) * 100).toFixed(1)) : 0,
        metadataStatus: sortedTracks[0].status,
        coverArtUrl: topTrackCovers[0] ?? null,
        coverArtFallbacks: topTrackCovers.slice(1),
      }
    : null;

  const topAlbumEntity = sortedAlbums[0]
    ? albumByTitleAndArtist.get(
        `${sortedAlbums[0].name.trim().toLowerCase()}::${sortedAlbums[0].artistName.trim().toLowerCase()}`
      )
    : undefined;
  const topAlbumCovers = sortedAlbums[0]
    ? dedupeUrls([
        topAlbumEntity?.coverArtUrl,
        ...rankCovers(
          sortedAlbums[0].covers,
          collectFallbackCovers(
            (s) => s.albumName === sortedAlbums[0].name && s.artistName === sortedAlbums[0].artistName
          )
        ),
      ])
    : [];
  const topAlbum = sortedAlbums[0]
    ? {
        name: sortedAlbums[0].name,
        artistName: sortedAlbums[0].artistName,
        count: sortedAlbums[0].count,
        share: total > 0 ? Number(((sortedAlbums[0].count / total) * 100).toFixed(1)) : 0,
        metadataStatus: sortedAlbums[0].status,
        coverArtUrl: topAlbumCovers[0] ?? null,
        coverArtFallbacks: topAlbumCovers.slice(1),
      }
    : null;

  const topGenreCovers = sortedGenres[0]
    ? dedupeUrls([
        ...rankCovers(
          sortedGenres[0].covers,
          collectFallbackCovers((s) => {
            const dims = resolveScrobbleDimensions(s, lookups);
            return (dims.subGenre || dims.mainGenre) === sortedGenres[0].name;
          })
        ),
        ...Array.from(sortedGenres[0].artists)
          .map((name) => artistByName.get(name.trim().toLowerCase()))
          .flatMap((a) => [a?.imageWideUrl, a?.imageUrl]),
      ])
    : [];
  const topGenre = sortedGenres[0]
    ? {
        name: sortedGenres[0].name,
        count: sortedGenres[0].count,
        share: total > 0 ? Number(((sortedGenres[0].count / total) * 100).toFixed(1)) : 0,
        uniqueArtists: sortedGenres[0].artists.size,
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
    dataStatus: computeDataStatus(scoped, zeroDays, missingDays),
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
  const lookups: EntityLookups = {
    artists: new Map(store.getArtists().map((a) => [a.id, a])),
    albums: new Map(store.getAlbums().map((a) => [a.id, a])),
  };
  const warnings: string[] = [];

  // Scope + Include/Exclude filters
  const scoped = all.filter((s) => {
    const t = new Date(s.listenedAtUtc).getTime();
    if (t < start.getTime() || t > end.getTime()) return false;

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
        const dims = resolveScrobbleDimensions(s, lookups);
        if (f.field === 'release_year') haystack = dims.releaseYear ? String(dims.releaseYear) : 'unavailable';
        else if (f.field === 'genre_main') haystack = (dims.mainGenre || 'unavailable').toLowerCase();
        else if (f.field === 'genre_sub') haystack = (dims.subGenre || 'unavailable').toLowerCase();
        else if (f.field === 'area') haystack = (dims.area || 'unavailable').toLowerCase();
      }

      const matches = haystack.includes(needle);
      if (f.mode === 'include' && !matches) return false;
      if (f.mode === 'exclude' && matches) return false;
    }
    return true;
  });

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
    days: Set<string>;
    dailyCounts: Map<string, number>;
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
        days: new Set(),
        dailyCounts: new Map(),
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
    for (const iso of enumerateCalendarDays(startDayIso, endDayIso, 366)) {
      ensureBucket(iso, iso);
    }
  }

  for (const s of scoped) {
    const { key, label } = getBucketKey(s, config.dimension, lookups, timeZone);
    const b = ensureBucket(key, label);
    b.scrobbles.push(s);
    b.artists.add(s.artistName);
    if (s.albumName) b.albums.add(s.albumName);
    b.tracks.add(s.trackName);

    const dims = resolveScrobbleDimensions(s, lookups);
    const albumEntity = s.albumId ? lookups.albums.get(s.albumId) : undefined;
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

    const day = getZonedParts(new Date(s.listenedAtUtc), timeZone).dayIso;
    b.days.add(day);
    b.dailyCounts.set(day, (b.dailyCounts.get(day) ?? 0) + 1);
  }

  const totalMatched = scoped.length;
  const earliestTs =
    all.length > 0 ? Math.min(...all.map((s) => new Date(s.listenedAtUtc).getTime())) : null;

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

  const computeBucketMetric = (b: BucketAgg): number => {
    const dailyVals = Array.from(b.dailyCounts.values());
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

    if (config.metric === 'total_scrobbles' && dailyVals.length > 0) {
      if (config.aggregation === 'avg') {
        return Number((b.scrobbles.length / Math.max(1, b.days.size)).toFixed(2));
      }
      if (config.aggregation === 'median') {
        const sorted = [...dailyVals].sort((a, b) => a - b);
        const mid = Math.floor(sorted.length / 2);
        return sorted.length % 2 !== 0 ? sorted[mid] : Number(((sorted[mid - 1] + sorted[mid]) / 2).toFixed(2));
      }
      if (config.aggregation === 'min') return Math.min(...dailyVals);
      if (config.aggregation === 'max') return Math.max(...dailyVals);
    }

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
      },
    };
  });

  // Sort
  rows.sort((a, b) => {
    if (config.sortBy === 'chronological') {
      if (a.key === '__unavailable__' && b.key !== '__unavailable__') return 1;
      if (b.key === '__unavailable__' && a.key !== '__unavailable__') return -1;
      return a.key.localeCompare(b.key);
    }
    if (config.sortBy === 'label_asc') return a.label.localeCompare(b.label);
    if (config.sortBy === 'label_desc') return b.label.localeCompare(a.label);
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
  const secDim = config.secondaryDimension || (config.dimension === 'artist' ? 'album' : 'artist');
  const linkCounts = new Map<string, number>();
  const linkKeys = new Map<string, { sourceColorKey: string; targetColorKey: string }>();
  const treeMap = new Map<string, Map<string, number>>();
  const treeParentKeys = new Map<string, string>();
  const treeChildKeys = new Map<string, Map<string, string>>();

  for (const s of scoped) {
    const srcBucket = getBucketKey(s, config.dimension, lookups, timeZone);
    const tgtBucket = getBucketKey(s, secDim, lookups, timeZone);
    const src = srcBucket.label;
    const tgt = tgtBucket.label;
    const dims = resolveScrobbleDimensions(s, lookups);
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

export function getPaginatedScrobbles(params: {
  page: number;
  pageSize: 10 | 15 | 30 | 50;
  sortBy: ScrobbleSortColumn;
  sortDir: ScrobbleSortDirection;
}): PaginatedScrobblesResult {
  const all = [...store.getNormalizedScrobbles()];
  const { pageSize, sortBy, sortDir } = params;
  const dir = sortDir === 'asc' ? 1 : -1;

  all.sort((a, b) => {
    let cmp = 0;
    switch (sortBy) {
      case 'timestamp':
        cmp = a.listenedAtUtc.localeCompare(b.listenedAtUtc);
        break;
      case 'track':
        cmp = a.trackName.localeCompare(b.trackName, undefined, { sensitivity: 'base' });
        break;
      case 'artist':
        cmp = a.artistName.localeCompare(b.artistName, undefined, { sensitivity: 'base' });
        break;
      case 'album':
        cmp = (a.albumName || 'Unavailable').localeCompare(b.albumName || 'Unavailable', undefined, {
          sensitivity: 'base',
        });
        break;
      case 'metadata':
        cmp = a.metadataStatus.localeCompare(b.metadataStatus, undefined, { sensitivity: 'base' });
        break;
    }
    if (cmp !== 0) return cmp * dir;
    // Deterministic tie-breaker: newest scrobble first
    return b.listenedAtUtc.localeCompare(a.listenedAtUtc);
  });

  const total = all.length;
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const safePage = Math.min(Math.max(1, params.page), totalPages);
  const startIdx = (safePage - 1) * pageSize;

  return {
    items: all.slice(startIdx, startIdx + pageSize),
    total,
    page: safePage,
    pageSize,
    totalPages,
    sortBy,
    sortDir,
  };
}
