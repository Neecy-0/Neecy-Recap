export type MetadataStatus = 'Pending' | 'Available' | 'Unavailable' | 'Error';
export type ProcessingStatus = 'Normalized' | 'Unprocessed' | 'Error';
export type SourceType = 'listenbrainz' | 'csv' | 'json' | 'sample';

export interface RawScrobble {
  id: string;
  sourceId: SourceType;
  sourceScrobbleId: string | null;
  payloadHash?: string | null;
  rawPayload: Record<string, unknown>;
  ingestedAt: string;
}

export interface ArtistEntity {
  id: string;
  name: string;
  mbid: string | null;
  metadataStatus: MetadataStatus;
  country?: string | null;
  area?: string | null;
  mainGenre?: string | null;
  subGenre?: string | null;
  tags?: string[];
  imageUrl?: string | null;
  imageWideUrl?: string | null;
  imageCheckedAt?: string | null;
}

export interface AlbumEntity {
  id: string;
  title: string;
  artistId: string | null;
  mbid: string | null;
  metadataStatus: MetadataStatus;
  releaseYear?: number | null;
  mainGenre?: string | null;
  subGenre?: string | null;
  coverArtUrl?: string | null;
  coverArtCheckedAt?: string | null;
}

export interface TrackEntity {
  id: string;
  title: string;
  artistId: string | null;
  albumId: string | null;
  mbid: string | null;
  metadataStatus: MetadataStatus;
}

export interface NormalizedScrobble {
  id: string;
  rawScrobbleId: string;
  sourceId: SourceType;
  trackId: string | null;
  artistId: string | null;
  albumId: string | null;
  trackName: string;
  artistName: string;
  albumName: string | null;
  listenedAtUtc: string;
  originalTimestamp: string;
  normalizedAt: string;
  processingStatus: ProcessingStatus;
  metadataStatus: MetadataStatus;
  recordingMbid?: string | null;
  artistMbid?: string | null;
  releaseMbid?: string | null;
  releaseYear?: number | null;
  mainGenre?: string | null;
  subGenre?: string | null;
  area?: string | null;
  tags?: string[];
  coverArtUrl?: string | null;
}

export interface SyncJob {
  id: string;
  type: 'listenbrainz_sync' | 'metadata_enrichment' | 'csv_import';
  status: 'queued' | 'running' | 'completed' | 'failed';
  progress: number;
  processedCount: number;
  insertedCount: number;
  duplicateCount: number;
  errorCount: number;
  message: string;
  startedAt: string;
  completedAt: string | null;
}

export interface DataStatusSummary {
  rawCount: number;
  normalizedCount: number;
  unprocessedCount: number;
  errorCount: number;
  metadataAvailableCount: number;
  metadataPendingCount: number;
  metadataUnavailableCount: number;
  metadataErrorCount: number;
  zeroDaysInScope: number;
  missingDaysInScope: number;
  lastSyncAt: string | null;
  lastSyncStatus: 'idle' | 'completed' | 'failed' | 'running';
  sources: { sourceId: SourceType; count: number }[];
  earliestScrobbleAt: string | null;
  latestScrobbleAt: string | null;
  dimensionCoverage?: {
    releaseYearCount: number;
    genreCount: number;
    areaCount: number;
    missingDimensionsCount: number;
  };
}

export type DimensionKey =
  | 'time_day'
  | 'time_hour'
  | 'time_week'
  | 'time_month'
  | 'time_year'
  | 'time_decade'
  | 'artist'
  | 'album'
  | 'track'
  | 'release_year'
  | 'release_decade'
  | 'genre_main'
  | 'genre_sub'
  | 'area'
  | 'source'
  | 'metadata_status';

export type MetricKey =
  | 'total_scrobbles'
  | 'unique_artists'
  | 'unique_albums'
  | 'unique_tracks'
  | 'unique_genres'
  | 'unique_areas'
  | 'listening_days'
  | 'listening_frequency'
  | 'share_percent'
  | 'avg_release_year'
  | 'decade';

export type AggregationKey =
  | 'count'
  | 'distinct_count'
  | 'sum'
  | 'avg'
  | 'median'
  | 'min'
  | 'max';

