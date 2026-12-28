import React, { useEffect, useMemo, useState } from 'react';
import { ArrowUpRight, ChevronLeft, ChevronRight, Search } from 'lucide-react';
import type {
  DataQueryConfig,
  DataQueryResult,
  DimensionKey,
  QueryDataPoint,
  SortKey,
} from '../../shared/types.ts';
import { api } from '../lib/api.ts';
import { getBrowserTimeZone } from '../lib/time.ts';
import type { AppRoute } from '../components/TopBar.tsx';
import { TimeSpine } from '../components/TimeSpine.tsx';
import { useTimeScope } from '../components/TimeScope.tsx';
import { Button } from '../components/ui/Button.tsx';
import { Tabs } from '../components/ui/Tabs.tsx';
import { inputClass, selectClass } from '../components/ui/Field.tsx';
import { FigureCaption, PageMasthead, SectionMark } from '../components/editorial.tsx';
import { Reveal } from '../components/motion/Reveal.tsx';
import { ExplorerDetailDialog } from '../components/explorer/ExplorerDetailDialog.tsx';
import { ExplorerGroupVisual } from '../components/explorer/ExplorerGroupVisual.tsx';

interface ExplorerViewProps {
  refreshToken: number;
  onNavigate: (route: AppRoute, path?: string) => void;
  onDataChanged?: () => void;
  onNotify: (msg: string, tone?: 'info' | 'error') => void;
}

type ToggleDimension = Extract<
  DimensionKey,
  | 'time_day'
  | 'time_week'
  | 'time_month'
  | 'time_year'
  | 'track'
  | 'artist'
  | 'album'
  | 'genre_main'
  | 'genre_sub'
  | 'release_year'
  | 'area'
>;

const GROUP_OPTIONS: { value: ToggleDimension; label: string; short: string }[] = [
  { value: 'time_day', label: 'Day', short: 'day' },
  { value: 'time_week', label: 'Week', short: 'week' },
  { value: 'time_month', label: 'Month', short: 'month' },
  { value: 'time_year', label: 'Year', short: 'year' },
  { value: 'track', label: 'Track', short: 'track' },
  { value: 'artist', label: 'Artist', short: 'artist' },
  { value: 'album', label: 'Album', short: 'album' },
  { value: 'genre_main', label: 'Genre (main)', short: 'genre' },
  { value: 'genre_sub', label: 'Genre (sub)', short: 'subgenre' },
  { value: 'release_year', label: 'Release year', short: 'release year' },
  { value: 'area', label: 'Area', short: 'area' },
];

const GROUP_PAGE_SIZE = 20;

type TimeSortKey = Extract<SortKey, 'chronological' | 'chronological_desc' | 'value_desc' | 'value_asc'>;

