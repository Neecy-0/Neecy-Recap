import React, { useEffect, useState } from 'react';
import {
  AlertCircle,
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Disc3,
} from 'lucide-react';
import type {
  DashboardSummary,
  PaginatedScrobblesResult,
  ScrobbleSortColumn,
  ScrobbleSortDirection,
} from '../../shared/types.ts';
import { api } from '../lib/api.ts';
import { formatListenBrainzTooltip, getBrowserTimeZone } from '../lib/time.ts';
import { ListeningActivityBarChart, MostActiveHourCircularChart } from '../components/DashboardCharts.tsx';
import type { AppRoute } from '../components/TopBar.tsx';
import { TimeSpine } from '../components/TimeSpine.tsx';
import { useTimeScope } from '../components/TimeScope.tsx';
import { StatusBadge } from '../components/ui/StatusBadge.tsx';
import { Button } from '../components/ui/Button.tsx';
import { Segmented } from '../components/ui/Segmented.tsx';
import { PageMasthead, SectionMark } from '../components/editorial.tsx';
import { Reveal } from '../components/motion/Reveal.tsx';
import { CountUp } from '../components/motion/CountUp.tsx';

interface DashboardViewProps {
  refreshToken: number;
  onNavigate: (route: AppRoute, path?: string) => void;
  onDataLoaded: () => void;
  onNotify: (msg: string, tone?: 'info' | 'error') => void;
}

const PAGE_SIZE_OPTIONS: { value: string; label: string }[] = [
  { value: '10', label: '10' },
  { value: '15', label: '15' },
  { value: '30', label: '30' },
  { value: '50', label: '50' },
];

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

function formatScopeDate(iso: string): string {
  const [y, m, d] = iso.split('-').map(Number);
  if (!y || !m || !d) return iso;
  return new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }).format(
    new Date(y, m - 1, d)
  );
}