export type TransformationKey =
  | 'none'
  | 'share_percent'
  | 'cumulative'
  | 'difference'
  | 'moving_average'
  | 'rank';

export type SortKey =
  | 'value_desc'
  | 'value_asc'
  | 'label_asc'
  | 'label_desc'
  | 'chronological'
  | 'chronological_desc';

export type TimePreset = '1d' | '3d' | '5d' | '7d' | '14d' | '30d' | '12m' | 'all' | 'custom';

export interface QueryFilter {
  id: string;
  mode: 'include' | 'exclude';
  field:
    | 'artist'
    | 'album'
    | 'track'
    | 'release_year'
    | 'genre_main'
    | 'genre_sub'
    | 'area'
    | 'source'
    | 'metadata_status';
  value: string;
}

export interface DataQueryConfig {
  dimension: DimensionKey;
  secondaryDimension?: DimensionKey;
  metric: MetricKey;
  aggregation: AggregationKey;
  transformation: TransformationKey;
  sortBy: SortKey;
  limit: number;
  timeScope: {
    preset: TimePreset;
    startDate?: string;
    endDate?: string;
  };
  timeZone?: string;
  filters: QueryFilter[];
}

export interface QueryDataPoint {
  key: string;
  label: string;
  colorKey?: string;
  value: number;
  rawCount: number;
  share: number;
  secondaryValue?: number;
  secondaryLabel?: string;
  isZero?: boolean;
  isMissing?: boolean;
  metadataStatus?: MetadataStatus;
  extra?: Record<string, number | string>;
}

export interface FlowLink {
  source: string;
  target: string;
  sourceColorKey?: string;
  targetColorKey?: string;
  value: number;
}

export interface HierarchyNode {
  name: string;
  colorKey?: string;
  value: number;
  children?: HierarchyNode[];
}

export interface DistributionStat {
  category: string;
  colorKey?: string;
  values: number[];
  min: number;
  q1: number;
  median: number;
  q3: number;
  max: number;
}

export interface MultidimensionalSeries {
  label: string;
  colorKey?: string;
  axes: { axis: string; value: number }[];
}

export interface DataQueryResult {
  rows: QueryDataPoint[];
  links: FlowLink[];
  hierarchy: HierarchyNode;
  distributions: DistributionStat[];
  multidimensional: MultidimensionalSeries[];
  summary: {
    totalScrobbles: number;
    matchedScrobbles: number;
    uniqueArtists: number;
    uniqueAlbums: number;
    uniqueTracks: number;
    zeroCount: number;
    missingCount: number;
    unavailableCount: number;
    unprocessedCount: number;
    errorCount: number;
    dateRange: { start: string; end: string } | null;
    metricLabel: string;
    dimensionLabel: string;
    integrityNote: string;
  };
  warnings: string[];
}

export interface DashboardSummary {
  timeScope: {
    preset: TimePreset;
    startDate: string;
    endDate: string;
  };
  totals: {
    scrobbles: number;
    uniqueArtists: number;
    uniqueAlbums: number;
    uniqueTracks: number;
    listeningDays: number;
  };
  listeningActivity: {
    date: string;
    label: string;
    count: number;
    isZero: boolean;
    isMissing: boolean;
  }[];
  activeHours: {
    hour: number;
    label: string;
    count: number;
    share: number;
  }[];
  topArtist: {
    name: string;
    count: number;
    share: number;
    uniqueTracks: number;
    metadataStatus: MetadataStatus;
    coverArtUrl?: string | null;
    coverArtFallbacks?: string[];
  } | null;
  topTrack: {
    name: string;
    artistName: string;
    count: number;
    share: number;
    metadataStatus: MetadataStatus;
    coverArtUrl?: string | null;
    coverArtFallbacks?: string[];
  } | null;
  topAlbum: {
    name: string;
    artistName: string;
    count: number;
    share: number;
    metadataStatus: MetadataStatus;
    coverArtUrl?: string | null;
    coverArtFallbacks?: string[];
  } | null;
  topGenre: {
    name: string;
    count: number;
    share: number;
    uniqueArtists: number;
    coverArtUrl?: string | null;
    coverArtFallbacks?: string[];
  } | null;
  recentListening: NormalizedScrobble[];
  dataStatus: DataStatusSummary;
}

