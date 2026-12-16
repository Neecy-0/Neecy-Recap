import type {
  BookletAvailablePeriodsResponse,
  BookletGenerateRequest,
  BookletPeriodMetadata,
  BookletPeriodStatus,
  NormalizedScrobble,
} from '../../../shared/types.ts';

export const BOOKLET_TIMEZONE = 'Asia/Makassar' as const;
export const BOOKLET_TIMEZONE_LABEL = 'Asia/Makassar (WITA, UTC+8)';

const MONTH_NAMES = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
] as const;

const SHORT_MONTH_NAMES = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
] as const;

export interface ZonedMakassarParts {
  year: number;
  month: number; // 1..12
  day: number; // 1..31
  hour: number; // 0..23
  minute: number;
  second: number;
  weekdayIso: number; // 1 (Mon) .. 7 (Sun)
  dayIso: string; // YYYY-MM-DD
  monthIso: string; // YYYY-MM
  isoYear: number;
  isoWeek: number; // 1..53
}

const makassarFormatter = new Intl.DateTimeFormat('en-CA', {
  timeZone: BOOKLET_TIMEZONE,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hourCycle: 'h23',
});

export function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

export function formatCalendarIso(year: number, month: number, day: number): string {
  return `${year}-${pad2(month)}-${pad2(day)}`;
}

export function shiftCalendarDate(
  year: number,
  month: number,
  day: number,
  deltaDays: number
): { year: number; month: number; day: number; dayIso: string } {
  const dt = new Date(Date.UTC(year, month - 1, day + deltaDays));
  const y = dt.getUTCFullYear();
  const m = dt.getUTCMonth() + 1;
  const d = dt.getUTCDate();
  return { year: y, month: m, day: d, dayIso: formatCalendarIso(y, m, d) };
}

export function getIsoWeekday(year: number, month: number, day: number): number {
  const dow = new Date(Date.UTC(year, month - 1, day)).getUTCDay();
  return dow === 0 ? 7 : dow; // Mon=1 .. Sun=7
}

export function getIsoWeekParts(
  year: number,
  month: number,
  day: number
): { isoYear: number; isoWeek: number } {
  const d = new Date(Date.UTC(year, month - 1, day));
  const dayNum = d.getUTCDay() || 7;
  // Move to Thursday of the same ISO week to obtain authoritative ISO week-year
  d.setUTCDate(d.getUTCDate() + 4 - dayNum);
  const isoYear = d.getUTCFullYear();
  const yearStart = new Date(Date.UTC(isoYear, 0, 1));
  const isoWeek = Math.ceil(((d.getTime() - yearStart.getTime()) / 86400_000 + 1) / 7);
  return { isoYear, isoWeek };
}

/**
 * Per ISO 8601, December 28 of any ISO year is always in that ISO year's final week (52 or 53).
 */
export function getIsoWeeksInYear(isoYear: number): 52 | 53 {
  const { isoWeek } = getIsoWeekParts(isoYear, 12, 28);
  return isoWeek === 53 ? 53 : 52;
}

/**
 * Returns the Monday local calendar date (YYYY, M, D) for a given ISO 8601 week-year and week.
 */
export function getIsoWeekStartCalendarDate(
  isoYear: number,
  isoWeek: number
): { year: number; month: number; day: number; dayIso: string } {
  // Jan 4 is always inside ISO week 1
  const jan4Weekday = getIsoWeekday(isoYear, 1, 4);
  const mondayWeek1 = shiftCalendarDate(isoYear, 1, 4, -(jan4Weekday - 1));
  return shiftCalendarDate(mondayWeek1.year, mondayWeek1.month, mondayWeek1.day, (isoWeek - 1) * 7);
}

export function getMakassarZonedParts(date: Date): ZonedMakassarParts {
  const map: Record<string, string> = {};
  for (const part of makassarFormatter.formatToParts(date)) {
    map[part.type] = part.value;
  }
  const year = Number(map.year);
  const month = Number(map.month);
  const day = Number(map.day);
  const hour = Number(map.hour) % 24;
  const minute = Number(map.minute);
  const second = Number(map.second);
  const weekdayIso = getIsoWeekday(year, month, day);
  const { isoYear, isoWeek } = getIsoWeekParts(year, month, day);

  return {
    year,
    month,
    day,
    hour,
    minute,
    second,
    weekdayIso,
    dayIso: `${map.year}-${map.month}-${map.day}`,
    monthIso: `${map.year}-${map.month}`,
    isoYear,
    isoWeek,
  };
}

