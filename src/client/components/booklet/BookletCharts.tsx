import React, { useEffect, useState } from 'react';
import type {
  BookletAggregatedData,
  BookletArtistStat,
  BookletGenreStat,
  BookletSubPeriodGenrePoint,
  BookletTimelinePoint,
} from '../../../shared/types.ts';
import type { EditionPalette } from './editorialTheme.ts';

function useIsDark(): boolean {
  const [dark, setDark] = useState<boolean>(() =>
    typeof document !== 'undefined' && document.documentElement.classList.contains('dark')
  );
  useEffect(() => {
    const root = document.documentElement;
    const sync = () => setDark(root.classList.contains('dark'));
    sync();
    const obs = new MutationObserver(sync);
    obs.observe(root, { attributes: true, attributeFilter: ['class'] });
    return () => obs.disconnect();
  }, []);
  return dark;
}

/**
 * Recurring Visual Continuity Motif across all 4 pages:
 * One continuous harmonic line derived from the period's listening curve.
 * Each page (01 -> 04) illuminates its corresponding movement along the shared thread.
 */
export const EditorialContinuityThread: React.FC<{
  data: BookletAggregatedData;
  pageNumber: 1 | 2 | 3 | 4;
  palette: EditionPalette;
}> = ({ data, pageNumber, palette }) => {
  const isDark = useIsDark();
  const accent = isDark ? palette.accentDark : palette.accentLight;
  const mutedLine = isDark ? '#232C34' : '#E2E5E7';

  const raw = data.dailyTimeline.length > 0 ? data.dailyTimeline.map((d) => d.count) : [1, 2, 1, 3, 2, 1];
  const sampleCount = 24;
  const samples: number[] = [];
  for (let i = 0; i < sampleCount; i++) {
    const idx = Math.min(raw.length - 1, Math.floor((i / (sampleCount - 1)) * (raw.length - 1)));
    samples.push(raw[idx] ?? 0);
  }
  const maxVal = Math.max(1, ...samples);
  const W = 460;
  const H = 18;

  const pts = samples.map((v, i) => {
    const x = (i / (sampleCount - 1)) * W;
    const normalized = data.isEmpty ? 0.15 : 0.15 + (v / maxVal) * 0.7;
    const y = H - 2 - normalized * (H - 5);
    return { x, y };
  });

  const buildPath = (slice: { x: number; y: number }[]) =>
    slice.map((p, idx) => `${idx === 0 ? 'M' : 'L'} ${p.x.toFixed(1)} ${p.y.toFixed(1)}`).join(' ');

  const segStart = Math.floor(((pageNumber - 1) / 4) * (pts.length - 1));
  const segEnd = Math.min(pts.length - 1, Math.ceil((pageNumber / 4) * (pts.length - 1)));
  const activeSlice = pts.slice(segStart, segEnd + 1);
  const activeEndPt = activeSlice[activeSlice.length - 1] ?? pts[0];

  return (
    <svg
      viewBox={`0 0 ${W} ${H}`}
      className="w-full h-4 block overflow-visible"
      aria-hidden="true"
    >
      <path d={buildPath(pts)} fill="none" stroke={mutedLine} strokeWidth="1" />
      <path d={buildPath(activeSlice)} fill="none" stroke={accent} strokeWidth="1.8" />
      <circle cx={activeEndPt.x} cy={activeEndPt.y} r="2.6" fill={accent} />
    </svg>
  );
};

/**
 * Page 01 Supporting Graphic: Quiet Cover Horizon & Concentration Strip
 */
