import type { ContinuityFlowConfig, ContinuityFlowRequest } from '../../../shared/types.ts';

const DAY_MS = 86_400_000;
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

const monthDayFormatter = new Intl.DateTimeFormat('en-US', {
  month: 'short',
  day: 'numeric',
  timeZone: 'UTC',
});

export interface BuiltPeriodWindow {
  id: string;
  label: string;
  shortLabel: string;
  order: number;
  startDateIso: string;
  endDateInclusiveIso: string;
  startUtc: string;
  endUtcExclusive: string;
  durationDays: number;
}

export interface PeriodBuildResult {
  periods: BuiltPeriodWindow[];
  effectiveStartIso: string;
  effectiveEndIso: string;
  totalDays: number;
  errors: string[];
}

function parseUtcMidnight(dateIso: string): number | null {
  if (!ISO_DATE_RE.test(dateIso)) return null;
  const ms = Date.parse(`${dateIso}T00:00:00.000Z`);
  return Number.isFinite(ms) ? ms : null;
}

function toIsoDate(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

/**
 * Builds synchronized, contiguous, non-overlapping periods for Continuity Flow.
 * Resolved open decision (Section 21.1):
 * - Uses anchored (start or end) contiguous windows so Count x Duration has zero overlap and zero gaps.
 * - Custom durations mode honors each period's explicit day count while staying contiguous.
 * - Effective bounds are always returned explicitly for UI display.
 */
export function buildContinuityPeriods(
  config: Pick<
    ContinuityFlowConfig,
    'anchorDate' | 'anchorSide' | 'periodMode' | 'periodCount' | 'intervalDays' | 'customDurations'
  >
): PeriodBuildResult {
  const errors: string[] = [];
  const count = Math.floor(Number(config.periodCount));
  if (!Number.isFinite(count) || count < 1) {
    return {
      periods: [],
      effectiveStartIso: '',
      effectiveEndIso: '',
      totalDays: 0,
      errors: ['Period count must be at least 1.'],
    };
  }
  if (count > 60) {
    return {
      periods: [],
      effectiveStartIso: '',
      effectiveEndIso: '',
      totalDays: 0,
      errors: ['Period count cannot exceed 60.'],
    };
  }

  const anchorMs = parseUtcMidnight(config.anchorDate);
  if (anchorMs === null) {
    return {
      periods: [],
      effectiveStartIso: '',
      effectiveEndIso: '',
      totalDays: 0,
      errors: ['Anchor date must be in YYYY-MM-DD format.'],
    };
  }

  const durations: number[] = [];
  if (config.periodMode === 'custom') {
    for (let i = 0; i < count; i++) {
      const raw = Number(config.customDurations[i] ?? config.intervalDays ?? 1);
      if (!Number.isFinite(raw) || raw < 1) {
        errors.push(`Period ${i + 1} duration must be at least 1 day.`);
        durations.push(1);
      } else {
        durations.push(Math.min(366, Math.floor(raw)));
      }
    }
  } else {
    const interval = Math.floor(Number(config.intervalDays));
    if (!Number.isFinite(interval) || interval < 1) {
      return {
        periods: [],
        effectiveStartIso: '',
        effectiveEndIso: '',
        totalDays: 0,
        errors: ['Interval duration must be at least 1 day.'],
      };
    }
    const clampedInterval = Math.min(366, interval);
    for (let i = 0; i < count; i++) {
      durations.push(clampedInterval);
    }
  }

  const totalDays = durations.reduce((acc, d) => acc + d, 0);
  // If anchored at 'end', anchorDate is inclusive end day -> exclusive end is anchorMs + 1 day
  const startOriginMs =
    config.anchorSide === 'start' ? anchorMs : anchorMs + DAY_MS - totalDays * DAY_MS;

  const periods: BuiltPeriodWindow[] = [];
  let cursorMs = startOriginMs;

  for (let i = 0; i < count; i++) {
    const dur = durations[i];
    const startMs = cursorMs;
    const endExclMs = startMs + dur * DAY_MS;
    const endInclMs = endExclMs - DAY_MS;
    const startDateIso = toIsoDate(startMs);
    const endDateInclusiveIso = toIsoDate(endInclMs);
    const shortStart = monthDayFormatter.format(new Date(startMs));
    const shortEnd = monthDayFormatter.format(new Date(endInclMs));
    const padNum = count >= 10 ? String(i + 1).padStart(2, '0') : String(i + 1);
    const shortLabel = `P${padNum}`;
    const label = dur === 1 ? `${shortStart}` : `${shortStart} – ${shortEnd}`;

    periods.push({
      id: `p_${padNum}_${startDateIso}_${dur}d`,
      label,
      shortLabel,
      order: i,
      startDateIso,
      endDateInclusiveIso,
      startUtc: new Date(startMs).toISOString(),
      endUtcExclusive: new Date(endExclMs).toISOString(),
      durationDays: dur,
    });

    cursorMs = endExclMs;
  }

  return {
    periods,
    effectiveStartIso: periods[0]?.startDateIso ?? '',
    effectiveEndIso: periods[periods.length - 1]?.endDateInclusiveIso ?? '',
    totalDays,
    errors,
  };
}

export function toRequestPeriods(periods: BuiltPeriodWindow[]): ContinuityFlowRequest['periods'] {
  return periods.map((p) => ({
    id: p.id,
    label: p.label,
    shortLabel: p.shortLabel,
    order: p.order,
    startUtc: p.startUtc,
    endUtcExclusive: p.endUtcExclusive,
    durationDays: p.durationDays,
  }));
}
