import React, { useEffect, useMemo, useState } from 'react';
import type {
  DataQueryConfig,
  DataQueryResult,
  VizEncodingConfig,
  VizModelId,
} from '../../shared/types.ts';
import { VIZ_CATALOG, VIZ_PALETTES } from './catalog.ts';

interface VisualizationRendererProps {
  model: VizModelId;
  query: DataQueryConfig;
  encoding: VizEncodingConfig;
  result: DataQueryResult | null;
  loading?: boolean;
  error?: string | null;
  svgRef?: React.RefObject<SVGSVGElement | null>;
  compact?: boolean;
}

function useIsDarkTheme(): boolean {
  const [isDark, setIsDark] = useState<boolean>(() =>
    typeof document !== 'undefined' && document.documentElement.classList.contains('dark')
  );

  useEffect(() => {
    const root = document.documentElement;
    const sync = () => setIsDark(root.classList.contains('dark'));
    sync();
    const obs = new MutationObserver(sync);
    obs.observe(root, { attributes: true, attributeFilter: ['class'] });
    return () => obs.disconnect();
  }, []);

  return isDark;
}

const DARK_PALETTE_COLOR_MAP: Record<string, string> = {
  '#111111': '#FFFFFF',
  '#454542': '#D4D0C2',
  '#26231F': '#FFFFFF',
  '#1E3A5F': '#7FB3E6',
  '#274C77': '#93C5FD',
  '#1B4332': '#6EE7B7',
  '#2D6A4F': '#95D5B2',
  '#495057': '#B8B8B0',
};

function isLightHex(hex: string): boolean {
  const clean = hex.replace('#', '');
  if (clean.length !== 6) return false;
  const r = parseInt(clean.slice(0, 2), 16);
  const g = parseInt(clean.slice(2, 4), 16);
  const b = parseInt(clean.slice(4, 6), 16);
  return (r * 299 + g * 587 + b * 114) / 1000 >= 155;
}

function scaleValue(val: number, maxVal: number, scaleType: 'linear' | 'log'): number {
  if (maxVal <= 0) return 0;
  if (scaleType === 'log') {
    const safeVal = Math.max(0, val);
    return Math.log10(safeVal + 1) / Math.log10(maxVal + 1);
  }
  return Math.max(0, val) / maxVal;
}

function trunc(str: string, max = 14): string {
  return str.length > max ? `${str.slice(0, max - 1)}…` : str;
}