export const CoverPulseHorizon: React.FC<{
  data: BookletAggregatedData;
  palette: EditionPalette;
}> = ({ data, palette }) => {
  const isDark = useIsDark();
  const accent = isDark ? palette.accentDark : palette.accentLight;
  const secondary = isDark ? palette.secondaryDark : palette.secondaryLight;
  const track = isDark ? '#232C34' : '#E2E5E7';
  const mutedInk = isDark ? '#9AA4AE' : '#5E666E';
  const ink = isDark ? '#EBEEF1' : '#12161A';

  const topArtist = data.topArtists[0];
  const top3Share = Math.min(
    100,
    Number(data.topArtists.slice(0, 3).reduce((acc, a) => acc + a.share, 0).toFixed(1))
  );
  const activePct =
    data.totals.elapsedDaysInPeriod > 0
      ? Math.round((data.totals.activeDays / data.totals.elapsedDaysInPeriod) * 100)
      : 0;

  return (
    <div className="space-y-3">
      <div className="flex items-baseline justify-between text-[11px]" style={{ color: mutedInk }}>
        <span className="font-sans font-medium">Listening Consistency</span>
        <span className="font-sans tabular-nums font-medium" style={{ color: ink }}>
          {data.totals.activeDays} of {data.totals.elapsedDaysInPeriod} days ({activePct}%)
        </span>
      </div>
      <div className="w-full h-1.5 flex overflow-hidden" style={{ backgroundColor: track }}>
        <div style={{ width: `${activePct}%`, backgroundColor: accent }} />
      </div>

      {topArtist && (
        <div className="pt-1 flex items-baseline justify-between text-[11px]" style={{ color: mutedInk }}>
          <span className="font-sans">
            Top 3 artists account for <strong style={{ color: ink }}>{top3Share}%</strong> of plays
          </span>
          <span className="font-sans tabular-nums" style={{ color: secondary }}>
            Lead: {topArtist.share}%
          </span>
        </div>
      )}
    </div>
  );
};

/**
 * Page 02 Primary Visual: Full-Width Editorial Area Journey with Inline Callouts
 */
