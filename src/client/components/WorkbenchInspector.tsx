import React, { useEffect, useRef, useState } from 'react';
import {
  AlignCenterHorizontal,
  AlignCenterVertical,
  AlignEndHorizontal,
  AlignEndVertical,
  AlignStartHorizontal,
  AlignStartVertical,
  ArrowDown,
  ArrowUp,
  ChevronDown,
  ChevronUp,
  Copy,
  Group,
  Trash2,
  Ungroup,
} from 'lucide-react';
import type {
  AggregationKey,
  DimensionKey,
  EditorialBlock,
  MetricKey,
  SortKey,
  TimePreset,
  TransformationKey,
  VisualizationBlock,
  VizModelId,
  VizPaletteId,
  WorkspaceBlock,
  WorkspaceConfig,
} from '../../shared/types.ts';
import { VIZ_CATALOG, VIZ_PALETTES, getEncodingSupport } from '../viz/catalog.ts';
import {
  clampBlockDimensionsToCanvas,
  EDITORIAL_MIN_DIMENSIONS,
  getVisualizationConstraints,
} from '../viz/shared/responsive.ts';
import { createDefaultContinuityFlowConfig } from '../viz/continuity/defaults.ts';
import { ContinuityFlowInspectorSection } from './ContinuityFlowInspectorSection.tsx';
import { normalizeWorkspaceGuides } from '../../shared/guides.ts';

interface FreeNumberInputProps {
  value: number;
  min?: number;
  max?: number;
  step?: number;
  allowDecimal?: boolean;
  disabled?: boolean;
  className?: string;
  onCommit: (val: number) => void;
}

const FreeNumberInput: React.FC<FreeNumberInputProps> = ({
  value,
  min,
  max,
  step,
  allowDecimal = false,
  disabled = false,
  className = '',
  onCommit,
}) => {
  const [draft, setDraft] = useState<string>(String(value));
  const [focused, setFocused] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const draftRef = useRef<string>(String(value));
  const committedRef = useRef<number>(value);
  draftRef.current = draft;

  useEffect(() => {
    if (!focused) {
      setDraft(String(value));
    }
  }, [value, focused]);

  const clamp = (n: number) => {
    let out = n;
    if (min !== undefined) out = Math.max(min, out);
    if (max !== undefined) out = Math.min(max, out);
    return out;
  };

  const normalize = (n: number) => {
    const decimals = allowDecimal || (step !== undefined && step < 1);
    return clamp(decimals ? Number(n.toFixed(2)) : Math.round(n));
  };

  const stepSize = step ?? 1;

  const applyStep = (direction: 1 | -1) => {
    if (disabled) return;
    const parsedDraft = Number(draftRef.current);
    const base =
      draftRef.current.trim() !== '' && Number.isFinite(parsedDraft)
        ? parsedDraft
        : committedRef.current;
    const next = normalize(base + direction * stepSize);
    committedRef.current = next;
    setDraft(String(next));
    if (next !== value) onCommit(next);
  };

  const applyStepRef = useRef(applyStep);
  applyStepRef.current = applyStep;

  useEffect(() => {
    const el = inputRef.current;
    if (!el || disabled) return;
    const onWheel = (e: WheelEvent) => {
      if (e.deltaY === 0) return;
      e.preventDefault();
      e.stopPropagation();
      applyStepRef.current(e.deltaY < 0 ? 1 : -1);
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [disabled]);

  const hasFullWidth = className.includes('w-full');

  return (
    <div className={`relative inline-flex items-stretch ${hasFullWidth ? 'w-full' : ''}`}>
      <input
        ref={inputRef}
        type="text"
        inputMode={allowDecimal ? 'decimal' : 'numeric'}
        disabled={disabled}
        value={draft}
        onFocus={() => setFocused(true)}
        onChange={(e) => {
          const next = e.target.value;
          // Allow empty, minus sign, or valid partial numeric input without fighting cursor
          const pattern = allowDecimal ? /^-?\d*\.?\d*$/ : /^-?\d*$/;
          if (!pattern.test(next)) return;
          setDraft(next);
          if (next !== '' && next !== '-' && next !== '.' && next !== '-.') {
            const parsed = Number(next);
            if (Number.isFinite(parsed)) {
              committedRef.current = parsed;
              if ((min === undefined || parsed >= min) && (max === undefined || parsed <= max)) {
                onCommit(parsed);
              }
            }
          }
        }}
        onBlur={() => {
          setFocused(false);
          const parsed = Number(draft);
          if (draft.trim() === '' || !Number.isFinite(parsed)) {
            setDraft(String(value));
            committedRef.current = value;
            return;
          }
          const finalVal = normalize(parsed);
          committedRef.current = finalVal;
          setDraft(String(finalVal));
          if (finalVal !== value) {
            onCommit(finalVal);
          }
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            (e.currentTarget as HTMLInputElement).blur();
          } else if (e.key === 'ArrowUp') {
            e.preventDefault();
            applyStep(1);
          } else if (e.key === 'ArrowDown') {
            e.preventDefault();
            applyStep(-1);
          }
        }}
        className={className}
        style={{ paddingRight: 18 }}
      />
      <span className="absolute right-0 top-0 bottom-0 w-[16px] flex flex-col border-l border-border select-none">
        <button
          type="button"
          tabIndex={-1}
          aria-label="Increase value"
          disabled={disabled}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => applyStep(1)}
          className="flex-1 flex items-center justify-center text-ink-muted hover:bg-accent-soft hover:text-ink dark:hover:text-accent-ink disabled:opacity-40 cursor-pointer"
        >
          <ChevronUp className="w-2.5 h-2.5" />
        </button>
        <button
          type="button"
          tabIndex={-1}
          aria-label="Decrease value"
          disabled={disabled}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => applyStep(-1)}
          className="flex-1 flex items-center justify-center text-ink-muted border-t border-border hover:bg-accent-soft hover:text-ink dark:hover:text-accent-ink disabled:opacity-40 cursor-pointer"
        >
          <ChevronDown className="w-2.5 h-2.5" />
        </button>
      </span>
    </div>
  );
};