export type ScrobbleSortColumn = 'timestamp' | 'track' | 'artist' | 'album' | 'genre' | 'metadata';
export type ScrobbleSortDirection = 'asc' | 'desc';
export type ScrobblePageSize = 10 | 15 | 30 | 50 | 'all';

export interface ScrobbleHistoryQuery {
  page: number;
  pageSize: ScrobblePageSize;
  sortBy: ScrobbleSortColumn;
  sortDir: ScrobbleSortDirection;
  timeScope?: {
    preset: TimePreset;
    startDate?: string;
    endDate?: string;
    timeZone?: string;
  };
  filter?: {
    dimension: DimensionKey;
    value: string;
  };
}

export interface ScrobbleMetadataPatch {
  trackName?: string;
  artistName?: string;
  albumName?: string;
  mainGenre?: string;
  subGenre?: string;
}

export interface PaginatedScrobblesResult {
  items: NormalizedScrobble[];
  total: number;
  page: number;
  pageSize: ScrobblePageSize;
  totalPages: number;
  sortBy: ScrobbleSortColumn;
  sortDir: ScrobbleSortDirection;
}

export type VizModelId =
  | 'bar'
  | 'lollipop'
  | 'pie'
  | 'treemap'
  | 'histogram'
  | 'box_plot'
  | 'line'
  | 'area'
  | 'calendar_heatmap'
  | 'scatter'
  | 'network_graph'
  | 'tree'
  | 'sunburst'
  | 'sankey'
  | 'chord'
  | 'radar'
  | 'parallel_coordinates'
  | 'continuity_flow';

export type VizCategory =
  | 'Comparison'
  | 'Composition'
  | 'Distribution'
  | 'Temporal'
  | 'Relationship'
  | 'Hierarchy'
  | 'Flow'
  | 'Multidimensional';

export type VizPaletteId =
  | 'swiss_ink'
  | 'warm_archival'
  | 'cobalt_slate'
  | 'forest_mineral'
  | 'colorblind_safe';

export interface VizEncodingConfig {
  palette: VizPaletteId;
  showGrid: boolean;
  showLabels: boolean;
  showLegend: boolean;
  showTooltips: boolean;
  scaleType: 'linear' | 'log';
  showReferenceLine: boolean;
  referenceValue: number;
  referenceLabel: string;
  opacity: number;
  strokeWidth: number;
  title: string;
  subtitle: string;
  accessibleDescription: string;
}

export interface VisualizationConfiguration {
  schemaVersion: number;
  model: VizModelId;
  query: DataQueryConfig;
  encoding: VizEncodingConfig;
  continuityFlow?: ContinuityFlowConfig;
}

export interface BaseBlock {
  id: string;
  x: number;
  y: number;
  width: number;
  height: number;
  zIndex: number;
  groupId: string | null;
}

export interface VisualizationBlock extends BaseBlock {
  kind: 'visualization';
  title: string;
  config: VisualizationConfiguration;
}

export interface EditorialBlock extends BaseBlock {
  kind: 'editorial';
  variant: 'title' | 'subtitle' | 'body' | 'annotation' | 'legend';
  text: string;
  attachedToBlockId?: string | null;
  style: {
    fontFamily: 'sans' | 'mono';
    fontSize: number;
    fontWeight: 400 | 500 | 600 | 700;
    color: string;
    backgroundColor: string;
    backgroundOpacity: number;
    borderColor: string;
    borderWidth: number;
    padding: number;
    textAlign: 'left' | 'center' | 'right';
    lineHeight: number;
    letterSpacing: number;
  };
}

export type WorkspaceBlock = VisualizationBlock | EditorialBlock;

export type WorkspaceGuidesStyle = 'filled' | 'outline';

export interface WorkspaceGuidesConfig {
  enabled: boolean;
  columns: number;
  rows: number;
  gutter: number;
  marginTop: number;
  marginRight: number;
  marginBottom: number;
  marginLeft: number;
  style: WorkspaceGuidesStyle;
}