export const ListeningJourneyAreaChart: React.FC<{
  points: BookletTimelinePoint[];
  axisLabel: string;
  peakPoint: BookletTimelinePoint | null;
  quietPoint: BookletTimelinePoint | null;
  palette: EditionPalette;
}> = ({ points, axisLabel, peakPoint, quietPoint, palette }) => {
  const isDark = useIsDark();
  const accent = isDark ? palette.accentDark : palette.accentLight;
  const secondary = isDark ? palette.secondaryDark : palette.secondaryLight;
  const gridColor = isDark ? '#232C34' : '#E4E8EA';
  const mutedInk = isDark ? '#9AA4AE' : '#5E666E';
  const ink = isDark ? '#EBEEF1' : '#12161A';
  const paper = isDark ? '#101418' : '#FAFAF7';

  const W = 460;
  const H = 228;
  const padL = 26;
  const padR = 14;
  const padT = 30;
  const padB = 26;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;

  const maxVal = Math.max(1, ...points.map((p) => p.count));
  const avgVal =
    points.length > 0 ? points.reduce((acc, p) => acc + p.count, 0) / points.length : 0;
  const avgY = padT + plotH - (avgVal / maxVal) * plotH;

  const coords = points.map((p, idx) => {
    const x =
      points.length <= 1 ? padL + plotW / 2 : padL + (idx / (points.length - 1)) * plotW;
    const y = padT + plotH - (p.count / maxVal) * plotH;
    return { x, y, pt: p };
  });

  // Smooth editorial curve using midpoint quadratic interpolation
  const buildSmoothLine = () => {
    if (coords.length === 0) return '';
    if (coords.length === 1) return `M ${coords[0].x} ${coords[0].y}`;
    let d = `M ${coords[0].x.toFixed(1)} ${coords[0].y.toFixed(1)}`;
    for (let i = 0; i < coords.length - 1; i++) {
      const curr = coords[i];
      const next = coords[i + 1];
      const midX = ((curr.x + next.x) / 2).toFixed(1);
      const midY = ((curr.y + next.y) / 2).toFixed(1);
      d += ` Q ${curr.x.toFixed(1)} ${curr.y.toFixed(1)}, ${midX} ${midY}`;
    }
    const last = coords[coords.length - 1];
    d += ` T ${last.x.toFixed(1)} ${last.y.toFixed(1)}`;
    return d;
  };

  const linePath = buildSmoothLine();
  const baseLineY = (padT + plotH).toFixed(1);
  const areaPath =
    coords.length > 0
      ? `${linePath} L ${coords[coords.length - 1].x.toFixed(1)} ${baseLineY} L ${coords[0].x.toFixed(1)} ${baseLineY} Z`
      : '';

  const labelStep = points.length <= 8 ? 1 : points.length <= 15 ? 3 : 6;
  const peakCoord = peakPoint ? coords.find((c) => c.pt.key === peakPoint.key) : null;
  const quietCoord =
    quietPoint && peakPoint && peakPoint.count >= quietPoint.count * 2
      ? coords.find((c) => c.pt.key === quietPoint.key)
      : null;

  const gradId = `journey-grad-${palette.name.replace(/\s+/g, '-')}`;

  return (
    <div className="space-y-1.5">
      <div className="flex items-baseline justify-between text-[11px] font-sans" style={{ color: mutedInk }}>
        <span className="font-medium">{axisLabel}</span>
        <span className="tabular-nums">Period Avg: {avgVal.toFixed(1)} plays</span>
      </div>

      <svg viewBox={`0 0 ${W} ${H}`} className="w-full h-auto block" role="img" aria-label={axisLabel}>
        <defs>
          <linearGradient id={gradId} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor={accent} stopOpacity={isDark ? '0.32' : '0.24'} />
            <stop offset="100%" stopColor={accent} stopOpacity="0.02" />
          </linearGradient>
        </defs>

        {/* Minimal horizontal gridlines */}
        {[0, 0.5, 1].map((frac) => {
          const gy = padT + plotH * (1 - frac);
          const val = Math.round(maxVal * frac);
          return (
            <g key={frac}>
              <line
                x1={padL}
                y1={gy}
                x2={W - padR}
                y2={gy}
                stroke={gridColor}
                strokeWidth={frac === 0 ? '1.2' : '0.8'}
              />
              <text
                x={padL - 5}
                y={gy + 3}
                textAnchor="end"
                fill={mutedInk}
                fontSize="11"
                fontFamily="var(--font-sans)"
              >
                {val}
              </text>
            </g>
          );
        })}

        {/* Average dotted rule */}
        {avgVal > 0 && (
          <g>
            <line
              x1={padL}
              y1={avgY}
              x2={W - padR}
              y2={avgY}
              stroke={secondary}
              strokeWidth="1"
              strokeDasharray="2.5 3"
              opacity="0.75"
            />
            <text
              x={W - padR}
              y={Math.max(padT + 9, avgY - 4)}
              textAnchor="end"
              fill={secondary}
              fontSize="11"
              fontFamily="var(--font-sans)"
              fontWeight="600"
            >
              Avg {avgVal.toFixed(1)}
            </text>
          </g>
        )}

        {/* Flowing Area & Curve */}
        {areaPath && <path d={areaPath} fill={`url(#${gradId})`} />}
        {linePath && (
          <path d={linePath} fill="none" stroke={accent} strokeWidth="2.2" strokeLinejoin="round" />
        )}

        {/* Temporal ticks */}
        {coords.map(({ x, y, pt }, idx) => {
          const showTick = idx % labelStep === 0 || idx === coords.length - 1;
          return (
            <g key={pt.key}>
              {pt.count > 0 && (
                <circle cx={x} cy={y} r="2" fill={accent} opacity="0.75">
                  <title>{`${pt.label}: ${pt.count} plays (${pt.uniqueArtists} artists)`}</title>
                </circle>
              )}
              {showTick && (
                <text
                  x={x}
                  y={H - 7}
                  textAnchor={idx === 0 ? 'start' : idx === coords.length - 1 ? 'end' : 'middle'}
                  fill={mutedInk}
                  fontSize="11"
                  fontFamily="var(--font-sans)"
                >
                  {pt.shortLabel}
                </text>
              )}
            </g>
          );
        })}

        {/* Inline Editorial Peak Callout */}
        {peakCoord && (
          <g>
            <line
              x1={peakCoord.x}
              y1={peakCoord.y}
              x2={peakCoord.x}
              y2={Math.max(14, peakCoord.y - 16)}
              stroke={ink}
              strokeWidth="1"
            />
            <circle cx={peakCoord.x} cy={peakCoord.y} r="4.5" fill={secondary} stroke={paper} strokeWidth="1.5" />
            <text
              x={Math.min(W - padR - 4, Math.max(padL + 4, peakCoord.x))}
              y={Math.max(10, peakCoord.y - 19)}
              textAnchor={
                peakCoord.x > W * 0.78 ? 'end' : peakCoord.x < W * 0.22 ? 'start' : 'middle'
              }
              fill={ink}
              fontSize="11"
              fontWeight="700"
              fontFamily="var(--font-sans)"
            >
              Peak: {peakCoord.pt.label} ({peakCoord.pt.count})
            </text>
          </g>
        )}

        {/* Inline Quiet Contrast Marker */}
        {quietCoord && Math.abs(quietCoord.x - (peakCoord?.x ?? 0)) > 48 && (
          <g>
            <circle cx={quietCoord.x} cy={quietCoord.y} r="3.5" fill={paper} stroke={mutedInk} strokeWidth="1.5" />
            <text
              x={Math.min(W - padR - 4, Math.max(padL + 4, quietCoord.x))}
              y={Math.min(padT + plotH - 6, quietCoord.y - 8)}
              textAnchor="middle"
              fill={mutedInk}
              fontSize="11"
              fontFamily="var(--font-sans)"
            >
              Low: {quietCoord.pt.count}
            </text>
          </g>
        )}
      </svg>
    </div>
  );
};