const TIME_SORT_OPTIONS: { value: TimeSortKey; label: string }[] = [
  { value: 'chronological', label: 'Oldest → newest' },
  { value: 'chronological_desc', label: 'Newest → oldest' },
  { value: 'value_desc', label: 'Most plays' },
  { value: 'value_asc', label: 'Fewest plays' },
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

function formatGroupLabel(dimension: DimensionKey, label: string): string {
  if (dimension === 'time_day') {
    const [y, m, d] = label.split('-').map(Number);
    if (y && m && d) {
      return new Intl.DateTimeFormat('en-GB', {
        day: '2-digit',
        month: 'short',
        year: 'numeric',
        timeZone: 'UTC',
      }).format(new Date(Date.UTC(y, m - 1, d)));
    }
  }
  if (dimension === 'time_month') {
    const [y, m] = label.split('-').map(Number);
    if (y && m) {
      return new Intl.DateTimeFormat('en-GB', {
        month: 'long',
        year: 'numeric',
        timeZone: 'UTC',
      }).format(new Date(Date.UTC(y, m - 1, 1)));
    }
  }
  if (dimension === 'time_week') {
    const m = /^(\d{4})-W(\d{2})$/.exec(label);
    if (m) return `Week ${m[2]} · ${m[1]}`;
  }
  return label;
}

function numberFromExtra(row: QueryDataPoint, key: string): number {
  const value = row.extra?.[key];
  return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}

function stringFromExtra(row: QueryDataPoint, key: string): string | null {
  const value = row.extra?.[key];
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : null;
}

function groupSubLabel(dimension: DimensionKey, row: QueryDataPoint): string {
  if (dimension === 'track') {
    const sep = row.key.indexOf(' — ');
    return sep > 0 ? row.key.slice(sep + 3) : 'Track';
  }
  const tracks = numberFromExtra(row, 'uniqueTracks');
  const artists = numberFromExtra(row, 'uniqueArtists');
  const trackLabel = `${tracks.toLocaleString()} ${tracks === 1 ? 'track' : 'tracks'}`;
  const artistLabel = `${artists.toLocaleString()} ${artists === 1 ? 'artist' : 'artists'}`;
  if (dimension === 'artist') {
    const albums = numberFromExtra(row, 'uniqueAlbums');
    return `${trackLabel} · ${albums.toLocaleString()} ${albums === 1 ? 'album' : 'albums'}`;
  }
  return `${trackLabel} · ${artistLabel}`;
}

export const ExplorerView: React.FC<ExplorerViewProps> = ({
  refreshToken,
  onNavigate,
  onDataChanged,
  onNotify,
}) => {
  const {
    apiRequest,
    label: scopeLabel,
    scope,
    setScope,
    range,
    earliest,
    unprocessedCount,
    refreshScope,
  } = useTimeScope();
  const [dimension, setDimension] = useState<ToggleDimension>('time_day');
  const [timeSortBy, setTimeSortBy] = useState<TimeSortKey>('chronological');
  const [normalizing, setNormalizing] = useState(false);
  const [result, setResult] = useState<DataQueryResult | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [retryToken, setRetryToken] = useState(0);
  const [dataVersion, setDataVersion] = useState(0);
  const [search, setSearch] = useState('');
  const [groupPage, setGroupPage] = useState(1);
  const [selected, setSelected] = useState<{
    dimension: DimensionKey;
    key: string;
    label: string;
  } | null>(null);

  const isTimeDimension = dimension.startsWith('time_');
  const activeGroup = GROUP_OPTIONS.find((o) => o.value === dimension) || GROUP_OPTIONS[0];
  const hasOlderOutsideScope = Boolean(scope.preset !== 'all' && earliest && range.start > earliest);

  const groupQuery = useMemo<DataQueryConfig>(
    () => ({
      dimension,
      metric: 'total_scrobbles',
      aggregation: 'count',
      transformation: 'none',
      sortBy: isTimeDimension ? timeSortBy : 'value_desc',
      limit: 0,
      timeScope: {
        preset: apiRequest.preset,
        startDate: apiRequest.startDate,
        endDate: apiRequest.endDate,
      },
      timeZone: getBrowserTimeZone(),
      filters: [],
    }),
    [dimension, isTimeDimension, timeSortBy, apiRequest.preset, apiRequest.startDate, apiRequest.endDate]
  );

  const handleNormalizeRaw = async () => {
    if (normalizing) return;
    setNormalizing(true);
    let totalNormalized = 0;
    let totalFailed = 0;
    try {
      for (let i = 0; i < 20; i++) {
        const res = await api.reprocessRawScrobbles({ limit: 500 });
        totalNormalized += res.normalized;
        totalFailed += res.failed;
        if (res.processed === 0 || res.dataStatus.unprocessedCount === 0) break;
      }
      refreshScope();
      onDataChanged?.();
      setDataVersion((n) => n + 1);
      if (totalFailed > 0) {
        onNotify(
          `Normalized ${totalNormalized.toLocaleString()} plays (${totalFailed.toLocaleString()} failed).`,
          'error'
        );
      } else if (totalNormalized > 0) {
        onNotify(`Normalized ${totalNormalized.toLocaleString()} pending plays.`);
      } else {
        onNotify('No pending raw plays needed normalization.');
      }
    } catch (err) {
      onNotify(
        err instanceof Error ? err.message : 'Failed to normalize pending raw plays.',
        'error'
      );
    } finally {
      setNormalizing(false);
    }
  };

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError(null);
    setResult(null);
    api
      .runQuery(groupQuery)
      .then((res) => {
        if (!active) return;
        setResult(res);
        setLoading(false);
      })
      .catch((err) => {
        if (!active) return;
        const message =
          err instanceof Error ? err.message : 'Could not load the scrobble history for this scope.';
        setError(message);
        setLoading(false);
        onNotify(message, 'error');
      });
    return () => {
      active = false;
    };
  }, [groupQuery, refreshToken, retryToken, dataVersion]);

  useEffect(() => {
    setGroupPage(1);
  }, [dimension, timeSortBy, search, apiRequest.preset, apiRequest.startDate, apiRequest.endDate, refreshToken]);

  const allGroups = useMemo(() => {
    const rows = result?.rows ?? [];
    const q = search.trim().toLowerCase();
    return rows.filter(
      (row) =>
        row.rawCount > 0 &&
        (!q || row.label.toLowerCase().includes(q) || row.key.toLowerCase().includes(q))
    );
  }, [result, search]);

  const emptyBuckets = useMemo(
    () => (result?.rows ?? []).filter((row) => row.rawCount === 0).length,
    [result]
  );

  const totalGroupPages = Math.max(1, Math.ceil(allGroups.length / GROUP_PAGE_SIZE));
  const safeGroupPage = Math.min(groupPage, totalGroupPages);
  const pageGroups = allGroups.slice(
    (safeGroupPage - 1) * GROUP_PAGE_SIZE,
    safeGroupPage * GROUP_PAGE_SIZE
  );

  const hasSearch = search.trim().length > 0;
  const scopeMatched = result?.summary.matchedScrobbles ?? 0;
  const scopeTotal = result?.summary.totalScrobbles ?? 0;
  const dateRange = result?.summary.dateRange;

  return (
    <main id="main" className="w-full max-w-[1600px] mx-auto px-4 md:px-8 pt-2 md:pt-4 pb-12 flex-1">
      <PageMasthead
        index="02"
        section="Working canvas"
        title="Data Explorer"
        deck="The complete scrobble history, grouped by time, track, artist, album, or genre. Select any group to open every play inside it."
        meta={
          <div className="font-mono text-[11px] leading-[17px] text-ink-muted md:text-right">
            <div className="text-ink">Grouped by {activeGroup.short}</div>
            <div>{scopeLabel}</div>
          </div>
        }
      />

      <TimeSpine className="mt-5 md:mt-6" />

      {(unprocessedCount > 0 || hasOlderOutsideScope) && (
        <div className="mt-4 space-y-2">
          {unprocessedCount > 0 && (
            <div className="border border-border bg-surface px-4 py-3 flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
              <p className="text-[12px] leading-[17px] text-ink">
                <span className="font-mono text-[11px] text-accent mr-2">Pending raw</span>
                <span className="tabular-nums font-medium">{unprocessedCount.toLocaleString()}</span>{' '}
                raw {unprocessedCount === 1 ? 'play has' : 'plays have'} not been normalized yet and{' '}
                {unprocessedCount === 1 ? 'is' : 'are'} not shown in Data Explorer.
              </p>
              <Button
                variant="secondary"
                size="sm"
                className="shrink-0"
                disabled={normalizing}
                onClick={handleNormalizeRaw}
              >
                {normalizing ? 'Normalizing…' : 'Normalize now'}
              </Button>
            </div>
          )}

          {hasOlderOutsideScope && earliest && (
            <div className="border border-border bg-surface px-4 py-3 flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
              <p className="text-[12px] leading-[17px] text-ink-muted">
                Earlier plays exist from{' '}
                <span className="font-mono text-[11px] text-ink tabular-nums">
                  {formatGroupLabel('time_day', earliest)}
                </span>{' '}
                (outside {scopeLabel.toLowerCase()}).
              </p>
              <Button
                variant="secondary"
                size="sm"
                className="shrink-0"
                onClick={() => setScope({ preset: 'all' })}
              >
                Show all time
              </Button>
            </div>
          )}
        </div>
      )}

      <Reveal className="mt-6 md:mt-8" as="section">
        <SectionMark
          index="01"
          title="Group the archive"
          meta={
            result
              ? `${scopeMatched.toLocaleString()} plays · ${allGroups.length.toLocaleString()} groups`
              : undefined
          }
        />
        <div className="mt-4">
          <Tabs
            ariaLabel="Group scrobble history by"
            value={dimension}
            onChange={setDimension}
            items={GROUP_OPTIONS.map((o) => ({ value: o.value, label: o.label }))}
          />
          <div className="mt-4 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <p className="text-[12px] leading-[17px] text-ink-muted max-w-[70ch]">
              The list shows every {activeGroup.short} with plays in {scopeLabel.toLowerCase()}.
              Select a row to open its complete listening detail with time, artwork, artist, album,
              genre, and metadata status.
            </p>
            <div className="flex flex-col gap-2 sm:flex-row sm:items-center shrink-0">
              {isTimeDimension && (
                <select
                  value={timeSortBy}
                  onChange={(e) => setTimeSortBy(e.target.value as TimeSortKey)}
                  aria-label="Sort time groups"
                  className={`${selectClass} sm:w-44`}
                >
                  {TIME_SORT_OPTIONS.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              )}
              <div className="relative sm:w-64 shrink-0">
                <Search
                  className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-ink-muted pointer-events-none"
                  aria-hidden="true"
                />
                <input
                  type="search"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="Filter groups"
                  aria-label="Filter groups"
                  className={`${inputClass} pl-9`}
                />
              </div>
            </div>
          </div>
        </div>
      </Reveal>

      <section className="mt-8 md:mt-10">
        <SectionMark
          index="02"
          title={`By ${activeGroup.short}`}
          meta={
            result
              ? `${allGroups.length.toLocaleString()} ${allGroups.length === 1 ? 'group' : 'groups'}`
              : undefined
          }
        />

        {loading && (
          <div className="mt-5 space-y-2" aria-busy="true" aria-label="Loading scrobble groups">
            {Array.from({ length: 8 }).map((_, i) => (
              <div key={i} className="h-12 bg-surface-sunken animate-pulse" aria-hidden="true" />
            ))}
          </div>
        )}

        {!loading && error && (
          <div className="mt-5 border border-border bg-surface p-6" role="alert">
            <p className="font-mono text-[11px] text-danger">Error</p>
            <p className="mt-2 text-[14px] leading-[21px] text-ink">
              Could not load the scrobble history for this scope.
            </p>
            <p className="mt-1 text-[12px] leading-[17px] text-ink-muted">{error}</p>
            <Button
              variant="secondary"
              size="sm"
              className="mt-4"
              onClick={() => setRetryToken((n) => n + 1)}
            >
              Try again
            </Button>
          </div>
        )}

        {!loading && !error && result && scopeTotal === 0 && (
          <div className="mt-5 border border-border bg-surface p-6 md:p-10">
            <div className="max-w-xl">
              <div className="font-mono text-[11px] text-accent">00 / No data</div>
              <h3 className="mt-2 font-display text-[26px] leading-[30px] md:text-[34px] md:leading-[36px] font-bold tracking-[-0.03em] text-ink">
                The archive is empty.
              </h3>
              <p className="mt-3 text-[14px] leading-[21px] text-ink-muted">
                Connect ListenBrainz or import a file in Settings. The history stays blank until
                there are plays to list.
              </p>
              <Button
                variant="primary"
                className="mt-5"
                onClick={() => onNavigate('settings', '/settings')}
              >
                Open Settings
              </Button>
            </div>
          </div>
        )}

        {!loading && !error && result && scopeTotal > 0 && allGroups.length === 0 && (
          <div className="mt-5 border border-border bg-surface p-6 md:p-8">
            <p className="font-mono text-[11px] text-accent">00 / No groups</p>
            <p className="mt-2 text-[14px] leading-[21px] text-ink">
              {hasSearch
                ? `No groups match “${search.trim()}”. Clear the filter to see all groups.`
                : scopeMatched === 0
                ? `No plays fall inside ${scopeLabel.toLowerCase()}. Widen the range on the Time Spine.`
                : 'No groups have plays in this scope.'}
            </p>
          </div>
        )}

        {!loading && !error && result && allGroups.length > 0 && (
          <>
            <div className="mt-5 border border-border bg-surface">
              <div className="hidden md:grid grid-cols-[44px_minmax(0,1fr)_84px_64px_170px_28px] items-center gap-3 px-4 h-9 bg-surface-muted border-b border-border-strong font-mono text-[11px] text-ink-muted">
                <span>#</span>
                <span>Group</span>
                <span className="text-right">Plays</span>
                <span className="text-right">Share</span>
                <span>Content</span>
                <span className="sr-only">Open detail</span>
              </div>
              <ul className="divide-y divide-border">
                {pageGroups.map((row, idx) => {
                  const rank = (safeGroupPage - 1) * GROUP_PAGE_SIZE + idx + 1;
                  const label = formatGroupLabel(dimension, row.label);
                  const sub = groupSubLabel(dimension, row);
                  const showVisual =
                    dimension === 'track' ||
                    dimension === 'artist' ||
                    dimension === 'album' ||
                    dimension === 'area';
                  const coverArtUrl = stringFromExtra(row, 'coverArtUrl');
                  const countryCode = stringFromExtra(row, 'countryCode');
                  return (
                    <li key={row.key}>
                      <button
                        type="button"
                        onClick={() =>
                          setSelected({ dimension, key: row.key, label })
                        }
                        aria-label={`Open listening detail for ${label}`}
                        className="group w-full text-left grid grid-cols-[28px_minmax(0,1fr)_auto_20px] md:grid-cols-[44px_minmax(0,1fr)_84px_64px_170px_28px] items-center gap-2 md:gap-3 px-3 md:px-4 py-3.5 md:py-3 hover:bg-surface-muted cursor-pointer transition-colors"
                      >
                        <span className="font-mono text-[11px] leading-[14px] tabular-nums text-ink-muted">
                          {String(rank).padStart(2, '0')}
                        </span>
                        <span className="min-w-0 flex items-center gap-3">
                          {showVisual && (
                            <ExplorerGroupVisual
                              dimension={dimension}
                              label={label}
                              coverArtUrl={coverArtUrl}
                              countryCode={countryCode}
                            />
                          )}
                          <span className="min-w-0">
                            <span className="block text-[13px] leading-[18px] font-medium text-ink break-words">
                              {label}
                            </span>
                            <span className="mt-0.5 block text-[12px] leading-[16px] text-ink-muted md:hidden">
                              {sub} · {row.share}%
                            </span>
                          </span>
                        </span>
                        <span className="font-mono text-[12px] md:text-[13px] tabular-nums text-ink text-right">
                          {row.rawCount.toLocaleString()}
                        </span>
                        <span className="hidden md:block font-mono text-[11px] tabular-nums text-ink-muted text-right">
                          {row.share}%
                        </span>
                        <span className="hidden md:block text-[12px] leading-[16px] text-ink-muted truncate">
                          {sub}
                        </span>
                        <ArrowUpRight
                          className="w-4 h-4 text-ink-muted group-hover:text-accent transition-colors"
                          aria-hidden="true"
                        />
                      </button>
                    </li>
                  );
                })}
              </ul>
            </div>

            <div className="mt-4 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
              <span className="font-mono text-[11px] text-ink-muted tabular-nums">
                Showing {(safeGroupPage - 1) * GROUP_PAGE_SIZE + 1}–
                {Math.min(safeGroupPage * GROUP_PAGE_SIZE, allGroups.length).toLocaleString()} of{' '}
                {allGroups.length.toLocaleString()} groups
              </span>

              {totalGroupPages > 1 && (
                <nav
                  aria-label="Group pagination"
                  className="inline-flex flex-wrap items-center justify-center gap-1"
                >
                  <button
                    type="button"
                    onClick={() => setGroupPage((p) => Math.max(1, p - 1))}
                    disabled={safeGroupPage <= 1}
                    aria-label="Previous group page"
                    className="inline-flex items-center justify-center w-11 h-11 md:w-9 md:h-9 border border-border-strong rounded-[2px] bg-surface text-ink hover:bg-surface-muted disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer"
                  >
                    <ChevronLeft className="w-4 h-4" aria-hidden="true" />
                  </button>
                  {buildPageNumbers(safeGroupPage, totalGroupPages).map((entry, idx) =>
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
                        onClick={() => setGroupPage(entry)}
                        aria-current={safeGroupPage === entry ? 'page' : undefined}
                        className={`inline-flex items-center justify-center min-w-11 h-11 md:min-w-9 md:h-9 px-2 border rounded-[2px] text-[12px] font-mono tabular-nums cursor-pointer ${
                          safeGroupPage === entry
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
                    onClick={() => setGroupPage((p) => Math.min(totalGroupPages, p + 1))}
                    disabled={safeGroupPage >= totalGroupPages}
                    aria-label="Next group page"
                    className="inline-flex items-center justify-center w-11 h-11 md:w-9 md:h-9 border border-border-strong rounded-[2px] bg-surface text-ink hover:bg-surface-muted disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer"
                  >
                    <ChevronRight className="w-4 h-4" aria-hidden="true" />
                  </button>
                </nav>
              )}

              <span className="font-mono text-[11px] text-ink-muted tabular-nums text-center sm:text-right">
                Page {safeGroupPage} / {totalGroupPages}
              </span>
            </div>
          </>
        )}

        {result && (
          <figure className="mt-4 text-[12px] leading-[17px] text-ink-muted">
            <FigureCaption label={`Fig. ${activeGroup.label}`}>
              <span className="tabular-nums">
                Matched {scopeMatched.toLocaleString()} of {scopeTotal.toLocaleString()} plays ·{' '}
                {allGroups.length.toLocaleString()} groups
                {emptyBuckets > 0 ? ` · ${emptyBuckets.toLocaleString()} empty buckets hidden` : ''}
                {dateRange ? ` · ${dateRange.start} – ${dateRange.end}` : ''}
              </span>
            </FigureCaption>
            <p className="sm:pl-[132px]">{result.summary.integrityNote}</p>
          </figure>
        )}
      </section>

      {selected && (
        <ExplorerDetailDialog
          key={`${selected.dimension}:${selected.key}`}
          dimension={selected.dimension}
          dimensionLabel={
            GROUP_OPTIONS.find((o) => o.value === selected.dimension)?.label || selected.dimension
          }
          groupKey={selected.key}
          groupLabel={selected.label}
          timeScope={apiRequest}
          scopeLabel={scopeLabel}
          onNotify={onNotify}
          onDataChanged={() => {
            setDataVersion((n) => n + 1);
            onDataChanged?.();
          }}
          onClose={() => setSelected(null)}
        />
      )}
    </main>
  );
};