export interface WorkspaceConfig {
  id: string;
  name: string;
  version: number;
  createdAt: string;
  updatedAt: string;
  canvas: {
    width: number;
    height: number;
    preset: 'editorial_1200' | 'a4_landscape' | 'square_1080' | 'wide_1440' | 'custom';
    backgroundColor: string;
    showGrid: boolean;
    snapToGrid: boolean;
    snapToGuides?: boolean;
    gridSize: number;
    locked?: boolean;
    guides?: WorkspaceGuidesConfig;
  };
  blocks: WorkspaceBlock[];
}

export type ListenBrainzSyncMode = 'smart' | 'new_only' | 'older_batch' | 'full_history';

export interface SyncCheckpoint {
  username: string;
  newestTs: number | null;
  oldestTs: number | null;
  historyExhausted: boolean;
  updatedAt: string;
}

export interface AppSettings {
  listenbrainzUsername: string;
  lastSyncAt: string | null;
  autoEnrichOnSync: boolean;
  syncCheckpoints?: Record<string, SyncCheckpoint>;
}

// ---------------------------------------------------------------------------
// NEECAP MUSIC BOOKLET TYPES
// ---------------------------------------------------------------------------

export type BookletReportType = 'weekly' | 'monthly' | 'yearly';

export type BookletPeriodStatus =
  | 'WEEK IN PROGRESS'
  | 'MONTH TO DATE'
  | 'YEAR TO DATE'
  | 'COMPLETE PERIOD';

export interface BookletAvailablePeriodsResponse {
  timezone: 'Asia/Makassar';
  years: number[];
  defaultYear: number;
  currentCalendarYear: number;
  currentMonth: number;
  currentIsoYear: number;
  currentIsoWeek: number;
  weeksInYear: Record<number, 52 | 53>;
  earliestScrobbleAtUtc: string | null;
  latestScrobbleAtUtc: string | null;
  totalNormalizedScrobbles: number;
}

export interface BookletGenerateRequest {
  reportType: BookletReportType;
  year: number;
  week?: number;
  month?: number;
}

export interface BookletPeriodMetadata {
  reportType: BookletReportType;
  year: number;
  week?: number;
  month?: number;
  timezone: 'Asia/Makassar';
  timezoneLabel: string;
  periodLabel: string;
  periodSubtitle: string;
  rangeDisplay: string;
  startLocalIso: string;
  endLocalInclusiveIso: string;
  startUtc: string;
  endUtcExclusive: string;
  status: BookletPeriodStatus;
  isPartial: boolean;
  isFuture: boolean;
  totalCalendarDays: number;
  elapsedCalendarDays: number;
}

export interface BookletTimelinePoint {
  key: string;
  label: string;
  shortLabel: string;
  count: number;
  uniqueArtists: number;
  uniqueTracks: number;
  topGenre: string | null;
  isZero: boolean;
  isElapsed: boolean;
}

export interface BookletSubPeriodGenrePoint {
  key: string;
  label: string;
  total: number;
  segments: { genre: string; count: number; share: number }[];
}

export interface BookletArtistStat {
  name: string;
  count: number;
  share: number;
  uniqueTracks: number;
  isNewDiscovery: boolean;
  coverArtUrl: string | null;
  coverArtFallbacks: string[];
  area: string | null;
  mainGenre: string | null;
  rank: number;
  previousRank: number | null;
  rankDelta: number | null;
  subPeriodRanks: (number | null)[];
}

export interface BookletAlbumStat {
  name: string;
  artistName: string;
  count: number;
  share: number;
  releaseYear: number | null;
  coverArtUrl: string | null;
  coverArtFallbacks: string[];
}

export interface BookletTrackStat {
  name: string;
  artistName: string;
  albumName: string | null;
  count: number;
  share: number;
  coverArtUrl: string | null;
}

export interface BookletGenreStat {
  name: string;
  count: number;
  share: number;
  uniqueArtists: number;
  subGenres: { name: string; count: number }[];
}

export interface BookletAreaStat {
  name: string;
  count: number;
  share: number;
  uniqueArtists: number;
}

export interface BookletDaypartCell {
  weekdayIndex: number; // 0 = Mon .. 6 = Sun
  weekdayLabel: string;
  daypartKey: 'night' | 'morning' | 'afternoon' | 'evening';
  daypartLabel: string;
  count: number;
}