/**
 * Page 02 Supporting Visual: Sub-period Genre Flow Ribbon
 */
export const EditorialGenreStream: React.FC<{
  slices: BookletSubPeriodGenrePoint[];
  palette: EditionPalette;
}> = ({ slices, palette }) => {
  const isDark = useIsDark();
  const shades = isDark ? palette.shadesDark : palette.shadesLight;
  const mutedInk = isDark ? '#9AA4AE' : '#5E666E';
  const trackBg = isDark ? '#232C34' : '#E2E5E7';

  const nonEmpty = slices.filter((s) => s.total > 0 && s.segments.length > 0);
  if (nonEmpty.length === 0) return null;

  const legendGenres: string[] = [];
  for (const sl of nonEmpty) {
    for (const seg of sl.segments) {
      if (!legendGenres.includes(seg.genre)) legendGenres.push(seg.genre);
    }
  }

  return (
    <div className="space-y-2">
      <div className="flex items-baseline justify-between text-[11px] font-sans" style={{ color: mutedInk }}>
        <span className="font-medium">Genre Shifts Across the Period</span>
        <span>Share %</span>
      </div>
      <div className="space-y-1.5">
        {slices.slice(0, 7).map((sl) => (
          <div key={sl.key} className="grid grid-cols-12 items-center gap-2 text-[11px] font-sans">
            <span className="col-span-3 truncate" style={{ color: mutedInk }}>
              {sl.label}
            </span>
            <div className="col-span-8 h-2.5 flex overflow-hidden" style={{ backgroundColor: trackBg }}>
              {sl.segments.map((seg) => {
                const cIdx = legendGenres.indexOf(seg.genre) % shades.length;
                return (
                  <div
                    key={seg.genre}
                    title={`${sl.label} · ${seg.genre}: ${seg.count} (${seg.share}%)`}
                    style={{ width: `${seg.share}%`, backgroundColor: shades[cIdx] }}
                  />
                );
              })}
            </div>
            <span className="col-span-1 text-right tabular-nums" style={{ color: mutedInk }}>
              {sl.total}
            </span>
          </div>
        ))}
      </div>
      <div className="flex flex-wrap gap-x-3.5 gap-y-1 pt-0.5 text-[11px] font-sans" style={{ color: mutedInk }}>
        {legendGenres.slice(0, 4).map((g, idx) => (
          <span key={g} className="inline-flex items-center gap-1.5">
            <span
              className="inline-block w-2 h-2 rounded-full"
              style={{ backgroundColor: shades[idx % shades.length] }}
            />
            <span>{g}</span>
          </span>
        ))}
      </div>
    </div>
  );
};

/**
 * Page 03 Primary Visual: Top Artists Bump Trajectory Chart
 */
