import React, { useMemo, useState } from 'react';
import { Plus, Trash2 } from 'lucide-react';
import type {
  ContinuityFlowConfig,
  ContinuityFlowDimensionId,
  ContinuityFlowMetricId,
  ContinuityFlowRelationPairConfig,
  ContinuityFlowStatKey,
  QueryFilter,
  TimePreset,
  VisualizationBlock,
  VizModelId,
  VizPaletteId,
} from '../../shared/types.ts';
import { api } from '../lib/api.ts';
import { getBrowserTimeZone } from '../lib/time.ts';
import { VIZ_CATALOG, VIZ_PALETTES } from '../viz/catalog.ts';
import {
  CONTINUITY_ALL_STATS,
  CONTINUITY_DIMENSION_OPTIONS,
  CONTINUITY_METRIC_OPTIONS,
  CONTINUITY_TOP_N_PRESETS,
  createDefaultContinuityFlowConfig,
  isValidHexColor,
  presetToPeriodDefaults,
} from '../viz/continuity/defaults.ts';
import { planSerpentineRowCounts } from '../viz/continuity/layoutPlanner.ts';
import { buildContinuityPeriods, toRequestPeriods } from '../viz/continuity/periodBuilder.ts';

interface ContinuityFlowInspectorSectionProps {
  block: VisualizationBlock;
  openSection: number;
  onToggleSection: (idx: number) => void;
  onSwitchModel: (nextModel: VizModelId) => void;
  onUpdateConfig: (updater: (cur: VisualizationBlock) => VisualizationBlock) => void;
}

