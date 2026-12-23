import type {
  ContinuityFlowConfig,
  ContinuityFlowDimensionId,
  ContinuityFlowMetricId,
  ContinuityFlowRequest,
  ContinuityFlowStatKey,
  QueryFilter,
  TimePreset,
} from '../../../shared/types.ts';

export const CONTINUITY_FLOW_BASE_WIDTH = 900;
export const CONTINUITY_FLOW_BASE_HEIGHT = 1600;

export const CONTINUITY_DIMENSION_OPTIONS: {
  id: ContinuityFlowDimensionId;
  label: string;
  shortLabel: string;
}[] = [
  { id: 'artist', label: 'Artist', shortLabel: 'ART' },
  { id: 'album', label: 'Album', shortLabel: 'ALB' },
  { id: 'track', label: 'Track', shortLabel: 'TRK' },
  { id: 'genre_main', label: 'Genre (Main)', shortLabel: 'GEN' },
  { id: 'genre_sub', label: 'Genre (Sub)', shortLabel: 'SUB' },
  { id: 'area', label: 'Area / Origin', shortLabel: 'ARE' },
  { id: 'release_year', label: 'Release Year', shortLabel: 'YR' },
  { id: 'release_decade', label: 'Release Decade', shortLabel: 'DEC' },
  { id: 'source', label: 'Source', shortLabel: 'SRC' },
  { id: 'metadata_status', label: 'Metadata Status', shortLabel: 'STA' },
];

export const CONTINUITY_METRIC_OPTIONS: {
  id: ContinuityFlowMetricId;
  label: string;
  unit: string;
  comparable: boolean;
}[] = [
  { id: 'total_scrobbles', label: 'Scrobbles', unit: 'plays', comparable: true },
  { id: 'unique_tracks', label: 'Unique Tracks', unit: 'tracks', comparable: true },
  { id: 'unique_albums', label: 'Unique Albums', unit: 'albums', comparable: true },
  { id: 'unique_artists', label: 'Unique Artists', unit: 'artists', comparable: false },
  { id: 'listening_days', label: 'Active Days', unit: 'days', comparable: true },
];

export const CONTINUITY_TOP_N_PRESETS = [3, 5, 8, 10] as const;

export const CONTINUITY_ALL_STATS: { key: ContinuityFlowStatKey; label: string }[] = [
  { key: 'nodes', label: 'Nodes' },
  { key: 'transitions', label: 'Continuity' },
  { key: 'reentries', label: 'Re-entries' },
  { key: 'periods', label: 'Periods' },
  { key: 'total_activity', label: 'Total' },
  { key: 'avg_persistence', label: 'Avg Streak' },
];

const SAFE_HEX_COLOR_RE = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/;

export function isValidHexColor(value: string | null | undefined): boolean {
  if (!value || typeof value !== 'string') return false;
  return SAFE_HEX_COLOR_RE.test(value.trim());
}

export function sanitizeHexColor(value: string | null | undefined, fallback: string): string {
  if (value && SAFE_HEX_COLOR_RE.test(value.trim())) return value.trim();
  return fallback;
}

export function sanitizeExportFilename(raw: string | null | undefined): string {
  const base = (raw || 'continuity-flow')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-_]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64);
  return base || 'continuity-flow';
}

export function getTodayLocalIso(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function createDefaultContinuityFlowConfig(
  anchorDate: string = getTodayLocalIso()
): ContinuityFlowConfig {
  return {
    schemaVersion: 1,
    adapterId: 'neecap_normalized',
    dimensions: ['artist'],
    metric: 'total_scrobbles',
    relations: [],
    datePreset: '30d',
    anchorDate,
    anchorSide: 'end',
    periodMode: 'equal',
    periodCount: 10,
    intervalDays: 3,
    customDurations: Array(10).fill(3),
    topN: 5,
    topNScope: 'per_period',
    rankingMode: 'independent',
    layoutMode: 'unified',
    showHistoricalTrace: true,
    showRankLabels: true,
    showEntityLabels: true,
    showMetricValues: true,
    showLegend: true,
    showHeaderTitle: true,
    showHeaderSubtitle: true,
    visibleStats: ['nodes', 'transitions', 'reentries', 'periods'],
    headerTitle: '',
    headerSubtitle: '',
    selectionMode: 'highlight',
    surfaceColorOverride: null,
    entityColorOverrides: {},
    geometry: {
      barWidth: 22,
      nodeGap: 13,
      minNodeHeight: 24,
      pxPerMetricUnit: null,
      rankStagger: 12,
      minBendWidth: 36,
      ribbonOpacity: 0.42,
      traceOpacity: 0.22,
      rowGap: 68,
      columnGap: 48,
      outerMargin: 28,
    },
    refreshMode: 'live',
    savedAtUtc: null,
    snapshotDataset: null,
  };
}

export function presetToPeriodDefaults(preset: TimePreset): {
  periodCount: number;
  intervalDays: number;
} | null {
  switch (preset) {
    case '1d':
      return { periodCount: 1, intervalDays: 1 };
    case '3d':
      return { periodCount: 3, intervalDays: 1 };
    case '5d':
      return { periodCount: 5, intervalDays: 1 };
    case '7d':
      return { periodCount: 7, intervalDays: 1 };
    case '14d':
      return { periodCount: 7, intervalDays: 2 };
    case '30d':
      return { periodCount: 10, intervalDays: 3 };
    case '12m':
      return { periodCount: 12, intervalDays: 30 };
    case 'all':
      return { periodCount: 12, intervalDays: 90 };
    case 'custom':
    default:
      return null;
  }
}

export function buildContinuityCacheKey(
  req: ContinuityFlowRequest,
  filters: QueryFilter[] = []
): string {
  const dims = [...req.dimensions].sort().join(',');
  const rels = req.relations
    .map((r) => `${r.sourceDimensionId}->${r.targetDimensionId}`)
    .sort()
    .join(',');
  const per = req.periods.map((p) => `${p.id}:${p.startUtc}:${p.endUtcExclusive}`).join('|');
  const flt = filters
    .map((f) => `${f.mode}:${f.field}:${f.value}`)
    .sort()
    .join('|');
  return `${req.metric}::${req.timeZone || 'UTC'}::[${dims}]::[${rels}]::${per}::${flt}`;
}
