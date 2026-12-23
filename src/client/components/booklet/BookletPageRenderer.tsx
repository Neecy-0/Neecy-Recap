import React, { useEffect, useState } from 'react';
import type {
  BookletDocument,
  BookletPageCopy,
} from '../../../shared/types.ts';
import {
  ArtistBumpTrajectory,
  CoverPulseHorizon,
  EditorialContinuityThread,
  EditorialGenreStream,
  GenreCompositionTreemap,
  HabitRhythmHeatmap,
  ListeningJourneyAreaChart,
} from './BookletCharts.tsx';
import { getEditionPalette } from './editorialTheme.ts';

interface BookletPageRendererProps {
  doc: BookletDocument;
  page: BookletPageCopy;
}

const EditorialArtworkPlate: React.FC<{
  url?: string | null;
  fallbacks?: string[];
  label: string;
  sublabel?: string;
  className?: string;
  accentHex?: string;
}> = ({ url, fallbacks = [], label, sublabel, className = 'w-full aspect-square', accentHex = '#2348D9' }) => {
  const candidates = [url, ...fallbacks].filter((u): u is string => Boolean(u));
  const key = candidates.join('|');
  const [idx, setIdx] = useState(0);

  useEffect(() => {
    setIdx(0);
  }, [key]);

  const active = candidates[idx];
  if (!active) {
    // Graceful Swiss editorial typographic plate when no verified artwork exists
    const initials = label
      .split(/\s+/)
      .filter(Boolean)
      .slice(0, 2)
      .map((w) => w[0]?.toUpperCase() ?? '')
      .join('');
    return (
      <div
        className={`${className} bg-surface-muted border border-border flex flex-col justify-between p-3 select-none`}
        aria-hidden="true"
      >
        <div className="flex items-center justify-between text-[11px] font-sans uppercase tracking-[0.12em] text-ink-muted">
          <span>Catalog Plate</span>
          <span
            className="w-2 h-2 rounded-full inline-block"
            style={{ backgroundColor: accentHex }}
          />
        </div>
        <div className="font-serif italic text-3xl sm:text-4xl text-ink leading-none">
          {initials || '♪'}
        </div>
        <div className="space-y-0.5 min-w-0">
          <div className="font-sans font-semibold text-[11px] text-ink truncate">
            {label}
          </div>
          {sublabel && (
            <div className="font-serif italic text-[11px] text-ink-muted truncate">
              {sublabel}
            </div>
          )}
        </div>
      </div>
    );
  }

  return (
    <img
      src={active}
      alt={label}
      loading="eager"
      onError={() => setIdx((i) => i + 1)}
      className={`${className} object-cover border border-border bg-surface-muted`}
    />
  );
};

