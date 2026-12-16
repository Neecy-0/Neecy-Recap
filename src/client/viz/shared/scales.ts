export function scaleValue(val: number, maxVal: number, scaleType: 'linear' | 'log'): number {
  if (!Number.isFinite(val) || !Number.isFinite(maxVal) || maxVal <= 0) return 0;
  if (scaleType === 'log') {
    const safeVal = Math.max(0, val);
    const denom = Math.log10(maxVal + 1);
    return denom > 0 ? Math.log10(safeVal + 1) / denom : 0;
  }
  return Math.max(0, val) / maxVal;
}

export function linearScale(
  value: number,
  domainMin: number,
  domainMax: number,
  rangeMin: number,
  rangeMax: number
): number {
  const span = domainMax - domainMin;
  if (!Number.isFinite(span) || Math.abs(span) < 1e-9) {
    return (rangeMin + rangeMax) / 2;
  }
  const t = (value - domainMin) / span;
  return rangeMin + t * (rangeMax - rangeMin);
}

function niceStep(rawStep: number): number {
  if (!Number.isFinite(rawStep) || rawStep <= 0) return 1;
  const exp = Math.floor(Math.log10(rawStep));
  const pow = Math.pow(10, exp);
  const frac = rawStep / pow;
  let niceFrac = 1;
  if (frac <= 1) niceFrac = 1;
  else if (frac <= 2) niceFrac = 2;
  else if (frac <= 5) niceFrac = 5;
  else niceFrac = 10;
  return niceFrac * pow;
}

export function computeNiceTicks(
  minValue: number,
  maxValue: number,
  targetCount = 5
): { min: number; max: number; ticks: number[] } {
  const count = Math.max(2, Math.round(targetCount));
  let lo = Number.isFinite(minValue) ? minValue : 0;
  let hi = Number.isFinite(maxValue) ? maxValue : 1;

  if (lo > hi) {
    const tmp = lo;
    lo = hi;
    hi = tmp;
  }

  if (Math.abs(hi - lo) < 1e-9) {
    if (lo === 0) {
      hi = 1;
    } else if (lo > 0) {
      lo = 0;
    } else {
      hi = 0;
    }
  }

  const rawRange = hi - lo;
  const step = niceStep(rawRange / Math.max(1, count - 1));
  const niceMin = Math.floor(lo / step) * step;
  const niceMax = Math.ceil(hi / step) * step;

  const ticks: number[] = [];
  const maxSteps = 24;
  for (let i = 0; i <= maxSteps; i++) {
    const v = Number((niceMin + i * step).toPrecision(10));
    if (v > niceMax + step * 1e-6) break;
    ticks.push(Object.is(v, -0) ? 0 : v);
  }

  if (ticks.length < 2) {
    return { min: niceMin, max: niceMin + step, ticks: [niceMin, niceMin + step] };
  }

  return {
    min: ticks[0],
    max: ticks[ticks.length - 1],
    ticks,
  };
}

export function formatCompactNumber(val: number): string {
  if (!Number.isFinite(val)) return '0';
  const abs = Math.abs(val);
  if (abs >= 1_000_000) return `${(val / 1_000_000).toFixed(1).replace(/\.0$/, '')}M`;
  if (abs >= 10_000) return `${(val / 1_000).toFixed(0)}k`;
  if (abs >= 1_000) return `${(val / 1_000).toFixed(1).replace(/\.0$/, '')}k`;
  if (Number.isInteger(val)) return String(val);
  return Number(val.toFixed(1)).toString();
}

export interface HistogramBin {
  from: number;
  to: number;
  count: number;
}

export function computeHistogramBins(values: number[], maxBins = 12): HistogramBin[] {
  const finite = values.filter((v) => Number.isFinite(v));
  if (finite.length === 0) return [];

  const minV = Math.min(...finite);
  const maxV = Math.max(...finite);

  if (Math.abs(maxV - minV) < 1e-9) {
    return [{ from: minV, to: minV + 1, count: finite.length }];
  }

  const suggested = Math.ceil(Math.sqrt(finite.length));
  const binCount = Math.min(Math.max(4, suggested), Math.max(4, maxBins));
  const step = niceStep((maxV - minV) / binCount);
  const start = Math.floor(minV / step) * step;
  const rawEnd = Math.ceil(maxV / step) * step;
  const actualCount = Math.max(1, Math.min(maxBins + 2, Math.round((rawEnd - start) / step)));
  const binW = (rawEnd - start) / actualCount || step;

  const bins: HistogramBin[] = Array.from({ length: actualCount }, (_, idx) => ({
    from: Number((start + idx * binW).toPrecision(8)),
    to: Number((start + (idx + 1) * binW).toPrecision(8)),
    count: 0,
  }));

  for (const v of finite) {
    const rawIdx = Math.floor((v - start) / binW);
    const idx = Math.max(0, Math.min(bins.length - 1, rawIdx));
    bins[idx].count++;
  }

  return bins;
}