export const ArtistBumpTrajectory: React.FC<{
  artists: BookletArtistStat[];
  slices: { key: string; label: string }[];
  palette: EditionPalette;
}> = ({ artists, slices, palette }) => {
  const isDark = useIsDark();
  const shades = isDark ? palette.shadesDark : palette.shadesLight;
  const gridColor = isDark ? '#232C34' : '#E4E8EA';
  const mutedInk = isDark ? '#9AA4AE' : '#5E666E';
  const ink = isDark ? '#EBEEF1' : '#12161A';
  const paper = isDark ? '#101418' : '#FAFAF7';

  const top5 = artists.slice(0, 5);
  const validSlices =
    slices.length >= 2 && top5.some((a) => a.subPeriodRanks.filter(Boolean).length >= 2);
  if (!validSlices || top5.length === 0) return null;

  const W = 460;
  const H = 128;
  const padL = 22;
  const padR = 16;
  const padT = 16;
  const padB = 22;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;
  const legendArtists = top5
    .map((artist, aIdx) => ({ artist, aIdx }))
    .filter(({ artist }) => artist.subPeriodRanks.some((r) => r !== null && r <= 5));

  return (
    <div className="space-y-1">
      <div className="flex items-baseline justify-between text-[11px] font-sans" style={{ color: mutedInk }}>
        <span className="font-medium">Rank Movements Across Sub-Periods</span>
        <span>#1 Top – #5</span>
      </div>
      <svg viewBox={`0 0 ${W} ${H}`} className="w-full h-auto block" role="img" aria-label="Artist rank trajectory">
        {[1, 2, 3, 4, 5].map((r) => {
          const y = padT + ((r - 1) / 4) * plotH;
          return (
            <g key={r}>
              <line x1={padL} y1={y} x2={W - padR} y2={y} stroke={gridColor} strokeWidth="0.9" />
              <text x={padL - 6} y={y + 3} textAnchor="end" fill={mutedInk} fontSize="11" fontFamily="var(--font-sans)">
                #{r}
              </text>
            </g>
          );
        })}

        {slices.map((sl, sIdx) => {
          const x = slices.length <= 1 ? padL : padL + (sIdx / (slices.length - 1)) * plotW;
          return (
            <text
              key={sl.key}
              x={x}
              y={H - 5}
              textAnchor={sIdx === 0 ? 'start' : sIdx === slices.length - 1 ? 'end' : 'middle'}
              fill={mutedInk}
              fontSize="11"
              fontFamily="var(--font-sans)"
            >
              {sl.label.replace(/\s*\(.*\)/, '')}
            </text>
          );
        })}

        {top5.map((artist, aIdx) => {
          const pts: { x: number; y: number; rank: number }[] = [];
          artist.subPeriodRanks.forEach((r, sIdx) => {
            if (r !== null && r <= 5) {
              const x = slices.length <= 1 ? padL : padL + (sIdx / (slices.length - 1)) * plotW;
              const y = padT + ((r - 1) / 4) * plotH;
              pts.push({ x, y, rank: r });
            }
          });
          if (pts.length === 0) return null;
          const color = shades[aIdx % shades.length];
          const d = pts
            .map((p, i) => {
              if (i === 0) return `M ${p.x.toFixed(1)} ${p.y.toFixed(1)}`;
              const prev = pts[i - 1];
              const cx = ((prev.x + p.x) / 2).toFixed(1);
              return `C ${cx} ${prev.y.toFixed(1)}, ${cx} ${p.y.toFixed(1)}, ${p.x.toFixed(1)} ${p.y.toFixed(1)}`;
            })
            .join(' ');
          return (
            <g key={artist.name}>
              {pts.length >= 2 && (
                <path d={d} fill="none" stroke={color} strokeWidth={aIdx === 0 ? 2.4 : 1.7} />
              )}
              {pts.map((p, i) => (
                <circle
                  key={i}
                  cx={p.x}
                  cy={p.y}
                  r={aIdx === 0 ? 3.5 : 2.7}
                  fill={color}
                  stroke={paper}
                  strokeWidth="1.2"
                >
                  <title>{`${artist.name} · Rank #${p.rank}`}</title>
                </circle>
              ))}
            </g>
          );
        })}
      </svg>
      <div
        className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1.5 border border-border px-3 py-2 text-[11px] font-sans"
        style={{ backgroundColor: paper, color: mutedInk }}
      >
        <span className="uppercase tracking-[0.1em] text-[11px] font-semibold">Artists</span>
        {legendArtists.map(({ artist, aIdx }) => (
          <span key={artist.name} className="inline-flex items-center gap-1.5 max-w-full">
            <span
              className="inline-block w-3 h-[2px] shrink-0"
              style={{ backgroundColor: shades[aIdx % shades.length] }}
            />
            <span
              className="break-words leading-tight"
              style={{ color: aIdx === 0 ? ink : mutedInk, fontWeight: aIdx === 0 ? 600 : 400 }}
            >
              {artist.name}
            </span>
          </span>
        ))}
      </div>
    </div>
  );
};

/**
 * Page 04 Primary Visual: Proportional Genre Treemap (Strip Partition)
 */
