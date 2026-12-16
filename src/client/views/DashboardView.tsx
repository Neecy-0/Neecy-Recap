import React, { useEffect, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  ChevronLeft,
  ChevronRight,
  Database,
  Download,
} from 'lucide-react';
import type {
  DashboardSummary,
  PaginatedScrobblesResult,
  ScrobbleSortColumn,
  ScrobbleSortDirection,
  TimePreset,
} from '../../shared/types.ts';
import { api } from '../lib/api.ts';
import {
  formatListenBrainzTimestamp,
  formatListenBrainzTooltip,
  formatLocalDateTime,
  getBrowserTimeZone,
} from '../lib/time.ts';
import { ListeningActivityBarChart, MostActiveHourCircularChart } from '../components/DashboardCharts.tsx';
import type { AppRoute } from '../components/TopBar.tsx';

interface DashboardViewProps {
  refreshToken: number;
  onNavigate: (route: AppRoute, path?: string) => void;
  onDataLoaded: () => void;
  onNotify: (msg: string, tone?: 'info' | 'error') => void;
}

const PAGE_SIZE_OPTIONS: (10 | 15 | 30 | 50)[] = [10, 15, 30, 50];

function buildPageNumbers(current: number, total: number): (number | 'ellipsis')[] {
  if (total <= 7) {
    return Array.from({ length: total }, (_, i) => i + 1);
  }
  const pages: (number | 'ellipsis')[] = [1];
  const left = Math.max(2, current - 1);
  const right = Math.min(total - 1, current + 1);
  if (left > 2) pages.push('ellipsis');
  for (let p = left; p <= right; p++) pages.push(p);
  if (right < total - 1) pages.push('ellipsis');
  pages.push(total);
  return pages;
}

function computeAvgPerDay(summary: DashboardSummary): number {
  const startMs = Date.parse(`${summary.timeScope.startDate}T00:00:00.000Z`);
  const endMs = Date.parse(`${summary.timeScope.endDate}T00:00:00.000Z`);
  const scopeDays =
    Number.isFinite(startMs) && Number.isFinite(endMs) && endMs >= startMs
      ? Math.round((endMs - startMs) / 86400_000) + 1
      : Math.max(1, summary.listeningActivity.length);
  return Math.round(summary.totals.scrobbles / Math.max(1, scopeDays));
}

