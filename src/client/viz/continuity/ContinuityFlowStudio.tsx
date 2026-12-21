import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Download,
  Layers,
  Maximize2,
  RotateCcw,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import type {
  ContinuityFlowConfig,
  ContinuityFlowDataset,
  ContinuityFlowDimensionId,
  ContinuityFlowMetricId,
  ContinuityFlowRelationPairConfig,
  ContinuityFlowRequest,
  ContinuityFlowStatKey,
  QueryFilter,
  TimePreset,
  VizPaletteId,
} from '../../../shared/types.ts';
import { api } from '../../lib/api.ts';
import { getBrowserTimeZone } from '../../lib/time.ts';
import { VIZ_PALETTES } from '../catalog.ts';
import { exportSvgAsPngSafe, exportSvgElementSafe } from '../exportViz.ts';
import { resolveVizPalette, useIsDarkTheme } from '../shared/theme.ts';
import { VizTooltipOverlay } from '../shared/tooltip.tsx';
import type { VizTooltipData } from '../shared/types.ts';
import { analyzeContinuityFlow } from './continuityProcessor.ts';
import { ContinuityFlowSvgCanvas } from './ContinuityFlowSvgCanvas.tsx';
import {
  buildContinuityCacheKey,
  CONTINUITY_ALL_STATS,
  CONTINUITY_DIMENSION_OPTIONS,
  CONTINUITY_METRIC_OPTIONS,
  CONTINUITY_TOP_N_PRESETS,
  isValidHexColor,
  presetToPeriodDefaults,
  sanitizeExportFilename,
} from './defaults.ts';
import {
  computeContinuityGeometry,
  type PositionedNode,
  type PositionedRibbon,
} from './geometryEngine.ts';
import { createContinuityPaletteAllocator } from './paletteAllocator.ts';
import { buildContinuityPeriods, toRequestPeriods } from './periodBuilder.ts';

export interface ContinuityFlowStudioProps {
  config: ContinuityFlowConfig;
  onChangeConfig: (next: ContinuityFlowConfig) => void;
  paletteId: VizPaletteId;
  onChangePalette: (next: VizPaletteId) => void;
  title: string;
  subtitle?: string;
  filters?: QueryFilter[];
  refreshToken?: number;
  onAddToWorkbench?: (snapshotConfig: ContinuityFlowConfig) => void;
  onNotify?: (msg: string, tone?: 'info' | 'error') => void;
}