export const GenreCompositionTreemap: React.FC<{
  genres: BookletGenreStat[];
  coveragePct: number;
  palette: EditionPalette;
}> = ({ genres, coveragePct, palette }) => {
  const isDark = useIsDark();
  const shades = isDark ? palette.shadesDark : palette.shadesLight;
  const mutedInk = isDark ? '#9AA4AE' : '#5E666E';
  const ink = isDark ? '#EBEEF1' : '#12161A';
  const paper = isDark ? '#101418' : '#FAFAF7';

  if (genres.length === 0) {
    return (
      <div className="py-5 border-t border-b border-border text-xs font-sans" style={{ color: mutedInk }}>
        No enriched genre tags are attached to tracks in this period. Run metadata enrichment in Settings to map your genre landscape.
      </div>
    );
  }

  const topItems = genres.slice(0, 5);
  const totalShown = Math.max(1, topItems.reduce((acc, g) => acc + g.count, 0));

  // Crisp 2-row Swiss proportional treemap layout
  const row1Items = topItems.slice(0, 2);
  const row2Items = topItems.slice(2);
  const row1Total = row1Items.reduce((acc, g) => acc + g.count, 0);
  const row1Frac = row2Items.length > 0 ? Math.max(0.42, Math.min(0.75, row1Total / totalShown)) : 1;

  const W = 460;
  const H = 148;
  const gap = 3;
  const r1H = row2Items.length > 0 ? Math.round((H - gap) * row1Frac) : H;
  const r2H = H - r1H - gap;

  interface TileRect {
    x: number;
    y: number;
    w: number;
    h: number;
    item: BookletGenreStat;
    color: string;
    idx: number;
  }

  const tiles: TileRect[] = [];
  let cursorX = 0;
  row1Items.forEach((item, idx) => {
    const frac = item.count / Math.max(1, row1Total);
    const w =
      idx === row1Items.length - 1
        ? W - cursorX
        : Math.max(60, Math.round((W - gap * (row1Items.length - 1)) * frac));
    tiles.push({
      x: cursorX,
      y: 0,
      w,
      h: r1H,
      item,
      color: shades[idx % shades.length],
      idx,
    });
    cursorX += w + gap;
  });

  if (row2Items.length > 0) {
    const row2Total = Math.max(1, row2Items.reduce((acc, g) => acc + g.count, 0));
    let x2 = 0;
    row2Items.forEach((item, i) => {
      const globalIdx = i + 2;
      const frac = item.count / row2Total;
      const w =
        i === row2Items.length - 1
          ? W - x2
          : Math.max(44, Math.round((W - gap * (row2Items.length - 1)) * frac));
      tiles.push({
        x: x2,
        y: r1H + gap,
        w,
        h: r2H,
        item,
        color: shades[globalIdx % shades.length],
        idx: globalIdx,
      });
      x2 += w + gap;
    });
  }

  const textForTile = (idx: number) => (isDark && idx <= 2 ? '#0C1014' : idx <= 2 && !isDark ? '#FAFAF7' : ink);

  return (
    <div className="space-y-2.5">
      <div className="flex items-baseline justify-between text-[11px] font-sans" style={{ color: mutedInk }}>
        <span className="font-medium">Genre Composition</span>
        <span className="tabular-nums">{coveragePct}% tagged coverage</span>
      </div>

      <svg viewBox={`0 0 ${W} ${H}`} className="w-full h-auto block" role="img" aria-label="Genre composition treemap">
        {tiles.map((t) => {
          const textColor = t.idx >= 3 ? (isDark ? '#0C1014' : '#FFFFFF') : textForTile(t.idx);
          const showLabel = t.w >= 72 && t.h >= 34;
          const showSub = t.w >= 115 && t.h >= 58 && t.item.subGenres[0];
          return (
            <g key={t.item.name}>
              <rect x={t.x} y={t.y} width={Math.max(1, t.w)} height={Math.max(1, t.h)} fill={t.color}>
                <title>{`${t.item.name}: ${t.item.count} plays (${t.item.share}%)`}</title>
              </rect>
              {showLabel && (
                <>
                  <text
                    x={t.x + 10}
                    y={t.y + 20}
                    fill={textColor}
                    fontSize={t.idx === 0 ? '13' : '11'}
                    fontWeight="700"
                    fontFamily="var(--font-sans)"
                  >
                    {t.item.name.length > Math.floor(t.w / 7.5)
                      ? `${t.item.name.slice(0, Math.max(4, Math.floor(t.w / 7.5) - 1))}…`
                      : t.item.name}
                  </text>
                  <text
                    x={t.x + 10}
                    y={t.y + 34}
                    fill={textColor}
                    opacity="0.88"
                    fontSize="11"
                    fontFamily="var(--font-sans)"
                  >
                    {t.item.share}% · {t.item.count} plays
                  </text>
                  {showSub && (
                    <text
                      x={t.x + 10}
                      y={t.y + t.h - 10}
                      fill={textColor}
                      opacity="0.75"
                      fontSize="11"
                      fontFamily="var(--font-serif)"
                      fontStyle="italic"
                    >
                      incl. {t.item.subGenres[0].name}
                    </text>
                  )}
                </>
              )}
            </g>
          );
        })}
      </svg>

      {/* Quiet Editorial Legend for compact tiles */}
      <div className="flex flex-wrap gap-x-4 gap-y-1 text-[11px] font-sans" style={{ color: mutedInk }}>
        {topItems.map((g, idx) => (
          <span key={g.name} className="inline-flex items-center gap-1.5">
            <span
              className="inline-block w-2 h-2"
              style={{ backgroundColor: shades[idx % shades.length] }}
            />
            <span style={{ color: ink }} className="font-medium">
              {g.name}
            </span>
            <span className="tabular-nums">{g.share}%</span>
          </span>
        ))}
      </div>
      <div className="sr-only" style={{ backgroundColor: paper }} />
    </div>
  );
};