export interface BookletHourBucket {
  hour: number;
  label: string;
  count: number;
  share: number;
}

export interface BookletAnnotation {
  id: string;
  label: string;
  detail: string;
  targetKey?: string;
}

export interface BookletComparisonSummary {
  hasPriorPeriodData: boolean;
  priorPeriodLabel: string;
  priorScrobbles: number;
  scrobbleDelta: number;
  scrobbleDeltaPct: number | null;
  priorUniqueArtists: number;
  uniqueArtistsDelta: number;
}

export interface BookletAggregatedData {
  isEmpty: boolean;
  totals: {
    scrobbles: number;
    uniqueArtists: number;
    uniqueAlbums: number;
    uniqueTracks: number;
    activeDays: number;
    totalDaysInPeriod: number;
    elapsedDaysInPeriod: number;
    avgPerActiveDay: number;
    avgPerTrack: number;
    longestStreakDays: number;
    durationAvailable: false;
  };
  discovery: {
    newArtistsCount: number;
    returningArtistsCount: number;
    newArtistScrobbles: number;
    returningArtistScrobbles: number;
    newArtistSharePct: number;
    artistDiversityPct: number;
    trackRepeatPct: number;
  };
  comparison: BookletComparisonSummary;
  dailyTimeline: BookletTimelinePoint[];
  progressionTimeline: BookletTimelinePoint[];
  progressionAxisLabel: string;
  subPeriodSlices: { key: string; label: string }[];
  genreProgression: BookletSubPeriodGenrePoint[];
  topArtists: BookletArtistStat[];
  topAlbums: BookletAlbumStat[];
  topTracks: BookletTrackStat[];
  genres: {
    items: BookletGenreStat[];
    coveredScrobbles: number;
    missingScrobbles: number;
    coveragePct: number;
  };
  artistOrigins: {
    items: BookletAreaStat[];
    coveredScrobbles: number;
    missingScrobbles: number;
    coveragePct: number;
  };
  rhythm: {
    weekdays: { weekdayIndex: number; label: string; count: number; share: number }[];
    hours: BookletHourBucket[];
    daypartMatrix: BookletDaypartCell[];
    peakHour: BookletHourBucket | null;
    peakWeekday: { label: string; count: number; share: number } | null;
    dominantDaypartLabel: string | null;
  };
  highlights: {
    peakTimelinePoint: BookletTimelinePoint | null;
    quietestActivePoint: BookletTimelinePoint | null;
    zeroDaysCount: number;
  };
}

export interface BookletPageCopy {
  pageNumber: 1 | 2 | 3 | 4;
  folio: '01/04' | '02/04' | '03/04' | '04/04';
  sectionKicker: string;
  headline: string;
  deck: string;
  leadNarrative: string;
  annotations: BookletAnnotation[];
  closingNote?: string;
}

export interface BookletDocument {
  id: string;
  generatedAtUtc: string;
  period: BookletPeriodMetadata;
  data: BookletAggregatedData;
  pages: [BookletPageCopy, BookletPageCopy, BookletPageCopy, BookletPageCopy];
  limitations: string[];
}

// ---------------------------------------------------------------------------
// CON-CF-018: CONTINUITY FLOW (VISUALIZATION MODEL 18) TYPES
// ---------------------------------------------------------------------------

export type ContinuityFlowLayoutMode = 'unified' | 'separate_lanes';
export type ContinuityFlowTopNScope = 'per_period' | 'global';
export type ContinuityFlowRankingMode = 'independent' | 'unified';
export type ContinuityFlowPeriodMode = 'equal' | 'custom';
export type ContinuityFlowRefreshMode = 'live' | 'snapshot';
export type ContinuityFlowSelectionMode = 'highlight' | 'isolation';
export type ContinuityFlowDataAvailability = 'available' | 'empty' | 'unavailable';

export type ContinuityFlowDimensionId =
  | 'artist'
  | 'album'
  | 'track'
  | 'genre_main'
  | 'genre_sub'
  | 'area'
  | 'release_year'
  | 'release_decade'
  | 'source'
  | 'metadata_status';