export const ContinuityFlowStudio: React.FC<ContinuityFlowStudioProps> = ({
  config,
  onChangeConfig,
  paletteId,
  onChangePalette,
  title,
  subtitle,
  filters = [],
  refreshToken = 0,
  onAddToWorkbench,
  onNotify,
}) => {
  const isDark = useIsDarkTheme();
  const svgRef = useRef<SVGSVGElement | null>(null);
  const viewportRef = useRef<HTMLDivElement | null>(null);
  const [viewport, setViewport] = useState<{ width: number; height: number } | undefined>(undefined);
  const cacheRef = useRef<Map<string, ContinuityFlowDataset>>(new Map());
  const timeZone = useMemo(() => getBrowserTimeZone(), []);

  useEffect(() => {
    const el = viewportRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const updateSize = (w: number, h: number) => {
      const rw = Math.round(w);
      const rh = Math.round(h);
      if (rw < 120 || rh < 120) return;
      setViewport((prev) =>
        !prev || Math.abs(prev.width - rw) >= 2 || Math.abs(prev.height - rh) >= 2
          ? { width: rw, height: rh }
          : prev
      );
    };
    const rect = el.getBoundingClientRect();
    updateSize(rect.width, rect.height);
    const observer = new ResizeObserver((entries) => {
      const entry = entries[0];
      if (!entry) return;
      updateSize(entry.contentRect.width, entry.contentRect.height);
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const [dataset, setDataset] = useState<ContinuityFlowDataset | null>(
    config.refreshMode === 'snapshot' && config.snapshotDataset ? config.snapshotDataset : null
  );
  const [loading, setLoading] = useState(false);
  const [fetchError, setFetchError] = useState<string | null>(null);
  const [cacheHit, setCacheHit] = useState(false);
  const [exportStatus, setExportStatus] = useState<string | null>(null);

  // Interactive selection & inspector state
  const [selectedEntityKey, setSelectedEntityKey] = useState<string | null>(null);
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  const [selectedRibbonId, setSelectedRibbonId] = useState<string | null>(null);
  const [hoveredEntityKey, setHoveredEntityKey] = useState<string | null>(null);
  const [hoveredRibbonId, setHoveredRibbonId] = useState<string | null>(null);
  const [tooltip, setTooltip] = useState<VizTooltipData | null>(null);

  // Zoom & Pan state
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const dragRef = useRef<{ active: boolean; startX: number; startY: number; baseX: number; baseY: number }>({
    active: false,
    startX: 0,
    startY: 0,
    baseX: 0,
    baseY: 0,
  });

  // Active config tab
  const [activeTab, setActiveTab] = useState<'data' | 'periods' | 'layout' | 'style'>('data');

  const periodBuild = useMemo(() => buildContinuityPeriods(config), [config]);

  const activeRelations = useMemo(
    () =>
      config.relations.filter(
        (r) =>
          r.enabled &&
          config.dimensions.includes(r.sourceDimensionId) &&
          config.dimensions.includes(r.targetDimensionId)
      ),
    [config.relations, config.dimensions]
  );

  const requestObj: ContinuityFlowRequest | null = useMemo(() => {
    if (periodBuild.periods.length === 0 || config.dimensions.length === 0) return null;
    return {
      dimensions: config.dimensions,
      metric: config.metric,
      periods: toRequestPeriods(periodBuild.periods),
      relations: activeRelations.map((r) => ({
        sourceDimensionId: r.sourceDimensionId,
        targetDimensionId: r.targetDimensionId,
      })),
      timeZone,
      filters,
    };
  }, [periodBuild.periods, config.dimensions, config.metric, activeRelations, timeZone, filters]);

  const cacheKey = useMemo(
    () => (requestObj ? buildContinuityCacheKey(requestObj, filters) : ''),
    [requestObj, filters]
  );

  // Fetch normalized data with cache reuse & snapshot support (CON-CF-018 Section 16.2 / 16.3)
  useEffect(() => {
    if (config.refreshMode === 'snapshot' && config.snapshotDataset) {
      setDataset(config.snapshotDataset);
      setLoading(false);
      setFetchError(null);
      setCacheHit(true);
      return;
    }

    if (!requestObj || !cacheKey) return;

    const cached = cacheRef.current.get(cacheKey);
    if (cached && refreshToken === 0) {
      setDataset(cached);
      setLoading(false);
      setFetchError(null);
      setCacheHit(true);
      return;
    }

    let alive = true;
    setLoading(true);
    setFetchError(null);
    setCacheHit(false);

    api
      .runContinuityFlow(requestObj)
      .then((ds) => {
        if (!alive) return;
        cacheRef.current.set(cacheKey, ds);
        setDataset(ds);
        setLoading(false);
      })
      .catch((err) => {
        if (!alive) return;
        setFetchError(err instanceof Error ? err.message : 'Failed to load Continuity Flow data.');
        setLoading(false);
      });

    return () => {
      alive = false;
    };
    // Note: intentionally keyed on cacheKey/refreshToken/snapshot mode so pure visual/TopN changes never re-fetch!
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cacheKey, refreshToken, config.refreshMode]);

  const palette = useMemo(() => resolveVizPalette(paletteId, isDark), [paletteId, isDark]);

  const analysis = useMemo(() => {
    if (!dataset) return null;
    return analyzeContinuityFlow(dataset, config);
  }, [dataset, config]);

  const allocator = useMemo(() => {
    if (!dataset) return null;
    return createContinuityPaletteAllocator({
      paletteId,
      isDark,
      entities: dataset.entities,
      overrides: config.entityColorOverrides,
    });
  }, [dataset, paletteId, isDark, config.entityColorOverrides]);

  const geometry = useMemo(() => {
    if (!analysis || !allocator) return null;
    return computeContinuityGeometry(analysis, config, allocator, viewport);
  }, [analysis, config, allocator, viewport]);

  const selectedNode: PositionedNode | null = useMemo(() => {
    if (!geometry || !selectedNodeId) return null;
    return geometry.nodes.find((n) => n.nodeId === selectedNodeId) ?? null;
  }, [geometry, selectedNodeId]);

  const selectedRibbon: PositionedRibbon | null = useMemo(() => {
    if (!geometry || !selectedRibbonId) return null;
    return geometry.ribbons.find((r) => r.id === selectedRibbonId) ?? null;
  }, [geometry, selectedRibbonId]);

  const selectedHistory = useMemo(() => {
    if (!analysis || !selectedEntityKey) return null;
    return analysis.entityHistories.get(selectedEntityKey) ?? null;
  }, [analysis, selectedEntityKey]);

  const update = useCallback(
    (patch: Partial<ContinuityFlowConfig>) => {
      onChangeConfig({ ...config, ...patch });
    },
    [config, onChangeConfig]
  );

  const updateGeometry = useCallback(
    (patch: Partial<ContinuityFlowConfig['geometry']>) => {
      onChangeConfig({ ...config, geometry: { ...config.geometry, ...patch } });
    },
    [config, onChangeConfig]
  );

  const toggleDimension = (dim: ContinuityFlowDimensionId) => {
    const exists = config.dimensions.includes(dim);
    let nextDims: ContinuityFlowDimensionId[];
    if (exists) {
      if (config.dimensions.length <= 1) return; // keep at least 1 dimension
      nextDims = config.dimensions.filter((d) => d !== dim);
    } else {
      nextDims = [...config.dimensions, dim];
    }

    // Automatically manage available cross-dimension relation pairs
    const nextRels: ContinuityFlowRelationPairConfig[] = [...config.relations];
    if (!exists && nextDims.length >= 2) {
      const pairId = `${nextDims[0]}->${dim}`;
      if (!nextRels.some((r) => r.id === pairId)) {
        nextRels.push({
          id: pairId,
          sourceDimensionId: nextDims[0],
          targetDimensionId: dim,
          enabled: false,
        });
      }
    }
    update({ dimensions: nextDims, relations: nextRels });
  };

  const toggleRelation = (src: ContinuityFlowDimensionId, tgt: ContinuityFlowDimensionId) => {
    const id = `${src}->${tgt}`;
    const existing = config.relations.find((r) => r.id === id);
    if (existing) {
      update({
        relations: config.relations.map((r) => (r.id === id ? { ...r, enabled: !r.enabled } : r)),
      });
    } else {
      update({
        relations: [
          ...config.relations,
          { id, sourceDimensionId: src, targetDimensionId: tgt, enabled: true },
        ],
      });
    }
  };

  const handleToggleSnapshot = (nextMode: 'live' | 'snapshot') => {
    if (nextMode === 'snapshot') {
      if (!dataset) {
        onNotify?.('No dataset loaded yet to capture a snapshot.', 'error');
        return;
      }
      update({
        refreshMode: 'snapshot',
        savedAtUtc: new Date().toISOString(),
        snapshotDataset: dataset,
      });
      onNotify?.('Snapshot captured. Reopening will preserve this exact dataset state.');
    } else {
      update({
        refreshMode: 'live',
        snapshotDataset: null,
      });
      onNotify?.('Switched to live refresh mode.');
    }
  };

  const handleExportSvg = () => {
    const fname = sanitizeExportFilename(title || 'continuity-flow');
    const res = exportSvgElementSafe(svgRef.current, fname);
    if (res.ok) {
      setExportStatus(`Exported ${res.filename}`);
      onNotify?.(`Exported ${res.filename}`);
    } else {
      setExportStatus(`Export failed: ${res.error}`);
      onNotify?.(res.error, 'error');
    }
  };

  const handleExportPng = async () => {
    const fname = sanitizeExportFilename(title || 'continuity-flow');
    const res = await exportSvgAsPngSafe(svgRef.current, fname, {
      width: geometry?.viewBoxWidth ?? 900,
      height: geometry?.viewBoxHeight ?? 1600,
      scale: 2,
      backgroundColor: config.surfaceColorOverride || palette.bg,
    });
    if (res.ok) {
      setExportStatus(`Exported ${res.filename}`);
      onNotify?.(`Exported ${res.filename}`);
    } else {
      setExportStatus(`Export failed: ${res.error}`);
      onNotify?.(res.error, 'error');
    }
  };

  const handleFitReset = () => {
    setZoom(1);
    setPan({ x: 0, y: 0 });
  };

  const handleNodeSelect = (node: PositionedNode) => {
    setSelectedRibbonId(null);
    if (selectedNodeId === node.nodeId && selectedEntityKey === node.identityKey) {
      setSelectedNodeId(null);
      setSelectedEntityKey(null);
    } else {
      setSelectedNodeId(node.nodeId);
      setSelectedEntityKey(node.identityKey);
    }
  };

  const handleRibbonSelect = (rb: PositionedRibbon) => {
    setSelectedNodeId(null);
    if (selectedRibbonId === rb.id) {
      setSelectedRibbonId(null);
      setSelectedEntityKey(null);
    } else {
      setSelectedRibbonId(rb.id);
      setSelectedEntityKey(rb.identityKey);
    }
  };

  const availablePairs = useMemo(() => {
    const out: { src: ContinuityFlowDimensionId; tgt: ContinuityFlowDimensionId; enabled: boolean }[] = [];
    for (let i = 0; i < config.dimensions.length; i++) {
      for (let j = i + 1; j < config.dimensions.length; j++) {
        const src = config.dimensions[i];
        const tgt = config.dimensions[j];
        const found = config.relations.find((r) => r.id === `${src}->${tgt}`);
        out.push({ src, tgt, enabled: Boolean(found?.enabled) });
      }
    }
    return out;
  }, [config.dimensions, config.relations]);

  const allWarnings = useMemo(() => {
    const out: string[] = [...periodBuild.errors];
    if (analysis) {
      out.push(...analysis.validation.softWarnings);
    }
    return out;
  }, [periodBuild.errors, analysis]);

  const hardErrors = analysis?.validation.hardErrors ?? [];

  return (
    <div className="w-full space-y-4">
      {/* Studio Control Toolbar */}
      <div className="bg-[#FFFFFF] dark:bg-[#1A1A18] border border-[#DDDCD5] dark:border-[#333330]">
        <div className="px-4 py-2.5 border-b border-[#DDDCD5] dark:border-[#333330] flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-1" role="tablist" aria-label="Continuity Flow controls">
            {([
              ['data', 'Data & Dimensions'],
              ['periods', 'Periods'],
              ['layout', 'Ranking & Flow'],
              ['style', 'Theme & Density'],
            ] as const).map(([key, label]) => (
              <button
                key={key}
                type="button"
                role="tab"
                aria-selected={activeTab === key}
                onClick={() => setActiveTab(key)}
                className={`px-3 py-1.5 text-xs font-medium cursor-pointer transition-colors whitespace-nowrap ${
                  activeTab === key
                    ? 'bg-[#FFE8A3] dark:bg-[#3D3519] text-[#111111] dark:text-[#FFE8A3] border border-[#111111] dark:border-[#FFE8A3]'
                    : 'text-[#5C5C58] dark:text-[#A1A19A] border border-transparent hover:text-[#111111] dark:hover:text-[#E1DCC9]'
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          <div className="flex items-center gap-2 text-[11px] font-mono text-[#5C5C58] dark:text-[#A1A19A]">
            <button
              type="button"
              onClick={() => handleToggleSnapshot(config.refreshMode === 'snapshot' ? 'live' : 'snapshot')}
              className="px-2.5 py-1 border border-[#DDDCD5] dark:border-[#333330] bg-[#F5F4EF] dark:bg-[#181816] text-[#111111] dark:text-[#E1DCC9] hover:border-[#111111] dark:hover:border-[#E1DCC9] cursor-pointer whitespace-nowrap"
            >
              {config.refreshMode === 'snapshot' ? 'Mode: Snapshot' : 'Mode: Live Refresh'}
            </button>
            <span>{cacheHit ? 'Cached' : 'Fresh'}</span>
            {onAddToWorkbench && (
              <button
                type="button"
                onClick={() => onAddToWorkbench(config)}
                className="inline-flex items-center gap-1.5 px-3 py-1 font-sans text-xs font-semibold bg-[#111111] dark:bg-[#E1DCC9] text-[#FFFFFF] dark:text-[#121212] cursor-pointer whitespace-nowrap"
              >
                <Layers className="w-3.5 h-3.5" aria-hidden="true" />
                <span>Add to Workbench</span>
              </button>
            )}
          </div>
        </div>

        {/* Active Control Tab Body */}
        <div className="p-4 text-xs">
          {activeTab === 'data' && (
            <div className="space-y-4">
              <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                <div>
                  <label className="block text-[11px] font-mono text-[#5C5C58] dark:text-[#A1A19A] mb-1">
                    Metric (single metric per instance)
                  </label>
                  <select
                    value={config.metric}
                    onChange={(e) => update({ metric: e.target.value as ContinuityFlowMetricId })}
                    className="w-full px-2.5 py-1.5 bg-[#F5F4EF] dark:bg-[#181816] border border-[#DDDCD5] dark:border-[#333330] text-[#111111] dark:text-[#E1DCC9]"
                  >
                    {CONTINUITY_METRIC_OPTIONS.map((m) => (
                      <option key={m.id} value={m.id}>
                        {m.label} ({m.unit})
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block text-[11px] font-mono text-[#5C5C58] dark:text-[#A1A19A] mb-1">
                    Multi-Dimension Layout
                  </label>
                  <div className="grid grid-cols-2 gap-1.5">
                    {([
                      ['unified', 'Unified Flow'],
                      ['separate_lanes', 'Separate Lanes'],
                    ] as const).map(([mode, lbl]) => (
                      <button
                        key={mode}
                        type="button"
                        onClick={() => update({ layoutMode: mode })}
                        className={`py-1.5 border cursor-pointer whitespace-nowrap ${
                          config.layoutMode === mode
                            ? 'bg-[#FFE8A3] dark:bg-[#3D3519] border-[#111111] dark:border-[#FFE8A3] font-semibold text-[#111111] dark:text-[#FFE8A3]'
                            : 'bg-[#F5F4EF] dark:bg-[#181816] border-[#DDDCD5] dark:border-[#333330] text-[#5C5C58] dark:text-[#A1A19A]'
                        }`}
                      >
                        {lbl}
                      </button>
                    ))}
                  </div>
                </div>

                <div>
                  <label className="block text-[11px] font-mono text-[#5C5C58] dark:text-[#A1A19A] mb-1">
                    Cross-Dimension Ranking
                  </label>
                  <div className="grid grid-cols-2 gap-1.5">
                    {([
                      ['independent', 'Independent'],
                      ['unified', 'Unified'],
                    ] as const).map(([mode, lbl]) => (
                      <button
                        key={mode}
                        type="button"
                        onClick={() => update({ rankingMode: mode })}
                        className={`py-1.5 border cursor-pointer whitespace-nowrap ${
                          config.rankingMode === mode
                            ? 'bg-[#FFE8A3] dark:bg-[#3D3519] border-[#111111] dark:border-[#FFE8A3] font-semibold text-[#111111] dark:text-[#FFE8A3]'
                            : 'bg-[#F5F4EF] dark:bg-[#181816] border-[#DDDCD5] dark:border-[#333330] text-[#5C5C58] dark:text-[#A1A19A]'
                        }`}
                      >
                        {lbl}
                      </button>
                    ))}
                  </div>
                </div>
              </div>

              <div>
                <div className="text-[11px] font-mono text-[#5C5C58] dark:text-[#A1A19A] mb-1.5">
                  Active Dimensions (add/remove dynamically without rebuilding Workspace)
                </div>
                <div className="flex flex-wrap gap-2">
                  {CONTINUITY_DIMENSION_OPTIONS.map((dim) => {
                    const checked = config.dimensions.includes(dim.id);
                    return (
                      <label
                        key={dim.id}
                        className={`inline-flex items-center gap-1.5 px-2.5 py-1 border cursor-pointer ${
                          checked
                            ? 'bg-[#FFE8A3]/70 dark:bg-[#3D3519] border-[#111111] dark:border-[#FFE8A3] text-[#111111] dark:text-[#FFE8A3]'
                            : 'bg-[#F5F4EF] dark:bg-[#181816] border-[#DDDCD5] dark:border-[#333330] text-[#5C5C58] dark:text-[#A1A19A]'
                        }`}
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() => toggleDimension(dim.id)}
                        />
                        <span>{dim.label}</span>
                      </label>
                    );
                  })}
                </div>
              </div>

              {availablePairs.length > 0 && (
                <div>
                  <div className="text-[11px] font-mono text-[#5C5C58] dark:text-[#A1A19A] mb-1.5">
                    Cross-Dimension Relation Ribbons (shows all observed relations; thickness tracks relation activity)
                  </div>
                  <div className="flex flex-wrap gap-2">
                    {availablePairs.map((pair) => (
                      <label
                        key={`${pair.src}->${pair.tgt}`}
                        className="inline-flex items-center gap-1.5 px-2.5 py-1 border border-[#DDDCD5] dark:border-[#333330] bg-[#F5F4EF] dark:bg-[#181816] cursor-pointer text-[#111111] dark:text-[#E1DCC9]"
                      >
                        <input
                          type="checkbox"
                          checked={pair.enabled}
                          onChange={() => toggleRelation(pair.src, pair.tgt)}
                        />
                        <span className="font-mono text-[11px]">
                          {pair.src} → {pair.tgt}
                        </span>
                      </label>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}

          {activeTab === 'periods' && (
            <div className="space-y-4">
              <div className="flex flex-wrap gap-1.5">
                {(['1d', '3d', '5d', '7d', '14d', '30d', '12m', 'all', 'custom'] as TimePreset[]).map((p) => (
                  <button
                    key={p}
                    type="button"
                    onClick={() => {
                      const defaults = presetToPeriodDefaults(p);
                      if (defaults) {
                        update({
                          datePreset: p,
                          periodMode: 'equal',
                          periodCount: defaults.periodCount,
                          intervalDays: defaults.intervalDays,
                        });
                      } else {
                        update({ datePreset: 'custom' });
                      }
                    }}
                    className={`px-2.5 py-1 font-mono text-[11px] border cursor-pointer ${
                      config.datePreset === p
                        ? 'bg-[#FFE8A3] dark:bg-[#3D3519] border-[#111111] dark:border-[#FFE8A3] font-semibold text-[#111111] dark:text-[#FFE8A3]'
                        : 'bg-[#F5F4EF] dark:bg-[#181816] border-[#DDDCD5] dark:border-[#333330] text-[#5C5C58] dark:text-[#A1A19A]'
                    }`}
                  >
                    {p.toUpperCase()}
                  </button>
                ))}
              </div>

              <div className="grid grid-cols-2 md:grid-cols-5 gap-3">
                <div>
                  <label className="block text-[11px] font-mono text-[#5C5C58] dark:text-[#A1A19A] mb-1">
                    Anchor Date
                  </label>
                  <input
                    type="date"
                    value={config.anchorDate}
                    onChange={(e) => update({ anchorDate: e.target.value, datePreset: 'custom' })}
                    className="w-full px-2 py-1.5 font-mono bg-[#F5F4EF] dark:bg-[#181816] border border-[#DDDCD5] dark:border-[#333330] text-[#111111] dark:text-[#E1DCC9]"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-mono text-[#5C5C58] dark:text-[#A1A19A] mb-1">
                    Anchor Side
                  </label>
                  <select
                    value={config.anchorSide}
                    onChange={(e) => update({ anchorSide: e.target.value as 'end' | 'start' })}
                    className="w-full px-2 py-1.5 bg-[#F5F4EF] dark:bg-[#181816] border border-[#DDDCD5] dark:border-[#333330] text-[#111111] dark:text-[#E1DCC9]"
                  >
                    <option value="end">End Date</option>
                    <option value="start">Start Date</option>
                  </select>
                </div>
                <div>
                  <label className="block text-[11px] font-mono text-[#5C5C58] dark:text-[#A1A19A] mb-1">
                    Periods
                  </label>
                  <input
                    type="number"
                    min={1}
                    max={60}
                    value={config.periodCount}
                    onChange={(e) => {
                      const nextCount = Math.max(1, Math.min(60, Math.floor(Number(e.target.value) || 1)));
                      const nextCustom = Array.from({ length: nextCount }, (_, i) =>
                        config.customDurations[i] ?? config.intervalDays
                      );
                      update({
                        periodCount: nextCount,
                        customDurations: nextCustom,
                        datePreset: 'custom',
                      });
                    }}
                    className="w-full px-2 py-1.5 font-mono bg-[#F5F4EF] dark:bg-[#181816] border border-[#DDDCD5] dark:border-[#333330] text-[#111111] dark:text-[#E1DCC9]"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-mono text-[#5C5C58] dark:text-[#A1A19A] mb-1">
                    Interval (days)
                  </label>
                  <input
                    type="number"
                    min={1}
                    max={366}
                    disabled={config.periodMode === 'custom'}
                    value={config.intervalDays}
                    onChange={(e) =>
                      update({
                        intervalDays: Math.max(1, Math.min(366, Math.floor(Number(e.target.value) || 1))),
                        datePreset: 'custom',
                      })
                    }
                    className="w-full px-2 py-1.5 font-mono bg-[#F5F4EF] dark:bg-[#181816] border border-[#DDDCD5] dark:border-[#333330] text-[#111111] dark:text-[#E1DCC9] disabled:opacity-50"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-mono text-[#5C5C58] dark:text-[#A1A19A] mb-1">
                    Duration Mode
                  </label>
                  <select
                    value={config.periodMode}
                    onChange={(e) => {
                      const nextMode = e.target.value as 'equal' | 'custom';
                      update({
                        periodMode: nextMode,
                        customDurations:
                          nextMode === 'custom'
                            ? Array.from({ length: config.periodCount }, (_, i) => config.customDurations[i] ?? config.intervalDays)
                            : config.customDurations,
                      });
                    }}
                    className="w-full px-2 py-1.5 bg-[#F5F4EF] dark:bg-[#181816] border border-[#DDDCD5] dark:border-[#333330] text-[#111111] dark:text-[#E1DCC9]"
                  >
                    <option value="equal">Equal duration</option>
                    <option value="custom">Custom per period</option>
                  </select>
                </div>
              </div>

              {config.periodMode === 'custom' && (
                <div className="flex flex-wrap gap-2">
                  {Array.from({ length: config.periodCount }).map((_, idx) => (
                    <label key={idx} className="inline-flex items-center gap-1 font-mono text-[11px]">
                      <span className="text-[#5C5C58] dark:text-[#A1A19A]">P{idx + 1}:</span>
                      <input
                        type="number"
                        min={1}
                        max={366}
                        value={config.customDurations[idx] ?? config.intervalDays}
                        onChange={(e) => {
                          const next = [...config.customDurations];
                          next[idx] = Math.max(1, Math.min(366, Math.floor(Number(e.target.value) || 1)));
                          update({ customDurations: next });
                        }}
                        className="w-14 px-1.5 py-1 bg-[#F5F4EF] dark:bg-[#181816] border border-[#DDDCD5] dark:border-[#333330] text-[#111111] dark:text-[#E1DCC9]"
                      />
                      <span className="text-[#5C5C58] dark:text-[#A1A19A]">d</span>
                    </label>
                  ))}
                </div>
              )}

              <div className="text-[11px] font-mono text-[#5C5C58] dark:text-[#A1A19A]">
                Effective bounds: {periodBuild.effectiveStartIso} → {periodBuild.effectiveEndIso} ·{' '}
                {periodBuild.totalDays} days across {periodBuild.periods.length} contiguous periods
                {geometry ? ` · Row distribution: [${geometry.layoutPlan.rowCounts.join(', ')}]` : ''}
              </div>
            </div>
          )}

          {activeTab === 'layout' && (
            <div className="space-y-4">
              <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                <div>
                  <label className="block text-[11px] font-mono text-[#5C5C58] dark:text-[#A1A19A] mb-1">
                    Top N (presets or custom)
                  </label>
                  <div className="flex items-center gap-1.5">
                    {CONTINUITY_TOP_N_PRESETS.map((n) => (
                      <button
                        key={n}
                        type="button"
                        onClick={() => update({ topN: n })}
                        className={`px-2.5 py-1 font-mono border cursor-pointer ${
                          config.topN === n
                            ? 'bg-[#FFE8A3] dark:bg-[#3D3519] border-[#111111] dark:border-[#FFE8A3] font-semibold text-[#111111] dark:text-[#FFE8A3]'
                            : 'bg-[#F5F4EF] dark:bg-[#181816] border-[#DDDCD5] dark:border-[#333330] text-[#5C5C58] dark:text-[#A1A19A]'
                        }`}
                      >
                        {n}
                      </button>
                    ))}
                    <input
                      type="number"
                      min={1}
                      max={30}
                      value={config.topN}
                      onChange={(e) =>
                        update({ topN: Math.max(1, Math.min(30, Math.floor(Number(e.target.value) || 1))) })
                      }
                      aria-label="Custom Top N"
                      className="w-16 px-2 py-1 font-mono bg-[#F5F4EF] dark:bg-[#181816] border border-[#DDDCD5] dark:border-[#333330] text-[#111111] dark:text-[#E1DCC9]"
                    />
                  </div>
                </div>

                <div>
                  <label className="block text-[11px] font-mono text-[#5C5C58] dark:text-[#A1A19A] mb-1">
                    Top N Scope
                  </label>
                  <div className="grid grid-cols-2 gap-1.5">
                    {([
                      ['per_period', 'Per-Period'],
                      ['global', 'Global'],
                    ] as const).map(([scope, lbl]) => (
                      <button
                        key={scope}
                        type="button"
                        onClick={() => update({ topNScope: scope })}
                        className={`py-1 border cursor-pointer ${
                          config.topNScope === scope
                            ? 'bg-[#FFE8A3] dark:bg-[#3D3519] border-[#111111] dark:border-[#FFE8A3] font-semibold text-[#111111] dark:text-[#FFE8A3]'
                            : 'bg-[#F5F4EF] dark:bg-[#181816] border-[#DDDCD5] dark:border-[#333330] text-[#5C5C58] dark:text-[#A1A19A]'
                        }`}
                      >
                        {lbl}
                      </button>
                    ))}
                  </div>
                </div>

                <div>
                  <label className="block text-[11px] font-mono text-[#5C5C58] dark:text-[#A1A19A] mb-1">
                    Selection Mode
                  </label>
                  <div className="grid grid-cols-2 gap-1.5">
                    {([
                      ['highlight', 'Highlight'],
                      ['isolation', 'Isolation'],
                    ] as const).map(([mode, lbl]) => (
                      <button
                        key={mode}
                        type="button"
                        onClick={() => update({ selectionMode: mode })}
                        className={`py-1 border cursor-pointer ${
                          config.selectionMode === mode
                            ? 'bg-[#FFE8A3] dark:bg-[#3D3519] border-[#111111] dark:border-[#FFE8A3] font-semibold text-[#111111] dark:text-[#FFE8A3]'
                            : 'bg-[#F5F4EF] dark:bg-[#181816] border-[#DDDCD5] dark:border-[#333330] text-[#5C5C58] dark:text-[#A1A19A]'
                        }`}
                      >
                        {lbl}
                      </button>
                    ))}
                  </div>
                </div>
              </div>

              <div className="flex flex-wrap gap-4 text-[#111111] dark:text-[#E1DCC9]">
                <label className="inline-flex items-center gap-1.5 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={config.showHistoricalTrace}
                    onChange={(e) => update({ showHistoricalTrace: e.target.checked })}
                  />
                  <span>Historical trace (re-entry)</span>
                </label>
                <label className="inline-flex items-center gap-1.5 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={config.showRankLabels}
                    onChange={(e) => update({ showRankLabels: e.target.checked })}
                  />
                  <span>Rank labels</span>
                </label>
                <label className="inline-flex items-center gap-1.5 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={config.showEntityLabels}
                    onChange={(e) => update({ showEntityLabels: e.target.checked })}
                  />
                  <span>Entity labels</span>
                </label>
                <label className="inline-flex items-center gap-1.5 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={config.showMetricValues}
                    onChange={(e) => update({ showMetricValues: e.target.checked })}
                  />
                  <span>Metric values</span>
                </label>
                <label className="inline-flex items-center gap-1.5 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={config.showLegend}
                    onChange={(e) => update({ showLegend: e.target.checked })}
                  />
                  <span>Legend card</span>
                </label>
              </div>

              <div className="flex flex-wrap items-center gap-3">
                <span className="text-[11px] font-mono text-[#5C5C58] dark:text-[#A1A19A]">
                  Header stats:
                </span>
                {CONTINUITY_ALL_STATS.map((st) => {
                  const checked = config.visibleStats.includes(st.key);
                  return (
                    <label key={st.key} className="inline-flex items-center gap-1 cursor-pointer text-[#111111] dark:text-[#E1DCC9]">
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() => {
                          const next: ContinuityFlowStatKey[] = checked
                            ? config.visibleStats.filter((k) => k !== st.key)
                            : [...config.visibleStats, st.key];
                          update({ visibleStats: next });
                        }}
                      />
                      <span>{st.label}</span>
                    </label>
                  );
                })}
              </div>
            </div>
          )}

          {activeTab === 'style' && (
            <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
              <div>
                <label className="block text-[11px] font-mono text-[#5C5C58] dark:text-[#A1A19A] mb-1">
                  Theme Palette
                </label>
                <select
                  value={paletteId}
                  onChange={(e) => onChangePalette(e.target.value as VizPaletteId)}
                  className="w-full px-2 py-1.5 bg-[#F5F4EF] dark:bg-[#181816] border border-[#DDDCD5] dark:border-[#333330] text-[#111111] dark:text-[#E1DCC9]"
                >
                  {Object.entries(VIZ_PALETTES).map(([id, pal]) => (
                    <option key={id} value={id}>
                      {pal.name}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-[11px] font-mono text-[#5C5C58] dark:text-[#A1A19A] mb-1">
                  Surface Override
                </label>
                <div className="flex items-center gap-2">
                  <input
                    type="color"
                    value={
                      config.surfaceColorOverride && isValidHexColor(config.surfaceColorOverride)
                        ? config.surfaceColorOverride
                        : palette.bg
                    }
                    onChange={(e) => update({ surfaceColorOverride: e.target.value })}
                    className="h-7 w-9 border border-[#DDDCD5] dark:border-[#333330] cursor-pointer bg-transparent"
                  />
                  {config.surfaceColorOverride && (
                    <button
                      type="button"
                      onClick={() => update({ surfaceColorOverride: null })}
                      className="text-[11px] font-mono text-[#5C5C58] dark:text-[#A1A19A] hover:underline cursor-pointer"
                    >
                      Reset
                    </button>
                  )}
                </div>
              </div>
              <div>
                <label className="block text-[11px] font-mono text-[#5C5C58] dark:text-[#A1A19A] mb-1">
                  Bar Width ({config.geometry.barWidth}px)
                </label>
                <input
                  type="range"
                  min={12}
                  max={36}
                  value={config.geometry.barWidth}
                  onChange={(e) => updateGeometry({ barWidth: Number(e.target.value) })}
                  className="w-full"
                />
              </div>
              <div>
                <label className="block text-[11px] font-mono text-[#5C5C58] dark:text-[#A1A19A] mb-1">
                  Node Gap ({config.geometry.nodeGap}px)
                </label>
                <input
                  type="range"
                  min={4}
                  max={28}
                  value={config.geometry.nodeGap}
                  onChange={(e) => updateGeometry({ nodeGap: Number(e.target.value) })}
                  className="w-full"
                />
              </div>
              <div>
                <label className="block text-[11px] font-mono text-[#5C5C58] dark:text-[#A1A19A] mb-1">
                  Min Node Height ({config.geometry.minNodeHeight}px)
                </label>
                <input
                  type="range"
                  min={14}
                  max={42}
                  value={config.geometry.minNodeHeight}
                  onChange={(e) => updateGeometry({ minNodeHeight: Number(e.target.value) })}
                  className="w-full"
                />
              </div>
              <div>
                <label className="block text-[11px] font-mono text-[#5C5C58] dark:text-[#A1A19A] mb-1">
                  Ribbon Opacity ({Math.round(config.geometry.ribbonOpacity * 100)}%)
                </label>
                <input
                  type="range"
                  min={12}
                  max={85}
                  value={Math.round(config.geometry.ribbonOpacity * 100)}
                  onChange={(e) => updateGeometry({ ribbonOpacity: Number(e.target.value) / 100 })}
                  className="w-full"
                />
              </div>
              <div>
                <label className="block text-[11px] font-mono text-[#5C5C58] dark:text-[#A1A19A] mb-1">
                  Trace Opacity ({Math.round(config.geometry.traceOpacity * 100)}%)
                </label>
                <input
                  type="range"
                  min={8}
                  max={65}
                  value={Math.round(config.geometry.traceOpacity * 100)}
                  onChange={(e) => updateGeometry({ traceOpacity: Number(e.target.value) / 100 })}
                  className="w-full"
                />
              </div>
              <div>
                <label className="block text-[11px] font-mono text-[#5C5C58] dark:text-[#A1A19A] mb-1">
                  U-Turn Stagger ({config.geometry.rankStagger}px)
                </label>
                <input
                  type="range"
                  min={4}
                  max={24}
                  value={config.geometry.rankStagger}
                  onChange={(e) => updateGeometry({ rankStagger: Number(e.target.value) })}
                  className="w-full"
                />
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Hard Validation Errors */}
      {hardErrors.length > 0 && (
        <div
          role="alert"
          className="p-3.5 bg-[#FEF2F2] dark:bg-[#3B1818] border border-[#DC2626]/40 text-xs text-[#991B1B] dark:text-[#FCA5A5] space-y-1"
        >
          <div className="font-mono font-semibold">Configuration blocked (hard validation)</div>
          {hardErrors.map((err, i) => (
            <div key={i}>· {err}</div>
          ))}
        </div>
      )}

      {/* Soft Validation Warnings */}
      {hardErrors.length === 0 && allWarnings.length > 0 && (
        <div className="px-3.5 py-2 bg-[#FFE8A3]/45 dark:bg-[#3D3519]/50 border border-[#DDDCD5] dark:border-[#FFE8A3]/40 text-[11px] font-mono text-[#111111] dark:text-[#FFE8A3] flex flex-wrap items-center gap-2">
          <AlertTriangle className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
          <span>{allWarnings.join(' · ')}</span>
        </div>
      )}

      {/* Main Canvas + Inspector Grid */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-4 items-start">
        <div className="xl:col-span-9 bg-[#FFFFFF] dark:bg-[#1A1A18] border border-[#DDDCD5] dark:border-[#333330]">
          {/* Canvas Navigation & Export Bar */}
          <div className="px-4 py-2 border-b border-[#DDDCD5] dark:border-[#333330] flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                aria-label="Zoom out"
                onClick={() => setZoom((z) => Math.max(0.5, Number((z - 0.15).toFixed(2))))}
                className="p-1.5 border border-[#DDDCD5] dark:border-[#333330] bg-[#F5F4EF] dark:bg-[#181816] text-[#111111] dark:text-[#E1DCC9] cursor-pointer"
              >
                <ZoomOut className="w-3.5 h-3.5" aria-hidden="true" />
              </button>
              <span className="px-2 font-mono text-[11px] tabular-nums text-[#5C5C58] dark:text-[#A1A19A]">
                {Math.round(zoom * 100)}%
              </span>
              <button
                type="button"
                aria-label="Zoom in"
                onClick={() => setZoom((z) => Math.min(3, Number((z + 0.15).toFixed(2))))}
                className="p-1.5 border border-[#DDDCD5] dark:border-[#333330] bg-[#F5F4EF] dark:bg-[#181816] text-[#111111] dark:text-[#E1DCC9] cursor-pointer"
              >
                <ZoomIn className="w-3.5 h-3.5" aria-hidden="true" />
              </button>
              <button
                type="button"
                onClick={handleFitReset}
                className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-mono border border-[#DDDCD5] dark:border-[#333330] bg-[#F5F4EF] dark:bg-[#181816] text-[#111111] dark:text-[#E1DCC9] cursor-pointer"
              >
                <Maximize2 className="w-3 h-3" aria-hidden="true" />
                <span>Fit</span>
              </button>
              {(selectedEntityKey || selectedRibbonId) && (
                <button
                  type="button"
                  onClick={() => {
                    setSelectedEntityKey(null);
                    setSelectedNodeId(null);
                    setSelectedRibbonId(null);
                  }}
                  className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-mono border border-[#111111] dark:border-[#FFE8A3] bg-[#FFE8A3]/70 dark:bg-[#3D3519] text-[#111111] dark:text-[#FFE8A3] cursor-pointer"
                >
                  <RotateCcw className="w-3 h-3" aria-hidden="true" />
                  <span>Clear Selection</span>
                </button>
              )}
            </div>

            <div className="flex items-center gap-2">
              {exportStatus && (
                <span className="text-[11px] font-mono text-[#5C5C58] dark:text-[#A1A19A]">
                  {exportStatus}
                </span>
              )}
              <button
                type="button"
                onClick={handleExportSvg}
                className="inline-flex items-center gap-1 px-2.5 py-1 text-xs border border-[#DDDCD5] dark:border-[#333330] bg-[#F5F4EF] dark:bg-[#181816] text-[#111111] dark:text-[#E1DCC9] cursor-pointer whitespace-nowrap"
              >
                <Download className="w-3.5 h-3.5" aria-hidden="true" />
                <span>SVG</span>
              </button>
              <button
                type="button"
                onClick={handleExportPng}
                className="inline-flex items-center gap-1 px-2.5 py-1 text-xs border border-[#DDDCD5] dark:border-[#333330] bg-[#F5F4EF] dark:bg-[#181816] text-[#111111] dark:text-[#E1DCC9] cursor-pointer whitespace-nowrap"
              >
                <Download className="w-3.5 h-3.5" aria-hidden="true" />
                <span>PNG</span>
              </button>
            </div>
          </div>

          {/* Adaptive Pan/Zoom Viewport */}
          <div
            ref={viewportRef}
            className="relative w-full h-[680px] overflow-hidden flex items-center justify-center bg-[#F5F4EF] dark:bg-[#141412] p-3 md:p-4 cursor-grab active:cursor-grabbing"
            onPointerDown={(e) => {
              if ((e.target as HTMLElement).closest('button')) return;
              dragRef.current = {
                active: true,
                startX: e.clientX,
                startY: e.clientY,
                baseX: pan.x,
                baseY: pan.y,
              };
            }}
            onPointerMove={(e) => {
              if (!dragRef.current.active) return;
              setPan({
                x: dragRef.current.baseX + (e.clientX - dragRef.current.startX),
                y: dragRef.current.baseY + (e.clientY - dragRef.current.startY),
              });
            }}
            onPointerUp={() => {
              dragRef.current.active = false;
            }}
            onPointerLeave={() => {
              dragRef.current.active = false;
              setHoveredEntityKey(null);
              setHoveredRibbonId(null);
              setTooltip(null);
            }}
          >
            {loading && (
              <div className="py-20 text-xs font-mono text-[#5C5C58] dark:text-[#A1A19A]">
                Loading normalized Continuity Flow data…
              </div>
            )}

            {!loading && fetchError && (
              <div className="p-6 text-center space-y-1">
                <div className="text-xs font-mono font-semibold text-[#DC2626] dark:text-[#F87171]">
                  Source unavailable
                </div>
                <p className="text-xs text-[#5C5C58] dark:text-[#A1A19A]">{fetchError}</p>
              </div>
            )}

            {!loading && !fetchError && analysis && geometry && hardErrors.length === 0 && (
              <div className="w-full h-full min-w-0 min-h-0 border border-[#DDDCD5] dark:border-[#333330] overflow-hidden bg-[#FFFFFF] dark:bg-[#1A1A18]">
                <ContinuityFlowSvgCanvas
                  title={title}
                  subtitle={subtitle}
                  analysis={analysis}
                  geometry={geometry}
                  config={config}
                  palette={palette}
                  accessibleDescription={`Continuity Flow across ${analysis.periods.length} periods for ${analysis.dimensions.map((d) => d.label).join(', ')}`}
                  svgRef={svgRef}
                  selectedEntityKey={selectedEntityKey}
                  hoveredEntityKey={hoveredEntityKey}
                  selectedRibbonId={selectedRibbonId}
                  hoveredRibbonId={hoveredRibbonId}
                  onSelectNode={handleNodeSelect}
                  onSelectRibbon={handleRibbonSelect}
                  onHoverNode={(n) => setHoveredEntityKey(n ? n.identityKey : null)}
                  onHoverRibbon={(r) => setHoveredRibbonId(r ? r.id : null)}
                  onHoverTooltip={setTooltip}
                  onBackgroundClick={() => {
                    setSelectedEntityKey(null);
                    setSelectedNodeId(null);
                    setSelectedRibbonId(null);
                  }}
                  viewTransform={{ zoom, panX: pan.x, panY: pan.y }}
                />
              </div>
            )}

            <VizTooltipOverlay tooltip={tooltip} />
          </div>

          {dataset && (
            <div className="px-4 py-2 border-t border-[#DDDCD5] dark:border-[#333330] flex flex-wrap items-center justify-between gap-2 text-[11px] font-mono text-[#5C5C58] dark:text-[#A1A19A]">
              <span>
                Normalized records: {dataset.totalNormalizedScrobblesInScope} · Periods:{' '}
                {dataset.periods.length} · Row layout:{' '}
                {geometry ? `[${geometry.layoutPlan.rowCounts.join(', ')}]` : '-'}
              </span>
              <span>
                {config.refreshMode === 'snapshot' && config.savedAtUtc
                  ? `Snapshot saved ${config.savedAtUtc.slice(0, 16).replace('T', ' ')} UTC`
                  : 'Source: normalized data layer only'}
              </span>
            </div>
          )}
        </div>

        {/* Right Inspector Panel (Node / Entity-History / Ribbon Inspector) */}
        <aside className="xl:col-span-3 bg-[#FFFFFF] dark:bg-[#1A1A18] border border-[#DDDCD5] dark:border-[#333330] divide-y divide-[#DDDCD5] dark:divide-[#333330] text-xs">
          <div className="p-4">
            <h3 className="font-display text-sm font-bold text-[#111111] dark:text-[#E1DCC9]">
              Inspector
            </h3>
            <p className="mt-1 text-[11px] text-[#5C5C58] dark:text-[#A1A19A]">
              Click any node or ribbon to inspect continuity, rank delta, or full entity history.
            </p>
          </div>

          {selectedRibbon && (
            <div className="p-4 space-y-2">
              <div className="font-mono text-[11px] font-semibold text-[#111111] dark:text-[#E1DCC9]">
                {selectedRibbon.kind === 'cross_dimension'
                  ? 'Cross-Dimension Relation'
                  : selectedRibbon.kind === 'historical_trace'
                  ? 'Historical Re-Entry Trace'
                  : 'Continuity Transition'}
              </div>
              <div className="font-medium text-[#111111] dark:text-[#E1DCC9]">
                {selectedRibbon.displayLabel}
              </div>
              {selectedRibbon.continuity && (
                <div className="space-y-1 font-mono text-[11px] tabular-nums text-[#5C5C58] dark:text-[#A1A19A]">
                  <div>
                    Rank: #{selectedRibbon.continuity.sourceRank} → #
                    {selectedRibbon.continuity.targetRank} (
                    {selectedRibbon.continuity.rankDelta > 0
                      ? `+${selectedRibbon.continuity.rankDelta} improved`
                      : selectedRibbon.continuity.rankDelta < 0
                      ? `${selectedRibbon.continuity.rankDelta} declined`
                      : 'unchanged'}
                    )
                  </div>
                  <div>
                    Source activity: {selectedRibbon.continuity.sourceMetricValue}{' '}
                    {analysis?.metric.unit}
                  </div>
                  <div>
                    Target activity: {selectedRibbon.continuity.targetMetricValue}{' '}
                    {analysis?.metric.unit}
                  </div>
                  {selectedRibbon.continuity.skippedPeriodIds.length > 0 && (
                    <div>
                      Skipped Top N: {selectedRibbon.continuity.skippedPeriodIds.length} period(s)
                    </div>
                  )}
                </div>
              )}
              {selectedRibbon.cross && (
                <div className="space-y-1 font-mono text-[11px] tabular-nums text-[#5C5C58] dark:text-[#A1A19A]">
                  <div>Type: {selectedRibbon.cross.relationType}</div>
                  <div>
                    Relation activity: {selectedRibbon.cross.relationValue}{' '}
                    {analysis?.metric.unit}
                  </div>
                </div>
              )}
            </div>
          )}

          {selectedNode && (
            <div className="p-4 space-y-2.5">
              <div className="font-mono text-[11px] font-semibold text-[#111111] dark:text-[#E1DCC9]">
                Node Details
              </div>
              <div className="flex items-center gap-2">
                <input
                  type="color"
                  aria-label="Override entity color"
                  value={selectedNode.color}
                  onChange={(e) =>
                    update({
                      entityColorOverrides: {
                        ...config.entityColorOverrides,
                        [selectedNode.identityKey]: e.target.value,
                      },
                    })
                  }
                  className="h-6 w-6 border border-[#DDDCD5] dark:border-[#333330] cursor-pointer bg-transparent shrink-0"
                />
                <div className="min-w-0">
                  <div className="font-semibold text-[#111111] dark:text-[#E1DCC9] truncate">
                    {selectedNode.displayLabel}
                  </div>
                  <div className="font-mono text-[10px] text-[#5C5C58] dark:text-[#A1A19A]">
                    {selectedNode.dimensionId}
                  </div>
                </div>
              </div>
              <div className="space-y-1 font-mono text-[11px] tabular-nums text-[#5C5C58] dark:text-[#A1A19A]">
                <div>Rank: #{selectedNode.rank}</div>
                <div>
                  Activity: {selectedNode.metricValue} {analysis?.metric.unit}
                </div>
                <div>Status: {selectedNode.isReentry ? 'Re-entry into Top N' : 'Active'}</div>
              </div>
            </div>
          )}

          {selectedHistory && (
            <div className="p-4 space-y-2.5">
              <div className="font-mono text-[11px] font-semibold text-[#111111] dark:text-[#E1DCC9]">
                Entity History ({selectedHistory.appearanceCount} periods)
              </div>
              <div className="grid grid-cols-2 gap-2 font-mono text-[11px] tabular-nums text-[#5C5C58] dark:text-[#A1A19A]">
                <div>Total: {selectedHistory.totalActivity}</div>
                <div>Streak: {selectedHistory.longestStreak}p</div>
                <div>Best: #{selectedHistory.bestRank}</div>
                <div>Re-entries: {selectedHistory.reentryCount}</div>
              </div>
              <div className="divide-y divide-[#ECEBE4] dark:divide-[#2A2A27] max-h-[240px] overflow-y-auto">
                {selectedHistory.appearances.map((ap) => (
                  <div
                    key={ap.periodId}
                    className="py-1.5 flex items-center justify-between font-mono text-[11px] tabular-nums"
                  >
                    <span className="text-[#111111] dark:text-[#E1DCC9]">
                      {ap.periodShortLabel}
                      {ap.isReentry ? ' (re)' : ''}
                    </span>
                    <span className="text-[#5C5C58] dark:text-[#A1A19A]">
                      #{ap.rank} · {ap.metricValue}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}

          {!selectedNode && !selectedRibbon && !selectedHistory && analysis && (
            <div className="p-4 space-y-2">
              <div className="font-mono text-[11px] text-[#5C5C58] dark:text-[#A1A19A]">
                Summary
              </div>
              <div className="grid grid-cols-2 gap-2 font-mono text-[11px] tabular-nums text-[#111111] dark:text-[#E1DCC9]">
                <div>Nodes: {analysis.stats.nodeCount}</div>
                <div>Periods: {analysis.stats.periodCount}</div>
                <div>Continuity: {analysis.stats.transitionCount}</div>
                <div>Re-entries: {analysis.stats.reentryCount}</div>
                <div>Relations: {analysis.stats.crossRelationCount}</div>
                <div>Avg streak: {analysis.stats.avgPersistence}</div>
              </div>
              <div className="pt-2 text-[11px] text-[#5C5C58] dark:text-[#A1A19A]">
                Entities outside Top N are omitted from that period and traced on re-entry when enabled. Zero activity is treated as absent; unavailable datasets are labeled separately.
              </div>
            </div>
          )}
        </aside>
      </div>
    </div>
  );
};
