import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import type { TimePreset } from '../../shared/types.ts';
import { api } from '../lib/api.ts';
import { getBrowserTimeZone } from '../lib/time.ts';

export type ScopePreset = '7d' | '30d' | '90d' | '1y' | 'all' | 'custom';

export interface TimeScope {
  preset: ScopePreset;
  startDate?: string;
  endDate?: string;
}

export interface SpineDay {
  date: string;
  count: number;
  isZero: boolean;
  isMissing: boolean;
}

export interface ApiTimeRequest {
  preset: TimePreset;
  startDate?: string;
  endDate?: string;
}

interface TimeScopeContextValue {
  scope: TimeScope;
  setScope: (next: TimeScope) => void;
  apiRequest: ApiTimeRequest;
  range: { start: string; end: string };
  label: string;
  spineDays: SpineDay[];
  spineStatus: 'idle' | 'loading' | 'ready' | 'error';
  earliest: string | null;
  latest: string | null;
  rawCount: number;
  normalizedCount: number;
  unprocessedCount: number;
  refreshScope: () => void;
}

export const SCOPE_PRESETS: { value: ScopePreset; label: string }[] = [
  { value: '7d', label: '7D' },
  { value: '30d', label: '30D' },
  { value: '90d', label: '90D' },
  { value: '1y', label: '1Y' },
  { value: 'all', label: 'All time' },
];

export const SCOPE_LABELS: Record<ScopePreset, string> = {
  '7d': 'Last 7 days',
  '30d': 'Last 30 days',
  '90d': 'Last 90 days',
  '1y': 'Last 12 months',
  all: 'All time',
  custom: 'Custom range',
};