export type ContinuityFlowMetricId =
  | 'total_scrobbles'
  | 'unique_tracks'
  | 'unique_albums'
  | 'unique_artists'
  | 'listening_days';

export type ContinuityFlowStatKey =
  | 'nodes'
  | 'transitions'
  | 'reentries'
  | 'periods'
  | 'total_activity'
  | 'avg_persistence';

export interface ContinuityFlowMetricDefinition {
  id: ContinuityFlowMetricId;
  label: string;
  unit: string;
  unitComparableAcrossDimensions: boolean;
  description: string;
}

export interface ContinuityFlowDimensionDefinition {
  id: string;
  label: string;
  shortLabel: string;
}

export interface ContinuityFlowPeriodInput {
  id: string;
  label: string;
  shortLabel: string;
  order: number;
  startUtc: string;
  endUtcExclusive: string;
  durationDays: number;
  availability: ContinuityFlowDataAvailability;
}

export interface ContinuityFlowEntity {
  identityKey: string;
  dimensionId: string;
  sourceId: string;
  stableId: string | null;
  displayLabel: string;
}

export interface ContinuityFlowObservation {
  periodId: string;
  dimensionId: string;
  identityKey: string;
  displayLabel: string;
  metricValue: number;
  /** Distinct tie-break & metadata fields */
  rawCount: number;
}

export interface ContinuityFlowRelationObservation {
  id: string;
  periodId: string;
  relationType: string;
  sourceDimensionId: string;
  sourceIdentityKey: string;
  targetDimensionId: string;
  targetIdentityKey: string;
  relationValue: number;
}

export interface ContinuityFlowRelationPairConfig {
  id: string;
  sourceDimensionId: ContinuityFlowDimensionId;
  targetDimensionId: ContinuityFlowDimensionId;
  enabled: boolean;
}

export interface ContinuityFlowDataset {
  adapterId: string;
  generatedAtUtc: string;
  timeZone: string;
  metric: ContinuityFlowMetricDefinition;
  dimensions: ContinuityFlowDimensionDefinition[];
  periods: ContinuityFlowPeriodInput[];
  entities: ContinuityFlowEntity[];
  observations: ContinuityFlowObservation[];
  relations: ContinuityFlowRelationObservation[];
  warnings: string[];
  dataAvailability: ContinuityFlowDataAvailability;
  totalNormalizedScrobblesInScope: number;
}

export interface ContinuityFlowRequest {
  dimensions: ContinuityFlowDimensionId[];
  metric: ContinuityFlowMetricId;
  periods: {
    id: string;
    label: string;
    shortLabel: string;
    order: number;
    startUtc: string;
    endUtcExclusive: string;
    durationDays: number;
  }[];
  relations: {
    sourceDimensionId: ContinuityFlowDimensionId;
    targetDimensionId: ContinuityFlowDimensionId;
  }[];
  timeZone?: string;
  filters?: QueryFilter[];
}

export interface ContinuityFlowGeometryOverrides {
  barWidth: number;
  nodeGap: number;
  minNodeHeight: number;
  pxPerMetricUnit: number | null; // null = auto global fit
  rankStagger: number;
  minBendWidth: number;
  ribbonOpacity: number;
  traceOpacity: number;
  rowGap: number;
  columnGap: number;
  outerMargin: number;
}

export interface ContinuityFlowConfig {
  schemaVersion: 1;
  adapterId: 'neecap_normalized';
  dimensions: ContinuityFlowDimensionId[];
  metric: ContinuityFlowMetricId;
  relations: ContinuityFlowRelationPairConfig[];
  // Time & periods
  datePreset: TimePreset;
  anchorDate: string; // YYYY-MM-DD (end anchor or start anchor)
  anchorSide: 'end' | 'start';
  periodMode: ContinuityFlowPeriodMode;
  periodCount: number;
  intervalDays: number;
  customDurations: number[]; // durationDays per period when periodMode === 'custom'
  // Selection & ranking
  topN: number;
  topNScope: ContinuityFlowTopNScope;
  rankingMode: ContinuityFlowRankingMode;
  // Layout & flow
  layoutMode: ContinuityFlowLayoutMode;
  showHistoricalTrace: boolean;
  showRankLabels: boolean;
  showEntityLabels: boolean;
  showMetricValues: boolean;
  showLegend: boolean;
  showHeaderTitle: boolean;
  showHeaderSubtitle: boolean;
  visibleStats: ContinuityFlowStatKey[];
  headerTitle?: string;
  headerSubtitle?: string;
  // Interaction & theme overrides
  selectionMode: ContinuityFlowSelectionMode;
  surfaceColorOverride: string | null;
  entityColorOverrides: Record<string, string>;
  geometry: ContinuityFlowGeometryOverrides;
  // Persistence
  refreshMode: ContinuityFlowRefreshMode;
  savedAtUtc?: string | null;
  snapshotDataset?: ContinuityFlowDataset | null;
}

