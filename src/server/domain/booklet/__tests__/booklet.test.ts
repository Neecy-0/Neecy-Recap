import test from 'node:test';
import assert from 'node:assert/strict';
import type { ArtistEntity, AlbumEntity, NormalizedScrobble } from '../../../../shared/types.ts';
import {
  getAvailableBookletPeriods,
  getIsoWeekParts,
  getIsoWeeksInYear,
  getMakassarZonedParts,
  validateAndResolveBookletPeriod,
} from '../bookletPeriodService.ts';
import { aggregateBookletData, filterScrobblesHalfOpen } from '../bookletAggregationService.ts';
import { generateBookletNarratives } from '../bookletNarrativeService.ts';

function makeScrobble(
  id: string,
  listenedAtUtc: string,
  artistName: string,
  trackName: string,
  albumName: string | null = 'Test Album',
  extras: Partial<NormalizedScrobble> = {}
): NormalizedScrobble {
  return {
    id,
    rawScrobbleId: `raw-${id}`,
    sourceId: 'listenbrainz',
    trackId: `tr-${trackName}`,
    artistId: `ar-${artistName}`,
    albumId: albumName ? `al-${albumName}` : null,
    trackName,
    artistName,
    albumName,
    listenedAtUtc,
    originalTimestamp: listenedAtUtc,
    normalizedAt: listenedAtUtc,
    processingStatus: 'Normalized',
    metadataStatus: 'Available',
    mainGenre: 'Indie Rock',
    subGenre: 'Dream Pop',
    area: 'United Kingdom',
    ...extras,
  };
}

test('ISO 8601 week counts identify 52-week vs 53-week years accurately', () => {
  assert.equal(getIsoWeeksInYear(2020), 53);
  assert.equal(getIsoWeeksInYear(2024), 52);
  assert.equal(getIsoWeeksInYear(2025), 52);
  assert.equal(getIsoWeeksInYear(2026), 53);

  // 2024-12-30 (Mon) is ISO 2025 Week 1
  const dec30 = getIsoWeekParts(2024, 12, 30);
  assert.equal(dec30.isoYear, 2025);
  assert.equal(dec30.isoWeek, 1);

  // 2023-01-01 (Sun) is ISO 2022 Week 52
  const jan1_2023 = getIsoWeekParts(2023, 1, 1);
  assert.equal(jan1_2023.isoYear, 2022);
  assert.equal(jan1_2023.isoWeek, 52);

  // Reject Week 53 in a 52-week year
  assert.throws(() =>
    validateAndResolveBookletPeriod({ reportType: 'weekly', year: 2025, week: 53 })
  );

  // Accept Week 53 in a 53-week year (2026)
  const w53 = validateAndResolveBookletPeriod(
    { reportType: 'weekly', year: 2026, week: 53 },
    new Date('2027-02-01T00:00:00.000Z')
  );
  assert.equal(w53.period.startLocalIso, '2026-12-28');
  assert.equal(w53.period.endLocalInclusiveIso, '2027-01-03');
  assert.equal(w53.period.status, 'COMPLETE PERIOD');
});

test('Asia/Makassar (UTC+8) midnight boundaries and half-open UTC intervals prevent cross-period leakage', () => {
  // Exact WITA New Year boundary: 2025-12-31T16:00:00.000Z === 2026-01-01 00:00:00 WITA
  const yearly2025 = validateAndResolveBookletPeriod(
    { reportType: 'yearly', year: 2025 },
    new Date('2026-06-01T00:00:00.000Z')
  ).period;
  const yearly2026 = validateAndResolveBookletPeriod(
    { reportType: 'yearly', year: 2026 },
    new Date('2026-06-01T00:00:00.000Z')
  ).period;

  assert.equal(yearly2025.startUtc, '2024-12-31T16:00:00.000Z');
  assert.equal(yearly2025.endUtcExclusive, '2025-12-31T16:00:00.000Z');
  assert.equal(yearly2026.startUtc, '2025-12-31T16:00:00.000Z');
  assert.equal(yearly2026.endUtcExclusive, '2026-12-31T16:00:00.000Z');

  const edgeScrobbles = [
    makeScrobble('s1', '2025-12-31T15:59:59.999Z', 'Artist A', 'Last Moment 2025'), // 23:59:59.999 WITA Dec 31
    makeScrobble('s2', '2025-12-31T16:00:00.000Z', 'Artist B', 'First Moment 2026'), // 00:00:00.000 WITA Jan 1
  ];

  const in2025 = filterScrobblesHalfOpen(
    edgeScrobbles,
    yearly2025.startUtc,
    yearly2025.endUtcExclusive
  );
  const in2026 = filterScrobblesHalfOpen(
    edgeScrobbles,
    yearly2026.startUtc,
    yearly2026.endUtcExclusive
  );

  assert.equal(in2025.length, 1);
  assert.equal(in2025[0].scrobble.id, 's1');
  assert.equal(in2026.length, 1);
  assert.equal(in2026[0].scrobble.id, 's2');

  const zS2 = getMakassarZonedParts(new Date('2025-12-31T16:00:00.000Z'));
  assert.equal(zS2.dayIso, '2026-01-01');
  assert.equal(zS2.hour, 0);
});