/**
 * Converts a wall-clock datetime in Asia/Makassar to its canonical UTC Date.
 */
export function makassarDateTimeToUtc(
  year: number,
  month: number,
  day: number,
  hour = 0,
  minute = 0,
  second = 0,
  ms = 0
): Date {
  const guess = Date.UTC(year, month - 1, day, hour, minute, second, ms);
  const zoned = getMakassarZonedParts(new Date(guess));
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

export function enumerateLocalDays(startIso: string, endInclusiveIso: string): string[] {
  const out: string[] = [];
  const [sy, sm, sd] = startIso.split('-').map(Number);
  let cur = { year: sy, month: sm, day: sd, dayIso: startIso };
  for (let i = 0; i < 400; i++) {
    if (cur.dayIso > endInclusiveIso) break;
    out.push(cur.dayIso);
    cur = shiftCalendarDate(cur.year, cur.month, cur.day, 1);
  }
  return out;
}

export function getDaysInMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

export function formatReadableDate(dayIso: string, includeYear = true): string {
  const [y, m, d] = dayIso.split('-').map(Number);
  const shortMonth = SHORT_MONTH_NAMES[m - 1] ?? '';
  return includeYear ? `${shortMonth} ${d}, ${y}` : `${shortMonth} ${d}`;
}

export function getAvailableBookletPeriods(
  scrobbles: NormalizedScrobble[],
  now: Date = new Date()
): BookletAvailablePeriodsResponse {
  const nowParts = getMakassarZonedParts(now);
  const yearSet = new Set<number>([nowParts.year, nowParts.isoYear]);

  let minTs: number | null = null;
  let maxTs: number | null = null;

  for (const s of scrobbles) {
    const t = Date.parse(s.listenedAtUtc);
    if (Number.isNaN(t)) continue;
    if (minTs === null || t < minTs) minTs = t;
    if (maxTs === null || t > maxTs) maxTs = t;
    const zoned = getMakassarZonedParts(new Date(t));
    yearSet.add(zoned.year);
    yearSet.add(zoned.isoYear);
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
    earliestScrobbleAtUtc: minTs !== null ? new Date(minTs).toISOString() : null,
    latestScrobbleAtUtc: maxTs !== null ? new Date(maxTs).toISOString() : null,
    totalNormalizedScrobbles: scrobbles.length,
  };
}

export function validateAndResolveBookletPeriod(
  req: BookletGenerateRequest,
  now: Date = new Date()
): { period: BookletPeriodMetadata; previousPeriod: BookletPeriodMetadata } {
  const { reportType, year } = req;
  if (!['weekly', 'monthly', 'yearly'].includes(reportType)) {
    throw new Error('Invalid reportType. Expected weekly, monthly, or yearly.');
  }
  if (!Number.isInteger(year) || year < 1970 || year > 2100) {
    throw new Error('Invalid year selected.');
  }

  const resolveSingle = (
    rType: BookletGenerateRequest['reportType'],
    yr: number,
    wk?: number,
    mo?: number
  ): BookletPeriodMetadata => {
    let startCal: { year: number; month: number; day: number; dayIso: string };
    let endExclCal: { year: number; month: number; day: number; dayIso: string };
    let endInclCal: { year: number; month: number; day: number; dayIso: string };
    let periodLabel = '';
    let periodSubtitle = '';

    if (rType === 'weekly') {
      const maxWeeks = getIsoWeeksInYear(yr);
      const weekNum = wk ?? 1;
      if (!Number.isInteger(weekNum) || weekNum < 1 || weekNum > maxWeeks) {
        throw new Error(`Week ${weekNum} does not exist in ISO week-year ${yr} (max ${maxWeeks}).`);
      }
      startCal = getIsoWeekStartCalendarDate(yr, weekNum);
      endExclCal = shiftCalendarDate(startCal.year, startCal.month, startCal.day, 7);
      endInclCal = shiftCalendarDate(startCal.year, startCal.month, startCal.day, 6);
      periodLabel = `${yr} · ISO Week ${pad2(weekNum)}`;
      const sameYear = startCal.year === endInclCal.year;
      periodSubtitle = `${formatReadableDate(startCal.dayIso, !sameYear)} – ${formatReadableDate(endInclCal.dayIso, true)}`;
    } else if (rType === 'monthly') {
      const monthNum = mo ?? 1;
      if (!Number.isInteger(monthNum) || monthNum < 1 || monthNum > 12) {
        throw new Error('Month must be between 1 and 12.');
      }
      startCal = {
        year: yr,
        month: monthNum,
        day: 1,
        dayIso: formatCalendarIso(yr, monthNum, 1),
      };
      const nextY = monthNum === 12 ? yr + 1 : yr;
      const nextM = monthNum === 12 ? 1 : monthNum + 1;
      endExclCal = {
        year: nextY,
        month: nextM,
        day: 1,
        dayIso: formatCalendarIso(nextY, nextM, 1),
      };
      endInclCal = shiftCalendarDate(endExclCal.year, endExclCal.month, endExclCal.day, -1);
      periodLabel = `${MONTH_NAMES[monthNum - 1]} ${yr}`;
      periodSubtitle = `${formatReadableDate(startCal.dayIso, false)} – ${formatReadableDate(endInclCal.dayIso, true)}`;
    } else {
      startCal = {
        year: yr,
        month: 1,
        day: 1,
        dayIso: formatCalendarIso(yr, 1, 1),
      };
      endExclCal = {
        year: yr + 1,
        month: 1,
        day: 1,
        dayIso: formatCalendarIso(yr + 1, 1, 1),
      };
      endInclCal = {
        year: yr,
        month: 12,
        day: 31,
        dayIso: formatCalendarIso(yr, 12, 31),
      };
      periodLabel = `Year ${yr}`;
      periodSubtitle = `Jan 1 – Dec 31, ${yr}`;
    }

    const startUtcDate = makassarDateTimeToUtc(startCal.year, startCal.month, startCal.day, 0, 0, 0, 0);
    const endUtcExclDate = makassarDateTimeToUtc(
      endExclCal.year,
      endExclCal.month,
      endExclCal.day,
      0,
      0,
      0,
      0
    );

    const startMs = startUtcDate.getTime();
    const endExclMs = endUtcExclDate.getTime();
    const nowMs = now.getTime();

    const totalCalendarDays = Math.max(1, Math.round((endExclMs - startMs) / 86400_000));
    const isFuture = nowMs < startMs;
    const isPartial = !isFuture && nowMs < endExclMs;

    const nowParts = getMakassarZonedParts(now);
    let elapsedCalendarDays = totalCalendarDays;
    if (isFuture) {
      elapsedCalendarDays = 0;
    } else if (isPartial) {
      const startDayMs = Date.UTC(startCal.year, startCal.month - 1, startCal.day);
      const todayMs = Date.UTC(nowParts.year, nowParts.month - 1, nowParts.day);
      elapsedCalendarDays = Math.min(
        totalCalendarDays,
        Math.max(1, Math.round((todayMs - startDayMs) / 86400_000) + 1)
      );
    }

    let status: BookletPeriodStatus = 'COMPLETE PERIOD';
    if (isPartial || isFuture) {
      if (rType === 'weekly') status = 'WEEK IN PROGRESS';
      else if (rType === 'monthly') status = 'MONTH TO DATE';
      else status = 'YEAR TO DATE';
    }

    return {
      reportType: rType,
      year: yr,
      week: rType === 'weekly' ? (wk ?? 1) : undefined,
      month: rType === 'monthly' ? (mo ?? 1) : undefined,
      timezone: BOOKLET_TIMEZONE,
      timezoneLabel: BOOKLET_TIMEZONE_LABEL,
      periodLabel,
      periodSubtitle,
      rangeDisplay: `${startCal.dayIso} to ${endInclCal.dayIso} (WITA)`,
      startLocalIso: startCal.dayIso,
      endLocalInclusiveIso: endInclCal.dayIso,
      startUtc: startUtcDate.toISOString(),
      endUtcExclusive: endUtcExclDate.toISOString(),
      status,
      isPartial,
      isFuture,
      totalCalendarDays,
      elapsedCalendarDays,
    };
  };

  const period = resolveSingle(reportType, year, req.week, req.month);

  // Resolve the immediately preceding comparable period
  let previousPeriod: BookletPeriodMetadata;
  if (reportType === 'weekly') {
    const wk = req.week ?? 1;
    if (wk > 1) {
      previousPeriod = resolveSingle('weekly', year, wk - 1);
    } else {
      const prevYear = year - 1;
      previousPeriod = resolveSingle('weekly', prevYear, getIsoWeeksInYear(prevYear));
    }
  } else if (reportType === 'monthly') {
    const mo = req.month ?? 1;
    if (mo > 1) {
      previousPeriod = resolveSingle('monthly', year, undefined, mo - 1);
    } else {
      previousPeriod = resolveSingle('monthly', year - 1, undefined, 12);
    }
  } else {
    previousPeriod = resolveSingle('yearly', year - 1);
  }

  return { period, previousPeriod };
}