export interface ContinuityFlowValidationResult {
  hardErrors: string[];
  softWarnings: string[];
}

// ============================================================================
// AI Module Shared Types (API <-> Client)
// ============================================================================

export type AiTaskId =
  | 'genreClassify'
  | 'bookletSummary'
  | 'translateBooklet'
  | 'metadataCorrection';

export type AiJobStatus =
  | 'pending'
  | 'processing'
  | 'retrying'
  | 'completed'
  | 'failed'
  | 'budget_exceeded'
  | 'cancelled';

export type AiCandidateStatus =
  | 'proposed'
  | 'validated'
  | 'approved'
  | 'applied'
  | 'rejected';

export interface AiProviderStatusInfo {
  id: string;
  configured: boolean;
  modelId: string;
  capabilities: {
    structuredOutput: boolean;
    streaming: boolean;
    supportsBatch: boolean;
  };
}

export interface AiModelPresetInfo {
  taskId: string;
  providerId: string;
  modelId: string;
  promptVersion: number;
  schemaVersion: number;
}

export interface AiUsageSummaryInfo {
  totalRequests: number;
  totalCacheHits: number;
  totalInputTokens: number;
  totalOutputTokens: number;
  totalLatencyMs: number;
  byProvider: Record<string, { requests: number; inputTokens: number; outputTokens: number }>;
  byTask: Record<string, { requests: number; inputTokens: number; outputTokens: number }>;
  source: 'neon' | 'memory';
}

export interface AiStatusResponse {
  anyProviderConfigured: boolean;
  providers: AiProviderStatusInfo[];
  presets: AiModelPresetInfo[];
  cacheConfigured: boolean;
  queueConfigured: boolean;
  persistenceMode: 'neon_relational' | 'local_fallback';
  usage: AiUsageSummaryInfo;
}

export interface AiJobSummary {
  id: string;
  idempotencyKey: string;
  taskId: AiTaskId;
  status: AiJobStatus;
  providerId: string | null;
  modelId: string | null;
  cached: boolean;
  attempts: number;
  maxAttempts: number;
  lastError: string | null;
  createdAt: string;
  updatedAt: string;
  completedAt: string | null;
}

export interface AiMetadataCandidate {
  id: string;
  jobId: string | null;
  taskId: 'genreClassify' | 'metadataCorrection';
  entityType: 'normalized_scrobble' | 'track' | 'album' | 'artist';
  entityId: string;
  targetScrobbleIds: string[];
  currentMetadata: Record<string, unknown>;
  proposedChanges: ScrobbleMetadataPatch;
  confidence: number;
  reasoning: string;
  evidence: string[];
  status: AiCandidateStatus;
  reviewedAt: string | null;
  appliedAt: string | null;
  createdAt: string;
}

export interface AiRunTaskResponse<Output = unknown> {
  taskId: AiTaskId;
  output: Output;
  providerId: string;
  modelId: string;
  cached: boolean;
  inputTokens: number;
  outputTokens: number;
  latencyMs: number;
  candidate?: AiMetadataCandidate | null;
}

export interface BookletAiSummary {
  headline: string;
  summary: string;
  observations: string[];
  highlights: string[];
  providerId: string;
  modelId: string;
  cached: boolean;
}

export interface BookletAiTranslation {
  sourceLanguage: string;
  targetLanguage: string;
  headline: string;
  summary: string;
  observations: string[];
  highlights: string[];
  providerId: string;
  modelId: string;
  cached: boolean;
}
