import type {
  AlbumEntity,
  ArtistEntity,
  BookletAggregatedData,
  BookletAreaStat,
  BookletArtistStat,
  BookletDaypartCell,
  BookletGenreStat,
  BookletPeriodMetadata,
  BookletSubPeriodGenrePoint,
  BookletTimelinePoint,
  NormalizedScrobble,
} from '../../../shared/types.ts';
import { deriveMainAndSubGenreFromNames } from '../genreClassifier.ts';
import {
  enumerateLocalDays,
  formatReadableDate,
  getMakassarZonedParts,
  pad2,
} from './bookletPeriodService.ts';

const WEEKDAY_LABELS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'] as const;
const MONTH_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'] as const;

const DAYPARTS: { key: 'night' | 'morning' | 'afternoon' | 'evening'; label: string }[] = [
  { key: 'night', label: '00–05 Night' },
  { key: 'morning', label: '06–11 Morning' },
  { key: 'afternoon', label: '12–17 Afternoon' },
  { key: 'evening', label: '18–23 Evening' },
];

function hourToDaypart(hour: number): 'night' | 'morning' | 'afternoon' | 'evening' {
  if (hour < 6) return 'night';
  if (hour < 12) return 'morning';
  if (hour < 18) return 'afternoon';
  return 'evening';
}

interface EntityLookups {
  artists: Map<string, ArtistEntity>;
  albums: Map<string, AlbumEntity>;
  artistByName: Map<string, ArtistEntity>;
  albumByKey: Map<string, AlbumEntity>;
}

function buildLookups(artistsList: ArtistEntity[], albumsList: AlbumEntity[]): EntityLookups {
  const artists = new Map<string, ArtistEntity>();
  const artistByName = new Map<string, ArtistEntity>();
  for (const a of artistsList) {
    artists.set(a.id, a);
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
        area: a.area || prev.area || null,
        country: a.country || prev.country || null,
        mainGenre: a.mainGenre || prev.mainGenre || null,
        subGenre: a.subGenre || prev.subGenre || null,
      });
    }
  }

  const albums = new Map<string, AlbumEntity>();
  const albumByKey = new Map<string, AlbumEntity>();
  for (const al of albumsList) {
    albums.set(al.id, al);
    const ar = al.artistId ? artists.get(al.artistId) : undefined;
    const k = `${al.title.trim().toLowerCase()}::${(ar?.name ?? '').trim().toLowerCase()}`;
    const prev = albumByKey.get(k);
    if (!prev) {
      albumByKey.set(k, al);
    } else {
      albumByKey.set(k, {
        ...prev,
        ...al,
        mbid: al.mbid || prev.mbid,
        coverArtUrl: al.coverArtUrl || prev.coverArtUrl || null,
        releaseYear: al.releaseYear ?? prev.releaseYear ?? null,
        mainGenre: al.mainGenre || prev.mainGenre || null,
        subGenre: al.subGenre || prev.subGenre || null,
      });
    }
  }

  return { artists, albums, artistByName, albumByKey };
}

function resolveDimensions(s: NormalizedScrobble, lookups: EntityLookups) {
  const artist =
    (s.artistId ? lookups.artists.get(s.artistId) : undefined) ||
    lookups.artistByName.get(s.artistName.trim().toLowerCase());
  const album =
    (s.albumId ? lookups.albums.get(s.albumId) : undefined) ||
    (s.albumName
      ? lookups.albumByKey.get(
          `${s.albumName.trim().toLowerCase()}::${s.artistName.trim().toLowerCase()}`
        )
      : undefined);

  const releaseYear = s.releaseYear ?? album?.releaseYear ?? null;
  const area = s.area ?? artist?.area ?? artist?.country ?? null;
  let mainGenre = s.mainGenre ?? album?.mainGenre ?? artist?.mainGenre ?? null;
  let subGenre = s.subGenre ?? album?.subGenre ?? artist?.subGenre ?? null;

  if (!mainGenre && s.tags && s.tags.length > 0) {
    const derived = deriveMainAndSubGenreFromNames(s.tags);
    mainGenre = derived.mainGenre;
    subGenre = subGenre ?? derived.subGenre;
  }

  return { artist, album, releaseYear, area, mainGenre, subGenre };
}