export function toIsoDate(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export function todayIso(): string {
  return toIsoDate(new Date());
}

export function shiftIsoDate(iso: string, deltaDays: number): string {
  const [y, m, d] = iso.split('-').map(Number);
  const dt = new Date(y, (m || 1) - 1, d || 1);
  dt.setDate(dt.getDate() + deltaDays);
  return toIsoDate(dt);
}

export function defaultCustomRange(): { start: string; end: string } {
  const end = todayIso();
  return { start: shiftIsoDate(end, -6), end };
}

export function resolveRange(scope: TimeScope, earliest: string | null, latest: string | null): { start: string; end: string } {
  const today = todayIso();
  switch (scope.preset) {
    case '7d':
      return { start: shiftIsoDate(today, -6), end: today };
    case '30d':
      return { start: shiftIsoDate(today, -29), end: today };
    case '90d':
      return { start: shiftIsoDate(today, -89), end: today };
    case '1y':
      return { start: shiftIsoDate(today, -364), end: today };
    case 'all':
      return { start: earliest || shiftIsoDate(today, -29), end: latest || today };
    case 'custom': {
      const fallback = defaultCustomRange();
      const start = scope.startDate || fallback.start;
      const end = scope.endDate || fallback.end;
      return start <= end ? { start, end } : { start: end, end: start };
    }
  }
}

export function toApiRequest(scope: TimeScope, fallbackRange: { start: string; end: string }): ApiTimeRequest {
  if (scope.preset === '7d') return { preset: '7d' };
  if (scope.preset === '30d') return { preset: '30d' };
  if (scope.preset === 'all') return { preset: 'all' };
  if (scope.preset === '90d' || scope.preset === '1y' || scope.preset === 'custom') {
    return { preset: 'custom', startDate: fallbackRange.start, endDate: fallbackRange.end };
  }
  return { preset: '30d' };
}

const TimeScopeContext = createContext<TimeScopeContextValue | null>(null);

export const TimeScopeProvider: React.FC<{ children: React.ReactNode; refreshToken?: number }> = ({
  children,
  refreshToken = 0,
}) => {
  const [scope, setScope] = useState<TimeScope>({ preset: '30d' });
  const [ready, setReady] = useState(false);
  const [spineDays, setSpineDays] = useState<SpineDay[]>([]);
  const [spineStatus, setSpineStatus] = useState<'idle' | 'loading' | 'ready' | 'error'>('idle');
  const [earliest, setEarliest] = useState<string | null>(null);
  const [latest, setLatest] = useState<string | null>(null);
  const [rawCount, setRawCount] = useState(0);
  const [normalizedCount, setNormalizedCount] = useState(0);
  const [unprocessedCount, setUnprocessedCount] = useState(0);
  const [manualRefresh, setManualRefresh] = useState(0);
  const hasInitializedScopeRef = useRef(false);

  const refreshScope = useCallback(() => {
    setManualRefresh((n) => n + 1);
  }, []);

  // Resolve the default scope once (30D when data exists in the last 30 days, else All time),
  // and refresh archive counts whenever data changes without overriding the user's selected scope.
  useEffect(() => {
    let active = true;
    api
      .getDataStatus()
      .then((status) => {
        if (!active) return;
        setRawCount(status.rawCount);
        setNormalizedCount(status.normalizedCount);
        setUnprocessedCount(status.unprocessedCount);
        if (!hasInitializedScopeRef.current) {
          hasInitializedScopeRef.current = true;
          const latestAt = status.latestScrobbleAt ? Date.parse(status.latestScrobbleAt) : NaN;
          const hasRecent = Number.isFinite(latestAt) && Date.now() - latestAt <= 30 * 86400_000;
          setScope({ preset: hasRecent ? '30d' : 'all' });
        }
      })
      .catch(() => {
        if (active && !hasInitializedScopeRef.current) {
          hasInitializedScopeRef.current = true;
          setScope({ preset: '30d' });
        }
      })
      .finally(() => {
        if (active) setReady(true);
      });
    return () => {
      active = false;
    };
  }, [refreshToken, manualRefresh]);

  // Full-archive daily density for the Time Spine (read-only query; no engine changes).
  useEffect(() => {
    let active = true;
    setSpineStatus('loading');
    api
      .runQuery({
        dimension: 'time_day',
        metric: 'total_scrobbles',
        aggregation: 'count',
        transformation: 'none',
        sortBy: 'chronological',
        limit: 0,
        timeScope: { preset: 'all' },
        filters: [],
        timeZone: getBrowserTimeZone(),
      })
      .then((res) => {
        if (!active) return;
        const days: SpineDay[] = res.rows.map((row) => ({
          date: row.key,
          count: row.isMissing ? 0 : Math.max(0, Math.round(row.value)),
          isZero: Boolean(row.isZero),
          isMissing: Boolean(row.isMissing),
        }));
        const realDays = days.filter((d) => !d.isMissing);
        setSpineDays(days);
        setEarliest(res.summary.dateRange?.start || realDays[0]?.date || null);
        setLatest(res.summary.dateRange?.end || realDays[realDays.length - 1]?.date || null);
        setSpineStatus('ready');
      })
      .catch(() => {
        if (active) setSpineStatus('error');
      });
    return () => {
      active = false;
    };
  }, [refreshToken, manualRefresh]);

  const updateScope = useCallback((next: TimeScope) => {
    setScope(next);
  }, []);

  const range = useMemo(() => resolveRange(scope, earliest, latest), [scope, earliest, latest]);
  const apiRequest = useMemo(() => toApiRequest(scope, range), [scope, range]);

  const value = useMemo<TimeScopeContextValue>(
    () => ({
      scope,
      setScope: updateScope,
      apiRequest,
      range,
      label: SCOPE_LABELS[scope.preset],
      spineDays,
      spineStatus,
      earliest,
      latest,
      rawCount,
      normalizedCount,
      unprocessedCount,
      refreshScope,
    }),
    [
      scope,
      updateScope,
      apiRequest,
      range,
      spineDays,
      spineStatus,
      earliest,
      latest,
      rawCount,
      normalizedCount,
      unprocessedCount,
      refreshScope,
    ]
  );

  if (!ready) {
    return <div className="min-h-screen bg-bg" aria-busy="true" />;
  }

  return <TimeScopeContext.Provider value={value}>{children}</TimeScopeContext.Provider>;
};

export function useTimeScope(): TimeScopeContextValue {
  const ctx = useContext(TimeScopeContext);
  if (!ctx) throw new Error('useTimeScope must be used inside TimeScopeProvider');
  return ctx;
}
