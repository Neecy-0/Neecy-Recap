import React, { useEffect, useRef, useState } from 'react';
import { Download, Layers, Plus, Trash2 } from 'lucide-react';
import type {
  AggregationKey,
  ContinuityFlowConfig,
  DataQueryConfig,
  DataQueryResult,
  DimensionKey,
  MetricKey,
  QueryFilter,
  SortKey,
  TimePreset,
  TransformationKey,
  VisualizationConfiguration,
  VizCategory,
  VizEncodingConfig,
  VizModelId,
  VizPaletteId,
  WorkspaceConfig,
} from '../../shared/types.ts';
import { api } from '../lib/api.ts';
import {
  DEFAULT_ENCODING_CONFIG,
  DEFAULT_QUERY_CONFIG,
  VIZ_CATALOG,
  VIZ_PALETTES,
} from '../viz/catalog.ts';
import { VisualizationRenderer } from '../viz/VisualizationRenderer.tsx';
import { exportSvgAsPng, exportSvgElement } from '../viz/exportViz.ts';
import { ContinuityFlowStudio } from '../viz/continuity/ContinuityFlowStudio.tsx';
import { createDefaultContinuityFlowConfig } from '../viz/continuity/defaults.ts';
import { getVisualizationConstraints } from '../viz/shared/responsive.ts';
import type { AppRoute } from '../components/TopBar.tsx';

interface ExplorerViewProps {
  refreshToken: number;
  onNavigate: (route: AppRoute, path?: string) => void;
  onNotify: (msg: string, tone?: 'info' | 'error') => void;
}

const CATEGORIES: VizCategory[] = [
  'Comparison',
  'Composition',
  'Distribution',
  'Temporal',
  'Relationship',
  'Hierarchy',
  'Flow',
  'Multidimensional',
];