test('Partial period status labels reflect current Asia/Makassar instant accurately', () => {
  const nowMidFeb = new Date('2026-02-11T04:00:00.000Z'); // 2026-02-11 12:00 WITA (ISO Week 7)

  const curWeek = validateAndResolveBookletPeriod(
    { reportType: 'weekly', year: 2026, week: 7 },
    nowMidFeb
  ).period;
  assert.equal(curWeek.status, 'WEEK IN PROGRESS');
  assert.equal(curWeek.isPartial, true);

  const pastWeek = validateAndResolveBookletPeriod(
    { reportType: 'weekly', year: 2026, week: 6 },
    nowMidFeb
  ).period;
  assert.equal(pastWeek.status, 'COMPLETE PERIOD');
  assert.equal(pastWeek.isPartial, false);

  const curMonth = validateAndResolveBookletPeriod(
    { reportType: 'monthly', year: 2026, month: 2 },
    nowMidFeb
  ).period;
  assert.equal(curMonth.status, 'MONTH TO DATE');

  const curYear = validateAndResolveBookletPeriod(
    { reportType: 'yearly', year: 2026 },
    nowMidFeb
  ).period;
  assert.equal(curYear.status, 'YEAR TO DATE');
});

test('Empty periods generate an honest 4-page empty booklet with zero fabricated metrics', () => {
  const now = new Date('2026-05-10T10:00:00.000Z');
  const { period, previousPeriod } = validateAndResolveBookletPeriod(
    { reportType: 'monthly', year: 2026, month: 4 },
    now
  );
  const data = aggregateBookletData([], [], [], period, previousPeriod, now);
  const { pages } = generateBookletNarratives(period, data);

  assert.equal(data.isEmpty, true);
  assert.equal(data.totals.scrobbles, 0);
  assert.equal(pages.length, 4);
  assert.equal(pages[0].folio, '01/04');
  assert.equal(pages[3].folio, '04/04');
  assert.match(pages[0].headline, /The Month in Music/);
  assert.match(pages[0].leadNarrative, /never fabricates/i);
});

test('Dynamic years, aggregation, discovery split, and narrative generation work coherently', () => {
  const now = new Date('2026-03-15T10:00:00.000Z');
  const artists: ArtistEntity[] = [];
  const albums: AlbumEntity[] = [];
  const scrobbles: NormalizedScrobble[] = [
    // Prior history in 2023 (makes 'Returning Band' known before March 2026)
    makeScrobble('p0', '2023-08-10T05:00:00.000Z', 'Returning Band', 'Old Song'),
    // Previous month (Feb 2026)
    makeScrobble('p1', '2026-02-14T08:00:00.000Z', 'Returning Band', 'Old Song'),
    // Target period (March 2026 in WITA)
    makeScrobble('m1', '2026-03-01T02:00:00.000Z', 'Returning Band', 'Old Song'),
    makeScrobble('m2', '2026-03-01T02:05:00.000Z', 'Returning Band', 'Second Track'),
    makeScrobble('m3', '2026-03-02T14:00:00.000Z', 'New Discovery', 'Debut Single'),
    makeScrobble('m4', '2026-03-02T14:04:00.000Z', 'New Discovery', 'Debut Single'),
    makeScrobble('m5', '2026-03-02T14:08:00.000Z', 'New Discovery', 'Second Cut'),
  ];

  const available = getAvailableBookletPeriods(scrobbles, now);
  assert.deepEqual(available.years, [2026, 2023]);

  const { period, previousPeriod } = validateAndResolveBookletPeriod(
    { reportType: 'monthly', year: 2026, month: 3 },
    now
  );
  const agg = aggregateBookletData(scrobbles, artists, albums, period, previousPeriod, now);
  const { pages } = generateBookletNarratives(period, agg);

  assert.equal(agg.isEmpty, false);
  assert.equal(agg.totals.scrobbles, 5);
  assert.equal(agg.totals.uniqueArtists, 2);
  assert.equal(agg.totals.activeDays, 2);
  assert.equal(agg.totals.durationAvailable, false);
  assert.equal(agg.discovery.newArtistsCount, 1);
  assert.equal(agg.discovery.returningArtistsCount, 1);
  assert.equal(agg.topArtists[0].name, 'New Discovery');
  assert.equal(agg.topArtists[0].isNewDiscovery, true);
  assert.equal(pages.length, 4);
  assert.equal(pages[0].headline, 'The Month in Music');
  assert.equal(pages[1].headline, 'A Month in Three Movements');
  assert.equal(pages[2].headline, 'The Artists Who Stayed');
  assert.equal(pages[3].headline, 'A Landscape of Sound');
});