function getScrobbleCoverArt(s: NormalizedScrobble, lookups: EntityLookups): string | null {
  if (s.coverArtUrl) return s.coverArtUrl;
  const album = s.albumId ? lookups.albums.get(s.albumId) : undefined;
  if (album?.coverArtUrl) return album.coverArtUrl;
  const relMbid = s.releaseMbid || album?.mbid || null;
  if (relMbid && /^[0-9a-f-]{36}$/i.test(relMbid)) {
    return `https://coverartarchive.org/release/${encodeURIComponent(relMbid)}/front-250`;
  }
  return null;
}

function rankUrls(counts: Map<string, number>, extras: (string | null | undefined)[] = []): string[] {
  const sorted = Array.from(counts.entries())
    .sort((a, b) => b[1] - a[1])
    .map(([url]) => url);
  const out: string[] = [];
  const seen = new Set<string>();
  for (const u of [...extras, ...sorted]) {
    if (!u || seen.has(u)) continue;
    seen.add(u);
    out.push(u);
    if (out.length >= 6) break;
  }
  return out;
}

export function filterScrobblesHalfOpen(
  scrobbles: NormalizedScrobble[],
  startUtc: string,
  endUtcExclusive: string
): { scrobble: NormalizedScrobble; tsMs: number }[] {
  const startMs = Date.parse(startUtc);
  const endMs = Date.parse(endUtcExclusive);
  const out: { scrobble: NormalizedScrobble; tsMs: number }[] = [];

  for (const s of scrobbles) {
    const t = Date.parse(s.listenedAtUtc);
    if (Number.isNaN(t)) continue;
    if (t >= startMs && t < endMs) {
      out.push({ scrobble: s, tsMs: t });
    }
  }
  return out;
}

function buildEmptyData(period: BookletPeriodMetadata): BookletAggregatedData {
  const allDays = enumerateLocalDays(period.startLocalIso, period.endLocalInclusiveIso);
  const emptyTimeline: BookletTimelinePoint[] = allDays.map((dayIso, idx) => ({
    key: dayIso,
    label: formatReadableDate(dayIso, false),
    shortLabel: period.reportType === 'weekly' ? WEEKDAY_LABELS[idx] ?? dayIso.slice(8) : dayIso.slice(8),
    count: 0,
    uniqueArtists: 0,
    uniqueTracks: 0,
    topGenre: null,
    isZero: true,
    isElapsed: idx < period.elapsedCalendarDays,
  }));

  const daypartMatrix: BookletDaypartCell[] = [];
  for (let w = 0; w < 7; w++) {
    for (const dp of DAYPARTS) {
      daypartMatrix.push({
        weekdayIndex: w,
        weekdayLabel: WEEKDAY_LABELS[w],
        daypartKey: dp.key,
        daypartLabel: dp.label,
        count: 0,
      });
    }
  }

  return {
    isEmpty: true,
    totals: {
      scrobbles: 0,
      uniqueArtists: 0,
      uniqueAlbums: 0,
      uniqueTracks: 0,
      activeDays: 0,
      totalDaysInPeriod: period.totalCalendarDays,
      elapsedDaysInPeriod: period.elapsedCalendarDays,
      avgPerActiveDay: 0,
      avgPerTrack: 0,
      longestStreakDays: 0,
      durationAvailable: false,
    },
    discovery: {
      newArtistsCount: 0,
      returningArtistsCount: 0,
      newArtistScrobbles: 0,
      returningArtistScrobbles: 0,
      newArtistSharePct: 0,
      artistDiversityPct: 0,
      trackRepeatPct: 0,
    },
    comparison: {
      hasPriorPeriodData: false,
      priorPeriodLabel: '',
      priorScrobbles: 0,
      scrobbleDelta: 0,
      scrobbleDeltaPct: null,
      priorUniqueArtists: 0,
      uniqueArtistsDelta: 0,
    },
    dailyTimeline: emptyTimeline,
    progressionTimeline:
      period.reportType === 'yearly'
        ? MONTH_SHORT.map((m, idx) => ({
            key: `${period.year}-${pad2(idx + 1)}`,
            label: `${m} ${period.year}`,
            shortLabel: m,
            count: 0,
            uniqueArtists: 0,
            uniqueTracks: 0,
            topGenre: null,
            isZero: true,
            isElapsed: !period.isFuture && (!period.isPartial || idx + 1 <= Number(period.endLocalInclusiveIso.slice(5, 7))),
          }))
        : emptyTimeline,
    progressionAxisLabel:
      period.reportType === 'weekly'
        ? 'Daily Progression (Mon–Sun, WITA)'
        : period.reportType === 'monthly'
        ? 'Daily & Weekly Progression (WITA)'
        : 'Monthly Progression (Jan–Dec, WITA)',
    subPeriodSlices: [],
    genreProgression: [],
    topArtists: [],
    topAlbums: [],
    topTracks: [],
    genres: {
      items: [],
      coveredScrobbles: 0,
      missingScrobbles: 0,
      coveragePct: 0,
    },
    artistOrigins: {
      items: [],
      coveredScrobbles: 0,
      missingScrobbles: 0,
      coveragePct: 0,
    },
    rhythm: {
      weekdays: WEEKDAY_LABELS.map((label, weekdayIndex) => ({
        weekdayIndex,
        label,
        count: 0,
        share: 0,
      })),
      hours: Array.from({ length: 24 }, (_, hour) => ({
        hour,
        label: `${pad2(hour)}:00`,
        count: 0,
        share: 0,
      })),
      daypartMatrix,
      peakHour: null,
      peakWeekday: null,
      dominantDaypartLabel: null,
    },
    highlights: {
      peakTimelinePoint: null,
      quietestActivePoint: null,
      zeroDaysCount: period.elapsedCalendarDays,
    },
  };
}