function formatLocalCalDate(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function getDefaultCustomDates(): { start: string; end: string } {
  const now = new Date();
  const endLocal = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const startLocal = new Date(endLocal.getFullYear(), endLocal.getMonth(), endLocal.getDate() - 6);
  return {
    start: formatLocalCalDate(startLocal),
    end: formatLocalCalDate(endLocal),
  };
}

const EntityCardCoverArt: React.FC<{ url?: string | null; fallbacks?: string[] }> = ({
  url,
  fallbacks = [],
}) => {
  const candidates = [url, ...fallbacks].filter((u): u is string => Boolean(u));
  const candidatesKey = candidates.join('|');
  const [attemptIndex, setAttemptIndex] = useState(0);

  useEffect(() => {
    setAttemptIndex(0);
  }, [candidatesKey]);

  const activeUrl = candidates[attemptIndex];
  if (!activeUrl) return null;

  return (
    <div aria-hidden="true" className="absolute inset-0 pointer-events-none select-none overflow-hidden">
      <img
        key={activeUrl}
        src={activeUrl}
        alt=""
        loading="lazy"
        onError={() => setAttemptIndex((prev) => prev + 1)}
        className="absolute inset-y-0 right-0 w-[68%] h-full object-cover object-center opacity-85 dark:opacity-70"
      />
      <div className="absolute inset-0 bg-gradient-to-r from-[#FFFFFF] from-30% via-[#FFFFFF]/88 via-62% to-[#FFFFFF]/25 dark:from-[#1A1A18] dark:from-30% dark:via-[#1A1A18]/88 dark:via-62% dark:to-[#1A1A18]/30" />
    </div>
  );
};

export const DashboardView: React.FC<DashboardViewProps> = ({
  refreshToken,
  onNavigate,
  onDataLoaded,
  onNotify,
}) => {
  const [preset, setPreset] = useState<TimePreset>('7d');
  const [customStart, setCustomStart] = useState(() => getDefaultCustomDates().start);
  const [customEnd, setCustomEnd] = useState(() => getDefaultCustomDates().end);
  const [summary, setSummary] = useState<DashboardSummary | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadingSample, setLoadingSample] = useState(false);

  const [scrobblePage, setScrobblePage] = useState(1);
  const [scrobblePageSize, setScrobblePageSize] = useState<10 | 15 | 30 | 50>(10);
  const [sortBy, setSortBy] = useState<ScrobbleSortColumn>('timestamp');
  const [sortDir, setSortDir] = useState<ScrobbleSortDirection>('desc');
  const [scrobbleResult, setScrobbleResult] = useState<PaginatedScrobblesResult | null>(null);
  const [scrobblesLoading, setScrobblesLoading] = useState(true);

  useEffect(() => {
    let active = true;
    setLoading(true);
    api
      .getDashboard(
        preset,
        preset === 'custom' ? customStart : undefined,
        preset === 'custom' ? customEnd : undefined
      )
      .then((res) => {
        if (active) {
          setSummary(res);
          setLoading(false);
        }
      })
      .catch((err) => {
        if (active) {
          setLoading(false);
          onNotify(err.message || 'Failed to load dashboard summary', 'error');
        }
      });
    return () => {
      active = false;
    };
  }, [preset, customStart, customEnd, refreshToken]);

  useEffect(() => {
    let active = true;
    setScrobblesLoading(true);
    api
      .getScrobbles({
        page: scrobblePage,
        pageSize: scrobblePageSize,
        sortBy,
        sortDir,
      })
      .then((res) => {
        if (active) {
          setScrobbleResult(res);
          if (res.page !== scrobblePage) {
            setScrobblePage(res.page);
          }
          setScrobblesLoading(false);
        }
      })
      .catch((err) => {
        if (active) {
          setScrobblesLoading(false);
          onNotify(err.message || 'Failed to load scrobble history', 'error');
        }
      });
    return () => {
      active = false;
    };
  }, [scrobblePage, scrobblePageSize, sortBy, sortDir, refreshToken]);

  const handleSort = (col: ScrobbleSortColumn) => {
    setScrobblePage(1);
    if (sortBy === col) {
      setSortDir((d) => (d === 'asc' ? 'desc' : 'asc'));
    } else {
      setSortBy(col);
      setSortDir(col === 'timestamp' ? 'desc' : 'asc');
    }
  };

  const handlePageSizeChange = (size: 10 | 15 | 30 | 50) => {
    setScrobblePageSize(size);
    setScrobblePage(1);
  };

  const handleLoadSample = async () => {
    setLoadingSample(true);
    try {
      const res = await api.loadSampleArchive();
      onNotify(`Loaded ${res.inserted} sample scrobbles (${res.duplicates} duplicates skipped).`);
      onDataLoaded();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Failed to load sample archive', 'error');
    } finally {
      setLoadingSample(false);
    }
  };

  const mobilePresets: { id: TimePreset; label: string }[] = [
    { id: '7d', label: '7 Days' },
    { id: '30d', label: '30 Days' },
    { id: '12m', label: '12 Months' },
    { id: 'all', label: 'All Time' },
    { id: 'custom', label: 'Custom' },
  ];

  const desktopFixedPresets: { id: TimePreset; label: string }[] = [
    { id: '7d', label: '7 Days' },
    { id: '14d', label: '14 Days' },
    { id: '30d', label: '30 Days' },
    { id: '12m', label: '12 Months' },
    { id: 'all', label: 'All Time' },
  ];

  const isEmpty = summary && summary.dataStatus.normalizedCount === 0;

  return (
    <div className="w-full max-w-[1600px] mx-auto px-4 md:px-8 flex-1 flex flex-col justify-between min-h-[calc(100vh-54px)]">
      <div className="flex-1 flex flex-col">
        {/* Subheader */}
        <section className="flex flex-col lg:flex-row lg:items-end justify-between gap-3 pt-[14px] pb-[12px] border-b-[1.5px] border-[#DDDCD5] dark:border-[#333330] shrink-0">
          <div>
            <h1 className="font-display text-[1.6rem] font-extrabold tracking-[-0.035em] leading-[1.1] text-[#111111] dark:text-[#E1DCC9]">
              Listening Overview
            </h1>
          </div>

          {/* Mobile Date Scope (current model preserved) */}
          <div className="flex md:hidden flex-wrap items-center gap-2">
            <div
              role="group"
              aria-label="Dashboard Date Scope"
              className="inline-flex flex-wrap items-center bg-[#FFFFFF] dark:bg-[#1A1A18] border-[1.5px] border-[#DDDCD5] dark:border-[#333330] p-[3px] gap-[4px]"
            >
              {mobilePresets.map((p) => (
                <button
                  key={p.id}
                  type="button"
                  onClick={() => setPreset(p.id)}
                  className={`px-3 py-[5px] text-[0.72rem] font-semibold text-center transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                    preset === p.id
                      ? 'bg-[#FFE8A3] dark:bg-[#3D3519] text-[#111111] dark:text-[#FFE8A3] font-bold border border-[#111111] dark:border-[#FFE8A3]'
                      : 'text-[#5C5C58] dark:text-[#A1A19A] hover:text-[#111111] dark:hover:text-[#E1DCC9] border border-transparent'
                  }`}
                >
                  {p.label}
                </button>
              ))}
            </div>

            {preset === 'custom' && (
              <div className="flex items-center gap-2 text-xs font-mono">
                <input
                  id="mobile-custom-from"
                  type="date"
                  value={customStart}
                  onChange={(e) => setCustomStart(e.target.value)}
                  aria-label="Start date"
                  className="px-2.5 py-1 bg-[#FFFFFF] dark:bg-[#181816] border-[1.5px] border-[#DDDCD5] dark:border-[#333330] text-[#111111] dark:text-[#E1DCC9]"
                />
                <span className="text-[#5C5C58] dark:text-[#A1A19A]">to</span>
                <input
                  id="mobile-custom-to"
                  type="date"
                  value={customEnd}
                  onChange={(e) => setCustomEnd(e.target.value)}
                  aria-label="End date"
                  className="px-2.5 py-1 bg-[#FFFFFF] dark:bg-[#181816] border-[1.5px] border-[#DDDCD5] dark:border-[#333330] text-[#111111] dark:text-[#E1DCC9]"
                />
              </div>
            )}
          </div>

          {/* Desktop Date Scope (2-row layout) */}
          <div
            role="group"
            aria-label="Dashboard Date Scope"
            className="hidden md:flex flex-col justify-between gap-[4px] bg-[#FFFFFF] dark:bg-[#1A1A18] border-[1.5px] border-[#DDDCD5] dark:border-[#333330] p-[3px] shrink-0"
          >
            <div className="grid grid-cols-5 gap-[4px]">
              {desktopFixedPresets.map((p) => (
                <button
                  key={p.id}
                  type="button"
                  onClick={() => setPreset(p.id)}
                  className={`px-3 py-[5px] text-[0.72rem] font-semibold text-center transition-colors whitespace-nowrap cursor-pointer ${
                    preset === p.id
                      ? 'bg-[#FFE8A3] dark:bg-[#3D3519] text-[#111111] dark:text-[#FFE8A3] font-bold border border-[#111111] dark:border-[#FFE8A3]'
                      : 'text-[#5C5C58] dark:text-[#A1A19A] hover:text-[#111111] dark:hover:text-[#E1DCC9] border border-transparent'
                  }`}
                >
                  {p.label}
                </button>
              ))}
            </div>

            <div className="flex items-center justify-between gap-3 border-t border-[#ECEBE4] dark:border-[#2A2A27] pt-[4px]">
              <button
                type="button"
                onClick={() => setPreset('custom')}
                className={`px-3 py-[4px] text-[0.72rem] font-semibold text-center transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  preset === 'custom'
                    ? 'bg-[#FFE8A3] dark:bg-[#3D3519] text-[#111111] dark:text-[#FFE8A3] font-bold border border-[#111111] dark:border-[#FFE8A3]'
                    : 'text-[#5C5C58] dark:text-[#A1A19A] hover:text-[#111111] dark:hover:text-[#E1DCC9] border border-transparent'
                }`}
              >
                Custom
              </button>

              <div className="flex items-center gap-2 font-mono text-[0.7rem]">
                <label
                  htmlFor="desktop-custom-from"
                  className="text-[#5C5C58] dark:text-[#A1A19A] uppercase tracking-[0.04em] text-[0.65rem] font-semibold"
                >
                  From
                </label>
                <input
                  id="desktop-custom-from"
                  type="date"
                  value={customStart}
                  onChange={(e) => {
                    setCustomStart(e.target.value);
                    setPreset('custom');
                  }}
                  aria-label="From date"
                  className={`px-2 py-[3px] bg-[#FFFFFF] dark:bg-[#181816] border text-[0.7rem] text-[#111111] dark:text-[#E1DCC9] transition-colors ${
                    preset === 'custom'
                      ? 'border-[#111111] dark:border-[#FFE8A3]'
                      : 'border-[#DDDCD5] dark:border-[#333330]'
                  }`}
                />
                <label
                  htmlFor="desktop-custom-to"
                  className="text-[#5C5C58] dark:text-[#A1A19A] uppercase tracking-[0.04em] text-[0.65rem] font-semibold ml-1"
                >
                  To
                </label>
                <input
                  id="desktop-custom-to"
                  type="date"
                  value={customEnd}
                  onChange={(e) => {
                    setCustomEnd(e.target.value);
                    setPreset('custom');
                  }}
                  aria-label="To date"
                  className={`px-2 py-[3px] bg-[#FFFFFF] dark:bg-[#181816] border text-[0.7rem] text-[#111111] dark:text-[#E1DCC9] transition-colors ${
                    preset === 'custom'
                      ? 'border-[#111111] dark:border-[#FFE8A3]'
                      : 'border-[#DDDCD5] dark:border-[#333330]'
                  }`}
                />
              </div>
            </div>
          </div>
        </section>

        {/* Empty State when no scrobbles exist yet */}
        {!loading && isEmpty && (
          <section className="mt-[14px] bg-[#FFFFFF] dark:bg-[#1A1A18] border-[1.5px] border-[#DDDCD5] dark:border-[#333330] p-8 md:p-10">
            <div className="max-w-2xl space-y-4">
              <h2 className="font-display text-xl font-extrabold text-[#111111] dark:text-[#E1DCC9]">
                No listening records ingested yet
              </h2>
              <p className="text-sm text-[#5C5C58] dark:text-[#A1A19A] leading-relaxed">
                Neecap starts clean with manual synchronization. Connect a public ListenBrainz username, import a CSV or JSON scrobble file in Settings, or load the deterministic 30-day sample archive to inspect all visualizations immediately.
              </p>
              <div className="flex flex-wrap items-center gap-3 pt-2">
                <button
                  type="button"
                  onClick={() => onNavigate('settings', '/settings')}
                  className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold bg-[#111111] dark:bg-[#E1DCC9] text-[#FFFFFF] dark:text-[#121212] hover:bg-[#2F2F2D] dark:hover:bg-[#FFFFFF] transition-colors cursor-pointer whitespace-nowrap shrink-0"
                >
                  <Database className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>Configure ListenBrainz or Import</span>
                </button>
                <button
                  type="button"
                  onClick={handleLoadSample}
                  disabled={loadingSample}
                  className="inline-flex items-center gap-2 px-4 py-2 text-xs font-bold font-mono bg-[#FFE8A3] dark:bg-[#3D3519] text-[#111111] dark:text-[#FFE8A3] border-[1.5px] border-[#111111] dark:border-[#FFE8A3] hover:bg-[#111111] hover:text-[#FFE8A3] dark:hover:bg-[#FFE8A3] dark:hover:text-[#111111] transition-colors cursor-pointer whitespace-nowrap shrink-0 disabled:opacity-60"
                >
                  <Download className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>{loadingSample ? 'Loading Archive...' : 'Load Sample Scrobble Archive'}</span>
                </button>
              </div>
            </div>
          </section>
        )}

        {/* Variation 9 Balanced 2-Column Grid */}
        {summary && !isEmpty && (
          <main className="grid grid-cols-1 md:grid-cols-[minmax(0,1.55fr)_1fr] xl:grid-cols-[800px_1fr] md:grid-rows-[auto_auto_auto] gap-[14px] pt-[14px] pb-4 flex-1">
            {/* Row 1, Col 1: Activity Card */}
            <section className="bg-[#FFFFFF] dark:bg-[#1A1A18] border-[1.5px] border-[#DDDCD5] dark:border-[#333330] px-[18px] py-[14px] flex flex-col justify-between md:col-start-1 md:row-start-1">
              <div className="flex flex-wrap items-baseline justify-between gap-2 mb-2">
                <div>
                  <h2 className="font-display text-[0.95rem] font-extrabold tracking-[-0.02em] text-[#111111] dark:text-[#E1DCC9]">
                    Listening Activity
                  </h2>
                </div>
                <div className="flex items-baseline gap-2.5 text-[0.76rem] tabular-nums whitespace-nowrap">
                  <span>
                    <strong className="font-bold text-[#111111] dark:text-[#E1DCC9]">
                      {summary.totals.scrobbles.toLocaleString()}
                    </strong>{' '}
                    <span className="font-normal text-[#5C5C58] dark:text-[#A1A19A]">Song</span>
                  </span>
                  <span className="text-[#DDDCD5] dark:text-[#333330]" aria-hidden="true">·</span>
                  <span>
                    <strong className="font-bold text-[#111111] dark:text-[#E1DCC9]">
                      {computeAvgPerDay(summary).toLocaleString()}
                    </strong>{' '}
                    <span className="font-normal text-[#5C5C58] dark:text-[#A1A19A]">/ Day</span>
                  </span>
                </div>
              </div>

              <ListeningActivityBarChart data={summary.listeningActivity} />
            </section>

            {/* Row 1, Col 2: Most Active Hour */}
            <section className="bg-[#FFFFFF] dark:bg-[#1A1A18] border-[1.5px] border-[#DDDCD5] dark:border-[#333330] px-[18px] py-[14px] flex flex-col justify-between md:col-start-2 md:row-start-1">
              <div className="mb-1">
                <h2 className="font-display text-[0.95rem] font-extrabold tracking-[-0.02em] text-[#111111] dark:text-[#E1DCC9]">
                  Most Active Hour
                </h2>
              </div>

              <MostActiveHourCircularChart data={summary.activeHours} />

              <div className="border-t-[1.5px] border-[#DDDCD5] dark:border-[#333330] pt-2 flex items-center justify-between font-mono text-[10px] text-[#5C5C58] dark:text-[#A1A19A] tabular-nums">
                <span>Active days: {summary.totals.listeningDays}</span>
                <span>Unique tracks: {summary.totals.uniqueTracks}</span>
              </div>
            </section>

            {/* Row 2, Col 1: 4 Top Cards (2x2 Grid) */}
            <section
              aria-label="Top Entities in Scope"
              className="grid grid-cols-1 sm:grid-cols-2 sm:grid-rows-2 gap-[10px] md:col-start-1 md:row-start-2"
            >
              <div className="relative overflow-hidden bg-[#FFFFFF] dark:bg-[#1A1A18] border-[1.5px] border-[#DDDCD5] dark:border-[#333330] px-[14px] py-[10px] flex flex-col justify-between min-w-0">
                <EntityCardCoverArt
                  url={summary.topArtist?.coverArtUrl}
                  fallbacks={summary.topArtist?.coverArtFallbacks}
                />
                <div className="relative z-10 font-mono text-[0.62rem] font-semibold tracking-[0.08em] uppercase text-[#5C5C58] dark:text-[#A1A19A]">
                  Top Artist
                </div>
                {summary.topArtist ? (
                  <div className="relative z-10 mt-1">
                    <div className="font-display text-[1.02rem] font-bold text-[#111111] dark:text-[#E1DCC9] truncate" title={summary.topArtist.name}>
                      {summary.topArtist.name}
                    </div>
                    <div className="mt-0.5 font-mono text-[0.65rem] text-[#5C5C58] dark:text-[#A1A19A] tabular-nums truncate">
                      {summary.topArtist.count} scrobbles · {summary.topArtist.share}% share · {summary.topArtist.uniqueTracks} tracks
                    </div>
                  </div>
                ) : (
                  <div className="relative z-10 mt-1 text-xs text-[#5C5C58] dark:text-[#A1A19A]">Zero scrobbles in selected range</div>
                )}
              </div>

              <div className="relative overflow-hidden bg-[#FFFFFF] dark:bg-[#1A1A18] border-[1.5px] border-[#DDDCD5] dark:border-[#333330] px-[14px] py-[10px] flex flex-col justify-between min-w-0">
                <EntityCardCoverArt
                  url={summary.topTrack?.coverArtUrl}
                  fallbacks={summary.topTrack?.coverArtFallbacks}
                />
                <div className="relative z-10 font-mono text-[0.62rem] font-semibold tracking-[0.08em] uppercase text-[#5C5C58] dark:text-[#A1A19A]">
                  Top Track
                </div>
                {summary.topTrack ? (
                  <div className="relative z-10 mt-1">
                    <div className="font-display text-[1.02rem] font-bold text-[#111111] dark:text-[#E1DCC9] truncate" title={summary.topTrack.name}>
                      {summary.topTrack.name}
                    </div>
                    <div className="mt-0.5 font-mono text-[0.65rem] text-[#5C5C58] dark:text-[#A1A19A] tabular-nums truncate">
                      {summary.topTrack.artistName} · {summary.topTrack.count} scrobbles · {summary.topTrack.share}% share
                    </div>
                  </div>
                ) : (
                  <div className="relative z-10 mt-1 text-xs text-[#5C5C58] dark:text-[#A1A19A]">Zero scrobbles in selected range</div>
                )}
              </div>

              <div className="relative overflow-hidden bg-[#FFFFFF] dark:bg-[#1A1A18] border-[1.5px] border-[#DDDCD5] dark:border-[#333330] px-[14px] py-[10px] flex flex-col justify-between min-w-0">
                <EntityCardCoverArt
                  url={summary.topAlbum?.coverArtUrl}
                  fallbacks={summary.topAlbum?.coverArtFallbacks}
                />
                <div className="relative z-10 font-mono text-[0.62rem] font-semibold tracking-[0.08em] uppercase text-[#5C5C58] dark:text-[#A1A19A]">
                  Top Album
                </div>
                {summary.topAlbum ? (
                  <div className="relative z-10 mt-1">
                    <div className="font-display text-[1.02rem] font-bold text-[#111111] dark:text-[#E1DCC9] truncate" title={summary.topAlbum.name}>
                      {summary.topAlbum.name}
                    </div>
                    <div className="mt-0.5 font-mono text-[0.65rem] text-[#5C5C58] dark:text-[#A1A19A] tabular-nums truncate">
                      {summary.topAlbum.artistName} · {summary.topAlbum.count} scrobbles · {summary.topAlbum.share}% share
                    </div>
                  </div>
                ) : (
                  <div className="relative z-10 mt-1 text-xs text-[#5C5C58] dark:text-[#A1A19A]">Unavailable / no album metadata in range</div>
                )}
              </div>

              <div className="relative overflow-hidden bg-[#FFFFFF] dark:bg-[#1A1A18] border-[1.5px] border-[#DDDCD5] dark:border-[#333330] px-[14px] py-[10px] flex flex-col justify-between min-w-0">
                <EntityCardCoverArt
                  url={summary.topGenre?.coverArtUrl}
                  fallbacks={summary.topGenre?.coverArtFallbacks}
                />
                <div className="relative z-10 font-mono text-[0.62rem] font-semibold tracking-[0.08em] uppercase text-[#5C5C58] dark:text-[#A1A19A]">
                  Top Genre
                </div>
                {summary.topGenre ? (
                  <div className="relative z-10 mt-1">
                    <div className="font-display text-[1.02rem] font-bold text-[#111111] dark:text-[#E1DCC9] truncate" title={summary.topGenre.name}>
                      {summary.topGenre.name}
                    </div>
                    <div className="mt-0.5 font-mono text-[0.65rem] text-[#5C5C58] dark:text-[#A1A19A] tabular-nums truncate">
                      {summary.topGenre.count} scrobbles · {summary.topGenre.share}% share · {summary.topGenre.uniqueArtists} artists
                    </div>
                  </div>
                ) : (
                  <div className="relative z-10 mt-1 text-xs text-[#5C5C58] dark:text-[#A1A19A]">Unavailable / enrich metadata in Settings</div>
                )}
              </div>
            </section>

            {/* Row 2, Col 2: Data Status */}
            <section className="bg-[#FFFFFF] dark:bg-[#1A1A18] border-[1.5px] border-[#DDDCD5] dark:border-[#333330] px-[18px] py-[14px] flex flex-col justify-between md:col-start-2 md:row-start-2">
              <div>
                <div className="mb-1">
                  <h2 className="font-display text-[0.95rem] font-extrabold tracking-[-0.02em] text-[#111111] dark:text-[#E1DCC9]">
                    Data Status
                  </h2>
                </div>

                <dl className="w-full text-[0.73rem]">
                  <div className="flex items-center justify-between py-[3px] border-b border-[#ECEBE4] dark:border-[#2A2A27]">
                    <dt className="text-[#5C5C58] dark:text-[#A1A19A]">Raw Scrobbles (Immutable)</dt>
                    <dd className="font-mono font-semibold text-[#111111] dark:text-[#E1DCC9] tabular-nums">{summary.dataStatus.rawCount}</dd>
                  </div>
                  <div className="flex items-center justify-between py-[3px] border-b border-[#ECEBE4] dark:border-[#2A2A27]">
                    <dt className="text-[#5C5C58] dark:text-[#A1A19A]">Normalized Records</dt>
                    <dd className="font-mono font-semibold text-[#111111] dark:text-[#E1DCC9] tabular-nums">{summary.dataStatus.normalizedCount}</dd>
                  </div>
                  <div className="flex items-center justify-between py-[3px] border-b border-[#ECEBE4] dark:border-[#2A2A27]">
                    <dt className="text-[#5C5C58] dark:text-[#A1A19A]">Zero Days in Scope</dt>
                    <dd className="font-mono font-semibold text-[#111111] dark:text-[#E1DCC9] tabular-nums">{summary.dataStatus.zeroDaysInScope}</dd>
                  </div>
                  <div className="flex items-center justify-between py-[3px] border-b border-[#ECEBE4] dark:border-[#2A2A27]">
                    <dt className="text-[#5C5C58] dark:text-[#A1A19A]">Missing Days (Pre-History)</dt>
                    <dd className="font-mono font-semibold text-[#111111] dark:text-[#E1DCC9] tabular-nums">{summary.dataStatus.missingDaysInScope}</dd>
                  </div>
                  <div className="flex items-center justify-between py-[3px] border-b border-[#ECEBE4] dark:border-[#2A2A27]">
                    <dt className="text-[#5C5C58] dark:text-[#A1A19A]">Metadata Available</dt>
                    <dd className="font-mono font-semibold text-[#111111] dark:text-[#E1DCC9] tabular-nums">{summary.dataStatus.metadataAvailableCount}</dd>
                  </div>
                  <div className="flex items-center justify-between py-[3px] border-b border-[#ECEBE4] dark:border-[#2A2A27]">
                    <dt className="text-[#5C5C58] dark:text-[#A1A19A]">Metadata Pending</dt>
                    <dd className="font-mono font-semibold text-[#111111] dark:text-[#E1DCC9] tabular-nums">{summary.dataStatus.metadataPendingCount}</dd>
                  </div>
                  <div className="flex items-center justify-between py-[3px] border-b border-[#ECEBE4] dark:border-[#2A2A27]">
                    <dt className="text-[#5C5C58] dark:text-[#A1A19A]">Metadata Unavailable</dt>
                    <dd className="font-mono font-semibold text-[#111111] dark:text-[#E1DCC9] tabular-nums">{summary.dataStatus.metadataUnavailableCount}</dd>
                  </div>
                  <div className="flex items-center justify-between py-[3px] border-b border-[#ECEBE4] dark:border-[#2A2A27]">
                    <dt className="text-[#5C5C58] dark:text-[#A1A19A]">Unprocessed / Error</dt>
                    <dd className="font-mono font-semibold text-[#111111] dark:text-[#E1DCC9] tabular-nums">
                      {summary.dataStatus.unprocessedCount} / {summary.dataStatus.errorCount + summary.dataStatus.metadataErrorCount}
                    </dd>
                  </div>
                </dl>
              </div>

              <div className="border-t-[1.5px] border-[#DDDCD5] dark:border-[#333330] mt-1.5 pt-1.5 font-mono text-[9.5px] text-[#5C5C58] dark:text-[#A1A19A] flex flex-wrap items-center justify-between gap-2">
                <span>
                  Last sync:{' '}
                  {summary.dataStatus.lastSyncAt
                    ? formatLocalDateTime(summary.dataStatus.lastSyncAt)
                    : 'Not synced yet'}
                </span>
                <span>
                  Sources:{' '}
                  {summary.dataStatus.sources.length > 0
                    ? summary.dataStatus.sources.map((s) => `${s.sourceId} (${s.count})`).join(' · ')
                    : 'None'}
                </span>
              </div>
            </section>

            {/* Row 3, Span 2: Full Width Recent Listening (Full History, Paginated & Sortable) */}
            <section className="bg-[#FFFFFF] dark:bg-[#1A1A18] border-[1.5px] border-[#DDDCD5] dark:border-[#333330] px-[18px] pt-[12px] pb-[10px] flex flex-col md:col-span-2 md:row-start-3">
              <div className="flex items-center justify-between gap-3 mb-2">
                <h2 className="font-display text-[0.95rem] font-extrabold tracking-[-0.02em] text-[#111111] dark:text-[#E1DCC9]">
                  Recent Listening
                </h2>

                <div className="flex items-center gap-2 shrink-0">
                  <span className="font-mono text-[10px] text-[#5C5C58] dark:text-[#A1A19A]">Scrobbles:</span>
                  <div
                    role="group"
                    aria-label="Scrobbles per page"
                    className="inline-flex items-center bg-[#F5F4EF] dark:bg-[#181816] border border-[#DDDCD5] dark:border-[#333330] p-[2px] gap-[2px]"
                  >
                    {PAGE_SIZE_OPTIONS.map((size) => (
                      <button
                        key={size}
                        type="button"
                        onClick={() => handlePageSizeChange(size)}
                        className={`px-2 py-[2px] font-mono text-[10px] cursor-pointer transition-colors whitespace-nowrap ${
                          scrobblePageSize === size
                            ? 'bg-[#FFE8A3] dark:bg-[#3D3519] border border-[#111111] dark:border-[#FFE8A3] text-[#111111] dark:text-[#FFE8A3] font-bold'
                            : 'border border-transparent text-[#5C5C58] dark:text-[#A1A19A] hover:text-[#111111] dark:hover:text-[#E1DCC9]'
                        }`}
                      >
                        {size}
                      </button>
                    ))}
                  </div>
                </div>
              </div>

              {scrobbleResult && scrobbleResult.total === 0 ? (
                <div className="py-4 text-xs text-[#5C5C58] dark:text-[#A1A19A]">
                  No scrobbles recorded yet. Run a sync or import listening data in Settings.
                </div>
              ) : (
                <>
                  <div className="w-full overflow-x-auto">
                    <table className="w-full border-collapse text-[0.74rem] text-left">
                      <thead className="sticky top-0 z-10">
                        <tr className="bg-[#F5F4EF] dark:bg-[#181816] border-b-[1.5px] border-[#DDDCD5] dark:border-[#333330] font-mono text-[9.5px] font-semibold text-[#5C5C58] dark:text-[#A1A19A]">
                          {(
                            [
                              { id: 'timestamp', label: 'Timestamp', className: 'w-[165px]', align: 'left' },
                              { id: 'track', label: 'Track', className: '', align: 'left' },
                              { id: 'artist', label: 'Artist', className: '', align: 'left' },
                              { id: 'album', label: 'Album', className: '', align: 'left' },
                              { id: 'metadata', label: 'Metadata', className: 'w-[110px]', align: 'right' },
                            ] as const
                          ).map((col) => {
                            const active = sortBy === col.id;
                            return (
                              <th
                                key={col.id}
                                className={`py-[5px] px-2 ${col.className} ${col.align === 'right' ? 'text-right' : 'text-left'}`}
                                aria-sort={active ? (sortDir === 'asc' ? 'ascending' : 'descending') : 'none'}
                              >
                                <button
                                  type="button"
                                  onClick={() => handleSort(col.id)}
                                  className={`inline-flex items-center gap-1 cursor-pointer select-none transition-colors hover:text-[#111111] dark:hover:text-[#E1DCC9] ${
                                    col.align === 'right' ? 'flex-row-reverse ml-auto' : ''
                                  } ${active ? 'text-[#111111] dark:text-[#E1DCC9] font-bold' : 'text-[#5C5C58] dark:text-[#A1A19A]'}`}
                                >
                                  <span>{col.label}</span>
                                  {active ? (
                                    sortDir === 'asc' ? (
                                      <ArrowUp className="w-2.5 h-2.5 shrink-0" strokeWidth={2.5} aria-hidden="true" />
                                    ) : (
                                      <ArrowDown className="w-2.5 h-2.5 shrink-0" strokeWidth={2.5} aria-hidden="true" />
                                    )
                                  ) : (
                                    <ArrowUpDown className="w-2.5 h-2.5 opacity-45 shrink-0" aria-hidden="true" />
                                  )}
                                </button>
                              </th>
                            );
                          })}
                        </tr>
                      </thead>
                      <tbody className={scrobblesLoading ? 'opacity-60 transition-opacity' : ''}>
                        {(scrobbleResult?.items ?? summary.recentListening).map((row) => (
                          <tr
                            key={row.id}
                            className="border-b border-[#ECEBE4] dark:border-[#2A2A27] hover:bg-[#FFE8A3]/35 dark:hover:bg-[#3D3519]/45 transition-colors"
                          >
                            <td
                              className="py-[4px] px-2 font-mono text-[0.68rem] text-[#5C5C58] dark:text-[#A1A19A] whitespace-nowrap tabular-nums"
                              title={formatListenBrainzTooltip(row.listenedAtUtc, row.originalTimestamp)}
                            >
                              {formatListenBrainzTimestamp(row.listenedAtUtc)}
                            </td>
                            <td className="py-[4px] px-2 font-semibold text-[#111111] dark:text-[#E1DCC9] max-w-[260px]">
                              <div className="flex items-center gap-2">
                                {row.coverArtUrl ? (
                                  <img
                                    src={row.coverArtUrl}
                                    alt=""
                                    className="w-5 h-5 object-cover border border-[#DDDCD5] dark:border-[#333330] shrink-0"
                                  />
                                ) : (
                                  <span className="w-5 h-5 bg-[#ECEBE4] dark:bg-[#2A2A27] border border-[#DDDCD5] dark:border-[#333330] flex items-center justify-center shrink-0 text-[9px] text-[#5C5C58] dark:text-[#A1A19A]" aria-hidden="true">♫</span>
                                )}
                                <span className="truncate" title={row.trackName}>{row.trackName}</span>
                              </div>
                            </td>
                            <td className="py-[4px] px-2 text-[#111111] dark:text-[#E1DCC9] max-w-[200px] truncate">
                              {row.artistName}
                            </td>
                            <td className="py-[4px] px-2 font-mono text-[0.68rem] text-[#5C5C58] dark:text-[#A1A19A] max-w-[260px] truncate">
                              {row.albumName || 'Unavailable'}
                            </td>
                            <td
                              className={`py-[4px] px-2 font-mono text-[0.68rem] text-right whitespace-nowrap ${
                                row.metadataStatus === 'Error'
                                  ? 'text-[#DC2626] dark:text-[#F87171]'
                                  : 'text-[#5C5C58] dark:text-[#A1A19A]'
                              }`}
                            >
                              {row.metadataStatus}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>

                  {/* Bottom-Center Pagination Block */}
                  {scrobbleResult && scrobbleResult.total > 0 && (
                    <div className="border-t-[1.5px] border-[#DDDCD5] dark:border-[#333330] pt-[6px] mt-[4px] flex items-center justify-center shrink-0">
                      <nav
                        aria-label="Recent listening pagination"
                        className="inline-flex flex-wrap items-center justify-center gap-1 font-mono text-[10px]"
                      >
                        <button
                          type="button"
                          onClick={() => setScrobblePage((p) => Math.max(1, p - 1))}
                          disabled={scrobbleResult.page <= 1}
                          aria-label="Previous page"
                          className="inline-flex items-center justify-center w-6 h-6 border border-[#DDDCD5] dark:border-[#333330] bg-[#FFFFFF] dark:bg-[#181816] text-[#111111] dark:text-[#E1DCC9] hover:bg-[#FFE8A3] dark:hover:bg-[#3D3519] dark:hover:text-[#FFE8A3] disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
                        >
                          <ChevronLeft className="w-3 h-3" aria-hidden="true" />
                        </button>

                        {buildPageNumbers(scrobbleResult.page, scrobbleResult.totalPages).map((entry, idx) =>
                          entry === 'ellipsis' ? (
                            <span key={`e-${idx}`} className="px-1.5 text-[#5C5C58] dark:text-[#A1A19A] select-none">
                              …
                            </span>
                          ) : (
                            <button
                              key={entry}
                              type="button"
                              onClick={() => setScrobblePage(entry)}
                              aria-current={scrobbleResult.page === entry ? 'page' : undefined}
                              className={`min-w-6 h-6 px-1.5 border tabular-nums cursor-pointer transition-colors ${
                                scrobbleResult.page === entry
                                  ? 'bg-[#FFE8A3] dark:bg-[#3D3519] border-[#111111] dark:border-[#FFE8A3] text-[#111111] dark:text-[#FFE8A3] font-bold'
                                  : 'bg-[#FFFFFF] dark:bg-[#181816] border-[#DDDCD5] dark:border-[#333330] text-[#5C5C58] dark:text-[#A1A19A] hover:text-[#111111] dark:hover:text-[#E1DCC9] hover:bg-[#F5F4EF] dark:hover:bg-[#262623]'
                              }`}
                            >
                              {entry}
                            </button>
                          )
                        )}

                        <button
                          type="button"
                          onClick={() => setScrobblePage((p) => Math.min(scrobbleResult.totalPages, p + 1))}
                          disabled={scrobbleResult.page >= scrobbleResult.totalPages}
                          aria-label="Next page"
                          className="inline-flex items-center justify-center w-6 h-6 border border-[#DDDCD5] dark:border-[#333330] bg-[#FFFFFF] dark:bg-[#181816] text-[#111111] dark:text-[#E1DCC9] hover:bg-[#FFE8A3] dark:hover:bg-[#3D3519] dark:hover:text-[#FFE8A3] disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
                        >
                          <ChevronRight className="w-3 h-3" aria-hidden="true" />
                        </button>

                        <span className="ml-2 text-[#5C5C58] dark:text-[#A1A19A] tabular-nums whitespace-nowrap">
                          {(scrobbleResult.page - 1) * scrobbleResult.pageSize + 1}–
                          {Math.min(scrobbleResult.page * scrobbleResult.pageSize, scrobbleResult.total)} /{' '}
                          {scrobbleResult.total.toLocaleString()}
                        </span>
                      </nav>
                    </div>
                  )}
                </>
              )}
            </section>
          </main>
        )}
      </div>

      {/* Bottom Status Strip matching Variation 9 geometry with factual archive metrics */}
      <footer className="h-[32px] border-t-[1.5px] border-[#DDDCD5] dark:border-[#333330] -mx-4 md:-mx-8 px-4 md:px-8 bg-[#FFFFFF] dark:bg-[#1A1A18] flex items-center justify-between font-mono text-[10px] text-[#5C5C58] dark:text-[#A1A19A] tabular-nums shrink-0">
        <span className="truncate">
          {summary
            ? `NEECAP MUSIC ARCHIVE · ${summary.dataStatus.sources.map((s) => s.sourceId.toUpperCase()).join(', ') || 'NO SOURCE'} · ${summary.dataStatus.metadataAvailableCount} METADATA AVAILABLE`
            : 'NEECAP MUSIC ARCHIVE'}
        </span>
        <span className="whitespace-nowrap shrink-0">
          {summary
            ? `TIMEZONE: ${getBrowserTimeZone().toUpperCase()} · TOTAL ${summary.dataStatus.normalizedCount} ENTRIES`
            : `TIMEZONE: ${getBrowserTimeZone().toUpperCase()}`}
        </span>
      </footer>
    </div>
  );
};