/**
 * Page 04 Secondary Visual: Calm Editorial Listening Clock Heatmap (Asia/Makassar WITA)
 */
export const HabitRhythmHeatmap: React.FC<{
  data: BookletAggregatedData;
  palette: EditionPalette;
}> = ({ data, palette }) => {
  const isDark = useIsDark();
  const accent = isDark ? palette.accentDark : palette.accentLight;
  const emptyBg = isDark ? '#1A222A' : '#F4F6F6';
  const mutedInk = isDark ? '#9AA4AE' : '#5E666E';
  const ink = isDark ? '#EBEEF1' : '#12161A';

  const { daypartMatrix, peakHour, peakWeekday } = data.rhythm;
  const maxCell = Math.max(1, ...daypartMatrix.map((c) => c.count));
  const weekdays = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
  const dayparts: { key: 'night' | 'morning' | 'afternoon' | 'evening'; label: string }[] = [
    { key: 'night', label: 'Night' },
    { key: 'morning', label: 'Morning' },
    { key: 'afternoon', label: 'Afternoon' },
    { key: 'evening', label: 'Evening' },
  ];

  return (
    <div className="space-y-2">
      <div className="flex items-baseline justify-between text-[11px] font-sans" style={{ color: mutedInk }}>
        <span className="font-medium">Listening Rhythm (WITA)</span>
        <span className="tabular-nums">
          {peakWeekday && peakHour
            ? `Peak: ${peakWeekday.label} · ${peakHour.label}`
            : '24-hour distribution'}
        </span>
      </div>

      <div className="grid grid-cols-[62px_repeat(7,1fr)] gap-1.5 items-center text-[11px] font-sans">
        <div />
        {weekdays.map((wd) => (
          <div key={wd} className="text-center font-medium" style={{ color: mutedInk }}>
            {wd}
          </div>
        ))}
        {dayparts.map((dp) => (
          <React.Fragment key={dp.key}>
            <div className="pr-1 text-[11px]" style={{ color: mutedInk }}>
              {dp.label}
            </div>
            {weekdays.map((wd, wIdx) => {
              const cell = daypartMatrix.find(
                (c) => c.weekdayIndex === wIdx && c.daypartKey === dp.key
              );
              const count = cell?.count ?? 0;
              const ratio = count > 0 ? Math.max(0.2, count / maxCell) : 0;
              return (
                <div
                  key={`${dp.key}-${wIdx}`}
                  title={`${wd} ${dp.label} WITA: ${count} scrobbles`}
                  className="h-5 flex items-center justify-center tabular-nums text-[11px] font-medium"
                  style={{
                    backgroundColor: count === 0 ? emptyBg : accent,
                    opacity: count === 0 ? 1 : ratio,
                    color: count === 0 ? mutedInk : isDark ? '#0C1014' : '#FAFAF7',
                  }}
                >
                  {count > 0 && count === maxCell ? count : ''}
                </div>
              );
            })}
          </React.Fragment>
        ))}
      </div>
      <div className="text-[11px] font-sans flex justify-between" style={{ color: mutedInk }}>
        <span>Cell shade indicates intensity relative to peak block</span>
        {peakHour && (
          <span style={{ color: ink }} className="font-medium tabular-nums">
            Most active hour: {peakHour.label} WITA
          </span>
        )}
      </div>
    </div>
  );
};