function formatScrobbleTime(value: string | number | null | undefined): string {
  if (value === null || value === undefined || value === '') return '—';
  const dt = new Date(typeof value === 'number' ? value * 1000 : value);
  if (Number.isNaN(dt.getTime())) return '—';
  return new Intl.DateTimeFormat('en-GB', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(dt);
}

function formatShortDateTime(iso: string): string {
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return iso;
  return new Intl.DateTimeFormat('en-GB', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(dt);
}

const ArtworkPlate: React.FC<{ url?: string | null; fallbacks?: string[] }> = ({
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

  return (
    <div className="w-16 h-16 shrink-0 bg-surface-muted border border-border overflow-hidden flex items-center justify-center">
      {activeUrl ? (
        <img
          key={activeUrl}
          src={activeUrl}
          alt=""
          loading="lazy"
          onError={() => setAttemptIndex((prev) => prev + 1)}
          className="w-full h-full object-cover"
        />
      ) : (
        <Disc3 className="w-5 h-5 text-ink-muted" aria-hidden="true" />
      )}
    </div>
  );
};

interface RecordEntryProps {
  rank: string;
  label: string;
  title: string;
  metric: string;
  coverArtUrl?: string | null;
  fallbacks?: string[];
  emptyText: string;
}

const RecordEntry: React.FC<RecordEntryProps> = ({
  rank,
  label,
  title,
  metric,
  coverArtUrl,
  fallbacks,
  emptyText,
}) => (
  <article className="group relative flex flex-col gap-4 bg-surface border-r border-b border-border p-4 md:p-5 min-w-0 transition-colors hover:bg-surface-muted">
    <div className="flex items-center gap-3">
      <span className="font-mono text-[11px] leading-[14px] tabular-nums text-ink-muted">{rank}</span>
      <span className="text-[12px] leading-[16px] text-ink-muted">{label}</span>
      <span
        aria-hidden="true"
        className="ml-auto w-[7px] h-[7px] bg-signal opacity-0 group-hover:opacity-100 transition-opacity"
      />
    </div>

    {title ? (
      <>
        <div className="flex items-start gap-4 min-w-0">
          <ArtworkPlate url={coverArtUrl} fallbacks={fallbacks} />
          <div className="min-w-0 flex-1">
            <div
              className="font-display text-[20px] leading-[24px] md:text-[22px] md:leading-[26px] font-semibold tracking-[-0.02em] text-ink break-words line-clamp-2"
              title={title}
            >
              {title}
            </div>
          </div>
        </div>
        <div
          className="mt-auto font-mono text-[11px] leading-[16px] text-ink-muted tabular-nums border-t border-border pt-3 line-clamp-2"
          title={metric}
        >
          {metric}
        </div>
      </>
    ) : (
      <div className="flex-1 flex items-center text-[13px] leading-[18px] text-ink-muted">{emptyText}</div>
    )}
  </article>
);

const StatBig: React.FC<{ label: string; value: number }> = ({ label, value }) => (
  <div className="border-t border-border pt-3">
    <dt className="font-mono text-[11px] leading-[14px] text-ink-muted">{label}</dt>
    <dd className="mt-1.5 font-display font-bold text-[36px] leading-[36px] md:text-[44px] md:leading-[42px] tracking-[-0.04em] text-ink tabular-nums">
      <CountUp value={value} />
    </dd>
  </div>
);

export const DashboardView: React.FC<DashboardViewProps> = ({
  refreshToken,
  onNavigate,
  onDataLoaded,
  onNotify,
}) => {
  const { scope, apiRequest, label: scopeLabel } = useTimeScope();
  const [summary, setSummary] = useState<DashboardSummary | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadingSample, setLoadingSample] = useState(false);

  const [scrobblePage, setScrobblePage] = useState(1);
  const [scrobblePageSize, setScrobblePageSize] = useState<10 | 15 | 30 | 50>(10);
  const [sortBy, setSortBy] = useState<ScrobbleSortColumn>('timestamp');
  const [sortDir, setSortDir] = useState<ScrobbleSortDirection>('desc');
  const [scrobbleResult, setScrobbleResult] = useState<PaginatedScrobblesResult | null>(null);
  const [scrobblesLoading, setScrobblesLoading] = useState(true);
  const [expandedRow, setExpandedRow] = useState<string | null>(null);
  const [healthOpen, setHealthOpen] = useState(false);

  useEffect(() => {
    let active = true;
    setLoading(true);
    api
      .getDashboard(apiRequest.preset, apiRequest.startDate, apiRequest.endDate)
      .then((res) => {
        if (active) {
          setSummary(res);
          setLoading(false);
        }
      })
      .catch((err) => {
        if (active) {
          setLoading(false);
          onNotify(err.message || 'Could not load the dashboard. Refresh the page to try again.', 'error');
        }
      });
    return () => {
      active = false;
    };
  }, [apiRequest.preset, apiRequest.startDate, apiRequest.endDate, refreshToken]);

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
          onNotify(err.message || 'Could not load recent listening.', 'error');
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

  const handlePageSizeChange = (value: string) => {
    setScrobblePageSize(Number(value) as 10 | 15 | 30 | 50);
    setScrobblePage(1);
  };

  const handleLoadSample = async () => {
    setLoadingSample(true);
    try {
      const res = await api.loadSampleArchive();
      onNotify(`Loaded ${res.inserted.toLocaleString()} sample plays (${res.duplicates} duplicates skipped).`);
      onDataLoaded();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Could not load the sample archive. Try again.', 'error');
    } finally {
      setLoadingSample(false);
    }
  };

  const isEmpty = summary && summary.dataStatus.normalizedCount === 0;
  const timeZone = getBrowserTimeZone();
  const metadataErrors = summary
    ? summary.dataStatus.errorCount + summary.dataStatus.metadataErrorCount
    : 0;

  const records = summary
    ? [
        {
          rank: '01',
          label: 'Most played artist',
          title: summary.topArtist?.name || '',
          metric: summary.topArtist
            ? `${summary.topArtist.count.toLocaleString()} plays · ${summary.topArtist.share.toFixed(1)}%`
            : '',
          coverArtUrl: summary.topArtist?.coverArtUrl,
          fallbacks: summary.topArtist?.coverArtFallbacks,
          emptyText: 'No plays in this range',
        },
        {
          rank: '02',
          label: 'Most played track',
          title: summary.topTrack?.name || '',
          metric: summary.topTrack
            ? `${summary.topTrack.artistName} · ${summary.topTrack.count.toLocaleString()} plays · ${summary.topTrack.share.toFixed(1)}%`
            : '',
          coverArtUrl: summary.topTrack?.coverArtUrl,
          fallbacks: summary.topTrack?.coverArtFallbacks,
          emptyText: 'No plays in this range',
        },
        {
          rank: '03',
          label: 'Most played album',
          title: summary.topAlbum?.name || '',
          metric: summary.topAlbum
            ? `${summary.topAlbum.artistName} · ${summary.topAlbum.count.toLocaleString()} plays · ${summary.topAlbum.share.toFixed(1)}%`
            : '',
          coverArtUrl: summary.topAlbum?.coverArtUrl,
          fallbacks: summary.topAlbum?.coverArtFallbacks,
          emptyText: 'No album metadata in this range',
        },
        {
          rank: '04',
          label: 'Most played genre',
          title: summary.topGenre?.name || '',
          metric: summary.topGenre
            ? `${summary.topGenre.count.toLocaleString()} plays · ${summary.topGenre.share.toFixed(1)}% · ${summary.topGenre.uniqueArtists} artists`
            : '',
          coverArtUrl: summary.topGenre?.coverArtUrl,
          fallbacks: summary.topGenre?.coverArtFallbacks,
          emptyText: 'No genre metadata in this range',
        },
      ]
    : [];

  return (
    <main id="main" className="w-full max-w-[1600px] mx-auto px-4 md:px-8 pt-2 md:pt-4 pb-10 flex-1">
      <PageMasthead
        index="01"
        section="Overview"
        title="Listening overview"
        deck="Plays, artists and hours from your archive. Every module below answers to the same time range."
        meta={
          summary ? (
            <div className="font-mono text-[11px] leading-[17px] text-ink-muted md:text-right tabular-nums">
              <div className="text-ink">
                {formatScopeDate(summary.timeScope.startDate)} – {formatScopeDate(summary.timeScope.endDate)}
              </div>
              <div>
                {scopeLabel} · {timeZone}
              </div>
            </div>
          ) : null
        }
      />

      <TimeSpine className="mt-5 md:mt-6" />

      {/* Loading skeleton */}
      {loading && !summary && (
        <div className="mt-8 md:mt-10 space-y-8" aria-busy="true" aria-label="Loading listening overview">
          <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
            <div className="lg:col-span-3 space-y-4" aria-hidden="true">
              <div className="h-4 w-24 bg-surface-sunken animate-pulse" />
              <div className="h-14 w-40 bg-surface-sunken animate-pulse" />
              <div className="h-3 w-28 bg-surface-sunken animate-pulse" />
            </div>
            <div className="lg:col-span-9 h-[240px] bg-surface-sunken animate-pulse" aria-hidden="true" />
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 border-t border-l border-border" aria-hidden="true">
            {Array.from({ length: 4 }).map((_, i) => (
              <div key={i} className="h-[176px] bg-surface border-r border-b border-border p-5">
                <div className="h-3 w-20 bg-surface-sunken animate-pulse" />
                <div className="mt-6 h-16 w-16 bg-surface-sunken animate-pulse" />
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Empty state */}
      {!loading && isEmpty && (
        <Reveal className="mt-8 md:mt-10 border border-border bg-surface p-6 md:p-10">
          <div className="max-w-xl">
            <div className="font-mono text-[11px] text-accent">00 / No data</div>
            <h2 className="mt-3 font-display text-[30px] leading-[34px] md:text-[40px] md:leading-[42px] font-bold tracking-[-0.03em] text-ink">
              The archive is empty.
            </h2>
            <p className="mt-3 text-[14px] leading-[21px] text-ink-muted">
              Connect ListenBrainz in Settings, import a file, or load the 30-day sample. Nothing is guessed;
              modules stay blank until there are plays to count.
            </p>
            <div className="mt-5 flex flex-wrap items-center gap-3">
              <Button variant="primary" onClick={() => onNavigate('settings', '/settings')}>
                Open Settings
              </Button>
              <Button variant="secondary" loading={loadingSample} onClick={handleLoadSample}>
                {loadingSample ? 'Loading sample…' : 'Load 30-day sample'}
              </Button>
            </div>
          </div>
        </Reveal>
      )}

      {summary && !isEmpty && (
        <>
          {/* 01 — Listening activity: big figure + full chart */}
          <Reveal className="mt-8 md:mt-10" as="section">
            <SectionMark
              index="01"
              title="Listening activity"
              meta={`${summary.listeningActivity.length.toLocaleString()} days in range`}
            />
            <div className="mt-6 grid grid-cols-1 gap-6 lg:grid-cols-12 lg:gap-8">
              <div className="lg:col-span-3 flex flex-col justify-between gap-6 lg:border-r lg:border-border lg:pr-8">
                <div>
                  <div className="font-display font-bold text-[64px] leading-[58px] md:text-[76px] md:leading-[68px] tracking-[-0.045em] text-ink tabular-nums">
                    <CountUp value={summary.totals.scrobbles} />
                  </div>
                  <div className="mt-3 flex flex-wrap items-baseline gap-x-2 gap-y-1 font-mono text-[11px] leading-[16px] text-ink-muted tabular-nums">
                    <span>plays</span>
                    <span className="text-border-strong" aria-hidden="true">
                      /
                    </span>
                    <span>{computeAvgPerDay(summary).toLocaleString()} plays per day</span>
                  </div>
                </div>
                <p className="text-[12px] leading-[17px] text-ink-muted">
                  <span className="font-mono text-[11px] text-ink">Fig. 01</span> — Plays per day across{' '}
                  {summary.listeningActivity.length.toLocaleString()} days in range. Zero days are solid ticks;
                  days before your first scrobble are dashed.
                </p>
              </div>
              <div className="lg:col-span-9 min-w-0">
                <ListeningActivityBarChart data={summary.listeningActivity} />
              </div>
            </div>
          </Reveal>

          {/* 02 — Most played: record index */}
          <Reveal className="mt-10 md:mt-14" as="section">
            <SectionMark
              index="02"
              title="Most played"
              meta={`ranked in ${scopeLabel.toLowerCase()}`}
              action={
                <span className="font-mono text-[11px] text-ink-muted tabular-nums">
                  {summary.totals.uniqueTracks.toLocaleString()} unique tracks
                </span>
              }
            />
            <div className="mt-4 grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 border-t border-l border-border">
              {records.map((record) => (
                <RecordEntry key={record.rank} {...record} />
              ))}
            </div>
          </Reveal>

          {/* 03 — Rhythm and 04 — Archive health */}
          <div className="mt-10 md:mt-14 grid grid-cols-1 gap-8 lg:grid-cols-12 lg:gap-8">
            <Reveal className="lg:col-span-5 min-w-0" as="section" delay={40}>
              <SectionMark index="03" title="Rhythm" meta="by hour of day" />
              <div className="mt-5 flex flex-col sm:flex-row lg:flex-col xl:flex-row items-center gap-6">
                <MostActiveHourCircularChart data={summary.activeHours} />
                <dl className="flex-1 w-full grid grid-cols-2 xl:grid-cols-1 gap-x-6 gap-y-5">
                  <StatBig label="Active days" value={summary.totals.listeningDays} />
                  <StatBig label="Unique tracks" value={summary.totals.uniqueTracks} />
                </dl>
              </div>
            </Reveal>

            <Reveal className="lg:col-span-7 min-w-0 lg:border-l lg:border-border lg:pl-8" as="section" delay={80}>
              <SectionMark
                index="04"
                title="Archive health"
                action={
                  <button
                    type="button"
                    aria-expanded={healthOpen}
                    onClick={() => setHealthOpen((v) => !v)}
                    className="inline-flex items-center gap-1 h-11 md:h-9 px-2 rounded-[2px] text-[12px] font-medium text-ink-muted hover:text-ink hover:bg-surface-muted cursor-pointer"
                  >
                    {healthOpen ? 'Hide details' : 'Details'}
                    <ChevronDown
                      className={`w-4 h-4 transition-transform duration-200 ${healthOpen ? 'rotate-180' : ''}`}
                      aria-hidden="true"
                    />
                  </button>
                }
              />
              <p className="mt-4 text-[14px] leading-[22px] text-ink tabular-nums">
                Raw <strong className="font-semibold">{summary.dataStatus.rawCount.toLocaleString()}</strong>
                <span className="text-ink-muted"> · </span>
                Normalized <strong className="font-semibold">{summary.dataStatus.normalizedCount.toLocaleString()}</strong>
                <span className="text-ink-muted"> · </span>
                Metadata{' '}
                <strong className="font-semibold">
                  {summary.dataStatus.metadataAvailableCount.toLocaleString()} /{' '}
                  {summary.dataStatus.metadataPendingCount.toLocaleString()} /{' '}
                  {summary.dataStatus.metadataUnavailableCount.toLocaleString()}
                </strong>
                <span className="text-ink-muted"> · </span>
                <span className={metadataErrors > 0 ? 'text-danger font-semibold' : ''}>
                  {metadataErrors.toLocaleString()} {metadataErrors === 1 ? 'error' : 'errors'}
                </span>
              </p>
              <div className="mt-4 flex flex-wrap items-center gap-2">
                {summary.dataStatus.lastSyncAt ? (
                  <StatusBadge
                    tone={
                      summary.dataStatus.lastSyncStatus === 'failed'
                        ? 'danger'
                        : summary.dataStatus.lastSyncStatus === 'running'
                        ? 'warning'
                        : 'success'
                    }
                    label={`Last sync: ${formatShortDateTime(summary.dataStatus.lastSyncAt)}`}
                  />
                ) : (
                  <StatusBadge tone="neutral" label="Not synced yet. Sync to fetch your latest plays." />
                )}
              </div>

              <div className="nc-collapse" data-open={healthOpen ? 'true' : 'false'}>
                <div>
                  <dl className="mt-5 border-t border-border text-[13px] leading-[18px]">
                    {[
                      ['Raw scrobbles (source of truth)', summary.dataStatus.rawCount.toLocaleString()],
                      ['Normalized records', summary.dataStatus.normalizedCount.toLocaleString()],
                      ['Days with no plays', summary.dataStatus.zeroDaysInScope.toLocaleString()],
                      ['Days before your first scrobble', summary.dataStatus.missingDaysInScope.toLocaleString()],
                      ['Metadata available', summary.dataStatus.metadataAvailableCount.toLocaleString()],
                      ['Metadata pending', summary.dataStatus.metadataPendingCount.toLocaleString()],
                      ['Metadata unavailable', summary.dataStatus.metadataUnavailableCount.toLocaleString()],
                      ['Metadata errors', summary.dataStatus.metadataErrorCount.toLocaleString()],
                      ['Not processed', summary.dataStatus.unprocessedCount.toLocaleString()],
                      ['Errors', summary.dataStatus.errorCount.toLocaleString()],
                    ].map(([term, value]) => (
                      <div
                        key={term}
                        className="flex items-center justify-between gap-3 py-2 border-b border-border"
                      >
                        <dt className="text-ink-muted">{term}</dt>
                        <dd className="font-mono text-ink tabular-nums">{value}</dd>
                      </div>
                    ))}
                  </dl>
                  <p className="mt-3 text-[12px] leading-[17px] text-ink-muted">
                    Sources:{' '}
                    {summary.dataStatus.sources.length > 0
                      ? summary.dataStatus.sources.map((s) => `${s.sourceId} (${s.count.toLocaleString()})`).join(' · ')
                      : 'None'}
                  </p>
                </div>
              </div>
            </Reveal>
          </div>

          {/* 05 — Recent listening ledger */}
          <Reveal className="mt-10 md:mt-14" as="section">
            <SectionMark
              index="05"
              title="Recent listening"
              meta={scrobbleResult ? `${scrobbleResult.total.toLocaleString()} plays` : undefined}
              action={
                <div className="flex items-center gap-2">
                  <span className="hidden sm:inline font-mono text-[11px] text-ink-muted whitespace-nowrap">
                    Rows
                  </span>
                  <Segmented
                    ariaLabel="Rows per page"
                    value={String(scrobblePageSize)}
                    onChange={handlePageSizeChange}
                    options={PAGE_SIZE_OPTIONS}
                  />
                </div>
              }
            />

            <div className="mt-4">
              {scrobbleResult && scrobbleResult.total === 0 ? (
                <div className="py-6 text-[13px] text-ink-muted">
                  No plays recorded yet. Sync or import listening data in Settings.
                </div>
              ) : (
                <>
                  <div className="nc-table-scroll w-full" tabIndex={0} aria-label="Recent listening table">
                    <table className="w-full border-collapse text-left text-[13px] leading-[18px]">
                      <thead>
                        <tr className="bg-surface-muted border-y border-border-strong text-[12px] font-medium text-ink-muted">
                          <th className="hidden sm:table-cell w-10 p-0">
                            <span className="sr-only">Row number</span>
                          </th>
                          {(
                            [
                              { id: 'timestamp', label: 'Timestamp', align: 'left' },
                              { id: 'track', label: 'Track', align: 'left' },
                              { id: 'artist', label: 'Artist', align: 'left', hideMobile: true },
                              { id: 'album', label: 'Album', align: 'left', hideMobile: true },
                              { id: 'metadata', label: 'Metadata', align: 'left', hideMobile: true },
                            ] as const
                          ).map((col) => {
                            const active = sortBy === col.id;
                            return (
                              <th
                                key={col.id}
                                className={`p-0 ${'hideMobile' in col && col.hideMobile ? 'hidden md:table-cell' : ''}`}
                                aria-sort={active ? (sortDir === 'asc' ? 'ascending' : 'descending') : 'none'}
                              >
                                <button
                                  type="button"
                                  onClick={() => handleSort(col.id)}
                                  className={`inline-flex items-center gap-1 h-11 md:h-10 px-2 text-left text-[12px] cursor-pointer select-none whitespace-nowrap ${
                                    active ? 'text-ink font-semibold' : 'text-ink-muted hover:text-ink'
                                  }`}
                                >
                                  <span>{col.label}</span>
                                  {active ? (
                                    sortDir === 'asc' ? (
                                      <ArrowUp className="w-3 h-3 shrink-0" strokeWidth={2.5} aria-hidden="true" />
                                    ) : (
                                      <ArrowDown className="w-3 h-3 shrink-0" strokeWidth={2.5} aria-hidden="true" />
                                    )
                                  ) : (
                                    <ArrowUpDown className="w-3 h-3 shrink-0 opacity-60" aria-hidden="true" />
                                  )}
                                </button>
                              </th>
                            );
                          })}
                          <th className="md:hidden w-[56px] p-0">
                            <span className="sr-only">Row details</span>
                          </th>
                        </tr>
                      </thead>
                      <tbody className={scrobblesLoading ? 'opacity-60 transition-opacity' : ''}>
                        {(scrobbleResult?.items ?? summary.recentListening).map((row, rowIdx) => {
                          const isExpanded = expandedRow === row.id;
                          return (
                            <React.Fragment key={row.id}>
                              <tr className="group border-b border-border hover:bg-surface-muted">
                                <td className="hidden sm:table-cell py-2 px-2 font-mono text-[11px] text-ink-muted tabular-nums align-top">
                                  {String((scrobbleResult && scrobbleResult.pageSize !== 'all' ? (scrobbleResult.page - 1) * scrobbleResult.pageSize : 0) + rowIdx + 1).padStart(2, '0')}
                                </td>
                                <td
                                  className="py-2 px-2 font-mono text-[12px] text-ink-muted whitespace-nowrap tabular-nums align-top"
                                  title={formatListenBrainzTooltip(row.listenedAtUtc, row.originalTimestamp)}
                                >
                                  {formatScrobbleTime(row.listenedAtUtc)}
                                </td>
                                <td className="py-2 px-2 w-full max-w-0 sm:max-w-[220px]">
                                  <div className="flex items-center gap-2 min-w-0">
                                    {row.coverArtUrl ? (
                                      <img
                                        src={row.coverArtUrl}
                                        alt=""
                                        loading="lazy"
                                        className="w-7 h-7 object-cover border border-border shrink-0"
                                      />
                                    ) : (
                                      <span
                                        className="w-7 h-7 bg-surface-muted border border-border flex items-center justify-center shrink-0"
                                        aria-hidden="true"
                                      >
                                        <Disc3 className="w-3.5 h-3.5 text-ink-muted" />
                                      </span>
                                    )}
                                    <span className="font-medium text-ink truncate" title={row.trackName}>
                                      {row.trackName}
                                    </span>
                                  </div>
                                </td>
                                <td className="hidden sm:table-cell py-2 px-2 text-ink max-w-[180px] truncate" title={row.artistName}>
                                  {row.artistName}
                                </td>
                                <td className="hidden md:table-cell py-2 px-2 text-ink-muted max-w-[220px] truncate" title={row.albumName || undefined}>
                                  {row.albumName || 'Unavailable'}
                                </td>
                                <td className="hidden md:table-cell py-2 px-2 whitespace-nowrap">
                                  {row.metadataStatus === 'Error' ? (
                                    <span className="inline-flex items-center gap-1 text-[12px] font-medium text-danger">
                                      <AlertCircle className="w-3 h-3" aria-hidden="true" />
                                      Error
                                    </span>
                                  ) : (
                                    <StatusBadge
                                      tone={
                                        row.metadataStatus === 'Available'
                                          ? 'success'
                                          : row.metadataStatus === 'Pending'
                                          ? 'warning'
                                          : 'neutral'
                                      }
                                      label={row.metadataStatus}
                                    />
                                  )}
                                </td>
                                <td className="md:hidden py-1 px-1">
                                  <button
                                    type="button"
                                    onClick={() => setExpandedRow(isExpanded ? null : row.id)}
                                    aria-expanded={isExpanded}
                                    aria-label={`${isExpanded ? 'Hide' : 'Show'} details for ${row.trackName}`}
                                    className="inline-flex items-center justify-center w-11 h-11 rounded-[2px] text-ink-muted hover:text-ink hover:bg-surface cursor-pointer"
                                  >
                                    <ChevronDown
                                      className={`w-4 h-4 transition-transform duration-200 ${isExpanded ? 'rotate-180' : ''}`}
                                      aria-hidden="true"
                                    />
                                  </button>
                                </td>
                              </tr>
                              {isExpanded && (
                                <tr className="md:hidden border-b border-border bg-surface-muted">
                                  <td colSpan={3} className="px-3 py-3">
                                    <dl className="space-y-2 text-[12px] leading-[16px]">
                                      <div className="flex gap-2">
                                        <dt className="text-ink-muted w-[72px] shrink-0">Artist</dt>
                                        <dd className="text-ink break-words">{row.artistName}</dd>
                                      </div>
                                      <div className="flex gap-2">
                                        <dt className="text-ink-muted w-[72px] shrink-0">Album</dt>
                                        <dd className="text-ink break-words">{row.albumName || 'Unavailable'}</dd>
                                      </div>
                                      <div className="flex items-center gap-2">
                                        <dt className="text-ink-muted w-[72px] shrink-0">Metadata</dt>
                                        <dd>
                                          <StatusBadge
                                            tone={
                                              row.metadataStatus === 'Error'
                                                ? 'danger'
                                                : row.metadataStatus === 'Available'
                                                ? 'success'
                                                : row.metadataStatus === 'Pending'
                                                ? 'warning'
                                                : 'neutral'
                                            }
                                            label={row.metadataStatus}
                                          />
                                        </dd>
                                      </div>
                                    </dl>
                                  </td>
                                </tr>
                              )}
                            </React.Fragment>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>

                  {scrobbleResult && scrobbleResult.total > 0 && (
                    <div className="mt-4 flex flex-col md:flex-row md:items-center md:justify-between gap-3">
                      <span className="font-mono text-[11px] text-ink-muted tabular-nums">
                        Showing {(scrobbleResult.pageSize === 'all' ? 0 : (scrobbleResult.page - 1) * scrobbleResult.pageSize) + 1}–
                        {(scrobbleResult.pageSize === 'all' ? scrobbleResult.total : Math.min(scrobbleResult.page * scrobbleResult.pageSize, scrobbleResult.total)).toLocaleString()} of{' '}
                        {scrobbleResult.total.toLocaleString()}
                      </span>

                      <nav
                        aria-label="Recent listening pagination"
                        className="inline-flex flex-wrap items-center justify-center gap-1"
                      >
                        <button
                          type="button"
                          onClick={() => setScrobblePage((p) => Math.max(1, p - 1))}
                          disabled={scrobbleResult.page <= 1}
                          aria-label="Previous page"
                          className="inline-flex items-center justify-center w-11 h-11 md:w-9 md:h-9 border border-border-strong rounded-[2px] bg-surface text-ink hover:bg-surface-muted disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer"
                        >
                          <ChevronLeft className="w-4 h-4" aria-hidden="true" />
                        </button>

                        {buildPageNumbers(scrobbleResult.page, scrobbleResult.totalPages).map((entry, idx) =>
                          entry === 'ellipsis' ? (
                            <span
                              key={`e-${idx}`}
                              className="inline-flex items-center justify-center h-11 md:h-9 px-1 text-[12px] text-ink-muted select-none"
                            >
                              …
                            </span>
                          ) : (
                            <button
                              key={entry}
                              type="button"
                              onClick={() => setScrobblePage(entry)}
                              aria-current={scrobbleResult.page === entry ? 'page' : undefined}
                              className={`inline-flex items-center justify-center min-w-11 h-11 md:min-w-9 md:h-9 px-2 border rounded-[2px] text-[12px] font-mono tabular-nums cursor-pointer ${
                                scrobbleResult.page === entry
                                  ? 'bg-accent-soft border-accent text-ink font-semibold'
                                  : 'bg-surface border-border-strong text-ink-muted hover:text-ink hover:bg-surface-muted'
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
                          className="inline-flex items-center justify-center w-11 h-11 md:w-9 md:h-9 border border-border-strong rounded-[2px] bg-surface text-ink hover:bg-surface-muted disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer"
                        >
                          <ChevronRight className="w-4 h-4" aria-hidden="true" />
                        </button>
                      </nav>

                      <span className="font-mono text-[11px] text-ink-muted tabular-nums text-center md:text-right">
                        Page {scrobbleResult.page} / {scrobbleResult.totalPages}
                      </span>
                    </div>
                  )}
                </>
              )}
            </div>
          </Reveal>

          <p className="sr-only" aria-live="polite">
            Showing {scopeLabel.toLowerCase()} data for {formatScopeDate(summary.timeScope.startDate)} to{' '}
            {formatScopeDate(summary.timeScope.endDate)}.
          </p>
        </>
      )}
    </main>
  );
};