export function aggregateBookletData(
  allScrobbles: NormalizedScrobble[],
  artistsList: ArtistEntity[],
  albumsList: AlbumEntity[],
  period: BookletPeriodMetadata,
  previousPeriod: BookletPeriodMetadata,
  now: Date = new Date(),
  priorKnownArtistsOverride?: Set<string>
): BookletAggregatedData {
  const inPeriod = filterScrobblesHalfOpen(allScrobbles, period.startUtc, period.endUtcExclusive);
  const inPrevPeriod = filterScrobblesHalfOpen(
    allScrobbles,
    previousPeriod.startUtc,
    previousPeriod.endUtcExclusive
  );

  if (inPeriod.length === 0) {
    const empty = buildEmptyData(period);
    const prevArtists = new Set(inPrevPeriod.map((x) => x.scrobble.artistName.trim().toLowerCase()));
    empty.comparison = {
      hasPriorPeriodData: inPrevPeriod.length > 0,
      priorPeriodLabel: previousPeriod.periodLabel,
      priorScrobbles: inPrevPeriod.length,
      scrobbleDelta: -inPrevPeriod.length,
      scrobbleDeltaPct: inPrevPeriod.length > 0 ? -100 : null,
      priorUniqueArtists: prevArtists.size,
      uniqueArtistsDelta: -prevArtists.size,
    };
    return empty;
  }

  const lookups = buildLookups(artistsList, albumsList);
  const startMs = Date.parse(period.startUtc);

  // Build set of artists heard strictly before startUtc for discovery vs returning classification
  const priorKnownArtists = priorKnownArtistsOverride ?? new Set<string>();
  if (!priorKnownArtistsOverride) {
    for (const s of allScrobbles) {
      const t = Date.parse(s.listenedAtUtc);
      if (!Number.isNaN(t) && t < startMs) {
        priorKnownArtists.add(s.artistName.trim().toLowerCase());
      }
    }
  }
  const hasAnyHistoryBeforePeriod = priorKnownArtists.size > 0;

  // Previous period artist ranks for rank deltas
  const prevArtistCounts = new Map<string, number>();
  for (const { scrobble } of inPrevPeriod) {
    const key = scrobble.artistName.trim().toLowerCase();
    prevArtistCounts.set(key, (prevArtistCounts.get(key) ?? 0) + 1);
  }
  const prevArtistRankMap = new Map<string, number>();
  Array.from(prevArtistCounts.entries())
    .sort((a, b) => b[1] - a[1])
    .forEach(([key], idx) => prevArtistRankMap.set(key, idx + 1));

  const nowMakassar = getMakassarZonedParts(now);

  // Enumerate all local days in period
  const allLocalDays = enumerateLocalDays(period.startLocalIso, period.endLocalInclusiveIso);
  interface DayAcc {
    count: number;
    artists: Set<string>;
    tracks: Set<string>;
    genres: Map<string, number>;
  }
  const dayMap = new Map<string, DayAcc>();
  for (const d of allLocalDays) {
    dayMap.set(d, { count: 0, artists: new Set(), tracks: new Set(), genres: new Map() });
  }

  // Monthly accumulators (used for Yearly progression)
  const monthMap = new Map<string, DayAcc>();
  if (period.reportType === 'yearly') {
    for (let m = 1; m <= 12; m++) {
      monthMap.set(`${period.year}-${pad2(m)}`, {
        count: 0,
        artists: new Set(),
        tracks: new Set(),
        genres: new Map(),
      });
    }
  }

  // Sub-period slices for rank trajectory & genre progression
  const subSlices: { key: string; label: string }[] =
    period.reportType === 'weekly'
      ? WEEKDAY_LABELS.map((lbl, idx) => ({
          key: allLocalDays[idx] ?? `d-${idx}`,
          label: lbl,
        }))
      : period.reportType === 'monthly'
      ? [
          { key: 's1', label: 'Days 1–7' },
          { key: 's2', label: 'Days 8–14' },
          { key: 's3', label: 'Days 15–21' },
          { key: 's4', label: 'Days 22–End' },
        ]
      : [
          { key: 'Q1', label: 'Q1 (Jan–Mar)' },
          { key: 'Q2', label: 'Q2 (Apr–Jun)' },
          { key: 'Q3', label: 'Q3 (Jul–Sep)' },
          { key: 'Q4', label: 'Q4 (Oct–Dec)' },
        ];

  const getSubSliceIndex = (zoned: ReturnType<typeof getMakassarZonedParts>): number => {
    if (period.reportType === 'weekly') {
      return zoned.weekdayIso - 1;
    }
    if (period.reportType === 'monthly') {
      if (zoned.day <= 7) return 0;
      if (zoned.day <= 14) return 1;
      if (zoned.day <= 21) return 2;
      return 3;
    }
    return Math.min(3, Math.floor((zoned.month - 1) / 3));
  };

  // Entity accumulators
  const uniqueArtistsSet = new Set<string>();
  const uniqueAlbumsSet = new Set<string>();
  const uniqueTracksSet = new Set<string>();
  const activeDaysSet = new Set<string>();

  const artistAcc = new Map<
    string,
    {
      displayName: string;
      count: number;
      tracks: Set<string>;
      covers: Map<string, number>;
      area: string | null;
      mainGenre: string | null;
      sliceCounts: number[];
    }
  >();

  const albumAcc = new Map<
    string,
    {
      name: string;
      artistName: string;
      count: number;
      releaseYear: number | null;
      covers: Map<string, number>;
    }
  >();

  const trackAcc = new Map<
    string,
    {
      name: string;
      artistName: string;
      albumName: string | null;
      count: number;
      covers: Map<string, number>;
    }
  >();

  const genreAcc = new Map<
    string,
    {
      name: string;
      count: number;
      artists: Set<string>;
      subGenres: Map<string, number>;
    }
  >();

  const areaAcc = new Map<string, { name: string; count: number; artists: Set<string> }>();

  const sliceGenreCounts: Map<string, number>[] = subSlices.map(() => new Map());
  const sliceTotals: number[] = subSlices.map(() => 0);

  const weekdayCounts = new Array<number>(7).fill(0);
  const hourCounts = new Array<number>(24).fill(0);
  const daypartGrid = Array.from({ length: 7 }, () => ({
    night: 0,
    morning: 0,
    afternoon: 0,
    evening: 0,
  }));

  let genreCoveredCount = 0;
  let areaCoveredCount = 0;

  for (const { scrobble: s, tsMs } of inPeriod) {
    const zoned = getMakassarZonedParts(new Date(tsMs));
    const dims = resolveDimensions(s, lookups);
    const coverUrl = getScrobbleCoverArt(s, lookups);
    const sliceIdx = getSubSliceIndex(zoned);

    const artistKey = s.artistName.trim().toLowerCase();
    const trackKey = `${s.trackName.trim().toLowerCase()}::${artistKey}`;
    uniqueArtistsSet.add(artistKey);
    uniqueTracksSet.add(trackKey);
    if (s.albumName) {
      uniqueAlbumsSet.add(`${s.albumName.trim().toLowerCase()}::${artistKey}`);
    }
    activeDaysSet.add(zoned.dayIso);

    // Day bucket
    const dAcc = dayMap.get(zoned.dayIso);
    if (dAcc) {
      dAcc.count++;
      dAcc.artists.add(artistKey);
      dAcc.tracks.add(trackKey);
      if (dims.mainGenre) {
        dAcc.genres.set(dims.mainGenre, (dAcc.genres.get(dims.mainGenre) ?? 0) + 1);
      }
    }

    // Month bucket for yearly
    if (period.reportType === 'yearly') {
      const mAcc = monthMap.get(zoned.monthIso);
      if (mAcc) {
        mAcc.count++;
        mAcc.artists.add(artistKey);
        mAcc.tracks.add(trackKey);
        if (dims.mainGenre) {
          mAcc.genres.set(dims.mainGenre, (mAcc.genres.get(dims.mainGenre) ?? 0) + 1);
        }
      }
    }

    // Artist accumulator
    const ar = artistAcc.get(artistKey) ?? {
      displayName: s.artistName,
      count: 0,
      tracks: new Set<string>(),
      covers: new Map<string, number>(),
      area: dims.area,
      mainGenre: dims.mainGenre,
      sliceCounts: new Array<number>(subSlices.length).fill(0),
    };
    ar.count++;
    ar.tracks.add(trackKey);
    if (!ar.area && dims.area) ar.area = dims.area;
    if (!ar.mainGenre && dims.mainGenre) ar.mainGenre = dims.mainGenre;
    if (coverUrl) ar.covers.set(coverUrl, (ar.covers.get(coverUrl) ?? 0) + 1);
    if (sliceIdx >= 0 && sliceIdx < subSlices.length) {
      ar.sliceCounts[sliceIdx]++;
    }
    artistAcc.set(artistKey, ar);

    // Album accumulator
    if (s.albumName) {
      const alKey = `${s.albumName.trim().toLowerCase()}::${artistKey}`;
      const al = albumAcc.get(alKey) ?? {
        name: s.albumName,
        artistName: s.artistName,
        count: 0,
        releaseYear: dims.releaseYear,
        covers: new Map<string, number>(),
      };
      al.count++;
      if (!al.releaseYear && dims.releaseYear) al.releaseYear = dims.releaseYear;
      if (coverUrl) al.covers.set(coverUrl, (al.covers.get(coverUrl) ?? 0) + 1);
      albumAcc.set(alKey, al);
    }

    // Track accumulator
    const tr = trackAcc.get(trackKey) ?? {
      name: s.trackName,
      artistName: s.artistName,
      albumName: s.albumName ?? null,
      count: 0,
      covers: new Map<string, number>(),
    };
    tr.count++;
    if (!tr.albumName && s.albumName) tr.albumName = s.albumName;
    if (coverUrl) tr.covers.set(coverUrl, (tr.covers.get(coverUrl) ?? 0) + 1);
    trackAcc.set(trackKey, tr);

    // Genre accumulator
    if (dims.mainGenre) {
      genreCoveredCount++;
      const g = genreAcc.get(dims.mainGenre) ?? {
        name: dims.mainGenre,
        count: 0,
        artists: new Set<string>(),
        subGenres: new Map<string, number>(),
      };
      g.count++;
      g.artists.add(artistKey);
      if (dims.subGenre) {
        g.subGenres.set(dims.subGenre, (g.subGenres.get(dims.subGenre) ?? 0) + 1);
      }
      genreAcc.set(dims.mainGenre, g);

      if (sliceIdx >= 0 && sliceIdx < subSlices.length) {
        sliceGenreCounts[sliceIdx].set(
          dims.mainGenre,
          (sliceGenreCounts[sliceIdx].get(dims.mainGenre) ?? 0) + 1
        );
      }
    }
    if (sliceIdx >= 0 && sliceIdx < subSlices.length) {
      sliceTotals[sliceIdx]++;
    }

    // Artist origin area (MusicBrainz artist metadata, NOT listener location)
    if (dims.area) {
      areaCoveredCount++;
      const areaKey = dims.area.trim().toLowerCase();
      const arStat = areaAcc.get(areaKey) ?? {
        name: dims.area,
        count: 0,
        artists: new Set<string>(),
      };
      arStat.count++;
      arStat.artists.add(artistKey);
      areaAcc.set(areaKey, arStat);
    }

    // Rhythm (Asia/Makassar weekday & hour)
    const wIdx = zoned.weekdayIso - 1;
    weekdayCounts[wIdx]++;
    hourCounts[zoned.hour]++;
    daypartGrid[wIdx][hourToDaypart(zoned.hour)]++;
  }

  const totalScrobbles = inPeriod.length;

  // Build daily timeline
  const dailyTimeline: BookletTimelinePoint[] = allLocalDays.map((dayIso, idx) => {
    const acc = dayMap.get(dayIso)!;
    const topGenreEntry = Array.from(acc.genres.entries()).sort((a, b) => b[1] - a[1])[0];
    return {
      key: dayIso,
      label: formatReadableDate(dayIso, false),
      shortLabel:
        period.reportType === 'weekly'
          ? WEEKDAY_LABELS[idx] ?? dayIso.slice(8)
          : String(Number(dayIso.slice(8))),
      count: acc.count,
      uniqueArtists: acc.artists.size,
      uniqueTracks: acc.tracks.size,
      topGenre: topGenreEntry ? topGenreEntry[0] : null,
      isZero: acc.count === 0,
      isElapsed: dayIso <= nowMakassar.dayIso && !period.isFuture,
    };
  });

  // Build progression timeline (Monthly uses 4-5 ISO/calendar week blocks OR daily; Yearly uses 12 months)
  let progressionTimeline: BookletTimelinePoint[];
  if (period.reportType === 'yearly') {
    progressionTimeline = Array.from(monthMap.entries()).map(([monthIso, acc], idx) => {
      const topGenreEntry = Array.from(acc.genres.entries()).sort((a, b) => b[1] - a[1])[0];
      return {
        key: monthIso,
        label: `${MONTH_SHORT[idx]} ${period.year}`,
        shortLabel: MONTH_SHORT[idx],
        count: acc.count,
        uniqueArtists: acc.artists.size,
        uniqueTracks: acc.tracks.size,
        topGenre: topGenreEntry ? topGenreEntry[0] : null,
        isZero: acc.count === 0,
        isElapsed: monthIso <= nowMakassar.monthIso && !period.isFuture,
      };
    });
  } else {
    progressionTimeline = dailyTimeline;
  }

  // Compute longest consecutive active-day streak in period
  let longestStreakDays = 0;
  let runningStreak = 0;
  for (const pt of dailyTimeline) {
    if (pt.count > 0) {
      runningStreak++;
      if (runningStreak > longestStreakDays) longestStreakDays = runningStreak;
    } else {
      runningStreak = 0;
    }
  }

  // Sub-period artist rankings for bump chart (Page 03)
  const sortedArtistEntries = Array.from(artistAcc.entries()).sort((a, b) => b[1].count - a[1].count);
  const subSliceRankMaps: Map<string, number>[] = subSlices.map((_, sIdx) => {
    const ranked = sortedArtistEntries
      .map(([k, v]) => ({ key: k, count: v.sliceCounts[sIdx] ?? 0 }))
      .filter((x) => x.count > 0)
      .sort((a, b) => b.count - a.count);
    const m = new Map<string, number>();
    ranked.forEach((item, idx) => m.set(item.key, idx + 1));
    return m;
  });

  // Discovery vs Returning
  let newArtistsCount = 0;
  let returningArtistsCount = 0;
  let newArtistScrobbles = 0;
  let returningArtistScrobbles = 0;

  for (const [artistKey, ar] of artistAcc.entries()) {
    const isNew = hasAnyHistoryBeforePeriod ? !priorKnownArtists.has(artistKey) : false;
    if (isNew) {
      newArtistsCount++;
      newArtistScrobbles += ar.count;
    } else {
      returningArtistsCount++;
      returningArtistScrobbles += ar.count;
    }
  }

  const topArtists: BookletArtistStat[] = sortedArtistEntries.slice(0, 10).map(([artistKey, ar], idx) => {
    const rank = idx + 1;
    const prevRank = prevArtistRankMap.get(artistKey) ?? null;
    const rankDelta = prevRank !== null ? prevRank - rank : null;
    const entity = lookups.artistByName.get(artistKey);
    const coverCandidates = rankUrls(ar.covers, [entity?.imageWideUrl, entity?.imageUrl]);
    const isNewDiscovery = hasAnyHistoryBeforePeriod ? !priorKnownArtists.has(artistKey) : false;

    return {
      name: ar.displayName,
      count: ar.count,
      share: Number(((ar.count / totalScrobbles) * 100).toFixed(1)),
      uniqueTracks: ar.tracks.size,
      isNewDiscovery,
      coverArtUrl: coverCandidates[0] ?? null,
      coverArtFallbacks: coverCandidates.slice(1),
      area: ar.area,
      mainGenre: ar.mainGenre,
      rank,
      previousRank: prevRank,
      rankDelta,
      subPeriodRanks: subSliceRankMaps.map((m) => m.get(artistKey) ?? null),
    };
  });

  const topAlbums = Array.from(albumAcc.entries())
    .sort((a, b) => b[1].count - a[1].count)
    .slice(0, 6)
    .map(([alKey, al]) => {
      const entity = lookups.albumByKey.get(alKey);
      const covers = rankUrls(al.covers, [entity?.coverArtUrl]);
      return {
        name: al.name,
        artistName: al.artistName,
        count: al.count,
        share: Number(((al.count / totalScrobbles) * 100).toFixed(1)),
        releaseYear: al.releaseYear,
        coverArtUrl: covers[0] ?? null,
        coverArtFallbacks: covers.slice(1),
      };
    });

  const sortedTracks = Array.from(trackAcc.values())
    .sort((a, b) => b.count - a.count)
    .slice(0, 8)
    .map((tr) => {
      const covers = rankUrls(tr.covers);
      return {
        name: tr.name,
        artistName: tr.artistName,
        albumName: tr.albumName,
        count: tr.count,
        share: Number(((tr.count / totalScrobbles) * 100).toFixed(1)),
        coverArtUrl: covers[0] ?? null,
      };
    });

  const genresList: BookletGenreStat[] = Array.from(genreAcc.values())
    .sort((a, b) => b.count - a.count)
    .map((g) => ({
      name: g.name,
      count: g.count,
      share: Number(((g.count / totalScrobbles) * 100).toFixed(1)),
      uniqueArtists: g.artists.size,
      subGenres: Array.from(g.subGenres.entries())
        .sort((a, b) => b[1] - a[1])
        .slice(0, 4)
        .map(([name, count]) => ({ name, count })),
    }));

  const topGenreNames = genresList.slice(0, 4).map((g) => g.name);
  const genreProgression: BookletSubPeriodGenrePoint[] = subSlices.map((sl, idx) => {
    const gCounts = sliceGenreCounts[idx];
    const totalInSlice = sliceTotals[idx];
    const segments: { genre: string; count: number; share: number }[] = [];
    let accounted = 0;
    for (const gName of topGenreNames) {
      const c = gCounts.get(gName) ?? 0;
      if (c > 0) {
        accounted += c;
        segments.push({
          genre: gName,
          count: c,
          share: totalInSlice > 0 ? Number(((c / totalInSlice) * 100).toFixed(1)) : 0,
        });
      }
    }
    const other = Math.max(0, totalInSlice - accounted);
    if (other > 0 && totalInSlice > 0) {
      segments.push({
        genre: 'Other / Unclassified',
        count: other,
        share: Number(((other / totalInSlice) * 100).toFixed(1)),
      });
    }
    return {
      key: sl.key,
      label: sl.label,
      total: totalInSlice,
      segments,
    };
  });

  const areaList: BookletAreaStat[] = Array.from(areaAcc.values())
    .sort((a, b) => b.count - a.count)
    .slice(0, 8)
    .map((a) => ({
      name: a.name,
      count: a.count,
      share: Number(((a.count / totalScrobbles) * 100).toFixed(1)),
      uniqueArtists: a.artists.size,
    }));

  const weekdays = WEEKDAY_LABELS.map((label, weekdayIndex) => ({
    weekdayIndex,
    label,
    count: weekdayCounts[weekdayIndex],
    share: Number(((weekdayCounts[weekdayIndex] / totalScrobbles) * 100).toFixed(1)),
  }));

  const hours = hourCounts.map((count, hour) => ({
    hour,
    label: `${pad2(hour)}:00`,
    count,
    share: Number(((count / totalScrobbles) * 100).toFixed(1)),
  }));

  const daypartMatrix: BookletDaypartCell[] = [];
  const daypartTotals = { night: 0, morning: 0, afternoon: 0, evening: 0 };
  for (let w = 0; w < 7; w++) {
    for (const dp of DAYPARTS) {
      const c = daypartGrid[w][dp.key];
      daypartTotals[dp.key] += c;
      daypartMatrix.push({
        weekdayIndex: w,
        weekdayLabel: WEEKDAY_LABELS[w],
        daypartKey: dp.key,
        daypartLabel: dp.label,
        count: c,
      });
    }
  }

  const peakHour = [...hours].sort((a, b) => b.count - a.count)[0] ?? null;
  const peakWeekday = [...weekdays].sort((a, b) => b.count - a.count)[0] ?? null;
  const dominantDaypartKey = (Object.entries(daypartTotals).sort((a, b) => b[1] - a[1])[0]?.[0] ?? null) as
    | 'night'
    | 'morning'
    | 'afternoon'
    | 'evening'
    | null;
  const dominantDaypartLabel =
    DAYPARTS.find((d) => d.key === dominantDaypartKey)?.label ?? null;

  const nonZeroProgression = progressionTimeline.filter((p) => p.count > 0);
  const peakTimelinePoint =
    [...nonZeroProgression].sort((a, b) => b.count - a.count)[0] ?? null;
  const quietestActivePoint =
    nonZeroProgression.length > 1
      ? [...nonZeroProgression].sort((a, b) => a.count - b.count)[0] ?? null
      : null;

  const zeroDaysCount = dailyTimeline.filter((d) => d.isElapsed && d.count === 0).length;

  const prevArtistsSet = new Set(inPrevPeriod.map((x) => x.scrobble.artistName.trim().toLowerCase()));
  const priorCount = inPrevPeriod.length;
  const scrobbleDelta = totalScrobbles - priorCount;
  const scrobbleDeltaPct =
    priorCount > 0 ? Number((((totalScrobbles - priorCount) / priorCount) * 100).toFixed(1)) : null;

  const activeDays = activeDaysSet.size;
  const uniqueArtists = uniqueArtistsSet.size;
  const uniqueTracks = uniqueTracksSet.size;

  return {
    isEmpty: false,
    totals: {
      scrobbles: totalScrobbles,
      uniqueArtists,
      uniqueAlbums: uniqueAlbumsSet.size,
      uniqueTracks,
      activeDays,
      totalDaysInPeriod: period.totalCalendarDays,
      elapsedDaysInPeriod: period.elapsedCalendarDays,
      avgPerActiveDay: activeDays > 0 ? Number((totalScrobbles / activeDays).toFixed(1)) : 0,
      avgPerTrack: uniqueTracks > 0 ? Number((totalScrobbles / uniqueTracks).toFixed(2)) : 0,
      longestStreakDays,
      durationAvailable: false,
    },
    discovery: {
      newArtistsCount,
      returningArtistsCount,
      newArtistScrobbles,
      returningArtistScrobbles,
      newArtistSharePct: Number(((newArtistScrobbles / totalScrobbles) * 100).toFixed(1)),
      artistDiversityPct: Number(((uniqueArtists / totalScrobbles) * 100).toFixed(1)),
      trackRepeatPct: Number((((totalScrobbles - uniqueTracks) / totalScrobbles) * 100).toFixed(1)),
    },
    comparison: {
      hasPriorPeriodData: priorCount > 0,
      priorPeriodLabel: previousPeriod.periodLabel,
      priorScrobbles: priorCount,
      scrobbleDelta,
      scrobbleDeltaPct,
      priorUniqueArtists: prevArtistsSet.size,
      uniqueArtistsDelta: uniqueArtists - prevArtistsSet.size,
    },
    dailyTimeline,
    progressionTimeline,
    progressionAxisLabel:
      period.reportType === 'weekly'
        ? 'Daily Listening (Mon–Sun, WITA)'
        : period.reportType === 'monthly'
        ? 'Daily Timeline (WITA)'
        : 'Monthly Listening (Jan–Dec, WITA)',
    subPeriodSlices: subSlices,
    genreProgression,
    topArtists,
    topAlbums,
    topTracks: sortedTracks,
    genres: {
      items: genresList,
      coveredScrobbles: genreCoveredCount,
      missingScrobbles: totalScrobbles - genreCoveredCount,
      coveragePct: Number(((genreCoveredCount / totalScrobbles) * 100).toFixed(1)),
    },
    artistOrigins: {
      items: areaList,
      coveredScrobbles: areaCoveredCount,
      missingScrobbles: totalScrobbles - areaCoveredCount,
      coveragePct: Number(((areaCoveredCount / totalScrobbles) * 100).toFixed(1)),
    },
    rhythm: {
      weekdays,
      hours,
      daypartMatrix,
      peakHour,
      peakWeekday,
      dominantDaypartLabel,
    },
    highlights: {
      peakTimelinePoint,
      quietestActivePoint,
      zeroDaysCount,
    },
  };
}