interface WorkbenchInspectorProps {
  workspace: WorkspaceConfig;
  selectedIds: string[];
  onUpdateCanvas: (patch: Partial<WorkspaceConfig['canvas']>) => void;
  onUpdateBlock: (id: string, updater: (b: WorkspaceBlock) => WorkspaceBlock) => void;
  onDuplicateSelected: () => void;
  onDeleteSelected: () => void;
  onLayerChange: (direction: 'up' | 'down') => void;
  onAlign: (mode: 'left' | 'center' | 'right' | 'top' | 'middle' | 'bottom') => void;
  onDistribute: (axis: 'horizontal' | 'vertical') => void;
  onGroupToggle: () => void;
}

export const WorkbenchInspector: React.FC<WorkbenchInspectorProps> = ({
  workspace,
  selectedIds,
  onUpdateCanvas,
  onUpdateBlock,
  onDuplicateSelected,
  onDeleteSelected,
  onLayerChange,
  onAlign,
  onDistribute,
  onGroupToggle,
}) => {
  const [vizSection, setVizSection] = useState<number>(0);

  const selectedBlocks = workspace.blocks.filter((b) => selectedIds.includes(b.id));
  const singleBlock = selectedBlocks.length === 1 ? selectedBlocks[0] : null;
  const guides = normalizeWorkspaceGuides(workspace.canvas.guides);
  const updateGuides = (patch: Partial<typeof guides>) =>
    onUpdateCanvas({ guides: { ...guides, ...patch } });

  // Context 1: Canvas (no selection)
  if (selectedBlocks.length === 0) {
    return (
      <div className="p-4 md:p-5 space-y-5 text-[12px] leading-[16px]">
        <div className="pb-3 border-b border-border">
          <div className="font-mono text-[11px] leading-[14px] text-accent font-semibold">Inspector · Canvas</div>
          <h2 className="font-display text-[18px] leading-[22px] font-semibold tracking-[-0.01em] text-ink mt-1">
            Canvas
          </h2>
        </div>

        {Boolean(workspace.canvas.locked) && (
          <div className="px-2.5 py-1.5 bg-accent-soft border border-accent rounded-[2px] text-[11px] font-mono text-ink">
            Canvas pan, zoom, and size are locked. Visual objects remain editable.
          </div>
        )}

        <div className="space-y-3">
          <div>
            <label className="block font-mono text-[11px] text-ink-muted mb-1">Size Preset</label>
            <select
              disabled={Boolean(workspace.canvas.locked)}
              value={workspace.canvas.preset}
              onChange={(e) => {
                const p = e.target.value as WorkspaceConfig['canvas']['preset'];
                const dims: Record<string, { w: number; h: number }> = {
                  editorial_1200: { w: 1200, h: 860 },
                  a4_landscape: { w: 1123, h: 794 },
                  square_1080: { w: 1080, h: 1080 },
                  wide_1440: { w: 1440, h: 900 },
                };
                const d = dims[p];
                onUpdateCanvas({
                  preset: p,
                  ...(d ? { width: d.w, height: d.h } : {}),
                });
              }}
              className="w-full h-10 px-2.5 bg-surface-muted border border-border-strong rounded-[2px] text-[12px] text-ink disabled:opacity-50"
            >
              <option value="editorial_1200">Editorial (1200 × 860)</option>
              <option value="a4_landscape">A4 Landscape (1123 × 794)</option>
              <option value="square_1080">Square (1080 × 1080)</option>
              <option value="wide_1440">Wide (1440 × 900)</option>
              <option value="custom">Custom Dimensions</option>
            </select>
          </div>

          <div className="grid grid-cols-2 gap-2">
            <div>
              <label className="block font-mono text-[11px] text-ink-muted mb-1">Width (px)</label>
              <FreeNumberInput
                min={300}
                max={4000}
                disabled={Boolean(workspace.canvas.locked)}
                value={workspace.canvas.width}
                onCommit={(width) => onUpdateCanvas({ preset: 'custom', width })}
                className="w-full px-2 h-10 font-mono bg-surface-muted border border-border-strong rounded-[2px] text-ink disabled:opacity-50"
              />
            </div>
            <div>
              <label className="block font-mono text-[11px] text-ink-muted mb-1">Height (px)</label>
              <FreeNumberInput
                min={300}
                max={4000}
                disabled={Boolean(workspace.canvas.locked)}
                value={workspace.canvas.height}
                onCommit={(height) => onUpdateCanvas({ preset: 'custom', height })}
                className="w-full px-2 h-10 font-mono bg-surface-muted border border-border-strong rounded-[2px] text-ink disabled:opacity-50"
              />
            </div>
          </div>

          <div>
            <label className="block font-mono text-[11px] text-ink-muted mb-1">Background</label>
            <div className="flex items-center gap-2">
              {['#FFFFFF', '#FAFAF7', '#EDF0F1', '#141A20', '#0C1014'].map((bg) => (
                <button
                  key={bg}
                  type="button"
                  disabled={Boolean(workspace.canvas.locked)}
                  onClick={() => onUpdateCanvas({ backgroundColor: bg })}
                  aria-label={`Set background ${bg}`}
                  className={`w-9 h-9 border cursor-pointer disabled:opacity-50 rounded-[2px] ${
                    workspace.canvas.backgroundColor === bg
                      ? 'border-accent ring-2 ring-accent'
                      : 'border-border'
                  }`}
                  style={{ backgroundColor: bg }}
                />
              ))}
            </div>
          </div>

          <div className="pt-2 space-y-2 border-t border-border">
            <label className="flex items-center justify-between cursor-pointer font-semibold">
              <span className="text-ink">Lock Canvas</span>
              <input
                type="checkbox"
                checked={Boolean(workspace.canvas.locked)}
                onChange={(e) => onUpdateCanvas({ locked: e.target.checked })}
              />
            </label>
            <label className="flex items-center justify-between cursor-pointer">
              <span className="text-ink">Show Grid Assistance</span>
              <input
                type="checkbox"
                checked={workspace.canvas.showGrid}
                onChange={(e) => onUpdateCanvas({ showGrid: e.target.checked })}
              />
            </label>
            <label className="flex items-center justify-between cursor-pointer">
              <span className="text-ink">Snap to Grid</span>
              <input
                type="checkbox"
                checked={workspace.canvas.snapToGrid}
                onChange={(e) => onUpdateCanvas({ snapToGrid: e.target.checked })}
              />
            </label>
            <label className="flex items-center justify-between cursor-pointer">
              <span className="text-ink">Snap to Guides</span>
              <input
                type="checkbox"
                checked={Boolean(workspace.canvas.snapToGuides)}
                onChange={(e) => onUpdateCanvas({ snapToGuides: e.target.checked })}
              />
            </label>
            <div className="flex items-center justify-between">
              <span className="text-ink-muted">Grid Step (px)</span>
              <FreeNumberInput
                min={5}
                max={120}
                value={workspace.canvas.gridSize}
                onCommit={(gridSize) => onUpdateCanvas({ gridSize })}
                className="w-20 px-2 py-1 font-mono bg-surface-muted border border-border text-ink"
              />
            </div>
          </div>

          <div className="pt-3 space-y-2.5 border-t border-border">
            <div className="font-mono text-[11px] text-ink-muted">Guides</div>
            <label className="flex items-center justify-between cursor-pointer">
              <span className="text-ink">Show Guides</span>
              <input
                type="checkbox"
                checked={guides.enabled}
                onChange={(e) => updateGuides({ enabled: e.target.checked })}
              />
            </label>
            <div className="grid grid-cols-3 gap-2">
              <div>
                <label className="block font-mono text-[11px] text-ink-muted mb-1">Columns</label>
                <FreeNumberInput
                  min={1}
                  max={48}
                  value={guides.columns}
                  onCommit={(columns) => updateGuides({ columns })}
                  className="w-full px-2 py-1 font-mono bg-surface-muted border border-border text-ink"
                />
              </div>
              <div>
                <label className="block font-mono text-[11px] text-ink-muted mb-1">Rows</label>
                <FreeNumberInput
                  min={1}
                  max={48}
                  value={guides.rows}
                  onCommit={(rows) => updateGuides({ rows })}
                  className="w-full px-2 py-1 font-mono bg-surface-muted border border-border text-ink"
                />
              </div>
              <div>
                <label className="block font-mono text-[11px] text-ink-muted mb-1">Gutter</label>
                <FreeNumberInput
                  min={0}
                  max={400}
                  value={guides.gutter}
                  onCommit={(gutter) => updateGuides({ gutter })}
                  className="w-full px-2 py-1 font-mono bg-surface-muted border border-border text-ink"
                />
              </div>
            </div>
            <div>
              <label className="block font-mono text-[11px] text-ink-muted mb-1">Margins (px)</label>
              <div className="grid grid-cols-4 gap-1.5">
                {([
                  ['Top', 'marginTop'],
                  ['Right', 'marginRight'],
                  ['Bottom', 'marginBottom'],
                  ['Left', 'marginLeft'],
                ] as const).map(([label, key]) => (
                  <div key={key}>
                    <span className="block text-[11px] text-ink-muted mb-0.5">{label}</span>
                    <FreeNumberInput
                      min={0}
                      max={1000}
                      value={guides[key]}
                      onCommit={(v) => updateGuides({ [key]: v })}
                      className="w-full px-1.5 py-1 font-mono bg-surface-muted border border-border text-ink"
                    />
                  </div>
                ))}
              </div>
            </div>
            <div>
              <label className="block font-mono text-[11px] text-ink-muted mb-1">Style</label>
              <select
                value={guides.style}
                onChange={(e) => updateGuides({ style: e.target.value as typeof guides.style })}
                className="w-full px-2.5 py-1.5 bg-surface-muted border border-border text-ink"
              >
                <option value="outline">Outline</option>
                <option value="filled">Filled</option>
              </select>
            </div>
          </div>
        </div>
      </div>
    );
  }

  // Context 2: Multi-selection or Group
  if (selectedBlocks.length > 1) {
    const allSameGroup =
      selectedBlocks[0].groupId !== null &&
      selectedBlocks.every((b) => b.groupId === selectedBlocks[0].groupId);

    return (
      <div className="p-4 md:p-5 space-y-5 text-[12px] leading-[16px]">
        <div className="pb-3 border-b border-border">
          <div className="font-mono text-[11px] text-ink-muted">
            Inspector · {allSameGroup ? 'Group' : 'Multi-Selection'}
          </div>
          <h2 className="font-display text-sm font-bold text-ink mt-0.5">
            {selectedBlocks.length} Selected Blocks
          </h2>
        </div>

        <div className="space-y-3">
          <div className="font-mono text-[11px] text-ink-muted">Align</div>
          <div className="grid grid-cols-6 gap-1">
            {[
              { id: 'left' as const, icon: AlignStartHorizontal, label: 'Align left' },
              { id: 'center' as const, icon: AlignCenterHorizontal, label: 'Align center' },
              { id: 'right' as const, icon: AlignEndHorizontal, label: 'Align right' },
              { id: 'top' as const, icon: AlignStartVertical, label: 'Align top' },
              { id: 'middle' as const, icon: AlignCenterVertical, label: 'Align middle' },
              { id: 'bottom' as const, icon: AlignEndVertical, label: 'Align bottom' },
            ].map((btn) => {
              const Icon = btn.icon;
              return (
                <button
                  key={btn.id}
                  type="button"
                  title={btn.label}
                  aria-label={btn.label}
                  onClick={() => onAlign(btn.id)}
                  className="p-2 border border-border bg-surface-muted text-ink hover:bg-accent-soft dark:hover:text-accent-ink flex justify-center cursor-pointer"
                >
                  <Icon className="w-3.5 h-3.5" />
                </button>
              );
            })}
          </div>
        </div>

        {selectedBlocks.length >= 3 && (
          <div className="space-y-2">
            <div className="font-mono text-[11px] text-ink-muted">Distribute</div>
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => onDistribute('horizontal')}
                className="py-1.5 border border-border bg-surface-muted text-ink hover:bg-accent-soft dark:hover:text-accent-ink cursor-pointer"
              >
                Distribute X
              </button>
              <button
                type="button"
                onClick={() => onDistribute('vertical')}
                className="py-1.5 border border-border bg-surface-muted text-ink hover:bg-accent-soft dark:hover:text-accent-ink cursor-pointer"
              >
                Distribute Y
              </button>
            </div>
          </div>
        )}

        <div className="pt-3 border-t border-border flex flex-wrap gap-2">
          <button
            type="button"
            onClick={onGroupToggle}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 border border-border bg-surface-muted text-ink hover:bg-accent-soft dark:hover:text-accent-ink cursor-pointer"
          >
            {allSameGroup ? <Ungroup className="w-3.5 h-3.5" /> : <Group className="w-3.5 h-3.5" />}
            <span>{allSameGroup ? 'Ungroup' : 'Group'}</span>
          </button>
          <button
            type="button"
            onClick={onDuplicateSelected}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 border border-border bg-surface-muted text-ink hover:bg-accent-soft dark:hover:text-accent-ink cursor-pointer"
          >
            <Copy className="w-3.5 h-3.5" />
            <span>Duplicate</span>
          </button>
          <button
            type="button"
            onClick={onDeleteSelected}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 border border-danger/40 rounded-[2px] text-danger hover:bg-signal-soft cursor-pointer"
          >
            <Trash2 className="w-3.5 h-3.5" />
            <span>Delete</span>
          </button>
        </div>
      </div>
    );
  }

  // Geometry & Layer controls shared by single block
  const renderGeometryHeader = (block: WorkspaceBlock) => {
    const mins =
      block.kind === 'visualization'
        ? getVisualizationConstraints(block.config.model)
        : EDITORIAL_MIN_DIMENSIONS;
    const availW = Math.max(1, workspace.canvas.width - block.x);
    const availH = Math.max(1, workspace.canvas.height - block.y);
    const effectiveMinW = Math.min(mins.minWidth, availW);
    const effectiveMinH = Math.min(mins.minHeight, availH);

    return (
      <div className="space-y-3 pb-4 border-b border-border">
        <div className="grid grid-cols-4 gap-1.5 font-mono">
          <div>
            <label className="block text-[11px] text-ink-muted">X</label>
            <FreeNumberInput
              min={0}
              max={Math.max(0, workspace.canvas.width - block.width)}
              value={Math.round(block.x)}
              onCommit={(x) =>
                onUpdateBlock(block.id, (b) => ({
                  ...b,
                  x: Math.max(0, Math.min(workspace.canvas.width - b.width, x)),
                }))
              }
              className="w-full px-1.5 py-1 bg-surface-muted border border-border text-ink"
            />
          </div>
          <div>
            <label className="block text-[11px] text-ink-muted">Y</label>
            <FreeNumberInput
              min={0}
              max={Math.max(0, workspace.canvas.height - block.height)}
              value={Math.round(block.y)}
              onCommit={(y) =>
                onUpdateBlock(block.id, (b) => ({
                  ...b,
                  y: Math.max(0, Math.min(workspace.canvas.height - b.height, y)),
                }))
              }
              className="w-full px-1.5 py-1 bg-surface-muted border border-border text-ink"
            />
          </div>
          <div>
            <label className="block text-[11px] text-ink-muted">W</label>
            <FreeNumberInput
              min={effectiveMinW}
              max={availW}
              value={Math.round(block.width)}
              onCommit={(width) =>
                onUpdateBlock(block.id, (b) => {
                  const next = clampBlockDimensionsToCanvas(
                    width,
                    b.height,
                    b.x,
                    b.y,
                    workspace.canvas.width,
                    workspace.canvas.height,
                    mins.minWidth,
                    mins.minHeight
                  );
                  return { ...b, width: next.width };
                })
              }
              className="w-full px-1.5 py-1 bg-surface-muted border border-border text-ink"
            />
          </div>
          <div>
            <label className="block text-[11px] text-ink-muted">H</label>
            <FreeNumberInput
              min={effectiveMinH}
              max={availH}
              value={Math.round(block.height)}
              onCommit={(height) =>
                onUpdateBlock(block.id, (b) => {
                  const next = clampBlockDimensionsToCanvas(
                    b.width,
                    height,
                    b.x,
                    b.y,
                    workspace.canvas.width,
                    workspace.canvas.height,
                    mins.minWidth,
                    mins.minHeight
                  );
                  return { ...b, height: next.height };
                })
              }
              className="w-full px-1.5 py-1 bg-surface-muted border border-border text-ink"
            />
          </div>
        </div>
        {block.kind === 'visualization' && (
          <div className="font-mono text-[11px] text-ink-muted">
            Min size for {block.config.model}: {mins.minWidth} × {mins.minHeight} px
          </div>
        )}

      <div className="flex items-center justify-between gap-1.5">
        <div className="flex items-center gap-1">
          <button
            type="button"
            title="Bring Forward"
            onClick={() => onLayerChange('up')}
            className="p-1.5 border border-border bg-surface-muted text-ink hover:bg-accent-soft dark:hover:text-accent-ink cursor-pointer"
          >
            <ArrowUp className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            title="Send Backward"
            onClick={() => onLayerChange('down')}
            className="p-1.5 border border-border bg-surface-muted text-ink hover:bg-accent-soft dark:hover:text-accent-ink cursor-pointer"
          >
            <ArrowDown className="w-3.5 h-3.5" />
          </button>
        </div>

        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={onDuplicateSelected}
            className="inline-flex items-center gap-1 px-2.5 py-1 border border-border bg-surface-muted text-ink hover:bg-accent-soft dark:hover:text-accent-ink cursor-pointer"
          >
            <Copy className="w-3 h-3" />
            <span>Duplicate</span>
          </button>
          <button
            type="button"
            onClick={onDeleteSelected}
            className="inline-flex items-center gap-1 px-2.5 py-1 border border-danger/40 rounded-[2px] text-danger hover:bg-signal-soft cursor-pointer"
          >
            <Trash2 className="w-3 h-3" />
          </button>
        </div>
      </div>
      </div>
    );
  };

  // Context 3: Visualization Block (6 Inspector groups per Stage 4 & Stage 8)
  if (singleBlock && singleBlock.kind === 'visualization') {
    const vb = singleBlock as VisualizationBlock;
    const encodingSupport = getEncodingSupport(vb.config.model);
    const updateQuery = (patch: Partial<VisualizationBlock['config']['query']>) => {
      onUpdateBlock(vb.id, (prev) => {
        const cur = prev as VisualizationBlock;
        return {
          ...cur,
          config: { ...cur.config, query: { ...cur.config.query, ...patch } },
        };
      });
    };
    const updateEncoding = (patch: Partial<VisualizationBlock['config']['encoding']>) => {
      onUpdateBlock(vb.id, (prev) => {
        const cur = prev as VisualizationBlock;
        return {
          ...cur,
          config: { ...cur.config, encoding: { ...cur.config.encoding, ...patch } },
        };
      });
    };

    const switchVizModel = (nextModel: VizModelId) => {
      const mins = getVisualizationConstraints(nextModel);
      onUpdateBlock(vb.id, (prev) => {
        const cur = prev as VisualizationBlock;
        const isFlow = nextModel === 'continuity_flow';
        const targetMinW = isFlow ? Math.max(420, mins.minWidth) : mins.minWidth;
        const targetMinH = isFlow ? Math.max(680, mins.minHeight) : mins.minHeight;
        const desiredW = isFlow ? Math.max(cur.width, Math.min(460, workspace.canvas.width)) : Math.max(cur.width, mins.minWidth);
        const desiredH = isFlow ? Math.max(cur.height, Math.min(760, workspace.canvas.height)) : Math.max(cur.height, mins.minHeight);
        const nextX =
          cur.width < targetMinW && cur.x + targetMinW > workspace.canvas.width
            ? Math.max(0, workspace.canvas.width - targetMinW)
            : cur.x;
        const nextY =
          cur.height < targetMinH && cur.y + targetMinH > workspace.canvas.height
            ? Math.max(0, workspace.canvas.height - targetMinH)
            : cur.y;
        const nextSize = clampBlockDimensionsToCanvas(
          desiredW,
          desiredH,
          nextX,
          nextY,
          workspace.canvas.width,
          workspace.canvas.height,
          mins.minWidth,
          mins.minHeight
        );
        return {
          ...cur,
          x: nextX,
          y: nextY,
          width: nextSize.width,
          height: nextSize.height,
          config: {
            ...cur.config,
            model: nextModel,
            schemaVersion: isFlow ? 2 : cur.config.schemaVersion,
            ...(isFlow
              ? { continuityFlow: cur.config.continuityFlow ?? createDefaultContinuityFlowConfig() }
              : {}),
          },
        };
      });
    };

    const sections = [
      '1. Data Source',
      '2. Dimensions',
      '3. Metrics',
      '4. Aggregation & Transform',
      '5. Visualization Model',
      '6. Visual Encoding',
    ];

    return (
      <div className="p-4 md:p-5 space-y-4 text-[12px] leading-[16px]">
        <div className="pb-3 border-b border-border">
          <div className="font-mono text-[11px] text-ink-muted">
            {vb.config.model === 'continuity_flow'
              ? 'Inspector · Continuity Flow'
              : 'Inspector · Visualization Block'}
          </div>
          <input
            type="text"
            value={vb.title}
            onChange={(e) =>
              onUpdateBlock(vb.id, (prev) => ({ ...(prev as VisualizationBlock), title: e.target.value }))
            }
            className="mt-1 w-full font-display text-sm font-bold text-ink bg-transparent border-b border-transparent focus:border-accent focus:outline-none"
          />
        </div>

        {renderGeometryHeader(vb)}

        {vb.config.model === 'continuity_flow' ? (
          <ContinuityFlowInspectorSection
            block={vb}
            openSection={vizSection}
            onToggleSection={setVizSection}
            onSwitchModel={switchVizModel}
            onUpdateConfig={(updater) => onUpdateBlock(vb.id, (prev) => updater(prev as VisualizationBlock))}
          />
        ) : (
        <div className="space-y-1.5">
          {sections.map((secTitle, idx) => {
            const isOpen = vizSection === idx;
            return (
              <div key={secTitle} className="border border-border">
                <button
                  type="button"
                  onClick={() => setVizSection(isOpen ? -1 : idx)}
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
                        <label className="block text-[11px] text-ink-muted">Time Scope</label>
                        <select
                          value={vb.config.query.timeScope.preset}
                          onChange={(e) =>
                            updateQuery({
                              timeScope: { ...vb.config.query.timeScope, preset: e.target.value as TimePreset },
                            })
                          }
                          className="w-full px-2 py-1.5 bg-surface-muted border border-border text-ink"
                        >
                          <option value="7d">Last 7 Days</option>
                          <option value="30d">Last 30 Days</option>
                          <option value="12m">Last 12 Months</option>
                          <option value="all">All Time</option>
                        </select>
                      </div>
                    )}

                    {idx === 1 && (
                      <div className="space-y-2">
                        <label className="block text-[11px] text-ink-muted">Primary Dimension</label>
                        <select
                          value={vb.config.query.dimension}
                          onChange={(e) => updateQuery({ dimension: e.target.value as DimensionKey })}
                          className="w-full px-2 py-1.5 bg-surface-muted border border-border text-ink"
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

                        <label className="block text-[11px] text-ink-muted">Secondary Dimension</label>
                        <select
                          value={vb.config.query.secondaryDimension || 'album'}
                          onChange={(e) =>
                            updateQuery({ secondaryDimension: e.target.value as DimensionKey })
                          }
                          className="w-full px-2 py-1.5 bg-surface-muted border border-border text-ink"
                        >
                          <option value="album">Album</option>
                          <option value="artist">Artist</option>
                          <option value="track">Track</option>
                          <option value="genre_main">Genre (Main)</option>
                          <option value="genre_sub">Genre (Sub)</option>
                          <option value="area">Area</option>
                          <option value="release_year">Release Year</option>
                          <option value="release_decade">Release Decade</option>
                          <option value="time_year">Time (Year)</option>
                          <option value="time_decade">Time (Decade)</option>
                          <option value="source">Source</option>
                        </select>
                      </div>
                    )}

                    {idx === 2 && (
                      <div className="space-y-2">
                        <label className="block text-[11px] text-ink-muted">Metric</label>
                        <select
                          value={vb.config.query.metric}
                          onChange={(e) => updateQuery({ metric: e.target.value as MetricKey })}
                          className="w-full px-2 py-1.5 bg-surface-muted border border-border text-ink"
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
                    )}

                    {idx === 3 && (
                      <div className="space-y-2">
                        <label className="block text-[11px] text-ink-muted">Aggregation</label>
                        <select
                          value={vb.config.query.aggregation}
                          onChange={(e) => updateQuery({ aggregation: e.target.value as AggregationKey })}
                          className="w-full px-2 py-1.5 bg-surface-muted border border-border text-ink"
                        >
                          <option value="count">Count</option>
                          <option value="distinct_count">Distinct Count</option>
                          <option value="sum">Sum</option>
                          <option value="avg">Average / Day</option>
                          <option value="median">Median / Day</option>
                          <option value="min">Min / Day</option>
                          <option value="max">Max / Day</option>
                        </select>

                        <label className="block text-[11px] text-ink-muted">Transformation</label>
                        <select
                          value={vb.config.query.transformation}
                          onChange={(e) =>
                            updateQuery({ transformation: e.target.value as TransformationKey })
                          }
                          className="w-full px-2 py-1.5 bg-surface-muted border border-border text-ink"
                        >
                          <option value="none">None</option>
                          <option value="share_percent">Share (%)</option>
                          <option value="cumulative">Cumulative</option>
                          <option value="difference">Difference</option>
                          <option value="moving_average">Moving Average</option>
                          <option value="rank">Rank</option>
                        </select>

                        <div className="grid grid-cols-2 gap-2">
                          <select
                            value={vb.config.query.sortBy}
                            onChange={(e) => updateQuery({ sortBy: e.target.value as SortKey })}
                            className="px-2 py-1.5 bg-surface-muted border border-border text-ink"
                          >
                            <option value="value_desc">Value Desc</option>
                            <option value="value_asc">Value Asc</option>
                            <option value="chronological">Chronological</option>
                            <option value="chronological_desc">Chronological (newest first)</option>
                            <option value="label_asc">Label A-Z</option>
                          </select>
                          <FreeNumberInput
                            min={0}
                            max={500}
                            value={vb.config.query.limit}
                            onCommit={(limit) => updateQuery({ limit })}
                            className="px-2 py-1.5 font-mono bg-surface-muted border border-border text-ink"
                          />
                        </div>
                      </div>
                    )}

                    {idx === 4 && (
                      <div className="space-y-2">
                        <label className="block text-[11px] text-ink-muted">Model</label>
                        <select
                          value={vb.config.model}
                          onChange={(e) => switchVizModel(e.target.value as VizModelId)}
                          className="w-full px-2 py-1.5 bg-surface-muted border border-border text-ink"
                        >
                          {VIZ_CATALOG.map((m) => (
                            <option key={m.id} value={m.id}>
                              {m.name} ({m.categories.join('/')})
                            </option>
                          ))}
                        </select>
                      </div>
                    )}

                    {idx === 5 && (
                      <div className="space-y-2">
                        <label className="block text-[11px] text-ink-muted">Palette</label>
                        <select
                          value={vb.config.encoding.palette}
                          onChange={(e) => updateEncoding({ palette: e.target.value as VizPaletteId })}
                          className="w-full px-2 py-1.5 bg-surface-muted border border-border text-ink"
                        >
                          {Object.entries(VIZ_PALETTES).map(([id, pal]) => (
                            <option key={id} value={id}>
                              {pal.name}
                            </option>
                          ))}
                        </select>
                        <div className="flex flex-wrap gap-3 pt-1">
                          {encodingSupport.grid && (
                            <label className="inline-flex items-center gap-1 cursor-pointer">
                              <input
                                type="checkbox"
                                checked={vb.config.encoding.showGrid}
                                onChange={(e) => updateEncoding({ showGrid: e.target.checked })}
                              />
                              <span>Grid</span>
                            </label>
                          )}
                          {encodingSupport.labels && (
                            <label className="inline-flex items-center gap-1 cursor-pointer">
                              <input
                                type="checkbox"
                                checked={vb.config.encoding.showLabels}
                                onChange={(e) => updateEncoding({ showLabels: e.target.checked })}
                              />
                              <span>Labels</span>
                            </label>
                          )}
                          {encodingSupport.legend && (
                            <label className="inline-flex items-center gap-1 cursor-pointer">
                              <input
                                type="checkbox"
                                checked={vb.config.encoding.showLegend}
                                onChange={(e) => updateEncoding({ showLegend: e.target.checked })}
                              />
                              <span>Legend</span>
                            </label>
                          )}
                        </div>
                      </div>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
        )}
      </div>
    );
  }

  // Context 4: Editorial / Annotation Block
  if (singleBlock && singleBlock.kind === 'editorial') {
    const eb = singleBlock as EditorialBlock;
    const updateStyle = (patch: Partial<EditorialBlock['style']>) => {
      onUpdateBlock(eb.id, (prev) => {
        const cur = prev as EditorialBlock;
        return { ...cur, style: { ...cur.style, ...patch } };
      });
    };

    const vizBlocks = workspace.blocks.filter((b) => b.kind === 'visualization');

    return (
      <div className="p-4 md:p-5 space-y-4 text-[12px] leading-[16px]">
        <div className="pb-3 border-b border-border">
          <div className="font-mono text-[11px] text-ink-muted">
            Inspector · {eb.variant === 'annotation' ? 'Annotation' : 'Editorial Block'}
          </div>
          <h2 className="font-display text-sm font-bold text-ink mt-0.5 capitalize">
            {eb.variant} Styling
          </h2>
        </div>

        {renderGeometryHeader(eb)}

        <div className="space-y-3">
          <div>
            <label className="block font-mono text-[11px] text-ink-muted mb-1">Content</label>
            <textarea
              rows={4}
              value={eb.text}
              onChange={(e) =>
                onUpdateBlock(eb.id, (prev) => ({ ...(prev as EditorialBlock), text: e.target.value }))
              }
              className="w-full p-2 bg-surface-muted border border-border text-ink"
            />
          </div>

          {eb.variant === 'annotation' && (
            <div>
              <label className="block font-mono text-[11px] text-ink-muted mb-1">
                Attach to Visualization Block
              </label>
              <select
                value={eb.attachedToBlockId || ''}
                onChange={(e) =>
                  onUpdateBlock(eb.id, (prev) => ({
                    ...(prev as EditorialBlock),
                    attachedToBlockId: e.target.value || null,
                  }))
                }
                className="w-full px-2 py-1.5 bg-surface-muted border border-border text-ink"
              >
                <option value="">Standalone Annotation</option>
                {vizBlocks.map((vb) => (
                  <option key={vb.id} value={vb.id}>
                    {(vb as VisualizationBlock).title}
                  </option>
                ))}
              </select>
            </div>
          )}

          <div className="grid grid-cols-2 gap-2">
            <div>
              <label className="block text-[11px] text-ink-muted mb-1">Font</label>
              <select
                value={eb.style.fontFamily}
                onChange={(e) => updateStyle({ fontFamily: e.target.value as 'sans' | 'mono' })}
                className="w-full px-2 py-1.5 bg-surface-muted border border-border text-ink"
              >
                <option value="sans">Sans (Editorial)</option>
                <option value="mono">Mono (Tabular)</option>
              </select>
            </div>
            <div>
              <label className="block text-[11px] text-ink-muted mb-1">Size (px)</label>
              <FreeNumberInput
                min={8}
                max={120}
                value={eb.style.fontSize}
                onCommit={(fontSize) => updateStyle({ fontSize })}
                className="w-full px-2 py-1.5 font-mono bg-surface-muted border border-border text-ink"
              />
            </div>
          </div>

          <div className="grid grid-cols-2 gap-2">
            <div>
              <label className="block text-[11px] text-ink-muted mb-1">Weight</label>
              <select
                value={eb.style.fontWeight}
                onChange={(e) =>
                  updateStyle({ fontWeight: Number(e.target.value) as EditorialBlock['style']['fontWeight'] })
                }
                className="w-full px-2 py-1.5 bg-surface-muted border border-border text-ink"
              >
                <option value={400}>Regular (400)</option>
                <option value={500}>Medium (500)</option>
                <option value={600}>SemiBold (600)</option>
                <option value={700}>Bold (700)</option>
              </select>
            </div>
            <div>
              <label className="block text-[11px] text-ink-muted mb-1">Alignment</label>
              <select
                value={eb.style.textAlign}
                onChange={(e) =>
                  updateStyle({ textAlign: e.target.value as 'left' | 'center' | 'right' })
                }
                className="w-full px-2 py-1.5 bg-surface-muted border border-border text-ink"
              >
                <option value="left">Left</option>
                <option value="center">Center</option>
                <option value="right">Right</option>
              </select>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-2">
            <div>
              <label className="block text-[11px] text-ink-muted mb-1">Text Color</label>
              <input
                type="color"
                value={eb.style.color}
                onChange={(e) => updateStyle({ color: e.target.value })}
                className="w-full h-8 border border-border bg-transparent cursor-pointer"
              />
            </div>
            <div>
              <label className="block text-[11px] text-ink-muted mb-1">Surface Color</label>
              <input
                type="color"
                value={eb.style.backgroundColor}
                onChange={(e) => updateStyle({ backgroundColor: e.target.value })}
                className="w-full h-8 border border-border bg-transparent cursor-pointer"
              />
            </div>
          </div>

          <div className="grid grid-cols-3 gap-2">
            <div>
              <label className="block text-[11px] text-ink-muted mb-1">Opacity</label>
              <FreeNumberInput
                min={0}
                max={1}
                step={0.1}
                allowDecimal
                value={eb.style.backgroundOpacity}
                onCommit={(backgroundOpacity) => updateStyle({ backgroundOpacity })}
                className="w-full px-2 py-1 font-mono bg-surface-muted border border-border text-ink"
              />
            </div>
            <div>
              <label className="block text-[11px] text-ink-muted mb-1">Padding</label>
              <FreeNumberInput
                min={0}
                max={64}
                value={eb.style.padding}
                onCommit={(padding) => updateStyle({ padding })}
                className="w-full px-2 py-1 font-mono bg-surface-muted border border-border text-ink"
              />
            </div>
            <div>
              <label className="block text-[11px] text-ink-muted mb-1">Border</label>
              <FreeNumberInput
                min={0}
                max={8}
                value={eb.style.borderWidth}
                onCommit={(borderWidth) => updateStyle({ borderWidth })}
                className="w-full px-2 py-1 font-mono bg-surface-muted border border-border text-ink"
              />
            </div>
          </div>
        </div>
      </div>
    );
  }

  return null;
};