export const ExplorerView: React.FC<ExplorerViewProps> = ({
  refreshToken,
  onNavigate,
  onNotify,
}) => {
  const [query, setQuery] = useState<DataQueryConfig>(DEFAULT_QUERY_CONFIG);
  const [model, setModel] = useState<VizModelId>('bar');
  const [encoding, setEncoding] = useState<VizEncodingConfig>(DEFAULT_ENCODING_CONFIG);
  const [continuityConfig, setContinuityConfig] = useState<ContinuityFlowConfig>(() =>
    createDefaultContinuityFlowConfig()
  );
  const [result, setResult] = useState<DataQueryResult | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [workspaces, setWorkspaces] = useState<WorkspaceConfig[]>([]);
  const [showTransferModal, setShowTransferModal] = useState(false);
  const [targetWorkspaceId, setTargetWorkspaceId] = useState<string>('__new__');
  const [newWorkspaceName, setNewWorkspaceName] = useState('Listening Study');
  const [transferring, setTransferring] = useState(false);

  const svgRef = useRef<SVGSVGElement | null>(null);

  useEffect(() => {
    if (model === 'continuity_flow') {
      // Continuity Flow Studio manages its own cached normalized dataset queries.
      return;
    }
    let active = true;
    setLoading(true);
    setError(null);
    api
      .runQuery(query)
      .then((res) => {
        if (active) {
          setResult(res);
          setLoading(false);
        }
      })
      .catch((err) => {
        if (active) {
          setError(err.message || 'Query execution failed');
          setLoading(false);
        }
      });
    return () => {
      active = false;
    };
  }, [query, refreshToken, model]);

  const openTransferDialog = async () => {
    try {
      const { workspaces: list } = await api.listWorkspaces();
      setWorkspaces(list);
      setTargetWorkspaceId(list[0]?.id ?? '__new__');
    } catch {
      setWorkspaces([]);
      setTargetWorkspaceId('__new__');
    }
    setShowTransferModal(true);
  };

  const handleAddToWorkbench = async () => {
    setTransferring(true);
    try {
      const vizConfig: VisualizationConfiguration = {
        schemaVersion: model === 'continuity_flow' ? 2 : 1,
        model,
        query: JSON.parse(JSON.stringify(query)),
        encoding: JSON.parse(JSON.stringify(encoding)),
        ...(model === 'continuity_flow'
          ? { continuityFlow: JSON.parse(JSON.stringify(continuityConfig)) }
          : {}),
      };

      const mins = getVisualizationConstraints(model);
      const isPortraitFlow = model === 'continuity_flow';
      const newBlock = {
        id: crypto.randomUUID ? crypto.randomUUID() : `blk-${Date.now()}`,
        kind: 'visualization' as const,
        title: encoding.title || (isPortraitFlow ? 'Continuity Flow' : 'Explorer Visualization'),
        x: 40,
        y: 40,
        width: isPortraitFlow ? Math.max(460, mins.minWidth) : Math.max(560, mins.minWidth),
        height: isPortraitFlow ? Math.max(760, mins.minHeight) : Math.max(380, mins.minHeight),
        zIndex: 1,
        groupId: null,
        config: vizConfig,
      };

      let finalWsId = targetWorkspaceId;
      if (targetWorkspaceId === '__new__') {
        const { workspace } = await api.createWorkspace({
          name: newWorkspaceName.trim() || 'Listening Study',
          blocks: [newBlock],
        });
        finalWsId = workspace.id;
      } else {
        const { workspace } = await api.getWorkspace(targetWorkspaceId);
        const offset = (workspace.blocks.length % 5) * 32;
        const maxZ = workspace.blocks.reduce((m, b) => Math.max(m, b.zIndex), 0);
        const placed = {
          ...newBlock,
          x: 40 + offset,
          y: 40 + offset,
          zIndex: maxZ + 1,
        };
        await api.saveWorkspace(workspace.id, {
          name: workspace.name,
          expectedVersion: workspace.version,
          canvas: workspace.canvas,
          blocks: [...workspace.blocks, placed],
        });
      }

      setShowTransferModal(false);
      onNotify('Visualization configuration copied to Workbench.');
      onNavigate('workbench', `/workbench/${finalWsId}`);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Failed to transfer block', 'error');
    } finally {
      setTransferring(false);
    }
  };

  const addFilter = () => {
    const f: QueryFilter = {
      id: `flt-${Date.now()}`,
      mode: 'include',
      field: 'artist',
      value: '',
    };
    setQuery((prev) => ({ ...prev, filters: [...prev.filters, f] }));
  };

  const updateFilter = (id: string, patch: Partial<QueryFilter>) => {
    setQuery((prev) => ({
      ...prev,
      filters: prev.filters.map((f) => (f.id === id ? { ...f, ...patch } : f)),
    }));
  };

  const removeFilter = (id: string) => {
    setQuery((prev) => ({
      ...prev,
      filters: prev.filters.filter((f) => f.id !== id),
    }));
  };

  const activeModelSpec = VIZ_CATALOG.find((m) => m.id === model) || VIZ_CATALOG[0];

  return (
    <main className="w-full max-w-[1440px] mx-auto px-4 md:px-8 py-6 bg-[#FCF1D0] dark:bg-[#121212]">
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Left Configuration Panel */}
        <aside className="lg:col-span-4 bg-[#FFFFFF] dark:bg-[#1A1A18] border border-[#DDDCD5] dark:border-[#333330] divide-y divide-[#DDDCD5] dark:divide-[#333330]">
          <div className="p-5">
            <h1 className="font-display text-lg font-bold text-[#111111] dark:text-[#E1DCC9]">Data Explorer</h1>
            <p className="mt-1 text-xs text-[#5C5C58] dark:text-[#A1A19A]">
              Configure dimensions, metrics, transformations, and visual models independently from Workbench.
            </p>
          </div>

          {/* Time Scope (hidden when Continuity Flow Studio manages multi-period windows) */}
          {model !== 'continuity_flow' && (
          <div className="p-5 space-y-3">
            <label className="block text-xs font-mono font-semibold text-[#111111] dark:text-[#E1DCC9]">
              Time Scope
            </label>
            <div className="grid grid-cols-4 gap-1.5">
              {(['1d', '3d', '5d', '7d', '30d', '12m', 'all', 'custom'] as TimePreset[]).map((p) => (
                <button
                  key={p}
                  type="button"
                  onClick={() => setQuery((prev) => ({ ...prev, timeScope: { ...prev.timeScope, preset: p } }))}
                  className={`py-1.5 text-xs font-mono border cursor-pointer transition-colors ${
                    query.timeScope.preset === p
                      ? 'bg-[#FFE8A3] dark:bg-[#3D3519] border-[#111111] dark:border-[#FFE8A3] font-semibold text-[#111111] dark:text-[#FFE8A3]'
                      : 'bg-[#F5F4EF] dark:bg-[#181816] border-[#DDDCD5] dark:border-[#333330] text-[#5C5C58] dark:text-[#A1A19A] hover:text-[#111111] dark:hover:text-[#E1DCC9]'
                  }`}
                >
                  {p.toUpperCase()}
                </button>
              ))}
            </div>
            {query.timeScope.preset === 'custom' && (
              <div className="grid grid-cols-2 gap-2 pt-1">
                <input
                  type="date"
                  value={query.timeScope.startDate || ''}
                  onChange={(e) =>
                    setQuery((prev) => ({
                      ...prev,
                      timeScope: { ...prev.timeScope, startDate: e.target.value },
                    }))
                  }
                  className="px-2 py-1.5 text-xs font-mono bg-[#F5F4EF] dark:bg-[#181816] border border-[#DDDCD5] dark:border-[#333330] text-[#111111] dark:text-[#E1DCC9]"
                />
                <input
                  type="date"
                  value={query.timeScope.endDate || ''}
                  onChange={(e) =>
                    setQuery((prev) => ({
                      ...prev,
                      timeScope: { ...prev.timeScope, endDate: e.target.value },
                    }))
                  }
                  className="px-2 py-1.5 text-xs font-mono bg-[#F5F4EF] dark:bg-[#181816] border border-[#DDDCD5] dark:border-[#333330] text-[#111111] dark:text-[#E1DCC9]"
                />
              </div>
            )}
          </div>
          )}

          {/* Dimensions & Metrics (hidden when Continuity Flow Studio manages them) */}
          {model !== 'continuity_flow' && (
          <div className="p-5 space-y-4">
            <div>
              <label htmlFor="exp-dim" className="block text-xs font-mono font-semibold text-[#111111] dark:text-[#E1DCC9] mb-1.5">
                Primary Dimension
              </label>
              <select
                id="exp-dim"
                value={query.dimension}
                onChange={(e) => setQuery((prev) => ({ ...prev, dimension: e.target.value as DimensionKey }))}
                className="w-full px-3 py-2 text-xs bg-[#F5F4EF] dark:bg-[#181816] border border-[#DDDCD5] dark:border-[#333330] text-[#111111] dark:text-[#E1DCC9]"
              >
                <option value="artist">Artist</option>
                <option value="album">Album</option>
                <option value="track">Track</option>
                <option value="release_year">Release Year</option>
                <option value="release_decade">Release Decade</option>
                <option value="genre_main">Genre (Main)</option>
                <option value="genre_sub">Genre (Sub)</option>
                <option value="area">Area</option>
                <option value="time_day">Time (Day)</option>
                <option value="time_hour">Time (Hour)</option>
                <option value="time_week">Time (Week)</option>
                <option value="time_month">Time (Month)</option>
                <option value="time_year">Time (Year)</option>
                <option value="time_decade">Time (Decade)</option>
                <option value="source">Source</option>
                <option value="metadata_status">Metadata Status</option>
              </select>
            </div>

            <div>
              <label htmlFor="exp-sec-dim" className="block text-xs font-mono font-semibold text-[#111111] dark:text-[#E1DCC9] mb-1.5">
                Secondary Dimension (Flow / Relationship / Hierarchy)
              </label>
              <select
                id="exp-sec-dim"
                value={query.secondaryDimension || 'album'}
                onChange={(e) =>
                  setQuery((prev) => ({ ...prev, secondaryDimension: e.target.value as DimensionKey }))
                }
                className="w-full px-3 py-2 text-xs bg-[#F5F4EF] dark:bg-[#181816] border border-[#DDDCD5] dark:border-[#333330] text-[#111111] dark:text-[#E1DCC9]"
              >
                <option value="album">Album</option>
                <option value="artist">Artist</option>
                <option value="track">Track</option>
                <option value="genre_main">Genre (Main)</option>
                <option value="genre_sub">Genre (Sub)</option>
                <option value="area">Area</option>
                <option value="release_year">Release Year</option>
                <option value="release_decade">Release Decade</option>
                <option value="time_hour">Time (Hour)</option>
                <option value="time_year">Time (Year)</option>
                <option value="time_decade">Time (Decade)</option>
                <option value="source">Source</option>
                <option value="metadata_status">Metadata Status</option>
              </select>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label htmlFor="exp-metric" className="block text-xs font-mono font-semibold text-[#111111] dark:text-[#E1DCC9] mb-1.5">
                  Metric
                </label>
                <select
                  id="exp-metric"
                  value={query.metric}
                  onChange={(e) => setQuery((prev) => ({ ...prev, metric: e.target.value as MetricKey }))}
                  className="w-full px-2.5 py-2 text-xs bg-[#F5F4EF] dark:bg-[#181816] border border-[#DDDCD5] dark:border-[#333330] text-[#111111] dark:text-[#E1DCC9]"
                >
                  <option value="total_scrobbles">Total Scrobbles</option>
                  <option value="unique_artists">Unique Artists</option>
                  <option value="unique_albums">Unique Albums</option>
                  <option value="unique_tracks">Unique Tracks</option>
                  <option value="unique_genres">Unique Genres</option>
                  <option value="unique_areas">Unique Areas</option>
                  <option value="listening_days">Listening Days</option>
                  <option value="listening_frequency">Plays / Active Day</option>
                  <option value="share_percent">Share (%)</option>
                  <option value="avg_release_year">Avg Release Year</option>
                  <option value="decade">Decade (Release Era)</option>
                </select>
              </div>

              <div>
                <label htmlFor="exp-agg" className="block text-xs font-mono font-semibold text-[#111111] dark:text-[#E1DCC9] mb-1.5">
                  Aggregation
                </label>
                <select
                  id="exp-agg"
                  value={query.aggregation}
                  onChange={(e) => setQuery((prev) => ({ ...prev, aggregation: e.target.value as AggregationKey }))}
                  className="w-full px-2.5 py-2 text-xs bg-[#F5F4EF] dark:bg-[#181816] border border-[#DDDCD5] dark:border-[#333330] text-[#111111] dark:text-[#E1DCC9]"
                >
                  <option value="count">Count</option>
                  <option value="distinct_count">Distinct Count</option>
                  <option value="sum">Sum</option>
                  <option value="avg">Average / Day</option>
                  <option value="median">Median / Day</option>
                  <option value="min">Min / Day</option>
                  <option value="max">Max / Day</option>
                </select>
              </div>
            </div>

            <div className="grid grid-cols-3 gap-2">
              <div>
                <label htmlFor="exp-trans" className="block text-[11px] font-mono text-[#5C5C58] dark:text-[#A1A19A] mb-1">
                  Transform
                </label>
                <select
                  id="exp-trans"
                  value={query.transformation}
                  onChange={(e) =>
                    setQuery((prev) => ({ ...prev, transformation: e.target.value as TransformationKey }))
                  }
                  className="w-full px-2 py-1.5 text-xs bg-[#F5F4EF] dark:bg-[#181816] border border-[#DDDCD5] dark:border-[#333330] text-[#111111] dark:text-[#E1DCC9]"
                >
                  <option value="none">None</option>
                  <option value="share_percent">Share (%)</option>
                  <option value="cumulative">Cumulative</option>
                  <option value="difference">Difference</option>
                  <option value="moving_average">Moving Avg (3)</option>
                  <option value="rank">Rank</option>
                </select>
              </div>

              <div>
                <label htmlFor="exp-sort" className="block text-[11px] font-mono text-[#5C5C58] dark:text-[#A1A19A] mb-1">
                  Sort
                </label>
                <select
                  id="exp-sort"
                  value={query.sortBy}
                  onChange={(e) => setQuery((prev) => ({ ...prev, sortBy: e.target.value as SortKey }))}
                  className="w-full px-2 py-1.5 text-xs bg-[#F5F4EF] dark:bg-[#181816] border border-[#DDDCD5] dark:border-[#333330] text-[#111111] dark:text-[#E1DCC9]"
                >
                  <option value="value_desc">Value Desc</option>
                  <option value="value_asc">Value Asc</option>
                  <option value="chronological">Chronological</option>
                  <option value="label_asc">Label A-Z</option>
                  <option value="label_desc">Label Z-A</option>
                </select>
              </div>

              <div>
                <label htmlFor="exp-limit" className="block text-[11px] font-mono text-[#5C5C58] dark:text-[#A1A19A] mb-1">
                  Top N
                </label>
                <input
                  id="exp-limit"
                  type="number"
                  min={0}
                  max={100}
                  value={query.limit}
                  onChange={(e) => setQuery((prev) => ({ ...prev, limit: Number(e.target.value) || 0 }))}
                  className="w-full px-2 py-1.5 text-xs font-mono bg-[#F5F4EF] dark:bg-[#181816] border border-[#DDDCD5] dark:border-[#333330] text-[#111111] dark:text-[#E1DCC9]"
                />
              </div>
            </div>
          </div>
          )}

          {/* Filters */}
          <div className="p-5 space-y-3">
            <div className="flex items-center justify-between">
              <span className="text-xs font-mono font-semibold text-[#111111] dark:text-[#E1DCC9]">Filters</span>
              <button
                type="button"
                onClick={addFilter}
                className="inline-flex items-center gap-1 text-xs font-medium text-[#111111] dark:text-[#E1DCC9] hover:underline cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" aria-hidden="true" />
                <span>Add Filter</span>
              </button>
            </div>

            {query.filters.length === 0 ? (
              <p className="text-xs text-[#5C5C58] dark:text-[#A1A19A]">No active filters applied.</p>
            ) : (
              <div className="space-y-2">
                {query.filters.map((f) => (
                  <div key={f.id} className="grid grid-cols-12 gap-1.5 items-center">
                    <select
                      value={f.mode}
                      onChange={(e) => updateFilter(f.id, { mode: e.target.value as 'include' | 'exclude' })}
                      className="col-span-3 px-1.5 py-1.5 text-[11px] bg-[#F5F4EF] dark:bg-[#181816] border border-[#DDDCD5] dark:border-[#333330] text-[#111111] dark:text-[#E1DCC9]"
                    >
                      <option value="include">Include</option>
                      <option value="exclude">Exclude</option>
                    </select>
                    <select
                      value={f.field}
                      onChange={(e) => updateFilter(f.id, { field: e.target.value as QueryFilter['field'] })}
                      className="col-span-3 px-1.5 py-1.5 text-[11px] bg-[#F5F4EF] dark:bg-[#181816] border border-[#DDDCD5] dark:border-[#333330] text-[#111111] dark:text-[#E1DCC9]"
                    >
                      <option value="artist">Artist</option>
                      <option value="album">Album</option>
                      <option value="track">Track</option>
                      <option value="release_year">Release Year</option>
                      <option value="genre_main">Genre (Main)</option>
                      <option value="genre_sub">Genre (Sub)</option>
                      <option value="area">Area</option>
                      <option value="source">Source</option>
                      <option value="metadata_status">Metadata</option>
                    </select>
                    <input
                      type="text"
                      value={f.value}
                      placeholder="Value..."
                      onChange={(e) => updateFilter(f.id, { value: e.target.value })}
                      className="col-span-5 px-2 py-1.5 text-xs bg-[#F5F4EF] dark:bg-[#181816] border border-[#DDDCD5] dark:border-[#333330] text-[#111111] dark:text-[#E1DCC9] placeholder:text-[#5C5C58] dark:placeholder:text-[#A1A19A]"
                    />
                    <button
                      type="button"
                      onClick={() => removeFilter(f.id)}
                      aria-label="Remove filter"
                      className="col-span-1 flex justify-center text-[#5C5C58] dark:text-[#A1A19A] hover:text-[#111111] dark:hover:text-[#E1DCC9] cursor-pointer"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Open Visualization Catalog */}
          <div className="p-5 space-y-3">
            <div className="flex items-baseline justify-between">
              <span className="text-xs font-mono font-semibold text-[#111111] dark:text-[#E1DCC9]">
                Visualization Catalog ({VIZ_CATALOG.length} Models)
              </span>
            </div>

            <div className="space-y-3 max-h-[300px] overflow-y-auto pr-1">
              {CATEGORIES.map((cat) => {
                const models = VIZ_CATALOG.filter((m) => m.categories.includes(cat));
                return (
                  <div key={cat} className="space-y-1">
                    <div className="text-[11px] font-mono text-[#5C5C58] dark:text-[#A1A19A]">{cat}</div>
                    <div className="flex flex-wrap gap-1.5">
                      {models.map((m) => (
                        <button
                          key={`${cat}-${m.id}`}
                          type="button"
                          onClick={() => {
                            setModel(m.id);
                            if (m.id === 'calendar_heatmap' || m.id === 'line' || m.id === 'area') {
                              setQuery((prev) => ({
                                ...prev,
                                dimension: 'time_day',
                                sortBy: 'chronological',
                              }));
                            }
                          }}
                          className={`px-2.5 py-1 text-xs border cursor-pointer transition-colors whitespace-nowrap ${
                            model === m.id
                              ? 'bg-[#FFE8A3] dark:bg-[#3D3519] border-[#111111] dark:border-[#FFE8A3] font-semibold text-[#111111] dark:text-[#FFE8A3]'
                              : 'bg-[#F5F4EF] dark:bg-[#181816] border-[#DDDCD5] dark:border-[#333330] text-[#5C5C58] dark:text-[#A1A19A] hover:text-[#111111] dark:hover:text-[#E1DCC9]'
                          }`}
                        >
                          {m.name}
                        </button>
                      ))}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          {/* Visual Encoding */}
          <div className="p-5 space-y-3">
            <span className="block text-xs font-mono font-semibold text-[#111111] dark:text-[#E1DCC9]">
              {model === 'continuity_flow' ? 'Title & Palette' : 'Visual Encoding & Labels'}
            </span>

            {model === 'continuity_flow' && (
              <p className="text-[11px] text-[#5C5C58] dark:text-[#A1A19A]">
                All Continuity Flow dimensions, multi-period windows, Top N, re-entry traces, geometry, and Snapshot settings are configured in the Studio panel on the right.
              </p>
            )}

            <input
              type="text"
              value={encoding.title}
              onChange={(e) => setEncoding((prev) => ({ ...prev, title: e.target.value }))}
              placeholder={model === 'continuity_flow' ? 'Continuity Flow' : 'Chart title'}
              className="w-full px-2.5 py-1.5 text-xs bg-[#F5F4EF] dark:bg-[#181816] border border-[#DDDCD5] dark:border-[#333330] text-[#111111] dark:text-[#E1DCC9] placeholder:text-[#5C5C58] dark:placeholder:text-[#A1A19A]"
            />

            <div className={model === 'continuity_flow' ? '' : 'grid grid-cols-2 gap-2'}>
              <select
                value={encoding.palette}
                onChange={(e) => setEncoding((prev) => ({ ...prev, palette: e.target.value as VizPaletteId }))}
                aria-label="Palette"
                className="w-full px-2 py-1.5 text-xs bg-[#F5F4EF] dark:bg-[#181816] border border-[#DDDCD5] dark:border-[#333330] text-[#111111] dark:text-[#E1DCC9]"
              >
                {Object.entries(VIZ_PALETTES).map(([id, pal]) => (
                  <option key={id} value={id}>
                    {pal.name}
                  </option>
                ))}
              </select>

              {model !== 'continuity_flow' && (
                <select
                  value={encoding.scaleType}
                  onChange={(e) =>
                    setEncoding((prev) => ({ ...prev, scaleType: e.target.value as 'linear' | 'log' }))
                  }
                  aria-label="Scale type"
                  className="px-2 py-1.5 text-xs bg-[#F5F4EF] dark:bg-[#181816] border border-[#DDDCD5] dark:border-[#333330] text-[#111111] dark:text-[#E1DCC9]"
                >
                  <option value="linear">Linear Scale</option>
                  <option value="log">Logarithmic Scale</option>
                </select>
              )}
            </div>

            {model !== 'continuity_flow' && (
            <div className="flex flex-wrap gap-x-4 gap-y-2 text-xs text-[#111111] dark:text-[#E1DCC9]">
              <label className="inline-flex items-center gap-1.5 cursor-pointer">
                <input
                  type="checkbox"
                  checked={encoding.showGrid}
                  onChange={(e) => setEncoding((prev) => ({ ...prev, showGrid: e.target.checked }))}
                />
                <span>Grid</span>
              </label>
              <label className="inline-flex items-center gap-1.5 cursor-pointer">
                <input
                  type="checkbox"
                  checked={encoding.showLabels}
                  onChange={(e) => setEncoding((prev) => ({ ...prev, showLabels: e.target.checked }))}
                />
                <span>Labels</span>
              </label>
              <label className="inline-flex items-center gap-1.5 cursor-pointer">
                <input
                  type="checkbox"
                  checked={encoding.showLegend}
                  onChange={(e) => setEncoding((prev) => ({ ...prev, showLegend: e.target.checked }))}
                />
                <span>Legend</span>
              </label>
              <label className="inline-flex items-center gap-1.5 cursor-pointer">
                <input
                  type="checkbox"
                  checked={encoding.showReferenceLine}
                  onChange={(e) => setEncoding((prev) => ({ ...prev, showReferenceLine: e.target.checked }))}
                />
                <span>Reference Line</span>
              </label>
            </div>
            )}
          </div>
        </aside>

        {/* Right Exploration Area */}
        <section className="lg:col-span-8 space-y-6">
          {model === 'continuity_flow' ? (
            <ContinuityFlowStudio
              config={continuityConfig}
              onChangeConfig={setContinuityConfig}
              paletteId={encoding.palette}
              onChangePalette={(next) => setEncoding((prev) => ({ ...prev, palette: next }))}
              title={encoding.title === 'Top Artists by Scrobbles' ? 'Continuity Flow' : encoding.title}
              subtitle={
                encoding.subtitle === 'Normalized listening events in scope'
                  ? undefined
                  : encoding.subtitle
              }
              filters={query.filters}
              refreshToken={refreshToken}
              onAddToWorkbench={(snapshotCfg) => {
                setContinuityConfig(snapshotCfg);
                void openTransferDialog();
              }}
              onNotify={onNotify}
            />
          ) : (
            <div className="bg-[#FFFFFF] dark:bg-[#1A1A18] border border-[#DDDCD5] dark:border-[#333330] p-6 space-y-4">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-4 border-b border-[#DDDCD5] dark:border-[#333330]">
                <div>
                  <h2 className="font-display text-xl font-bold text-[#111111] dark:text-[#E1DCC9]">
                    {encoding.title || activeModelSpec.name}
                  </h2>
                  <p className="text-xs text-[#5C5C58] dark:text-[#A1A19A] mt-0.5">
                    {activeModelSpec.name} · {activeModelSpec.description}
                  </p>
                </div>

                <div className="flex flex-wrap items-center gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={() => exportSvgElement(svgRef.current, `neecap-${model}`)}
                    className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium border border-[#DDDCD5] dark:border-[#333330] bg-[#FFFFFF] dark:bg-[#181816] text-[#111111] dark:text-[#E1DCC9] hover:bg-[#F5F4EF] dark:hover:bg-[#262623] cursor-pointer whitespace-nowrap"
                  >
                    <Download className="w-3.5 h-3.5" aria-hidden="true" />
                    <span>SVG</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => exportSvgAsPng(svgRef.current, `neecap-${model}`)}
                    className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium border border-[#DDDCD5] dark:border-[#333330] bg-[#FFFFFF] dark:bg-[#181816] text-[#111111] dark:text-[#E1DCC9] hover:bg-[#F5F4EF] dark:hover:bg-[#262623] cursor-pointer whitespace-nowrap"
                  >
                    <Download className="w-3.5 h-3.5" aria-hidden="true" />
                    <span>PNG</span>
                  </button>
                  <button
                    type="button"
                    onClick={openTransferDialog}
                    className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold bg-[#111111] dark:bg-[#E1DCC9] text-[#FFFFFF] dark:text-[#121212] hover:bg-[#2F2F2D] dark:hover:bg-[#FFFFFF] cursor-pointer whitespace-nowrap"
                  >
                    <Layers className="w-3.5 h-3.5" aria-hidden="true" />
                    <span>Add to Workbench</span>
                  </button>
                </div>
              </div>

              <VisualizationRenderer
                model={model}
                query={query}
                encoding={encoding}
                result={result}
                loading={loading}
                error={error}
                svgRef={svgRef}
              />

              {result && (
                <div className="pt-3 border-t border-[#DDDCD5] dark:border-[#333330] flex flex-wrap items-center justify-between gap-2 text-[11px] font-mono text-[#5C5C58] dark:text-[#A1A19A]">
                  <span>
                    Matched: {result.summary.matchedScrobbles} / {result.summary.totalScrobbles} scrobbles · Zero buckets:{' '}
                    {result.summary.zeroCount} · Unavailable metadata: {result.summary.unavailableCount}
                  </span>
                  <span>{result.summary.integrityNote}</span>
                </div>
              )}
            </div>
          )}

          {/* Underlying Data Engine Output Table */}
          {model !== 'continuity_flow' && result && result.rows.length > 0 && (
            <div className="bg-[#FFFFFF] dark:bg-[#1A1A18] border border-[#DDDCD5] dark:border-[#333330]">
              <div className="px-6 py-3.5 border-b border-[#DDDCD5] dark:border-[#333330] flex items-center justify-between">
                <h3 className="font-display text-sm font-bold text-[#111111] dark:text-[#E1DCC9]">
                  Data Engine Output ({result.rows.length} rows)
                </h3>
                <span className="text-xs font-mono text-[#5C5C58] dark:text-[#A1A19A]">
                  {result.summary.dateRange?.start} to {result.summary.dateRange?.end}
                </span>
              </div>
              <div className="overflow-x-auto max-h-[300px] overflow-y-auto">
                <table className="w-full text-left border-collapse">
                  <thead className="sticky top-0 bg-[#F5F4EF] dark:bg-[#181816] border-b border-[#DDDCD5] dark:border-[#333330] text-[11px] font-mono text-[#5C5C58] dark:text-[#A1A19A]">
                    <tr>
                      <th className="py-2 px-6 font-medium">Bucket</th>
                      <th className="py-2 px-4 font-medium text-right">Value</th>
                      <th className="py-2 px-4 font-medium text-right">Raw Events</th>
                      <th className="py-2 px-4 font-medium text-right">Share</th>
                      <th className="py-2 px-6 font-medium text-right">State</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#ECEBE4] dark:divide-[#2A2A27] text-xs">
                    {result.rows.map((r) => (
                      <tr key={r.key} className="hover:bg-[#FFE8A3]/40 dark:hover:bg-[#3D3519]/45">
                        <td className="py-2 px-6 font-medium text-[#111111] dark:text-[#E1DCC9]">{r.label}</td>
                        <td className="py-2 px-4 text-right font-mono tabular-nums text-[#111111] dark:text-[#E1DCC9]">
                          {r.value}
                        </td>
                        <td className="py-2 px-4 text-right font-mono tabular-nums text-[#5C5C58] dark:text-[#A1A19A]">
                          {r.rawCount}
                        </td>
                        <td className="py-2 px-4 text-right font-mono tabular-nums text-[#5C5C58] dark:text-[#A1A19A]">
                          {r.share}%
                        </td>
                        <td className="py-2 px-6 text-right font-mono text-[#5C5C58] dark:text-[#A1A19A]">
                          {r.isMissing ? 'Missing' : r.isZero ? 'Zero' : 'Active'}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </section>
      </div>

      {/* Add to Workbench Modal */}
      {showTransferModal && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Add visualization to Workbench"
          className="fixed inset-0 z-50 bg-[#111111]/40 dark:bg-[#000000]/65 flex items-center justify-center p-4"
        >
          <div className="w-full max-w-md bg-[#FFFFFF] dark:bg-[#1A1A18] border border-[#111111] dark:border-[#333330] p-6 space-y-5">
            <div>
              <h2 className="font-display text-lg font-bold text-[#111111] dark:text-[#E1DCC9]">Add to Workbench</h2>
              <p className="mt-1 text-xs text-[#5C5C58] dark:text-[#A1A19A]">
                Transfers an independent copy of this visualization configuration. Future Explorer edits will not mutate the saved block.
              </p>
            </div>

            <div className="space-y-3">
              <label className="block text-xs font-mono font-semibold text-[#111111] dark:text-[#E1DCC9]">
                Target Workspace
              </label>
              <select
                value={targetWorkspaceId}
                onChange={(e) => setTargetWorkspaceId(e.target.value)}
                className="w-full px-3 py-2 text-sm bg-[#F5F4EF] dark:bg-[#181816] border border-[#DDDCD5] dark:border-[#333330] text-[#111111] dark:text-[#E1DCC9]"
              >
                {workspaces.map((ws) => (
                  <option key={ws.id} value={ws.id}>
                    {ws.name} ({ws.blocks.length} blocks)
                  </option>
                ))}
                <option value="__new__">+ Create New Blank Workspace</option>
              </select>

              {targetWorkspaceId === '__new__' && (
                <input
                  type="text"
                  value={newWorkspaceName}
                  onChange={(e) => setNewWorkspaceName(e.target.value)}
                  placeholder="Workspace name"
                  className="w-full px-3 py-2 text-sm bg-[#F5F4EF] dark:bg-[#181816] border border-[#DDDCD5] dark:border-[#333330] text-[#111111] dark:text-[#E1DCC9] placeholder:text-[#5C5C58] dark:placeholder:text-[#A1A19A]"
                />
              )}
            </div>

            <div className="flex items-center justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setShowTransferModal(false)}
                className="px-4 py-2 text-xs font-medium border border-[#DDDCD5] dark:border-[#333330] text-[#111111] dark:text-[#E1DCC9] hover:bg-[#F5F4EF] dark:hover:bg-[#262623] cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={transferring}
                onClick={handleAddToWorkbench}
                className="px-4 py-2 text-xs font-semibold bg-[#111111] dark:bg-[#E1DCC9] text-[#FFFFFF] dark:text-[#121212] hover:bg-[#2F2F2D] dark:hover:bg-[#FFFFFF] cursor-pointer disabled:opacity-60"
              >
                {transferring ? 'Transferring...' : 'Transfer Block'}
              </button>
            </div>
          </div>
        </div>
      )}
    </main>
  );
};