export const BookletPageRenderer: React.FC<BookletPageRendererProps> = ({ doc, page }) => {
  const { period, data } = doc;
  const isEmpty = data.isEmpty;
  const palette = getEditionPalette(period.reportType);

  // Featured cover art: prioritize album cover art if verified, else artist artwork
  const coverArtwork =
    data.topAlbums[0]?.coverArtUrl
      ? {
          url: data.topAlbums[0].coverArtUrl,
          fallbacks: data.topAlbums[0].coverArtFallbacks,
          caption: `${data.topAlbums[0].name} — ${data.topAlbums[0].artistName}`,
          sublabel: 'Lead Release',
        }
      : data.topArtists[0]
      ? {
          url: data.topArtists[0].coverArtUrl,
          fallbacks: data.topArtists[0].coverArtFallbacks,
          caption: data.topArtists[0].name,
          sublabel: 'Lead Voice',
        }
      : null;

  return (
    <article
      aria-label={`Booklet Page ${page.folio}: ${page.headline}`}
      className="w-full aspect-[9/16] bg-paper border border-border shadow-[0_6px_28px_rgba(23,22,20,0.06)] dark:shadow-[0_6px_28px_rgba(0,0,0,0.45)] flex flex-col justify-between overflow-y-auto px-5 py-5 sm:px-7 sm:py-6 text-ink"
    >
      <div>
        {/* Editorial Running Masthead + Shared Continuity Thread */}
        <header className="space-y-2 pb-3 border-b border-border">
          <div className="flex items-baseline justify-between gap-2 text-[11px] font-sans text-ink-muted">
            <span className="font-medium tracking-[0.04em] truncate">
              Neecap Edition · {period.periodLabel}
            </span>
            <span
              className="font-mono text-[11px] tracking-[0.08em] uppercase shrink-0"
              style={{ color: palette.accentLight }}
            >
              <span className="dark:hidden">{period.status}</span>
              <span className="hidden dark:inline" style={{ color: palette.accentDark }}>
                {period.status}
              </span>
            </span>
          </div>

          <EditorialContinuityThread
            data={data}
            pageNumber={page.pageNumber}
            palette={palette}
          />
        </header>

        {/* Page Section Kicker & Large Editorial Serif Headline */}
        <div className="mt-4">
          <div className="flex items-center gap-2 text-[11px] font-sans tracking-[0.14em] uppercase text-ink-muted">
            <span
              className="font-semibold dark:hidden"
              style={{ color: palette.accentLight }}
            >
              Chapter 0{page.pageNumber}
            </span>
            <span
              className="font-semibold hidden dark:inline"
              style={{ color: palette.accentDark }}
            >
              Chapter 0{page.pageNumber}
            </span>
            <span>·</span>
            <span className="truncate">{page.sectionKicker}</span>
          </div>

          <h3 className="mt-1.5 font-serif font-medium text-[26px] sm:text-[33px] leading-[1.03] tracking-[-0.025em] text-ink">
            {page.headline}
          </h3>
          <p className="mt-1.5 font-sans text-xs sm:text-[13px] text-ink-muted leading-snug">
            {page.deck}
          </p>
        </div>

        {/* Empty State */}
        {isEmpty ? (
          <div className="mt-6 space-y-5">
            <p className="font-sans text-[13px] leading-[1.7] text-ink max-w-prose">
              {page.leadNarrative}
            </p>
            <div className="py-5 border-t border-b border-border space-y-2">
              <div className="font-serif italic text-base text-ink-muted">
                Quiet Period — {period.periodSubtitle}
              </div>
              <p className="font-sans text-xs text-ink-muted leading-relaxed">
                Zero scrobbles matched this reporting interval in Asia/Makassar (WITA). No metrics or visual placeholders have been fabricated.
              </p>
            </div>
          </div>
        ) : (
          <div className="mt-4">
            {/* ==================== PAGE 01: EDITORIAL COVER ==================== */}
            {page.pageNumber === 1 && (
              <div className="space-y-5">
                {/* Asymmetric 12-Col Hero Cover Composition */}
                <div className="grid grid-cols-12 gap-4 sm:gap-5 items-end pt-1">
                  <div className="col-span-7 space-y-1.5">
                    {coverArtwork ? (
                      <>
                        <EditorialArtworkPlate
                          url={coverArtwork.url}
                          fallbacks={coverArtwork.fallbacks}
                          label={coverArtwork.caption}
                          sublabel={coverArtwork.sublabel}
                          accentHex={palette.accentLight}
                        />
                        <div className="font-serif italic text-[11px] text-ink-muted truncate">
                          Fig. 1 — {coverArtwork.caption}
                        </div>
                      </>
                    ) : (
                      <EditorialArtworkPlate
                        label={period.periodLabel}
                        sublabel={period.periodSubtitle}
                        accentHex={palette.accentLight}
                      />
                    )}
                  </div>

                  {/* Dominant Key Statistic */}
                  <div className="col-span-5 flex flex-col justify-end pb-4 space-y-3 border-l border-border pl-4">
                    <div>
                      <div className="font-sans text-[11px] uppercase tracking-[0.1em] text-ink-muted">
                        Total Plays
                      </div>
                      <div className="mt-0.5 font-serif font-medium text-4xl sm:text-[46px] leading-none tracking-[-0.03em] tabular-nums text-ink">
                        {data.totals.scrobbles.toLocaleString()}
                      </div>
                    </div>

                    <div className="pt-2 border-t border-border space-y-1 font-sans text-[11px] text-ink-muted">
                      <div className="flex justify-between">
                        <span>Artists</span>
                        <span className="font-semibold text-ink tabular-nums">
                          {data.totals.uniqueArtists.toLocaleString()}
                        </span>
                      </div>
                      <div className="flex justify-between">
                        <span>Tracks</span>
                        <span className="font-semibold text-ink tabular-nums">
                          {data.totals.uniqueTracks.toLocaleString()}
                        </span>
                      </div>
                      <div className="flex justify-between">
                        <span>Albums</span>
                        <span className="font-semibold text-ink tabular-nums">
                          {data.totals.uniqueAlbums.toLocaleString()}
                        </span>
                      </div>
                    </div>
                  </div>
                </div>

                {/* Editorial Cover Introduction with Drop Cap */}
                <p className="font-sans text-[12.5px] sm:text-[13px] leading-[1.68] text-ink max-w-prose first-letter:text-[38px] first-letter:font-serif first-letter:font-medium first-letter:float-left first-letter:mr-2.5 first-letter:leading-[0.88] first-letter:mt-1">
                  {page.leadNarrative}
                </p>

                {/* Quiet Horizon Cadence Strip */}
                <div className="pt-3 border-t border-border">
                  <CoverPulseHorizon data={data} palette={palette} />
                </div>

                {/* Editorial Spotlights (Unboxed Typographic Columns) */}
                <div className="grid grid-cols-12 gap-4 pt-3 border-t border-border">
                  {data.topArtists[0] && (
                    <div className="col-span-6 min-w-0">
                      <div className="font-sans text-[11px] uppercase tracking-[0.09em] text-ink-muted">
                        Most-Played Artist
                      </div>
                      <div className="mt-0.5 font-serif font-medium text-sm sm:text-base truncate">
                        {data.topArtists[0].name}
                      </div>
                      <div className="font-sans text-[11px] text-ink-muted tabular-nums">
                        {data.topArtists[0].count} plays ({data.topArtists[0].share}%)
                      </div>
                    </div>
                  )}

                  {data.topTracks[0] && (
                    <div className="col-span-6 min-w-0 border-l border-border pl-4">
                      <div className="font-sans text-[11px] uppercase tracking-[0.09em] text-ink-muted">
                        Signature Track
                      </div>
                      <div className="mt-0.5 font-serif font-medium text-sm sm:text-base truncate">
                        {data.topTracks[0].name}
                      </div>
                      <div className="font-sans text-[11px] text-ink-muted truncate tabular-nums">
                        {data.topTracks[0].artistName} · {data.topTracks[0].count}×
                      </div>
                    </div>
                  )}
                </div>
              </div>
            )}

            {/* ==================== PAGE 02: THE LISTENING JOURNEY ==================== */}
            {page.pageNumber === 2 && (
              <div className="space-y-4">
                <p className="font-sans text-[12.5px] sm:text-[13px] leading-[1.65] text-ink max-w-prose">
                  {page.leadNarrative}
                </p>

                {/* Primary Hero Visualization */}
                <div className="pt-1">
                  <ListeningJourneyAreaChart
                    points={data.progressionTimeline}
                    axisLabel={data.progressionAxisLabel}
                    peakPoint={data.highlights.peakTimelinePoint}
                    quietPoint={data.highlights.quietestActivePoint}
                    palette={palette}
                  />
                </div>

                {/* Two Supporting Statistics with Generous Whitespace */}
                <div className="grid grid-cols-12 gap-4 py-3 border-t border-b border-border">
                  <div className="col-span-6">
                    <div className="font-sans text-[11px] uppercase tracking-[0.08em] text-ink-muted">
                      Average Active Pace
                    </div>
                    <div className="mt-0.5 font-serif text-2xl font-medium tabular-nums">
                      {data.totals.avgPerActiveDay}
                      <span className="font-sans text-xs font-normal text-ink-muted ml-1.5">
                        plays / day
                      </span>
                    </div>
                  </div>
                  <div className="col-span-6 border-l border-border pl-4">
                    <div className="font-sans text-[11px] uppercase tracking-[0.08em] text-ink-muted">
                      Longest Streak
                    </div>
                    <div className="mt-0.5 font-serif text-2xl font-medium tabular-nums">
                      {data.totals.longestStreakDays}
                      <span className="font-sans text-xs font-normal text-ink-muted ml-1.5">
                        consecutive days
                      </span>
                    </div>
                  </div>
                </div>

                {/* Contextual Editorial Annotations */}
                {page.annotations.length > 0 && (
                  <div className="space-y-2">
                    {page.annotations.slice(0, 3).map((ann) => (
                      <div key={ann.id} className="grid grid-cols-12 gap-2 text-[11.5px] leading-snug">
                        <div className="col-span-4 font-sans font-semibold text-ink">
                          {ann.label}
                        </div>
                        <div className="col-span-8 font-sans text-ink-muted">
                          {ann.detail}
                        </div>
                      </div>
                    ))}
                  </div>
                )}

                {/* Genre Flow Ribbon */}
                <div className="pt-2 border-t border-border">
                  <EditorialGenreStream slices={data.genreProgression} palette={palette} />
                </div>
              </div>
            )}

            {/* ==================== PAGE 03: THE ARTISTS AND ALBUMS ==================== */}
            {page.pageNumber === 3 && (
              <div className="space-y-4">
                <p className="font-sans text-[12.5px] sm:text-[13px] leading-[1.65] text-ink max-w-prose">
                  {page.leadNarrative}
                </p>

                {/* Open Editorial Artist Ranking (No dense table or card borders) */}
                <div className="space-y-2.5 pt-1">
                  <div className="flex items-baseline justify-between text-[11px] font-sans text-ink-muted">
                    <span className="font-medium">Leading Artists</span>
                    <span>Plays & Share</span>
                  </div>
                  {data.topArtists.slice(0, 5).map((a, idx) => {
                    const maxCount = Math.max(1, data.topArtists[0]?.count ?? 1);
                    const pct = Math.max(4, (a.count / maxCount) * 100);
                    return (
                      <div key={a.name} className="space-y-1">
                        <div className="flex items-baseline justify-between gap-2">
                          <div className="flex items-baseline gap-2 min-w-0">
                            <span className="font-serif italic text-sm text-ink-muted w-5 tabular-nums">
                              0{a.rank}
                            </span>
                            <span className="font-sans font-semibold text-xs sm:text-[13px] truncate">
                              {a.name}
                            </span>
                            {a.isNewDiscovery && (
                              <span
                                className="font-serif italic text-[11px] shrink-0 dark:hidden"
                                style={{ color: palette.secondaryLight }}
                              >
                                New
                              </span>
                            )}
                            {a.isNewDiscovery && (
                              <span
                                className="font-serif italic text-[11px] shrink-0 hidden dark:inline"
                                style={{ color: palette.secondaryDark }}
                              >
                                New
                              </span>
                            )}
                          </div>
                          <span className="font-sans text-[11px] tabular-nums shrink-0 text-ink-muted">
                            {a.count} <span className="opacity-70">({a.share}%)</span>
                          </span>
                        </div>
                        <div className="w-full h-[3px] bg-surface-sunken">
                          <div
                            className="h-full dark:hidden"
                            style={{
                              width: `${pct}%`,
                              backgroundColor: idx === 0 ? palette.accentLight : '#56616B',
                            }}
                          />
                          <div
                            className="h-full hidden dark:block"
                            style={{
                              width: `${pct}%`,
                              backgroundColor: idx === 0 ? palette.accentDark : '#9AA4AE',
                            }}
                          />
                        </div>
                      </div>
                    );
                  })}
                </div>

                {/* Rank Trajectory Bump Chart */}
                <div className="pt-2 border-t border-border">
                  <ArtistBumpTrajectory
                    artists={data.topArtists}
                    slices={data.subPeriodSlices}
                    palette={palette}
                  />
                </div>

                {/* Asymmetric Album Artwork Feature & Tracklist */}
                <div className="grid grid-cols-12 gap-4 pt-2 border-t border-border">
                  <div className="col-span-6 space-y-2">
                    <div className="font-sans text-[11px] uppercase tracking-[0.08em] text-ink-muted">
                      Featured Albums
                    </div>
                    {data.topAlbums.length === 0 ? (
                      <div className="font-serif italic text-xs text-ink-muted">
                        No album releases tagged in this window.
                      </div>
                    ) : (
                      <div className="space-y-2">
                        {data.topAlbums.slice(0, 3).map((al) => (
                          <div key={`${al.name}-${al.artistName}`} className="flex items-center gap-2.5">
                            <EditorialArtworkPlate
                              url={al.coverArtUrl}
                              fallbacks={al.coverArtFallbacks}
                              label={al.name}
                              className="w-9 h-9 shrink-0"
                              accentHex={palette.accentLight}
                            />
                            <div className="min-w-0">
                              <div className="font-sans font-medium text-[11px] truncate">
                                {al.name}
                              </div>
                              <div className="font-sans text-[11px] text-ink-muted truncate">
                                {al.artistName} · {al.count}×
                              </div>
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>

                  <div className="col-span-6 border-l border-border pl-4 space-y-2">
                    <div className="font-sans text-[11px] uppercase tracking-[0.08em] text-ink-muted">
                      Essential Tracks
                    </div>
                    <div className="space-y-1.5">
                      {data.topTracks.slice(0, 3).map((tr, idx) => (
                        <div
                          key={`${tr.name}-${tr.artistName}`}
                          className="flex items-baseline justify-between gap-2 text-[11px]"
                        >
                          <div className="min-w-0">
                            <span className="font-serif italic text-ink-muted mr-1">
                              {idx + 1}.
                            </span>
                            <span className="font-medium truncate">{tr.name}</span>
                            <div className="font-sans text-[11px] text-ink-muted truncate pl-3">
                              {tr.artistName}
                            </div>
                          </div>
                          <span className="font-sans text-[11px] tabular-nums shrink-0 text-ink-muted">
                            {tr.count}×
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>
                </div>

                {/* Discovery vs Returning Insight */}
                <div className="pt-2 border-t border-border flex items-center justify-between text-[11px] font-sans text-ink-muted">
                  <span>
                    Discovery balance: <strong className="text-ink">{data.discovery.newArtistsCount}</strong> new /{' '}
                    <strong className="text-ink">{data.discovery.returningArtistsCount}</strong> returning artists
                  </span>
                  <span className="tabular-nums font-medium">{data.discovery.newArtistSharePct}% new plays</span>
                </div>
              </div>
            )}

            {/* ==================== PAGE 04: THE LISTENING LANDSCAPE ==================== */}
            {page.pageNumber === 4 && (
              <div className="space-y-4">
                <p className="font-sans text-[12.5px] sm:text-[13px] leading-[1.65] text-ink max-w-prose">
                  {page.leadNarrative}
                </p>

                {/* Primary Visual: Proportional Genre Treemap */}
                <GenreCompositionTreemap
                  genres={data.genres.items}
                  coveragePct={data.genres.coveragePct}
                  palette={palette}
                />

                {/* Secondary Visual: Calm Listening Habit Heatmap */}
                <div className="pt-2 border-t border-border">
                  <HabitRhythmHeatmap data={data} palette={palette} />
                </div>

                {/* Catalog Diversity & Optional Artist Origin Note */}
                <div className="pt-2 border-t border-border flex flex-wrap items-baseline justify-between gap-2 text-[11px] font-sans text-ink-muted">
                  <span>
                    Catalog diversity index: <strong className="text-ink">{data.discovery.artistDiversityPct}%</strong> ({data.discovery.trackRepeatPct}% track repeat)
                  </span>
                  {data.artistOrigins.items.length > 0 && (
                    <span className="truncate max-w-full">
                      Artist origins:{' '}
                      {data.artistOrigins.items
                        .slice(0, 2)
                        .map((a) => `${a.name} (${a.share}%)`)
                        .join(', ')}
                    </span>
                  )}
                </div>

                {/* Editorial Conclusion Pull-Quote */}
                {page.closingNote && (
                  <blockquote className="mt-2 py-3 border-t border-b border-border-strong font-serif italic text-[14px] sm:text-[15px] leading-[1.45] text-ink">
                    “{page.closingNote}”
                  </blockquote>
                )}
              </div>
            )}
          </div>
        )}
      </div>

      {/* Quiet Editorial Folio Footer */}
      <footer className="mt-5 pt-2.5 border-t border-border flex items-baseline justify-between gap-3">
        <div className="font-sans text-[11px] text-ink-muted truncate">
          {period.periodSubtitle} · {period.timezone}
        </div>
        <div className="font-serif italic font-medium text-sm tracking-[0.04em] tabular-nums shrink-0 text-ink">
          {page.folio}
        </div>
      </footer>
    </article>
  );
};
