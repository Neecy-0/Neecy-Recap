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
import {
  BOOKLET_CANVAS_HEIGHT,
  BOOKLET_CANVAS_WIDTH,
  getEditionPalette,
} from './editorialTheme.ts';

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
  compact?: boolean;
}> = ({
  url,
  fallbacks = [],
  label,
  sublabel,
  className = 'w-full aspect-square',
  accentHex = '#2348D9',
  compact = false,
}) => {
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
        className={`${className} bg-surface-muted border border-border flex flex-col justify-between select-none ${
          compact ? 'p-[8px]' : 'p-[28px]'
        }`}
        aria-hidden="true"
      >
        {!compact && (
          <div className="flex items-center justify-between text-[18px] font-sans uppercase tracking-[0.12em] text-ink-muted">
            <span>Catalog Plate</span>
            <span
              className="w-[10px] h-[10px] rounded-full inline-block"
              style={{ backgroundColor: accentHex }}
            />
          </div>
        )}
        <div
          className={`font-serif italic text-ink leading-none ${
            compact ? 'text-[22px] text-center my-auto' : 'text-[88px]'
          }`}
        >
          {initials || '♪'}
        </div>
        {!compact && (
          <div className="space-y-[6px] min-w-0">
            <div className="font-sans font-semibold text-[21px] text-ink truncate">
              {label}
            </div>
            {sublabel && (
              <div className="font-serif italic text-[19px] text-ink-muted truncate">
                {sublabel}
              </div>
            )}
          </div>
        )}
      </div>
    );
  }

  return (
    <img
      src={active}
      alt={label}
      loading="eager"
      referrerPolicy="no-referrer"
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
      style={{ width: BOOKLET_CANVAS_WIDTH, height: BOOKLET_CANVAS_HEIGHT }}
      className="bg-paper border border-border shadow-[0_12px_48px_rgba(23,22,20,0.08)] dark:shadow-[0_12px_48px_rgba(0,0,0,0.5)] flex flex-col justify-between overflow-hidden px-[68px] py-[60px] text-ink box-border"
    >
      {/* Top Masthead & Chapter Title (fixed intrinsic editorial rhythm) */}
      <div className="shrink-0">
        <header className="space-y-[16px] pb-[20px] border-b border-border">
          <div className="flex items-baseline justify-between gap-[20px] text-[20px] font-sans text-ink-muted">
            <span className="font-medium tracking-[0.03em] truncate">
              Neecap Edition · {period.periodLabel}
            </span>
            <span
              className="font-mono text-[19px] tracking-[0.08em] uppercase shrink-0"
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

        <div className="mt-[34px]">
          <div className="flex items-center gap-[14px] text-[19px] font-sans tracking-[0.14em] uppercase text-ink-muted">
            <span
              className="font-semibold shrink-0 dark:hidden"
              style={{ color: palette.accentLight }}
            >
              Chapter 0{page.pageNumber}
            </span>
            <span
              className="font-semibold shrink-0 hidden dark:inline"
              style={{ color: palette.accentDark }}
            >
              Chapter 0{page.pageNumber}
            </span>
            <span aria-hidden="true">·</span>
            <span className="truncate">{page.sectionKicker}</span>
          </div>

          <h3 className="mt-[14px] font-serif font-medium text-[64px] leading-[1.03] tracking-[-0.025em] text-ink line-clamp-2 [text-wrap:balance]">
            {page.headline}
          </h3>
          <p className="mt-[14px] font-sans text-[24px] text-ink-muted leading-[1.35] line-clamp-2">
            {page.deck}
          </p>
        </div>
      </div>

      {/* Main Content Canvas (sized for exact 1080x1920 fit without vertical overflow) */}
      <div className="min-h-0 flex-1 flex flex-col justify-start mt-[34px] overflow-hidden">
        {isEmpty ? (
          <div className="mt-[36px] space-y-[44px]">
            <p className="font-sans text-[26px] leading-[1.68] text-ink max-w-[900px]">
              {page.leadNarrative}
            </p>
            <div className="py-[48px] border-t border-b border-border space-y-[18px]">
              <div className="font-serif italic text-[36px] text-ink-muted">
                Quiet Period — {period.periodSubtitle}
              </div>
              <p className="font-sans text-[23px] text-ink-muted leading-[1.6]">
                Zero scrobbles matched this reporting interval in Asia/Makassar (WITA). No metrics or visual placeholders have been fabricated.
              </p>
            </div>
          </div>
        ) : (
          <>
            {/* ==================== PAGE 01: EDITORIAL COVER ==================== */}
            {page.pageNumber === 1 && (
              <div className="flex flex-col justify-between h-full gap-[28px]">
                {/* Asymmetric 12-Col Hero Cover Composition */}
                <div className="grid grid-cols-12 gap-[36px] items-end">
                  <div className="col-span-7 space-y-[14px] min-w-0">
                    {coverArtwork ? (
                      <>
                        <EditorialArtworkPlate
                          url={coverArtwork.url}
                          fallbacks={coverArtwork.fallbacks}
                          label={coverArtwork.caption}
                          sublabel={coverArtwork.sublabel}
                          accentHex={palette.accentLight}
                        />
                        <div className="font-serif italic text-[20px] text-ink-muted truncate">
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
                  <div className="col-span-5 flex flex-col justify-end pb-[24px] space-y-[28px] border-l border-border pl-[32px] min-w-0">
                    <div>
                      <div className="font-sans text-[19px] uppercase tracking-[0.12em] text-ink-muted">
                        Total Plays
                      </div>
                      <div className="mt-[8px] font-serif font-medium text-[92px] leading-none tracking-[-0.03em] tabular-nums text-ink">
                        {data.totals.scrobbles.toLocaleString()}
                      </div>
                    </div>

                    <div className="pt-[22px] border-t border-border space-y-[14px] font-sans text-[22px] text-ink-muted">
                      <div className="flex justify-between gap-[12px]">
                        <span>Artists</span>
                        <span className="font-semibold text-ink tabular-nums">
                          {data.totals.uniqueArtists.toLocaleString()}
                        </span>
                      </div>
                      <div className="flex justify-between gap-[12px]">
                        <span>Tracks</span>
                        <span className="font-semibold text-ink tabular-nums">
                          {data.totals.uniqueTracks.toLocaleString()}
                        </span>
                      </div>
                      <div className="flex justify-between gap-[12px]">
                        <span>Albums</span>
                        <span className="font-semibold text-ink tabular-nums">
                          {data.totals.uniqueAlbums.toLocaleString()}
                        </span>
                      </div>
                    </div>
                  </div>
                </div>

                {/* Editorial Cover Introduction with Drop Cap */}
                <p className="font-sans text-[26px] leading-[1.6] text-ink line-clamp-6 first-letter:text-[78px] first-letter:font-serif first-letter:font-medium first-letter:float-left first-letter:mr-[18px] first-letter:leading-[0.86] first-letter:mt-[4px]">
                  {page.leadNarrative}
                </p>

                {/* Quiet Horizon Cadence Strip */}
                <div className="pt-[26px] border-t border-border">
                  <CoverPulseHorizon data={data} palette={palette} />
                </div>

                {/* Editorial Spotlights */}
                <div className="grid grid-cols-12 gap-[36px] pt-[26px] border-t border-border">
                  {data.topArtists[0] && (
                    <div className="col-span-6 min-w-0">
                      <div className="font-sans text-[19px] uppercase tracking-[0.1em] text-ink-muted">
                        Most-Played Artist
                      </div>
                      <div className="mt-[8px] font-serif font-medium text-[34px] leading-tight truncate text-ink">
                        {data.topArtists[0].name}
                      </div>
                      <div className="mt-[4px] font-sans text-[21px] text-ink-muted tabular-nums">
                        {data.topArtists[0].count} plays ({data.topArtists[0].share}%)
                      </div>
                    </div>
                  )}

                  {data.topTracks[0] && (
                    <div className="col-span-6 min-w-0 border-l border-border pl-[32px]">
                      <div className="font-sans text-[19px] uppercase tracking-[0.1em] text-ink-muted">
                        Signature Track
                      </div>
                      <div className="mt-[8px] font-serif font-medium text-[34px] leading-tight truncate text-ink">
                        {data.topTracks[0].name}
                      </div>
                      <div className="mt-[4px] font-sans text-[21px] text-ink-muted truncate tabular-nums">
                        {data.topTracks[0].artistName} · {data.topTracks[0].count}×
                      </div>
                    </div>
                  )}
                </div>
              </div>
            )}

            {/* ==================== PAGE 02: THE LISTENING JOURNEY ==================== */}
            {page.pageNumber === 2 && (
              <div className="flex flex-col justify-between h-full gap-[24px]">
                <p className="font-sans text-[25px] leading-[1.58] text-ink line-clamp-4">
                  {page.leadNarrative}
                </p>

                {/* Primary Hero Visualization */}
                <div>
                  <ListeningJourneyAreaChart
                    points={data.progressionTimeline}
                    axisLabel={data.progressionAxisLabel}
                    peakPoint={data.highlights.peakTimelinePoint}
                    quietPoint={data.highlights.quietestActivePoint}
                    palette={palette}
                  />
                </div>

                {/* Two Supporting Statistics */}
                <div className="grid grid-cols-12 gap-[32px] py-[26px] border-t border-b border-border">
                  <div className="col-span-6 min-w-0">
                    <div className="font-sans text-[19px] uppercase tracking-[0.09em] text-ink-muted">
                      Average Active Pace
                    </div>
                    <div className="mt-[6px] font-serif text-[52px] leading-none font-medium tabular-nums text-ink">
                      {data.totals.avgPerActiveDay}
                      <span className="font-sans text-[21px] font-normal text-ink-muted ml-[10px]">
                        plays / day
                      </span>
                    </div>
                  </div>
                  <div className="col-span-6 border-l border-border pl-[32px] min-w-0">
                    <div className="font-sans text-[19px] uppercase tracking-[0.09em] text-ink-muted">
                      Longest Streak
                    </div>
                    <div className="mt-[6px] font-serif text-[52px] leading-none font-medium tabular-nums text-ink">
                      {data.totals.longestStreakDays}
                      <span className="font-sans text-[21px] font-normal text-ink-muted ml-[10px]">
                        consecutive days
                      </span>
                    </div>
                  </div>
                </div>

                {/* Contextual Editorial Annotations */}
                {page.annotations.length > 0 && (
                  <div className="space-y-[14px]">
                    {page.annotations.slice(0, 3).map((ann) => (
                      <div key={ann.id} className="grid grid-cols-12 gap-[16px] text-[21px] leading-[1.35]">
                        <div className="col-span-4 font-sans font-semibold text-ink truncate">
                          {ann.label}
                        </div>
                        <div className="col-span-8 font-sans text-ink-muted line-clamp-2">
                          {ann.detail}
                        </div>
                      </div>
                    ))}
                  </div>
                )}

                {/* Genre Flow Ribbon */}
                <div className="pt-[20px] border-t border-border">
                  <EditorialGenreStream slices={data.genreProgression} palette={palette} />
                </div>
              </div>
            )}

            {/* ==================== PAGE 03: THE ARTISTS AND ALBUMS ==================== */}
            {page.pageNumber === 3 && (
              <div className="flex flex-col justify-between h-full gap-[22px]">
                <p className="font-sans text-[24px] leading-[1.55] text-ink line-clamp-3">
                  {page.leadNarrative}
                </p>

                {/* Open Editorial Artist Ranking */}
                <div className="space-y-[18px]">
                  <div className="flex items-baseline justify-between text-[20px] font-sans text-ink-muted">
                    <span className="font-medium">Leading Artists</span>
                    <span>Plays &amp; Share</span>
                  </div>
                  {data.topArtists.slice(0, 5).map((a, idx) => {
                    const maxCount = Math.max(1, data.topArtists[0]?.count ?? 1);
                    const pct = Math.max(4, (a.count / maxCount) * 100);
                    return (
                      <div key={a.name} className="space-y-[8px]">
                        <div className="flex items-baseline justify-between gap-[16px]">
                          <div className="flex items-baseline gap-[14px] min-w-0">
                            <span className="font-serif italic text-[24px] text-ink-muted w-[36px] shrink-0 tabular-nums">
                              0{a.rank}
                            </span>
                            <span className="font-sans font-semibold text-[25px] truncate text-ink">
                              {a.name}
                            </span>
                            {a.isNewDiscovery && (
                              <span
                                className="font-serif italic text-[20px] shrink-0 dark:hidden"
                                style={{ color: palette.secondaryLight }}
                              >
                                New
                              </span>
                            )}
                            {a.isNewDiscovery && (
                              <span
                                className="font-serif italic text-[20px] shrink-0 hidden dark:inline"
                                style={{ color: palette.secondaryDark }}
                              >
                                New
                              </span>
                            )}
                          </div>
                          <span className="font-sans text-[21px] tabular-nums shrink-0 text-ink-muted">
                            {a.count} <span className="opacity-75">({a.share}%)</span>
                          </span>
                        </div>
                        <div className="w-full h-[6px] bg-surface-sunken">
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
                <div className="pt-[20px] border-t border-border">
                  <ArtistBumpTrajectory
                    artists={data.topArtists}
                    slices={data.subPeriodSlices}
                    palette={palette}
                  />
                </div>

                {/* Asymmetric Album Artwork Feature & Tracklist */}
                <div className="grid grid-cols-12 gap-[32px] pt-[22px] border-t border-border">
                  <div className="col-span-6 space-y-[16px] min-w-0">
                    <div className="font-sans text-[19px] uppercase tracking-[0.09em] text-ink-muted">
                      Featured Albums
                    </div>
                    {data.topAlbums.length === 0 ? (
                      <div className="font-serif italic text-[21px] text-ink-muted">
                        No album releases tagged in this window.
                      </div>
                    ) : (
                      <div className="space-y-[16px]">
                        {data.topAlbums.slice(0, 3).map((al) => (
                          <div key={`${al.name}-${al.artistName}`} className="flex items-center gap-[18px]">
                            <EditorialArtworkPlate
                              url={al.coverArtUrl}
                              fallbacks={al.coverArtFallbacks}
                              label={al.name}
                              className="w-[68px] h-[68px] shrink-0"
                              accentHex={palette.accentLight}
                              compact
                            />
                            <div className="min-w-0">
                              <div className="font-sans font-semibold text-[21px] leading-tight truncate text-ink">
                                {al.name}
                              </div>
                              <div className="mt-[2px] font-sans text-[18px] text-ink-muted truncate tabular-nums">
                                {al.artistName} · {al.count}×
                              </div>
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>

                  <div className="col-span-6 border-l border-border pl-[32px] space-y-[16px] min-w-0">
                    <div className="font-sans text-[19px] uppercase tracking-[0.09em] text-ink-muted">
                      Essential Tracks
                    </div>
                    <div className="space-y-[16px]">
                      {data.topTracks.slice(0, 3).map((tr, idx) => (
                        <div
                          key={`${tr.name}-${tr.artistName}`}
                          className="flex items-baseline justify-between gap-[14px]"
                        >
                          <div className="min-w-0">
                            <div className="flex items-baseline gap-[8px] min-w-0">
                              <span className="font-serif italic text-[21px] text-ink-muted shrink-0">
                                {idx + 1}.
                              </span>
                              <span className="font-sans font-semibold text-[21px] leading-tight truncate text-ink">
                                {tr.name}
                              </span>
                            </div>
                            <div className="mt-[2px] font-sans text-[18px] text-ink-muted truncate pl-[24px]">
                              {tr.artistName}
                            </div>
                          </div>
                          <span className="font-sans text-[19px] tabular-nums shrink-0 text-ink-muted">
                            {tr.count}×
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>
                </div>

                {/* Discovery vs Returning Insight */}
                <div className="pt-[20px] border-t border-border flex items-center justify-between gap-[16px] text-[21px] font-sans text-ink-muted">
                  <span>
                    Discovery balance: <strong className="text-ink">{data.discovery.newArtistsCount}</strong> new /{' '}
                    <strong className="text-ink">{data.discovery.returningArtistsCount}</strong> returning
                  </span>
                  <span className="tabular-nums font-medium shrink-0 text-ink">
                    {data.discovery.newArtistSharePct}% new plays
                  </span>
                </div>
              </div>
            )}

            {/* ==================== PAGE 04: THE LISTENING LANDSCAPE ==================== */}
            {page.pageNumber === 4 && (
              <div className="flex flex-col justify-between h-full gap-[26px]">
                <p className="font-sans text-[25px] leading-[1.58] text-ink line-clamp-4">
                  {page.leadNarrative}
                </p>

                {/* Primary Visual: Proportional Genre Treemap */}
                <GenreCompositionTreemap
                  genres={data.genres.items}
                  coveragePct={data.genres.coveragePct}
                  palette={palette}
                />

                {/* Secondary Visual: Calm Listening Habit Heatmap */}
                <div className="pt-[24px] border-t border-border">
                  <HabitRhythmHeatmap data={data} palette={palette} />
                </div>

                {/* Catalog Diversity & Optional Artist Origin Note */}
                <div className="pt-[20px] border-t border-border flex flex-wrap items-baseline justify-between gap-[16px] text-[21px] font-sans text-ink-muted">
                  <span>
                    Catalog diversity: <strong className="text-ink">{data.discovery.artistDiversityPct}%</strong> ({data.discovery.trackRepeatPct}% repeat)
                  </span>
                  {data.artistOrigins.items.length > 0 && (
                    <span className="truncate max-w-full">
                      Origins:{' '}
                      {data.artistOrigins.items
                        .slice(0, 2)
                        .map((a) => `${a.name} (${a.share}%)`)
                        .join(', ')}
                    </span>
                  )}
                </div>

                {/* Editorial Conclusion Pull-Quote */}
                {page.closingNote && (
                  <blockquote className="py-[28px] border-t border-b border-border-strong font-serif italic text-[30px] leading-[1.42] text-ink line-clamp-3">
                    “{page.closingNote}”
                  </blockquote>
                )}
              </div>
            )}
          </>
        )}
      </div>

      {/* Quiet Editorial Folio Footer */}
      <footer className="mt-[28px] pt-[22px] border-t border-border flex items-baseline justify-between gap-[24px] shrink-0">
        <div className="font-sans text-[20px] text-ink-muted truncate">
          {period.periodSubtitle} · {period.timezone}
        </div>
        <div className="font-serif italic font-medium text-[28px] tracking-[0.04em] tabular-nums shrink-0 text-ink">
          {page.folio}
        </div>
      </footer>
    </article>
  );
};