export const ContinuityFlowInspectorSection: React.FC<ContinuityFlowInspectorSectionProps> = ({
  block,
  openSection,
  onToggleSection,
  onSwitchModel,
  onUpdateConfig,
}) => {
  const [snapBusy, setSnapBusy] = useState(false);
  const [snapMsg, setSnapMsg] = useState<string | null>(null);

  const cf: ContinuityFlowConfig = useMemo(
    () => block.config.continuityFlow ?? createDefaultContinuityFlowConfig(),
    [block.config.continuityFlow]
  );

  const periodBuild = useMemo(() => buildContinuityPeriods(cf), [cf]);
  const rowCounts = useMemo(
    () => (periodBuild.periods.length > 0 ? planSerpentineRowCounts(periodBuild.periods.length) : []),
    [periodBuild.periods.length]
  );

  const updateCf = (patch: Partial<ContinuityFlowConfig>) => {
    onUpdateConfig((cur) => {
      const base = cur.config.continuityFlow ?? createDefaultContinuityFlowConfig();
      return {
        ...cur,
        config: {
          ...cur.config,
          schemaVersion: 2,
          continuityFlow: { ...base, ...patch },
        },
      };
    });
  };

  const updateGeom = (patch: Partial<ContinuityFlowConfig['geometry']>) => {
    onUpdateConfig((cur) => {
      const base = cur.config.continuityFlow ?? createDefaultContinuityFlowConfig();
      return {
        ...cur,
        config: {
          ...cur.config,
          schemaVersion: 2,
          continuityFlow: {
            ...base,
            geometry: { ...base.geometry, ...patch },
          },
        },
      };
    });
  };

  const updateEncoding = (patch: Partial<VisualizationBlock['config']['encoding']>) => {
    onUpdateConfig((cur) => ({
      ...cur,
      config: { ...cur.config, encoding: { ...cur.config.encoding, ...patch } },
    }));
  };

  const toggleDimension = (dim: ContinuityFlowDimensionId) => {
    const exists = cf.dimensions.includes(dim);
    let nextDims: ContinuityFlowDimensionId[];
    if (exists) {
      if (cf.dimensions.length <= 1) return;
      nextDims = cf.dimensions.filter((d) => d !== dim);
    } else {
      nextDims = [...cf.dimensions, dim];
    }
    const nextRels: ContinuityFlowRelationPairConfig[] = [...cf.relations];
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
    updateCf({ dimensions: nextDims, relations: nextRels });
  };

  const toggleRelation = (src: ContinuityFlowDimensionId, tgt: ContinuityFlowDimensionId) => {
    const id = `${src}->${tgt}`;
    const existing = cf.relations.find((r) => r.id === id);
    if (existing) {
      updateCf({
        relations: cf.relations.map((r) => (r.id === id ? { ...r, enabled: !r.enabled } : r)),
      });
    } else {
      updateCf({
        relations: [
          ...cf.relations,
          { id, sourceDimensionId: src, targetDimensionId: tgt, enabled: true },
        ],
      });
    }
  };

  const availablePairs = useMemo(() => {
    const out: { src: ContinuityFlowDimensionId; tgt: ContinuityFlowDimensionId; enabled: boolean }[] = [];
    for (let i = 0; i < cf.dimensions.length; i++) {
      for (let j = i + 1; j < cf.dimensions.length; j++) {
        const src = cf.dimensions[i];
        const tgt = cf.dimensions[j];
        const found = cf.relations.find((r) => r.id === `${src}->${tgt}`);
        out.push({ src, tgt, enabled: Boolean(found?.enabled) });
      }
    }
    return out;
  }, [cf.dimensions, cf.relations]);

  const handleToggleRefreshMode = async (mode: 'live' | 'snapshot') => {
    if (mode === 'live') {
      setSnapMsg(null);
      updateCf({ refreshMode: 'live', snapshotDataset: null });
      return;
    }
    if (periodBuild.periods.length === 0) {
      setSnapMsg(periodBuild.errors[0] || 'Fix period settings before capturing a snapshot.');
      return;
    }
    setSnapBusy(true);
    setSnapMsg(null);
    try {
      const ds = await api.runContinuityFlow({
        dimensions: cf.dimensions,
        metric: cf.metric,
        periods: toRequestPeriods(periodBuild.periods),
        relations: cf.relations
          .filter(
            (r) =>
              r.enabled &&
              cf.dimensions.includes(r.sourceDimensionId) &&
              cf.dimensions.includes(r.targetDimensionId)
          )
          .map((r) => ({
            sourceDimensionId: r.sourceDimensionId,
            targetDimensionId: r.targetDimensionId,
          })),
        timeZone: getBrowserTimeZone(),
        filters: block.config.query.filters,
      });
      updateCf({
        refreshMode: 'snapshot',
        savedAtUtc: new Date().toISOString(),
        snapshotDataset: ds,
      });
      setSnapMsg('Snapshot captured.');
    } catch (err) {
      setSnapMsg(err instanceof Error ? err.message : 'Failed to capture snapshot.');
    } finally {
      setSnapBusy(false);
    }
  };

  const addFilter = () => {
    const f: QueryFilter = {
      id: `flt-${Date.now()}`,
      mode: 'include',
      field: 'artist',
      value: '',
    };
    onUpdateConfig((cur) => ({
      ...cur,
      config: {
        ...cur.config,
        query: { ...cur.config.query, filters: [...cur.config.query.filters, f] },
      },
    }));
  };

  const updateFilter = (id: string, patch: Partial<QueryFilter>) => {
    onUpdateConfig((cur) => ({
      ...cur,
      config: {
        ...cur.config,
        query: {
          ...cur.config.query,
          filters: cur.config.query.filters.map((f) => (f.id === id ? { ...f, ...patch } : f)),
        },
      },
    }));
  };

  const removeFilter = (id: string) => {
    onUpdateConfig((cur) => ({
      ...cur,
      config: {
        ...cur.config,
        query: {
          ...cur.config.query,
          filters: cur.config.query.filters.filter((f) => f.id !== id),
        },
      },
    }));
  };

  const sections = [
    '1. Model & Persistence',
    '2. Data & Dimensions',
    '3. Periods & Range',
    '4. Ranking, Trace & Stats',
    '5. Theme & Geometry',
    '6. Filters',
  ];

  return (
    <div className="space-y-1.5">
      {sections.map((secTitle, idx) => {
        const isOpen = openSection === idx;
        return (
          <div key={secTitle} className="border border-border">
            <button
              type="button"
              onClick={() => onToggleSection(isOpen ? -1 : idx)}
              className={`w-full px-3 py-2 text-left font-mono text-[11px] font-semibold flex items-center justify-between cursor-pointer ${
                isOpen
                  ? 'bg-accent-soft text-ink'
                  : 'bg-surface-muted text-ink'
              }`}
            >
              <span>{secTitle}</span>
              <span>{isOpen ? '−' : '+'}</span>
            </button>

            {isOpen && (
              <div className="p-3 space-y-2.5 bg-surface text-ink">
                {idx === 0 && (
                  <div className="space-y-2">
                    <label className="block text-[11px] text-ink-muted">Model</label>
                    <select
                      value={block.config.model}
                      onChange={(e) => onSwitchModel(e.target.value as VizModelId)}
                      className="w-full px-2 py-1.5 bg-surface-muted border border-border text-ink"
                    >
                      {VIZ_CATALOG.map((m) => (
                        <option key={m.id} value={m.id}>
                          {m.name} ({m.categories.join('/')})
                        </option>
                      ))}
                    </select>

                    <label className="block text-[11px] text-ink-muted pt-1">
                      Chart Title
                    </label>
                    <input
                      type="text"
                      value={block.config.encoding.title}
                      onChange={(e) => updateEncoding({ title: e.target.value })}
                      className="w-full px-2 py-1.5 bg-surface-muted border border-border text-ink"
                    />

                    <label className="block text-[11px] text-ink-muted pt-1">
                      Refresh Mode
                    </label>
                    <div className="grid grid-cols-2 gap-1.5">
                      <button
                        type="button"
                        disabled={snapBusy}
                        onClick={() => void handleToggleRefreshMode('live')}
                        className={`py-1.5 border cursor-pointer disabled:opacity-50 ${
                          cf.refreshMode === 'live'
                            ? 'bg-accent-soft border-accent font-semibold text-ink'
                            : 'bg-surface-muted border-border text-ink-muted'
                        }`}
                      >
                        Live Refresh
                      </button>
                      <button
                        type="button"
                        disabled={snapBusy}
                        onClick={() => void handleToggleRefreshMode('snapshot')}
                        className={`py-1.5 border cursor-pointer disabled:opacity-50 ${
                          cf.refreshMode === 'snapshot'
                            ? 'bg-accent-soft border-accent font-semibold text-ink'
                            : 'bg-surface-muted border-border text-ink-muted'
                        }`}
                      >
                        {snapBusy ? 'Saving…' : 'Snapshot'}
                      </button>
                    </div>
                    {snapMsg && (
                      <div className="font-mono text-[11px] text-ink-muted">{snapMsg}</div>
                    )}
                    {cf.refreshMode === 'snapshot' && cf.savedAtUtc && (
                      <div className="font-mono text-[11px] text-ink-muted">
                        Saved {cf.savedAtUtc.slice(0, 16).replace('T', ' ')} UTC
                      </div>
                    )}
                  </div>
                )}

                {idx === 1 && (
                  <div className="space-y-2.5">
                    <div>
                      <label className="block text-[11px] text-ink-muted mb-1">
                        Metric
                      </label>
                      <select
                        value={cf.metric}
                        onChange={(e) => updateCf({ metric: e.target.value as ContinuityFlowMetricId })}
                        className="w-full px-2 py-1.5 bg-surface-muted border border-border text-ink"
                      >
                        {CONTINUITY_METRIC_OPTIONS.map((m) => (
                          <option key={m.id} value={m.id}>
                            {m.label} ({m.unit})
                          </option>
                        ))}
                      </select>
                    </div>

                    <div>
                      <div className="text-[11px] text-ink-muted mb-1">
                        Active Dimensions
                      </div>
                      <div className="flex flex-wrap gap-1.5">
                        {CONTINUITY_DIMENSION_OPTIONS.map((dim) => {
                          const checked = cf.dimensions.includes(dim.id);
                          return (
                            <label
                              key={dim.id}
                              className={`inline-flex items-center gap-1 px-2 py-1 border cursor-pointer text-[11px] ${
                                checked
                                  ? 'bg-accent-soft border-accent text-ink'
                                  : 'bg-surface-muted border-border text-ink-muted'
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

                    <div className="grid grid-cols-2 gap-1.5">
                      <div>
                        <div className="text-[11px] text-ink-muted mb-1">Layout</div>
                        <select
                          value={cf.layoutMode}
                          onChange={(e) =>
                            updateCf({ layoutMode: e.target.value as 'unified' | 'separate_lanes' })
                          }
                          className="w-full px-1.5 py-1.5 bg-surface-muted border border-border text-[11px]"
                        >
                          <option value="unified">Unified Flow</option>
                          <option value="separate_lanes">Separate Lanes</option>
                        </select>
                      </div>
                      <div>
                        <div className="text-[11px] text-ink-muted mb-1">Ranking</div>
                        <select
                          value={cf.rankingMode}
                          onChange={(e) =>
                            updateCf({ rankingMode: e.target.value as 'independent' | 'unified' })
                          }
                          className="w-full px-1.5 py-1.5 bg-surface-muted border border-border text-[11px]"
                        >
                          <option value="independent">Independent</option>
                          <option value="unified">Unified</option>
                        </select>
                      </div>
                    </div>

                    {availablePairs.length > 0 && (
                      <div>
                        <div className="text-[11px] text-ink-muted mb-1">
                          Cross-Dimension Relations
                        </div>
                        <div className="flex flex-wrap gap-1.5">
                          {availablePairs.map((pair) => (
                            <label
                              key={`${pair.src}->${pair.tgt}`}
                              className="inline-flex items-center gap-1 px-2 py-1 border border-border bg-surface-muted cursor-pointer text-[11px] font-mono"
                            >
                              <input
                                type="checkbox"
                                checked={pair.enabled}
                                onChange={() => toggleRelation(pair.src, pair.tgt)}
                              />
                              <span>
                                {pair.src}→{pair.tgt}
                              </span>
                            </label>
                          ))}
                        </div>
                      </div>
                    )}
                  </div>
                )}

                {idx === 2 && (
                  <div className="space-y-2.5">
                    <div className="flex flex-wrap gap-1">
                      {(['1d', '3d', '5d', '7d', '14d', '30d', '12m', 'all', 'custom'] as TimePreset[]).map(
                        (p) => (
                          <button
                            key={p}
                            type="button"
                            onClick={() => {
                              const defaults = presetToPeriodDefaults(p);
                              if (defaults) {
                                updateCf({
                                  datePreset: p,
                                  periodMode: 'equal',
                                  periodCount: defaults.periodCount,
                                  intervalDays: defaults.intervalDays,
                                });
                              } else {
                                updateCf({ datePreset: 'custom' });
                              }
                            }}
                            className={`px-2 py-1 font-mono text-[11px] border cursor-pointer ${
                              cf.datePreset === p
                                ? 'bg-accent-soft border-accent font-semibold text-ink'
                                : 'bg-surface-muted border-border text-ink-muted'
                            }`}
                          >
                            {p.toUpperCase()}
                          </button>
                        )
                      )}
                    </div>

                    <div className="grid grid-cols-2 gap-2">
                      <div>
                        <label className="block text-[11px] text-ink-muted mb-0.5">
                          Anchor Date
                        </label>
                        <input
                          type="date"
                          value={cf.anchorDate}
                          onChange={(e) => updateCf({ anchorDate: e.target.value, datePreset: 'custom' })}
                          className="w-full px-1.5 py-1 font-mono text-[11px] bg-surface-muted border border-border"
                        />
                      </div>
                      <div>
                        <label className="block text-[11px] text-ink-muted mb-0.5">
                          Anchor Side
                        </label>
                        <select
                          value={cf.anchorSide}
                          onChange={(e) => updateCf({ anchorSide: e.target.value as 'end' | 'start' })}
                          className="w-full px-1.5 py-1 text-[11px] bg-surface-muted border border-border"
                        >
                          <option value="end">End Date</option>
                          <option value="start">Start Date</option>
                        </select>
                      </div>
                    </div>

                    <div className="grid grid-cols-3 gap-1.5">
                      <div>
                        <label className="block text-[11px] text-ink-muted mb-0.5">
                          Periods
                        </label>
                        <input
                          type="number"
                          min={1}
                          max={60}
                          value={cf.periodCount}
                          onChange={(e) => {
                            const nextCount = Math.max(1, Math.min(60, Math.floor(Number(e.target.value) || 1)));
                            const nextCustom = Array.from(
                              { length: nextCount },
                              (_, i) => cf.customDurations[i] ?? cf.intervalDays
                            );
                            updateCf({
                              periodCount: nextCount,
                              customDurations: nextCustom,
                              datePreset: 'custom',
                            });
                          }}
                          className="w-full px-1.5 py-1 font-mono text-[11px] bg-surface-muted border border-border"
                        />
                      </div>
                      <div>
                        <label className="block text-[11px] text-ink-muted mb-0.5">
                          Days/Per
                        </label>
                        <input
                          type="number"
                          min={1}
                          max={366}
                          disabled={cf.periodMode === 'custom'}
                          value={cf.intervalDays}
                          onChange={(e) =>
                            updateCf({
                              intervalDays: Math.max(1, Math.min(366, Math.floor(Number(e.target.value) || 1))),
                              datePreset: 'custom',
                            })
                          }
                          className="w-full px-1.5 py-1 font-mono text-[11px] bg-surface-muted border border-border disabled:opacity-50"
                        />
                      </div>
                      <div>
                        <label className="block text-[11px] text-ink-muted mb-0.5">
                          Mode
                        </label>
                        <select
                          value={cf.periodMode}
                          onChange={(e) => {
                            const nextMode = e.target.value as 'equal' | 'custom';
                            updateCf({
                              periodMode: nextMode,
                              customDurations:
                                nextMode === 'custom'
                                  ? Array.from(
                                      { length: cf.periodCount },
                                      (_, i) => cf.customDurations[i] ?? cf.intervalDays
                                    )
                                  : cf.customDurations,
                            });
                          }}
                          className="w-full px-1 py-1 text-[11px] bg-surface-muted border border-border"
                        >
                          <option value="equal">Equal</option>
                          <option value="custom">Custom</option>
                        </select>
                      </div>
                    </div>

                    {cf.periodMode === 'custom' && (
                      <div className="flex flex-wrap gap-1.5 pt-1">
                        {Array.from({ length: cf.periodCount }).map((_, pIdx) => (
                          <label key={pIdx} className="inline-flex items-center gap-0.5 font-mono text-[11px]">
                            <span className="text-ink-muted">P{pIdx + 1}</span>
                            <input
                              type="number"
                              min={1}
                              max={366}
                              value={cf.customDurations[pIdx] ?? cf.intervalDays}
                              onChange={(e) => {
                                const next = [...cf.customDurations];
                                next[pIdx] = Math.max(
                                  1,
                                  Math.min(366, Math.floor(Number(e.target.value) || 1))
                                );
                                updateCf({ customDurations: next });
                              }}
                              className="w-11 px-1 py-0.5 bg-surface-muted border border-border"
                            />
                          </label>
                        ))}
                      </div>
                    )}

                    <div className="font-mono text-[11px] text-ink-muted pt-1 leading-relaxed">
                      {periodBuild.effectiveStartIso} → {periodBuild.effectiveEndIso} ({periodBuild.totalDays}d,{' '}
                      {periodBuild.periods.length} periods)
                      {rowCounts.length > 0 ? ` · Rows [${rowCounts.join(', ')}]` : ''}
                    </div>
                    {periodBuild.errors.length > 0 && (
                      <div className="font-mono text-[11px] text-danger">
                        {periodBuild.errors.join(' ')}
                      </div>
                    )}
                  </div>
                )}

                {idx === 3 && (
                  <div className="space-y-2.5">
                    <div>
                      <div className="text-[11px] text-ink-muted mb-1">Top N</div>
                      <div className="flex items-center gap-1">
                        {CONTINUITY_TOP_N_PRESETS.map((n) => (
                          <button
                            key={n}
                            type="button"
                            onClick={() => updateCf({ topN: n })}
                            className={`px-2 py-1 font-mono text-[11px] border cursor-pointer ${
                              cf.topN === n
                                ? 'bg-accent-soft border-accent font-semibold text-ink'
                                : 'bg-surface-muted border-border text-ink-muted'
                            }`}
                          >
                            {n}
                          </button>
                        ))}
                        <input
                          type="number"
                          min={1}
                          max={30}
                          value={cf.topN}
                          onChange={(e) =>
                            updateCf({ topN: Math.max(1, Math.min(30, Math.floor(Number(e.target.value) || 1))) })
                          }
                          aria-label="Custom Top N"
                          className="w-12 px-1.5 py-1 font-mono text-[11px] bg-surface-muted border border-border"
                        />
                      </div>
                    </div>

                    <div className="grid grid-cols-2 gap-1.5">
                      <div>
                        <div className="text-[11px] text-ink-muted mb-0.5">Scope</div>
                        <select
                          value={cf.topNScope}
                          onChange={(e) => updateCf({ topNScope: e.target.value as 'per_period' | 'global' })}
                          className="w-full px-1.5 py-1 text-[11px] bg-surface-muted border border-border"
                        >
                          <option value="per_period">Per-Period</option>
                          <option value="global">Global</option>
                        </select>
                      </div>
                      <div>
                        <div className="text-[11px] text-ink-muted mb-0.5">Selection</div>
                        <select
                          value={cf.selectionMode}
                          onChange={(e) =>
                            updateCf({ selectionMode: e.target.value as 'highlight' | 'isolation' })
                          }
                          className="w-full px-1.5 py-1 text-[11px] bg-surface-muted border border-border"
                        >
                          <option value="highlight">Highlight</option>
                          <option value="isolation">Isolation</option>
                        </select>
                      </div>
                    </div>

                    <div className="flex flex-wrap gap-x-3 gap-y-1.5 text-[11px]">
                      <label className="inline-flex items-center gap-1 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={cf.showHistoricalTrace}
                          onChange={(e) => updateCf({ showHistoricalTrace: e.target.checked })}
                        />
                        <span>Re-entry Trace</span>
                      </label>
                      <label className="inline-flex items-center gap-1 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={cf.showRankLabels}
                          onChange={(e) => updateCf({ showRankLabels: e.target.checked })}
                        />
                        <span>Ranks</span>
                      </label>
                      <label className="inline-flex items-center gap-1 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={cf.showEntityLabels}
                          onChange={(e) => updateCf({ showEntityLabels: e.target.checked })}
                        />
                        <span>Labels</span>
                      </label>
                      <label className="inline-flex items-center gap-1 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={cf.showMetricValues}
                          onChange={(e) => updateCf({ showMetricValues: e.target.checked })}
                        />
                        <span>Values</span>
                      </label>
                      <label className="inline-flex items-center gap-1 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={cf.showLegend}
                          onChange={(e) => updateCf({ showLegend: e.target.checked })}
                        />
                        <span>Legend</span>
                      </label>
                    </div>

                    <div className="space-y-1.5">
                      <div className="text-[11px] text-ink-muted">Header Stats</div>
                      <div className="flex flex-wrap gap-x-3 gap-y-1 text-[11px]">
                        <label className="inline-flex items-center gap-1 cursor-pointer">
                          <input
                            type="checkbox"
                            checked={cf.showHeaderTitle !== false}
                            onChange={(e) => updateCf({ showHeaderTitle: e.target.checked })}
                          />
                          <span>Show Title</span>
                        </label>
                        <label className="inline-flex items-center gap-1 cursor-pointer">
                          <input
                            type="checkbox"
                            checked={cf.showHeaderSubtitle !== false}
                            onChange={(e) => updateCf({ showHeaderSubtitle: e.target.checked })}
                          />
                          <span>Show Subtitle</span>
                        </label>
                      </div>
                      <label className="block text-[11px] text-ink-muted">
                        Header Title
                        <input
                          type="text"
                          value={cf.headerTitle ?? ''}
                          placeholder={block.config.encoding.title || block.title || 'Continuity Flow'}
                          onChange={(e) => updateCf({ headerTitle: e.target.value })}
                          className="mt-0.5 w-full px-2 py-1 text-[11px] bg-surface-muted border border-border text-ink"
                        />
                      </label>
                      <label className="block text-[11px] text-ink-muted">
                        Header Subtitle
                        <input
                          type="text"
                          value={cf.headerSubtitle ?? ''}
                          placeholder={block.config.encoding.subtitle || 'Auto-generated subtitle'}
                          onChange={(e) => updateCf({ headerSubtitle: e.target.value })}
                          className="mt-0.5 w-full px-2 py-1 text-[11px] bg-surface-muted border border-border text-ink"
                        />
                      </label>
                      <div className="flex flex-wrap gap-x-2.5 gap-y-1 text-[11px]">
                        {CONTINUITY_ALL_STATS.map((st) => {
                          const checked = cf.visibleStats.includes(st.key);
                          return (
                            <label key={st.key} className="inline-flex items-center gap-1 cursor-pointer">
                              <input
                                type="checkbox"
                                checked={checked}
                                onChange={() => {
                                  const next: ContinuityFlowStatKey[] = checked
                                    ? cf.visibleStats.filter((k) => k !== st.key)
                                    : [...cf.visibleStats, st.key];
                                  updateCf({ visibleStats: next });
                                }}
                              />
                              <span>{st.label}</span>
                            </label>
                          );
                        })}
                      </div>
                    </div>
                  </div>
                )}

                {idx === 4 && (
                  <div className="space-y-2.5">
                    <div>
                      <label className="block text-[11px] text-ink-muted mb-1">
                        Palette
                      </label>
                      <select
                        value={block.config.encoding.palette}
                        onChange={(e) => updateEncoding({ palette: e.target.value as VizPaletteId })}
                        className="w-full px-2 py-1.5 bg-surface-muted border border-border"
                      >
                        {Object.entries(VIZ_PALETTES).map(([id, pal]) => (
                          <option key={id} value={id}>
                            {pal.name}
                          </option>
                        ))}
                      </select>
                    </div>

                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[11px] text-ink-muted">Surface Override</span>
                      <div className="flex items-center gap-2">
                        <input
                          type="color"
                          value={
                            cf.surfaceColorOverride && isValidHexColor(cf.surfaceColorOverride)
                              ? cf.surfaceColorOverride
                              : '#FFFFFF'
                          }
                          onChange={(e) => updateCf({ surfaceColorOverride: e.target.value })}
                          className="h-6 w-8 border border-border cursor-pointer bg-transparent"
                        />
                        {cf.surfaceColorOverride && (
                          <button
                            type="button"
                            onClick={() => updateCf({ surfaceColorOverride: null })}
                            className="font-mono text-[11px] text-ink-muted hover:underline cursor-pointer"
                          >
                            Reset
                          </button>
                        )}
                      </div>
                    </div>

                    <div className="grid grid-cols-2 gap-2 text-[11px] font-mono">
                      <label>
                        Bar Width ({cf.geometry.barWidth}px)
                        <input
                          type="range"
                          min={12}
                          max={36}
                          value={cf.geometry.barWidth}
                          onChange={(e) => updateGeom({ barWidth: Number(e.target.value) })}
                          className="w-full"
                        />
                      </label>
                      <label>
                        Node Gap ({cf.geometry.nodeGap}px)
                        <input
                          type="range"
                          min={4}
                          max={28}
                          value={cf.geometry.nodeGap}
                          onChange={(e) => updateGeom({ nodeGap: Number(e.target.value) })}
                          className="w-full"
                        />
                      </label>
                      <label>
                        Min Height ({cf.geometry.minNodeHeight}px)
                        <input
                          type="range"
                          min={14}
                          max={42}
                          value={cf.geometry.minNodeHeight}
                          onChange={(e) => updateGeom({ minNodeHeight: Number(e.target.value) })}
                          className="w-full"
                        />
                      </label>
                      <label>
                        Ribbon ({Math.round(cf.geometry.ribbonOpacity * 100)}%)
                        <input
                          type="range"
                          min={12}
                          max={85}
                          value={Math.round(cf.geometry.ribbonOpacity * 100)}
                          onChange={(e) => updateGeom({ ribbonOpacity: Number(e.target.value) / 100 })}
                          className="w-full"
                        />
                      </label>
                      <label>
                        Trace ({Math.round(cf.geometry.traceOpacity * 100)}%)
                        <input
                          type="range"
                          min={8}
                          max={65}
                          value={Math.round(cf.geometry.traceOpacity * 100)}
                          onChange={(e) => updateGeom({ traceOpacity: Number(e.target.value) / 100 })}
                          className="w-full"
                        />
                      </label>
                      <label>
                        U-Turn Stagger ({cf.geometry.rankStagger}px)
                        <input
                          type="range"
                          min={4}
                          max={24}
                          value={cf.geometry.rankStagger}
                          onChange={(e) => updateGeom({ rankStagger: Number(e.target.value) })}
                          className="w-full"
                        />
                      </label>
                    </div>
                  </div>
                )}

                {idx === 5 && (
                  <div className="space-y-2">
                    <div className="flex items-center justify-between">
                      <span className="text-[11px] text-ink-muted">
                        Normalized Filters
                      </span>
                      <button
                        type="button"
                        onClick={addFilter}
                        className="inline-flex items-center gap-1 text-[11px] font-medium hover:underline cursor-pointer"
                      >
                        <Plus className="w-3 h-3" aria-hidden="true" />
                        <span>Add</span>
                      </button>
                    </div>
                    {block.config.query.filters.length === 0 ? (
                      <div className="text-[11px] text-ink-muted">No active filters.</div>
                    ) : (
                      <div className="space-y-1.5">
                        {block.config.query.filters.map((f) => (
                          <div key={f.id} className="grid grid-cols-12 gap-1 items-center">
                            <select
                              value={f.mode}
                              onChange={(e) =>
                                updateFilter(f.id, { mode: e.target.value as 'include' | 'exclude' })
                              }
                              className="col-span-3 px-1 py-1 text-[11px] bg-surface-muted border border-border"
                            >
                              <option value="include">Inc</option>
                              <option value="exclude">Exc</option>
                            </select>
                            <select
                              value={f.field}
                              onChange={(e) =>
                                updateFilter(f.id, { field: e.target.value as QueryFilter['field'] })
                              }
                              className="col-span-4 px-1 py-1 text-[11px] bg-surface-muted border border-border"
                            >
                              <option value="artist">Artist</option>
                              <option value="album">Album</option>
                              <option value="track">Track</option>
                              <option value="release_year">Year</option>
                              <option value="genre_main">Genre</option>
                              <option value="genre_sub">Sub-genre</option>
                              <option value="area">Area</option>
                              <option value="source">Source</option>
                              <option value="metadata_status">Metadata</option>
                            </select>
                            <input
                              type="text"
                              value={f.value}
                              placeholder="Value"
                              onChange={(e) => updateFilter(f.id, { value: e.target.value })}
                              className="col-span-4 px-1.5 py-1 text-[11px] bg-surface-muted border border-border"
                            />
                            <button
                              type="button"
                              aria-label="Remove filter"
                              onClick={() => removeFilter(f.id)}
                              className="col-span-1 flex justify-center text-ink-muted hover:text-ink cursor-pointer"
                            >
                              <Trash2 className="w-3 h-3" />
                            </button>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                )}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
};