export const VisualizationRenderer: React.FC<VisualizationRendererProps> = ({
  model,
  query,
  encoding,
  result,
  loading = false,
  error = null,
  svgRef,
  compact = false,
}) => {
  const [tooltip, setTooltip] = useState<{ label: string; detail: string } | null>(null);
  const isDark = useIsDarkTheme();

  const spec = useMemo(() => VIZ_CATALOG.find((m) => m.id === model) || VIZ_CATALOG[0], [model]);
  const palette = useMemo(() => {
    const base = VIZ_PALETTES[encoding.palette] || VIZ_PALETTES.swiss_ink;
    if (!isDark) return base;
    return {
      ...base,
      colors:
        encoding.palette === 'swiss_ink'
          ? ['#FFFFFF', '#D4D0C2', '#A1A19A', '#73736E', '#FFE8A3', '#7BA4D9']
          : base.colors.map((c) => DARK_PALETTE_COLOR_MAP[c.toUpperCase()] || c),
      ink: '#E1DCC9',
      grid: '#2C2C29',
      bg: '#1A1A18',
    };
  }, [encoding.palette, isDark]);

  const validation = useMemo(() => {
    if (!result) return { invalidReason: undefined, warnings: [] as string[] };
    return spec.validate(result, query, encoding);
  }, [result, spec, query, encoding]);

  const W = 720;
  const H = compact ? 340 : 410;

  if (loading) {
    return (
      <div className="w-full h-full min-h-[260px] flex items-center justify-center bg-[#FFFFFF] dark:bg-[#1A1A18] text-xs font-mono text-[#5C5C58] dark:text-[#A1A19A]">
        Computing query via Data Engine...
      </div>
    );
  }

  if (error) {
    return (
      <div className="w-full h-full min-h-[260px] flex flex-col items-center justify-center p-6 bg-[#FFFFFF] dark:bg-[#1A1A18] border border-[#DC2626]/30 dark:border-[#F87171]/40 text-center">
        <div className="text-xs font-mono font-semibold text-[#DC2626] dark:text-[#F87171]">Error State</div>
        <p className="mt-1 text-sm text-[#111111] dark:text-[#E1DCC9]">{error}</p>
      </div>
    );
  }

  if (!result || result.summary.matchedScrobbles === 0 || result.rows.length === 0) {
    return (
      <div className="w-full h-full min-h-[260px] flex flex-col items-center justify-center p-6 bg-[#FFFFFF] dark:bg-[#1A1A18] text-center">
        <div className="text-xs font-mono text-[#5C5C58] dark:text-[#A1A19A]">Empty Scope</div>
        <p className="mt-1 text-sm text-[#111111] dark:text-[#E1DCC9]">
          No normalized scrobbles match the active time scope and filters.
        </p>
      </div>
    );
  }

  if (validation.invalidReason) {
    return (
      <div className="w-full h-full min-h-[260px] flex flex-col items-center justify-center p-6 bg-[#FFE8A3]/50 dark:bg-[#3D3519]/60 text-center">
        <div className="text-xs font-mono font-semibold text-[#111111] dark:text-[#FFE8A3]">
          Technical Validation Blocked ({spec.name})
        </div>
        <p className="mt-2 text-sm text-[#5C5C58] dark:text-[#E1DCC9] max-w-md">{validation.invalidReason}</p>
      </div>
    );
  }

  const allWarnings = [...result.warnings, ...validation.warnings];
  const rows = result.rows;
  const maxVal = Math.max(1, ...rows.map((r) => Math.abs(r.value)));
  const minVal = Math.min(0, ...rows.map((r) => r.value));

  const pad = { top: 28, right: 24, bottom: 56, left: 56 };
  const plotW = W - pad.left - pad.right;
  const plotH = H - pad.top - pad.bottom;

  const accessibleText = encoding.accessibleDescription.trim() || spec.accessibleSummary(result);

  const renderChartBody = () => {
    switch (model) {
      case 'bar': {
        const step = plotW / rows.length;
        const barW = Math.max(6, Math.min(44, step * 0.65));
        const skip = rows.length > 18 ? Math.ceil(rows.length / 10) : 1;
        const refRatio = scaleValue(encoding.referenceValue, maxVal, encoding.scaleType);
        const refY = pad.top + plotH - refRatio * plotH;

        return (
          <g>
            {encoding.showGrid &&
              [0, 0.25, 0.5, 0.75, 1].map((t) => {
                const y = pad.top + plotH - t * plotH;
                const tickVal = Math.round(maxVal * t);
                return (
                  <g key={t}>
                    <line x1={pad.left} x2={W - pad.right} y1={y} y2={y} stroke={t === 0 ? palette.ink : palette.grid} />
                    <text x={pad.left - 8} y={y + 4} textAnchor="end" className="fill-[var(--neecap-muted)] text-[10px] font-mono">
                      {tickVal}
                    </text>
                  </g>
                );
              })}

            {rows.map((r, i) => {
              const cx = pad.left + i * step + step / 2;
              const ratio = scaleValue(r.value, maxVal, encoding.scaleType);
              const barH = Math.max(r.value > 0 ? 3 : 0, ratio * plotH);
              const y = pad.top + plotH - barH;
              const fill = palette.colors[i % palette.colors.length];

              return (
                <g
                  key={r.key}
                  onMouseEnter={() =>
                    encoding.showTooltips &&
                    setTooltip({
                      label: r.label,
                      detail: `${r.value} (${r.share}% share · ${r.rawCount} raw events)`,
                    })
                  }
                  onMouseLeave={() => setTooltip(null)}
                  className="cursor-pointer"
                >
                  {r.isMissing ? (
                    <line
                      x1={cx - barW / 2}
                      x2={cx + barW / 2}
                      y1={pad.top + plotH - 3}
                      y2={pad.top + plotH - 3}
                      stroke={isDark ? '#7A7A72' : '#A3A39E'}
                      strokeWidth={2}
                      strokeDasharray="3 3"
                    />
                  ) : r.isZero ? (
                    <rect x={cx - barW / 2} y={pad.top + plotH - 3} width={barW} height={3} fill={isDark ? '#4B4B45' : '#D4C9A8'} />
                  ) : (
                    <rect
                      x={cx - barW / 2}
                      y={y}
                      width={barW}
                      height={barH}
                      fill={fill}
                      fillOpacity={encoding.opacity}
                    />
                  )}
                  {encoding.showLabels && r.value > 0 && rows.length <= 14 && (
                    <text x={cx} y={y - 5} textAnchor="middle" className="fill-[var(--neecap-ink)] text-[10px] font-mono">
                      {r.value}
                    </text>
                  )}
                  {i % skip === 0 && (
                    <text
                      x={cx}
                      y={H - 28}
                      textAnchor="middle"
                      className="fill-[var(--neecap-muted)] text-[9px] font-mono"
                    >
                      {trunc(r.label, rows.length > 10 ? 9 : 13)}
                    </text>
                  )}
                </g>
              );
            })}

            {encoding.showReferenceLine && (
              <g>
                <line
                  x1={pad.left}
                  x2={W - pad.right}
                  y1={refY}
                  y2={refY}
                  stroke={isDark ? '#FBBF24' : '#B45309'}
                  strokeDasharray="4 4"
                  strokeWidth={1.5}
                />
                <text x={W - pad.right} y={refY - 5} textAnchor="end" className="fill-[#B45309] dark:fill-[#FBBF24] text-[10px] font-mono">
                  {encoding.referenceLabel || 'Ref'}: {encoding.referenceValue}
                </text>
              </g>
            )}
          </g>
        );
      }

      case 'lollipop': {
        const displayRows = rows.slice(0, 16);
        const rowH = plotH / displayRows.length;
        const leftLabelW = 140;
        const xStart = pad.left + leftLabelW;
        const xSpan = W - pad.right - xStart;

        return (
          <g>
            <line x1={xStart} x2={xStart} y1={pad.top} y2={pad.top + plotH} stroke={palette.ink} />
            {displayRows.map((r, i) => {
              const cy = pad.top + i * rowH + rowH / 2;
              const ratio = scaleValue(r.value, maxVal, encoding.scaleType);
              const xEnd = xStart + ratio * xSpan;
              const col = palette.colors[i % palette.colors.length];

              return (
                <g
                  key={r.key}
                  onMouseEnter={() =>
                    encoding.showTooltips &&
                    setTooltip({ label: r.label, detail: `${r.value} (${r.share}% share)` })
                  }
                  onMouseLeave={() => setTooltip(null)}
                  className="cursor-pointer"
                >
                  {encoding.showGrid && (
                    <line x1={xStart} x2={W - pad.right} y1={cy} y2={cy} stroke={palette.grid} strokeDasharray="2 3" />
                  )}
                  <text x={xStart - 10} y={cy + 4} textAnchor="end" className="fill-[var(--neecap-ink)] text-[11px] font-mono">
                    {trunc(r.label, 18)}
                  </text>
                  <line x1={xStart} x2={xEnd} y1={cy} y2={cy} stroke={col} strokeWidth={encoding.strokeWidth} />
                  <circle cx={xEnd} cy={cy} r={5} fill={col} fillOpacity={encoding.opacity} />
                  {encoding.showLabels && (
                    <text x={xEnd + 9} y={cy + 4} className="fill-[var(--neecap-muted)] text-[10px] font-mono">
                      {r.value}
                    </text>
                  )}
                </g>
              );
            })}
          </g>
        );
      }

      case 'pie': {
        const cx = W * 0.42;
        const cy = H / 2;
        const radius = Math.min(plotW, plotH) * 0.42;
        const innerR = radius * 0.45;
        const total = Math.max(1e-6, rows.reduce((acc, r) => acc + Math.max(0, r.value), 0));
        let startAngle = -Math.PI / 2;

        return (
          <g>
            {rows.map((r, i) => {
              const val = Math.max(0, r.value);
              const angle = (val / total) * Math.PI * 2;
              const endAngle = startAngle + angle;
              const largeArc = angle > Math.PI ? 1 : 0;

              const x1 = cx + Math.cos(startAngle) * radius;
              const y1 = cy + Math.sin(startAngle) * radius;
              const x2 = cx + Math.cos(endAngle) * radius;
              const y2 = cy + Math.sin(endAngle) * radius;

              const ix1 = cx + Math.cos(endAngle) * innerR;
              const iy1 = cy + Math.sin(endAngle) * innerR;
              const ix2 = cx + Math.cos(startAngle) * innerR;
              const iy2 = cy + Math.sin(startAngle) * innerR;

              const d = [
                `M ${x1} ${y1}`,
                `A ${radius} ${radius} 0 ${largeArc} 1 ${x2} ${y2}`,
                `L ${ix1} ${iy1}`,
                `A ${innerR} ${innerR} 0 ${largeArc} 0 ${ix2} ${iy2}`,
                'Z',
              ].join(' ');

              startAngle = endAngle;
              const col = palette.colors[i % palette.colors.length];

              return (
                <path
                  key={r.key}
                  d={d}
                  fill={col}
                  fillOpacity={encoding.opacity}
                  stroke={palette.bg}
                  strokeWidth={1.5}
                  className="cursor-pointer"
                  onMouseEnter={() =>
                    encoding.showTooltips &&
                    setTooltip({ label: r.label, detail: `${r.value} (${((val / total) * 100).toFixed(1)}%)` })
                  }
                  onMouseLeave={() => setTooltip(null)}
                />
              );
            })}

            <text x={cx} y={cy + 4} textAnchor="middle" className="fill-[var(--neecap-ink)] text-[12px] font-mono font-semibold">
              {rows.length} groups
            </text>

            {encoding.showLegend &&
              rows.slice(0, 10).map((r, i) => (
                <g key={r.key} transform={`translate(${W * 0.72}, ${42 + i * 24})`}>
                  <rect width={10} height={10} fill={palette.colors[i % palette.colors.length]} />
                  <text x={16} y={9} className="fill-[var(--neecap-ink)] text-[10px] font-mono">
                    {trunc(r.label, 16)} ({r.value})
                  </text>
                </g>
              ))}
          </g>
        );
      }

      case 'treemap': {
        // Simple slice-and-dice squarified approximation
        const items = rows.filter((r) => r.value > 0).slice(0, 16);
        const total = Math.max(1, items.reduce((a, b) => a + b.value, 0));
        const rects: { x: number; y: number; w: number; h: number; row: typeof items[number]; idx: number }[] = [];

        let rx = pad.left;
        let ry = pad.top;
        let rw = plotW;
        let rh = plotH;
        let remaining = total;

        items.forEach((item, idx) => {
          const frac = item.value / remaining;
          if (rw >= rh) {
            const w = rw * frac;
            rects.push({ x: rx, y: ry, w, h: rh, row: item, idx });
            rx += w;
            rw -= w;
          } else {
            const h = rh * frac;
            rects.push({ x: rx, y: ry, w: rw, h, row: item, idx });
            ry += h;
            rh -= h;
          }
          remaining -= item.value;
        });

        return (
          <g>
            {rects.map((rc) => {
              const col = palette.colors[rc.idx % palette.colors.length];
              const lightTile = isLightHex(col);
              const labelClass = lightTile ? 'fill-[#111111]' : 'fill-[#FFFFFF]';
              const subLabelClass = lightTile ? 'fill-[#111111]/75' : 'fill-[#FFFFFF]/80';
              return (
                <g
                  key={rc.row.key}
                  onMouseEnter={() =>
                    encoding.showTooltips &&
                    setTooltip({ label: rc.row.label, detail: `${rc.row.value} (${rc.row.share}%)` })
                  }
                  onMouseLeave={() => setTooltip(null)}
                  className="cursor-pointer"
                >
                  <rect
                    x={rc.x + 1}
                    y={rc.y + 1}
                    width={Math.max(0, rc.w - 2)}
                    height={Math.max(0, rc.h - 2)}
                    fill={col}
                    fillOpacity={encoding.opacity}
                    stroke={palette.bg}
                    strokeWidth={1.5}
                  />
                  {encoding.showLabels && rc.w > 54 && rc.h > 32 && (
                    <text x={rc.x + 8} y={rc.y + 18} className={`${labelClass} text-[10px] font-mono`}>
                      {trunc(rc.row.label, Math.floor(rc.w / 7))}
                    </text>
                  )}
                  {encoding.showLabels && rc.w > 54 && rc.h > 46 && (
                    <text x={rc.x + 8} y={rc.y + 32} className={`${subLabelClass} text-[10px] font-mono`}>
                      {rc.row.value}
                    </text>
                  )}
                </g>
              );
            })}
          </g>
        );
      }

      case 'histogram': {
        const vals = rows.map((r) => r.value);
        const minV = Math.min(...vals);
        const maxV = Math.max(...vals);
        const binCount = Math.min(10, Math.max(4, Math.ceil(Math.sqrt(vals.length))));
        const span = Math.max(1, maxV - minV);
        const binWidth = span / binCount;
        const bins = Array.from({ length: binCount }, (_, idx) => ({
          from: minV + idx * binWidth,
          to: minV + (idx + 1) * binWidth,
          count: 0,
        }));
        for (const v of vals) {
          const idx = Math.min(binCount - 1, Math.floor((v - minV) / binWidth));
          bins[idx].count++;
        }
        const maxBin = Math.max(1, ...bins.map((b) => b.count));
        const bw = plotW / bins.length;

        return (
          <g>
            {encoding.showGrid &&
              [0, 0.5, 1].map((t) => {
                const y = pad.top + plotH - t * plotH;
                return (
                  <g key={t}>
                    <line x1={pad.left} x2={W - pad.right} y1={y} y2={y} stroke={t === 0 ? palette.ink : palette.grid} />
                    <text x={pad.left - 8} y={y + 4} textAnchor="end" className="fill-[var(--neecap-muted)] text-[10px] font-mono">
                      {Math.round(maxBin * t)}
                    </text>
                  </g>
                );
              })}
            {bins.map((b, i) => {
              const bh = (b.count / maxBin) * plotH;
              const x = pad.left + i * bw;
              const y = pad.top + plotH - bh;
              return (
                <g
                  key={i}
                  onMouseEnter={() =>
                    encoding.showTooltips &&
                    setTooltip({
                      label: `Bin ${b.from.toFixed(1)}–${b.to.toFixed(1)}`,
                      detail: `${b.count} buckets in interval`,
                    })
                  }
                  onMouseLeave={() => setTooltip(null)}
                  className="cursor-pointer"
                >
                  <rect
                    x={x + 2}
                    y={y}
                    width={Math.max(4, bw - 4)}
                    height={bh}
                    fill={palette.colors[0]}
                    fillOpacity={encoding.opacity}
                  />
                  <text x={x + bw / 2} y={H - 28} textAnchor="middle" className="fill-[var(--neecap-muted)] text-[9px] font-mono">
                    {b.from.toFixed(0)}–{b.to.toFixed(0)}
                  </text>
                </g>
              );
            })}
          </g>
        );
      }

      case 'box_plot': {
        const dists = result.distributions;
        const globalMax = Math.max(1, ...dists.map((d) => d.max));
        const step = plotW / dists.length;
        const boxW = Math.min(38, step * 0.5);

        return (
          <g>
            {encoding.showGrid &&
              [0, 0.5, 1].map((t) => {
                const y = pad.top + plotH - t * plotH;
                return (
                  <g key={t}>
                    <line x1={pad.left} x2={W - pad.right} y1={y} y2={y} stroke={t === 0 ? palette.ink : palette.grid} />
                    <text x={pad.left - 8} y={y + 4} textAnchor="end" className="fill-[var(--neecap-muted)] text-[10px] font-mono">
                      {(globalMax * t).toFixed(0)}
                    </text>
                  </g>
                );
              })}
            {dists.map((d, i) => {
              const cx = pad.left + i * step + step / 2;
              const yFor = (v: number) => pad.top + plotH - (v / globalMax) * plotH;
              const yMin = yFor(d.min);
              const yQ1 = yFor(d.q1);
              const yMed = yFor(d.median);
              const yQ3 = yFor(d.q3);
              const yMax = yFor(d.max);
              const col = palette.colors[i % palette.colors.length];

              return (
                <g
                  key={d.category}
                  onMouseEnter={() =>
                    encoding.showTooltips &&
                    setTooltip({
                      label: d.category,
                      detail: `Min ${d.min} · Q1 ${d.q1} · Med ${d.median} · Q3 ${d.q3} · Max ${d.max}`,
                    })
                  }
                  onMouseLeave={() => setTooltip(null)}
                  className="cursor-pointer"
                >
                  <line x1={cx} x2={cx} y1={yMax} y2={yMin} stroke={col} strokeWidth={1.5} />
                  <line x1={cx - boxW / 3} x2={cx + boxW / 3} y1={yMax} y2={yMax} stroke={col} strokeWidth={1.5} />
                  <line x1={cx - boxW / 3} x2={cx + boxW / 3} y1={yMin} y2={yMin} stroke={col} strokeWidth={1.5} />
                  <rect
                    x={cx - boxW / 2}
                    y={yQ3}
                    width={boxW}
                    height={Math.max(2, yQ1 - yQ3)}
                    fill={col}
                    fillOpacity={0.22}
                    stroke={col}
                    strokeWidth={1.5}
                  />
                  <line x1={cx - boxW / 2} x2={cx + boxW / 2} y1={yMed} y2={yMed} stroke={palette.ink} strokeWidth={2.5} />
                  <text x={cx} y={H - 28} textAnchor="middle" className="fill-[var(--neecap-muted)] text-[9px] font-mono">
                    {trunc(d.category, 11)}
                  </text>
                </g>
              );
            })}
          </g>
        );
      }

      case 'line':
      case 'area': {
        const range = Math.max(1, maxVal - minVal);
        const step = rows.length > 1 ? plotW / (rows.length - 1) : plotW;
        const pts = rows.map((r, i) => {
          const x = pad.left + (rows.length > 1 ? i * step : plotW / 2);
          const normY =
            encoding.scaleType === 'log'
              ? scaleValue(r.value, maxVal, 'log')
              : (r.value - minVal) / range;
          const y = pad.top + plotH - normY * plotH;
          return { x, y, row: r };
        });

        const pathD = pts.map((p, i) => `${i === 0 ? 'M' : 'L'} ${p.x} ${p.y}`).join(' ');
        const baselineY = pad.top + plotH - ((0 - minVal) / range) * plotH;
        const areaD =
          pts.length > 0
            ? `${pathD} L ${pts[pts.length - 1].x} ${baselineY} L ${pts[0].x} ${baselineY} Z`
            : '';
        const skip = rows.length > 16 ? Math.ceil(rows.length / 8) : 1;

        return (
          <g>
            {encoding.showGrid &&
              [0, 0.25, 0.5, 0.75, 1].map((t) => {
                const y = pad.top + plotH - t * plotH;
                const labelVal = (minVal + range * t).toFixed(0);
                return (
                  <g key={t}>
                    <line x1={pad.left} x2={W - pad.right} y1={y} y2={y} stroke={t === 0 ? palette.ink : palette.grid} />
                    <text x={pad.left - 8} y={y + 4} textAnchor="end" className="fill-[var(--neecap-muted)] text-[10px] font-mono">
                      {labelVal}
                    </text>
                  </g>
                );
              })}

            {model === 'area' && areaD && (
              <path d={areaD} fill={palette.colors[0]} fillOpacity={0.18} />
            )}

            <path
              d={pathD}
              fill="none"
              stroke={palette.colors[0]}
              strokeWidth={encoding.strokeWidth}
            />

            {pts.map((p, i) => (
              <g
                key={p.row.key}
                onMouseEnter={() =>
                  encoding.showTooltips &&
                  setTooltip({ label: p.row.label, detail: `${p.row.value} (${p.row.share}%)` })
                }
                onMouseLeave={() => setTooltip(null)}
                className="cursor-pointer"
              >
                <circle
                  cx={p.x}
                  cy={p.y}
                  r={p.row.isZero ? 3 : 4}
                  fill={p.row.isZero ? '#FFE8A3' : palette.colors[0]}
                  stroke={palette.ink}
                  strokeWidth={1}
                />
                {i % skip === 0 && (
                  <text x={p.x} y={H - 28} textAnchor="middle" className="fill-[var(--neecap-muted)] text-[9px] font-mono">
                    {trunc(p.row.label, 10)}
                  </text>
                )}
              </g>
            ))}
          </g>
        );
      }

      case 'calendar_heatmap': {
        const cols = Math.max(7, Math.ceil(rows.length / 7));
        const cellSize = Math.min(28, Math.floor(plotW / cols) - 3, Math.floor(plotH / 7) - 3);
        const startX = pad.left + 28;
        const startY = pad.top + 10;
        const dayNames = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

        return (
          <g>
            {dayNames.map((dn, idx) => (
              <text
                key={dn}
                x={startX - 8}
                y={startY + idx * (cellSize + 3) + cellSize * 0.7}
                textAnchor="end"
                className="fill-[var(--neecap-muted)] text-[9px] font-mono"
              >
                {dn}
              </text>
            ))}
            {rows.slice(0, 84).map((r, i) => {
              const colIdx = Math.floor(i / 7);
              const rowIdx = i % 7;
              const x = startX + colIdx * (cellSize + 3);
              const y = startY + rowIdx * (cellSize + 3);
              const intensity = r.value <= 0 ? 0 : 0.2 + 0.8 * (r.value / maxVal);
              return (
                <rect
                  key={r.key}
                  x={x}
                  y={y}
                  width={cellSize}
                  height={cellSize}
                  fill={r.value <= 0 ? (isDark ? '#232320' : '#F3F3EF') : palette.colors[0]}
                  fillOpacity={r.value <= 0 ? 1 : intensity}
                  stroke={r.isMissing ? (isDark ? '#7A7A72' : '#A3A39E') : (isDark ? '#333330' : '#DDDCD5')}
                  strokeDasharray={r.isMissing ? '2 2' : undefined}
                  className="cursor-pointer"
                  onMouseEnter={() =>
                    encoding.showTooltips &&
                    setTooltip({ label: r.label, detail: `${r.value} scrobbles` })
                  }
                  onMouseLeave={() => setTooltip(null)}
                />
              );
            })}
          </g>
        );
      }

      case 'scatter': {
        const maxSec = Math.max(1, ...rows.map((r) => r.secondaryValue ?? 1));
        return (
          <g>
            {encoding.showGrid &&
              [0, 0.5, 1].map((t) => {
                const y = pad.top + plotH - t * plotH;
                const x = pad.left + t * plotW;
                return (
                  <g key={t}>
                    <line x1={pad.left} x2={W - pad.right} y1={y} y2={y} stroke={t === 0 ? palette.ink : palette.grid} />
                    <line x1={x} x2={x} y1={pad.top} y2={pad.top + plotH} stroke={t === 0 ? palette.ink : palette.grid} />
                    <text x={pad.left - 8} y={y + 4} textAnchor="end" className="fill-[var(--neecap-muted)] text-[10px] font-mono">
                      {Math.round(maxVal * t)}
                    </text>
                    <text x={x} y={H - 28} textAnchor="middle" className="fill-[var(--neecap-muted)] text-[10px] font-mono">
                      {Math.round(maxSec * t)} tracks
                    </text>
                  </g>
                );
              })}

            {rows.map((r, i) => {
              const sec = r.secondaryValue ?? 0;
              const x = pad.left + (sec / maxSec) * plotW;
              const y = pad.top + plotH - scaleValue(r.value, maxVal, encoding.scaleType) * plotH;
              const col = palette.colors[i % palette.colors.length];
              return (
                <g
                  key={r.key}
                  onMouseEnter={() =>
                    encoding.showTooltips &&
                    setTooltip({
                      label: r.label,
                      detail: `${r.value} (${sec} unique tracks)`,
                    })
                  }
                  onMouseLeave={() => setTooltip(null)}
                  className="cursor-pointer"
                >
                  <circle cx={x} cy={y} r={6} fill={col} fillOpacity={encoding.opacity} stroke={palette.bg} strokeWidth={1.5} />
                  {encoding.showLabels && i < 8 && (
                    <text x={x + 8} y={y + 3} className="fill-[var(--neecap-ink)] text-[9px] font-mono">
                      {trunc(r.label, 12)}
                    </text>
                  )}
                </g>
              );
            })}
          </g>
        );
      }

      case 'network_graph': {
        const links = result.links.slice(0, 20);
        const nodeNames = Array.from(new Set(links.flatMap((l) => [l.source, l.target])));
        const cx = W / 2;
        const cy = H / 2;
        const rx = plotW * 0.38;
        const ry = plotH * 0.42;
        const coords = new Map<string, { x: number; y: number }>();
        nodeNames.forEach((n, idx) => {
          const angle = (idx / Math.max(1, nodeNames.length)) * Math.PI * 2 - Math.PI / 2;
          coords.set(n, { x: cx + Math.cos(angle) * rx, y: cy + Math.sin(angle) * ry });
        });
        const maxLink = Math.max(1, ...links.map((l) => l.value));

        return (
          <g>
            {links.map((l, idx) => {
              const a = coords.get(l.source);
              const b = coords.get(l.target);
              if (!a || !b) return null;
              return (
                <line
                  key={idx}
                  x1={a.x}
                  y1={a.y}
                  x2={b.x}
                  y2={b.y}
                  stroke={palette.colors[1]}
                  strokeOpacity={0.35 + 0.5 * (l.value / maxLink)}
                  strokeWidth={1 + 4 * (l.value / maxLink)}
                  onMouseEnter={() =>
                    encoding.showTooltips &&
                    setTooltip({ label: `${l.source} ↔ ${l.target}`, detail: `${l.value} co-occurrences` })
                  }
                  onMouseLeave={() => setTooltip(null)}
                  className="cursor-pointer"
                />
              );
            })}
            {nodeNames.map((n, idx) => {
              const pt = coords.get(n)!;
              return (
                <g key={n}>
                  <circle cx={pt.x} cy={pt.y} r={6} fill={palette.colors[idx % palette.colors.length]} stroke={palette.bg} strokeWidth={1.5} />
                  {encoding.showLabels && (
                    <text x={pt.x + 8} y={pt.y + 3} className="fill-[var(--neecap-ink)] text-[9px] font-mono">
                      {trunc(n, 14)}
                    </text>
                  )}
                </g>
              );
            })}
          </g>
        );
      }

      case 'tree': {
        const parents = (result.hierarchy.children || []).slice(0, 6);
        const rootX = pad.left + 40;
        const rootY = H / 2;
        const parentX = W * 0.42;
        const childX = W * 0.74;

        let childCursor = 0;
        const totalChildren = Math.max(
          1,
          parents.reduce((acc, p) => acc + Math.max(1, (p.children || []).slice(0, 3).length), 0)
        );
        const childStep = plotH / totalChildren;

        return (
          <g>
            <circle cx={rootX} cy={rootY} r={7} fill={palette.ink} />
            <text x={rootX - 10} y={rootY - 12} className="fill-[var(--neecap-ink)] text-[10px] font-mono font-semibold">
              Scope ({result.hierarchy.value})
            </text>

            {parents.map((p, pIdx) => {
              const children = (p.children || []).slice(0, 3);
              const count = Math.max(1, children.length);
              const firstChildY = pad.top + childCursor * childStep + childStep / 2;
              const lastChildY = pad.top + (childCursor + count - 1) * childStep + childStep / 2;
              const py = (firstChildY + lastChildY) / 2;
              const col = palette.colors[pIdx % palette.colors.length];

              const renderedChildren = children.map((c, cIdx) => {
                const cy = pad.top + (childCursor + cIdx) * childStep + childStep / 2;
                return (
                  <g key={`${p.name}-${c.name}`}>
                    <path
                      d={`M ${parentX} ${py} C ${(parentX + childX) / 2} ${py}, ${(parentX + childX) / 2} ${cy}, ${childX} ${cy}`}
                      fill="none"
                      stroke={col}
                      strokeOpacity={0.5}
                      strokeWidth={1.3}
                    />
                    <circle cx={childX} cy={cy} r={4} fill={col} />
                    <text x={childX + 8} y={cy + 3} className="fill-[var(--neecap-muted)] text-[9px] font-mono">
                      {trunc(c.name, 16)} ({c.value})
                    </text>
                  </g>
                );
              });

              childCursor += count;

              return (
                <g key={p.name}>
                  <path
                    d={`M ${rootX} ${rootY} C ${(rootX + parentX) / 2} ${rootY}, ${(rootX + parentX) / 2} ${py}, ${parentX} ${py}`}
                    fill="none"
                    stroke={palette.ink}
                    strokeOpacity={0.4}
                    strokeWidth={1.5}
                  />
                  <circle cx={parentX} cy={py} r={5.5} fill={col} />
                  <text x={parentX + 8} y={py - 6} className="fill-[var(--neecap-ink)] text-[10px] font-mono font-semibold">
                    {trunc(p.name, 15)} ({p.value})
                  </text>
                  {renderedChildren}
                </g>
              );
            })}
          </g>
        );
      }

      case 'sunburst': {
        const cx = W * 0.44;
        const cy = H / 2;
        const r1 = 44;
        const r2 = 96;
        const r3 = 148;
        const parents = (result.hierarchy.children || []).slice(0, 8);
        const total = Math.max(1, parents.reduce((a, b) => a + b.value, 0));
        let angle = -Math.PI / 2;

        const arcPath = (a0: number, a1: number, inner: number, outer: number) => {
          const large = a1 - a0 > Math.PI ? 1 : 0;
          const x1 = cx + Math.cos(a0) * outer;
          const y1 = cy + Math.sin(a0) * outer;
          const x2 = cx + Math.cos(a1) * outer;
          const y2 = cy + Math.sin(a1) * outer;
          const x3 = cx + Math.cos(a1) * inner;
          const y3 = cy + Math.sin(a1) * inner;
          const x4 = cx + Math.cos(a0) * inner;
          const y4 = cy + Math.sin(a0) * inner;
          return `M ${x1} ${y1} A ${outer} ${outer} 0 ${large} 1 ${x2} ${y2} L ${x3} ${y3} A ${inner} ${inner} 0 ${large} 0 ${x4} ${y4} Z`;
        };

        return (
          <g>
            {parents.map((p, i) => {
              const span = (p.value / total) * Math.PI * 2;
              const pStart = angle;
              const pEnd = angle + span;
              angle = pEnd;
              const col = palette.colors[i % palette.colors.length];

              let cAngle = pStart;
              const cTotal = Math.max(1, (p.children || []).reduce((a, b) => a + b.value, 0));

              return (
                <g key={p.name}>
                  <path
                    d={arcPath(pStart, pEnd, r1, r2)}
                    fill={col}
                    fillOpacity={encoding.opacity}
                    stroke={palette.bg}
                    strokeWidth={1.5}
                    className="cursor-pointer"
                    onMouseEnter={() =>
                      encoding.showTooltips && setTooltip({ label: p.name, detail: `${p.value} scrobbles` })
                    }
                    onMouseLeave={() => setTooltip(null)}
                  />
                  {(p.children || []).map((c) => {
                    const cSpan = (c.value / cTotal) * span;
                    const cEnd = cAngle + cSpan;
                    const path = arcPath(cAngle, cEnd, r2 + 2, r3);
                    cAngle = cEnd;
                    return (
                      <path
                        key={c.name}
                        d={path}
                        fill={col}
                        fillOpacity={0.55}
                        stroke={palette.bg}
                        strokeWidth={1}
                        className="cursor-pointer"
                        onMouseEnter={() =>
                          encoding.showTooltips &&
                          setTooltip({ label: `${p.name} → ${c.name}`, detail: `${c.value} scrobbles` })
                        }
                        onMouseLeave={() => setTooltip(null)}
                      />
                    );
                  })}
                </g>
              );
            })}
            <text x={cx} y={cy + 4} textAnchor="middle" className="fill-[var(--neecap-ink)] text-[11px] font-mono font-semibold">
              Hierarchy
            </text>
          </g>
        );
      }

      case 'sankey': {
        const links = result.links.slice(0, 14);
        const leftNodes = Array.from(new Set(links.map((l) => l.source)));
        const rightNodes = Array.from(new Set(links.map((l) => l.target)));
        const leftX = pad.left + 120;
        const rightX = W - pad.right - 140;

        const leftStep = plotH / Math.max(1, leftNodes.length);
        const rightStep = plotH / Math.max(1, rightNodes.length);
        const maxLink = Math.max(1, ...links.map((l) => l.value));

        const leftY = new Map(leftNodes.map((n, i) => [n, pad.top + i * leftStep + leftStep / 2]));
        const rightY = new Map(rightNodes.map((n, i) => [n, pad.top + i * rightStep + rightStep / 2]));

        return (
          <g>
            {links.map((l, idx) => {
              const y1 = leftY.get(l.source) ?? 0;
              const y2 = rightY.get(l.target) ?? 0;
              const w = Math.max(2, (l.value / maxLink) * 18);
              const col = palette.colors[leftNodes.indexOf(l.source) % palette.colors.length];
              return (
                <path
                  key={idx}
                  d={`M ${leftX + 10} ${y1} C ${(leftX + rightX) / 2} ${y1}, ${(leftX + rightX) / 2} ${y2}, ${rightX} ${y2}`}
                  fill="none"
                  stroke={col}
                  strokeOpacity={0.38}
                  strokeWidth={w}
                  className="cursor-pointer"
                  onMouseEnter={() =>
                    encoding.showTooltips &&
                    setTooltip({ label: `${l.source} → ${l.target}`, detail: `${l.value} scrobbles` })
                  }
                  onMouseLeave={() => setTooltip(null)}
                />
              );
            })}
            {leftNodes.map((n, i) => {
              const y = leftY.get(n)!;
              return (
                <g key={n}>
                  <rect x={leftX} y={y - 10} width={10} height={20} fill={palette.colors[i % palette.colors.length]} />
                  <text x={leftX - 8} y={y + 3} textAnchor="end" className="fill-[var(--neecap-ink)] text-[10px] font-mono">
                    {trunc(n, 16)}
                  </text>
                </g>
              );
            })}
            {rightNodes.map((n) => {
              const y = rightY.get(n)!;
              return (
                <g key={n}>
                  <rect x={rightX} y={y - 10} width={10} height={20} fill={palette.ink} />
                  <text x={rightX + 16} y={y + 3} className="fill-[var(--neecap-ink)] text-[10px] font-mono">
                    {trunc(n, 18)}
                  </text>
                </g>
              );
            })}
          </g>
        );
      }

      case 'chord': {
        const links = result.links.slice(0, 16);
        const nodes = Array.from(new Set(links.flatMap((l) => [l.source, l.target]))).slice(0, 14);
        const cx = W / 2;
        const cy = H / 2;
        const r = Math.min(plotW, plotH) * 0.4;
        const pos = new Map<string, { x: number; y: number; a: number }>();
        nodes.forEach((n, i) => {
          const a = (i / nodes.length) * Math.PI * 2 - Math.PI / 2;
          pos.set(n, { x: cx + Math.cos(a) * r, y: cy + Math.sin(a) * r, a });
        });
        const maxLink = Math.max(1, ...links.map((l) => l.value));

        return (
          <g>
            <circle cx={cx} cy={cy} r={r} fill="none" stroke={palette.grid} strokeWidth={8} />
            {links.map((l, i) => {
              const p1 = pos.get(l.source);
              const p2 = pos.get(l.target);
              if (!p1 || !p2) return null;
              return (
                <path
                  key={i}
                  d={`M ${p1.x} ${p1.y} Q ${cx} ${cy} ${p2.x} ${p2.y}`}
                  fill="none"
                  stroke={palette.colors[nodes.indexOf(l.source) % palette.colors.length]}
                  strokeOpacity={0.35 + 0.45 * (l.value / maxLink)}
                  strokeWidth={1.5 + 4 * (l.value / maxLink)}
                  className="cursor-pointer"
                  onMouseEnter={() =>
                    encoding.showTooltips &&
                    setTooltip({ label: `${l.source} ↔ ${l.target}`, detail: `${l.value} scrobbles` })
                  }
                  onMouseLeave={() => setTooltip(null)}
                />
              );
            })}
            {nodes.map((n, i) => {
              const p = pos.get(n)!;
              const lx = cx + Math.cos(p.a) * (r + 16);
              const ly = cy + Math.sin(p.a) * (r + 16);
              return (
                <g key={n}>
                  <circle cx={p.x} cy={p.y} r={5} fill={palette.colors[i % palette.colors.length]} />
                  {encoding.showLabels && (
                    <text
                      x={lx}
                      y={ly + 3}
                      textAnchor={Math.cos(p.a) >= 0 ? 'start' : 'end'}
                      className="fill-[var(--neecap-ink)] text-[9px] font-mono"
                    >
                      {trunc(n, 13)}
                    </text>
                  )}
                </g>
              );
            })}
          </g>
        );
      }

      case 'radar': {
        const series = result.multidimensional.slice(0, 5);
        const axes = series[0]?.axes.map((a) => a.axis) ?? [];
        const cx = W * 0.42;
        const cy = H / 2;
        const r = Math.min(plotW, plotH) * 0.38;

        return (
          <g>
            {[0.25, 0.5, 0.75, 1].map((ring) => (
              <polygon
                key={ring}
                points={axes
                  .map((_, i) => {
                    const a = (i / axes.length) * Math.PI * 2 - Math.PI / 2;
                    return `${cx + Math.cos(a) * r * ring},${cy + Math.sin(a) * r * ring}`;
                  })
                  .join(' ')}
                fill="none"
                stroke={palette.grid}
              />
            ))}
            {axes.map((ax, i) => {
              const a = (i / axes.length) * Math.PI * 2 - Math.PI / 2;
              const x = cx + Math.cos(a) * r;
              const y = cy + Math.sin(a) * r;
              const lx = cx + Math.cos(a) * (r + 16);
              const ly = cy + Math.sin(a) * (r + 16);
              return (
                <g key={ax}>
                  <line x1={cx} y1={cy} x2={x} y2={y} stroke={palette.grid} />
                  <text
                    x={lx}
                    y={ly + 3}
                    textAnchor={Math.abs(Math.cos(a)) < 0.2 ? 'middle' : Math.cos(a) > 0 ? 'start' : 'end'}
                    className="fill-[var(--neecap-muted)] text-[10px] font-mono"
                  >
                    {ax}
                  </text>
                </g>
              );
            })}
            {series.map((s, sIdx) => {
              const col = palette.colors[sIdx % palette.colors.length];
              const pts = s.axes
                .map((ax, i) => {
                  const a = (i / axes.length) * Math.PI * 2 - Math.PI / 2;
                  const dist = (ax.value / 100) * r;
                  return `${cx + Math.cos(a) * dist},${cy + Math.sin(a) * dist}`;
                })
                .join(' ');
              return (
                <polygon
                  key={s.label}
                  points={pts}
                  fill={col}
                  fillOpacity={0.14}
                  stroke={col}
                  strokeWidth={2}
                  className="cursor-pointer"
                  onMouseEnter={() =>
                    encoding.showTooltips &&
                    setTooltip({
                      label: s.label,
                      detail: s.axes.map((a) => `${a.axis}: ${a.value}%`).join(' · '),
                    })
                  }
                  onMouseLeave={() => setTooltip(null)}
                />
              );
            })}
            {encoding.showLegend &&
              series.map((s, i) => (
                <g key={s.label} transform={`translate(${W * 0.72}, ${56 + i * 24})`}>
                  <rect width={10} height={10} fill={palette.colors[i % palette.colors.length]} />
                  <text x={16} y={9} className="fill-[var(--neecap-ink)] text-[10px] font-mono">
                    {trunc(s.label, 16)}
                  </text>
                </g>
              ))}
          </g>
        );
      }

      case 'parallel_coordinates': {
        const series = result.multidimensional.slice(0, 6);
        const axes = series[0]?.axes.map((a) => a.axis) ?? [];
        const step = axes.length > 1 ? plotW / (axes.length - 1) : plotW;

        return (
          <g>
            {axes.map((ax, i) => {
              const x = pad.left + i * step;
              return (
                <g key={ax}>
                  <line x1={x} x2={x} y1={pad.top} y2={pad.top + plotH} stroke={palette.ink} strokeWidth={1.2} />
                  <text x={x} y={pad.top - 10} textAnchor="middle" className="fill-[var(--neecap-ink)] text-[10px] font-mono">
                    {ax}
                  </text>
                </g>
              );
            })}
            {series.map((s, sIdx) => {
              const col = palette.colors[sIdx % palette.colors.length];
              const d = s.axes
                .map((ax, i) => {
                  const x = pad.left + i * step;
                  const y = pad.top + plotH - (ax.value / 100) * plotH;
                  return `${i === 0 ? 'M' : 'L'} ${x} ${y}`;
                })
                .join(' ');
              return (
                <path
                  key={s.label}
                  d={d}
                  fill="none"
                  stroke={col}
                  strokeWidth={2.2}
                  strokeOpacity={0.85}
                  className="cursor-pointer"
                  onMouseEnter={() =>
                    encoding.showTooltips &&
                    setTooltip({
                      label: s.label,
                      detail: s.axes.map((a) => `${a.axis}: ${a.value}%`).join(' · '),
                    })
                  }
                  onMouseLeave={() => setTooltip(null)}
                />
              );
            })}
            {encoding.showLegend &&
              series.map((s, i) => (
                <g key={s.label} transform={`translate(${pad.left + i * 110}, ${H - 22})`}>
                  <rect width={8} height={8} fill={palette.colors[i % palette.colors.length]} />
                  <text x={12} y={8} className="fill-[var(--neecap-ink)] text-[9px] font-mono">
                    {trunc(s.label, 12)}
                  </text>
                </g>
              ))}
          </g>
        );
      }
    }
  };

  return (
    <div className="flex flex-col h-full">
      <svg
        ref={svgRef}
        viewBox={`0 0 ${W} ${H}`}
        className="w-full h-auto block"
        style={{ backgroundColor: palette.bg }}
        role="img"
        aria-label={accessibleText}
      >
        {renderChartBody()}
      </svg>

      {tooltip && (
        <div className="mt-2 px-3 py-1.5 bg-[#FFE8A3] dark:bg-[#3D3519] border border-[#DDDCD5] dark:border-[#FFE8A3] flex items-center justify-between text-xs font-mono text-[#111111] dark:text-[#FFE8A3]">
          <span className="font-semibold">{tooltip.label}</span>
          <span>{tooltip.detail}</span>
        </div>
      )}

      {allWarnings.length > 0 && (
        <div className="mt-2 px-3 py-2 bg-[#FFE8A3]/60 dark:bg-[#3D3519]/50 border border-[#DDDCD5] dark:border-[#333330] text-xs text-[#5C5C58] dark:text-[#A1A19A] space-y-1">
          {allWarnings.map((w, i) => (
            <div key={i}>Note: {w}</div>
          ))}
        </div>
      )}
    </div>
  );
};
