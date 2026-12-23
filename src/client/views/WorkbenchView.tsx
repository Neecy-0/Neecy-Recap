import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  BarChart2,
  Check,
  ChevronDown,
  Download,
  FileText,
  Lock,
  MessageSquare,
  MoreHorizontal,
  Plus,
  Redo2,
  Save,
  Trash2,
  Undo2,
  Unlock,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { Dialog } from '../components/ui/Dialog.tsx';
import { Button } from '../components/ui/Button.tsx';
import { WorkbenchToolbar } from '../components/WorkbenchToolbar.tsx';
import type {
  ContinuityFlowDataset,
  DataQueryResult,
  EditorialBlock,
  VisualizationBlock,
  WorkspaceBlock,
  WorkspaceConfig,
} from '../../shared/types.ts';
import { api } from '../lib/api.ts';
import { getBrowserTimeZone } from '../lib/time.ts';
import { clearWorkspaceDraft, getWorkspaceDraft, saveWorkspaceDraft } from '../lib/idb.ts';
import { DEFAULT_ENCODING_CONFIG, DEFAULT_QUERY_CONFIG } from '../viz/catalog.ts';
import {
  clampBlockDimensionsToCanvas,
  EDITORIAL_MIN_DIMENSIONS,
  getVisualizationConstraints,
} from '../viz/shared/responsive.ts';
import { resolveVizPalette, useIsDarkTheme } from '../viz/shared/theme.ts';
import { ContinuityFlowSvgCanvas } from '../viz/continuity/ContinuityFlowSvgCanvas.tsx';
import { analyzeContinuityFlow } from '../viz/continuity/continuityProcessor.ts';
import { createDefaultContinuityFlowConfig } from '../viz/continuity/defaults.ts';
import { computeContinuityGeometry } from '../viz/continuity/geometryEngine.ts';
import { createContinuityPaletteAllocator } from '../viz/continuity/paletteAllocator.ts';
import { buildContinuityPeriods, toRequestPeriods } from '../viz/continuity/periodBuilder.ts';
import { VisualizationRenderer } from '../viz/VisualizationRenderer.tsx';
import { WorkbenchInspector } from '../components/WorkbenchInspector.tsx';
import { exportWorkbenchAsPng, exportWorkbenchAsSvg } from '../lib/exportWorkbench.ts';
import {
  computeWorkspaceGuideRects,
  getWorkspaceGuideSnapLines,
  normalizeWorkspaceGuides,
  snapRectToGuides,
  snapSizeToGuides,
} from '../../shared/guides.ts';

interface WorkbenchViewProps {
  workspaceIdFromUrl: string | null;
  refreshToken: number;
  onNavigateWorkspace: (id: string | null) => void;
  onNotify: (msg: string, tone?: 'info' | 'error') => void;
}

const getAttachedEditorialIds = (blocks: WorkspaceBlock[], selectedIds: string[]): Set<string> => {
  const selectedVizIds = new Set(
    blocks
      .filter((b) => b.kind === 'visualization' && selectedIds.includes(b.id))
      .map((b) => b.id)
  );
  const attachedIds = new Set<string>();
  blocks.forEach((b) => {
    if (b.kind === 'editorial' && b.attachedToBlockId && selectedVizIds.has(b.attachedToBlockId)) {
      attachedIds.add(b.id);
    }
  });
  return attachedIds;
};

const clearDanglingAttachments = (blocks: WorkspaceBlock[]): WorkspaceBlock[] => {
  const ids = new Set(blocks.map((b) => b.id));
  return blocks.map((b) =>
    b.kind === 'editorial' && b.attachedToBlockId && !ids.has(b.attachedToBlockId)
      ? { ...b, attachedToBlockId: null }
      : b
  );
};

const ContinuityFlowBlockContent: React.FC<{
  block: VisualizationBlock;
  refreshToken: number;
}> = ({ block, refreshToken }) => {
  const cfConfig = React.useMemo(
    () => block.config.continuityFlow ?? createDefaultContinuityFlowConfig(),
    [block.config.continuityFlow]
  );
  const isDark = useIsDarkTheme();
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [viewport, setViewport] = useState<{ width: number; height: number }>(() => ({
    width: Math.max(120, Math.round(block.width - 24)),
    height: Math.max(120, Math.round(block.height - 44)),
  }));

  useEffect(() => {
    const el = containerRef.current;
    if (!el || typeof ResizeObserver === 'undefined') {
      setViewport({
        width: Math.max(120, Math.round(block.width - 24)),
        height: Math.max(120, Math.round(block.height - 44)),
      });
      return;
    }
    const updateSize = (w: number, h: number) => {
      const rw = Math.round(w);
      const rh = Math.round(h);
      if (rw < 80 || rh < 80) return;
      setViewport((prev) =>
        Math.abs(prev.width - rw) >= 2 || Math.abs(prev.height - rh) >= 2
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
  }, [block.width, block.height]);
  const [dataset, setDataset] = useState<ContinuityFlowDataset | null>(
    cfConfig.refreshMode === 'snapshot' && cfConfig.snapshotDataset
      ? cfConfig.snapshotDataset
      : null
  );
  const [loading, setLoading] = useState(
    !(cfConfig.refreshMode === 'snapshot' && cfConfig.snapshotDataset)
  );
  const [error, setError] = useState<string | null>(null);

  const fetchKey = JSON.stringify({
    dimensions: cfConfig.dimensions,
    metric: cfConfig.metric,
    anchorDate: cfConfig.anchorDate,
    anchorSide: cfConfig.anchorSide,
    periodMode: cfConfig.periodMode,
    periodCount: cfConfig.periodCount,
    intervalDays: cfConfig.intervalDays,
    customDurations: cfConfig.customDurations,
    relations: cfConfig.relations,
    filters: block.config.query.filters,
    refreshMode: cfConfig.refreshMode,
  });

  useEffect(() => {
    if (cfConfig.refreshMode === 'snapshot' && cfConfig.snapshotDataset) {
      setDataset(cfConfig.snapshotDataset);
      setLoading(false);
      setError(null);
      return;
    }
    const built = buildContinuityPeriods(cfConfig);
    if (built.periods.length === 0) {
      setError(built.errors[0] || 'Invalid period configuration.');
      setLoading(false);
      return;
    }
    let active = true;
    setLoading(true);
    api
      .runContinuityFlow({
        dimensions: cfConfig.dimensions,
        metric: cfConfig.metric,
        periods: toRequestPeriods(built.periods),
        relations: cfConfig.relations
          .filter((r) => r.enabled)
          .map((r) => ({
            sourceDimensionId: r.sourceDimensionId,
            targetDimensionId: r.targetDimensionId,
          })),
        timeZone: getBrowserTimeZone(),
        filters: block.config.query.filters,
      })
      .then((ds) => {
        if (!active) return;
        setDataset(ds);
        setLoading(false);
        setError(null);
      })
      .catch((err) => {
        if (!active) return;
        setError(err instanceof Error ? err.message : 'Continuity Flow load error');
        setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [fetchKey, refreshToken]);

  const rendered = React.useMemo(() => {
    if (!dataset) return null;
    const pal = resolveVizPalette(block.config.encoding.palette, isDark);
    const analysis = analyzeContinuityFlow(dataset, cfConfig);
    const allocator = createContinuityPaletteAllocator({
      paletteId: block.config.encoding.palette,
      isDark,
      entities: dataset.entities,
      overrides: cfConfig.entityColorOverrides,
    });
    const geometry = computeContinuityGeometry(analysis, cfConfig, allocator, viewport);
    return { pal, analysis, geometry };
  }, [dataset, block.config.encoding.palette, isDark, cfConfig, viewport]);

  return (
    <div className="w-full h-full flex flex-col p-3 overflow-hidden">
      <div className="mb-1.5 flex items-baseline justify-between gap-2">
        <div className="font-display text-xs font-bold text-ink truncate">
          {block.title}
        </div>
        <div className="font-mono text-[11px] text-ink-muted shrink-0">
          {cfConfig.refreshMode === 'snapshot' ? 'continuity_flow · snapshot' : 'continuity_flow'}
        </div>
      </div>
      <div ref={containerRef} className="flex-1 min-w-0 min-h-0 flex items-center justify-center overflow-hidden">
        {loading && (
          <span className="text-[11px] font-mono text-ink-muted">
            Loading Continuity Flow…
          </span>
        )}
        {!loading && error && (
          <span className="text-[11px] font-mono text-danger">{error}</span>
        )}
        {!loading && !error && rendered && (
          <div className="w-full h-full min-w-0 min-h-0">
            <ContinuityFlowSvgCanvas
              title={block.config.encoding.title || block.title}
              subtitle={block.config.encoding.subtitle}
              analysis={rendered.analysis}
              geometry={rendered.geometry}
              config={cfConfig}
              palette={rendered.pal}
              accessibleDescription={`Continuity Flow ${block.title}`}
            />
          </div>
        )}
      </div>
    </div>
  );
};

const StandardVizBlockContent: React.FC<{ block: VisualizationBlock; refreshToken: number }> = ({
  block,
  refreshToken,
}) => {
  const [result, setResult] = useState<DataQueryResult | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const queryKey = JSON.stringify(block.config.query);

  useEffect(() => {
    let active = true;
    setLoading(true);
    api
      .runQuery(block.config.query)
      .then((res) => {
        if (active) {
          setResult(res);
          setLoading(false);
          setError(null);
        }
      })
      .catch((err) => {
        if (active) {
          setError(err.message || 'Query error');
          setLoading(false);
        }
      });
    return () => {
      active = false;
    };
  }, [queryKey, refreshToken]);

  return (
    <div className="w-full h-full flex flex-col p-3 overflow-hidden">
      <div className="mb-1.5 flex items-baseline justify-between gap-2">
        <div className="font-display text-xs font-bold text-ink truncate">{block.title}</div>
        <div className="font-mono text-[11px] text-ink-muted shrink-0">
          {block.config.model}
        </div>
      </div>
      <div className="flex-1 min-h-0 overflow-hidden">
        <VisualizationRenderer
          model={block.config.model}
          query={block.config.query}
          encoding={block.config.encoding}
          result={result}
          loading={loading}
          error={error}
          compact
        />
      </div>
    </div>
  );
};

const VizBlockContent: React.FC<{ block: VisualizationBlock; refreshToken: number }> = ({
  block,
  refreshToken,
}) => {
  if (block.config.model === 'continuity_flow') {
    return <ContinuityFlowBlockContent block={block} refreshToken={refreshToken} />;
  }
  return <StandardVizBlockContent block={block} refreshToken={refreshToken} />;
};

export const WorkbenchView: React.FC<WorkbenchViewProps> = ({
  workspaceIdFromUrl,
  refreshToken,
  onNavigateWorkspace,
  onNotify,
}) => {
  const [workspaces, setWorkspaces] = useState<WorkspaceConfig[]>([]);
  const [activeWs, setActiveWs] = useState<WorkspaceConfig | null>(null);
  const [saveState, setSaveState] = useState<'saved' | 'unsaved' | 'saving'>('saved');
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [zoom, setZoom] = useState(0.85);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [mobileView, setMobileView] = useState<'canvas' | 'inspector'>('canvas');
  const [exportMenuOpen, setExportMenuOpen] = useState(false);
  const [isExportingCanvas, setIsExportingCanvas] = useState(false);
  const [wsMenuOpen, setWsMenuOpen] = useState(false);
  const [insertMenuOpen, setInsertMenuOpen] = useState(false);
  const [deleteDialogOpen, setDeleteDialogOpen] = useState(false);

  // Undo / Redo stacks (canvas & block config only)
  const [undoStack, setUndoStack] = useState<WorkspaceConfig[]>([]);
  const [redoStack, setRedoStack] = useState<WorkspaceConfig[]>([]);

  const viewportRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLDivElement | null>(null);
  const exportMenuRef = useRef<HTMLDivElement | null>(null);
  const wsMenuRef = useRef<HTMLDivElement | null>(null);
  const insertMenuRef = useRef<HTMLDivElement | null>(null);
  const activeWsRef = useRef<WorkspaceConfig | null>(activeWs);
  const zoomRef = useRef(zoom);
  const panRef = useRef(pan);

  useEffect(() => {
    activeWsRef.current = activeWs;
  }, [activeWs]);

  useEffect(() => {
    zoomRef.current = zoom;
  }, [zoom]);

  useEffect(() => {
    panRef.current = pan;
  }, [pan]);

  const dragRef = useRef<{
    type: 'move' | 'resize' | 'pan';
    startX: number;
    startY: number;
    initialBlocks: Map<string, { x: number; y: number; w: number; h: number }>;
    initialPan: { x: number; y: number };
    snapshotBeforeDrag: WorkspaceConfig;
    hasMoved: boolean;
    targetId?: string;
  } | null>(null);

  const pinchRef = useRef<{
    startDist: number;
    startZoom: number;
    startMidX: number;
    startMidY: number;
    startPan: { x: number; y: number };
  } | null>(null);

  const loadWorkspaceList = useCallback(async () => {
    try {
      const { workspaces: list } = await api.listWorkspaces();
      setWorkspaces(list);
      return list;
    } catch {
      return [];
    }
  }, []);

  const openWorkspace = useCallback(
    async (id: string) => {
      try {
        const { workspace: serverWs } = await api.getWorkspace(id);
        const draft = await getWorkspaceDraft(id);
        if (draft && draft.workspace.version >= serverWs.version && JSON.stringify(draft.workspace) !== JSON.stringify(serverWs)) {
          setActiveWs(draft.workspace);
          setSaveState('unsaved');
          onNotify('Restored local IndexedDB draft for this workspace.');
        } else {
          setActiveWs(serverWs);
          setSaveState('saved');
        }
        setSelectedIds([]);
        setUndoStack([]);
        setRedoStack([]);
        onNavigateWorkspace(id);
      } catch (err) {
        onNotify(err instanceof Error ? err.message : 'Failed to open workspace', 'error');
      }
    },
    [onNavigateWorkspace, onNotify]
  );

  useEffect(() => {
    loadWorkspaceList().then((list) => {
      if (workspaceIdFromUrl) {
        openWorkspace(workspaceIdFromUrl);
      } else if (list.length > 0 && !activeWs) {
        openWorkspace(list[0].id);
      }
    });
  }, [workspaceIdFromUrl]);

  // Persist drafts to IndexedDB whenever activeWs changes while unsaved
  useEffect(() => {
    if (activeWs && saveState === 'unsaved') {
      saveWorkspaceDraft(activeWs);
    }
  }, [activeWs, saveState]);

  const mutateWorkspace = useCallback((mutator: (ws: WorkspaceConfig) => WorkspaceConfig, recordHistory = true) => {
    setActiveWs((prev) => {
      if (!prev) return prev;
      if (recordHistory) {
        setUndoStack((u) => [...u.slice(-29), prev]);
        setRedoStack([]);
      }
      setSaveState('unsaved');
      return mutator(prev);
    });
  }, []);

  const handleCreateBlankWorkspace = async () => {
    const name = `Workspace ${workspaces.length + 1}`;
    try {
      const { workspace } = await api.createWorkspace({ name, blocks: [] });
      await loadWorkspaceList();
      setActiveWs(workspace);
      setSaveState('saved');
      setSelectedIds([]);
      setUndoStack([]);
      setRedoStack([]);
      onNavigateWorkspace(workspace.id);
      onNotify(`Created blank workspace "${workspace.name}".`);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Failed to create workspace', 'error');
    }
  };

  const handleDuplicateWorkspace = async () => {
    if (!activeWs) return;
    try {
      const { workspace } = await api.createWorkspace({
        name: `${activeWs.name} (Copy)`,
        canvas: activeWs.canvas,
        blocks: JSON.parse(JSON.stringify(activeWs.blocks)),
      });
      await loadWorkspaceList();
      setActiveWs(workspace);
      setSaveState('saved');
      onNavigateWorkspace(workspace.id);
      onNotify(`Duplicated workspace as "${workspace.name}".`);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Failed to duplicate workspace', 'error');
    }
  };

  const handleDeleteWorkspace = async () => {
    if (!activeWs) return;
    setDeleteDialogOpen(false);
    try {
      const deletedId = activeWs.id;
      const deletedName = activeWs.name;
      await api.deleteWorkspace(deletedId);
      await clearWorkspaceDraft(deletedId);
      const remaining = await loadWorkspaceList();
      if (remaining.length > 0) {
        openWorkspace(remaining[0].id);
      } else {
        setActiveWs(null);
        onNavigateWorkspace(null);
      }
      onNotify(`Deleted “${deletedName}”.`);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Could not delete the workspace. Your saved plays are unchanged.', 'error');
    }
  };

  const handleFitCanvas = useCallback(() => {
    const vp = viewportRef.current;
    const ws = activeWsRef.current;
    if (!vp || !ws) return;
    const fitW = (vp.clientWidth - 48) / Math.max(1, ws.canvas.width);
    const fitH = (vp.clientHeight - 48) / Math.max(1, ws.canvas.height);
    const next = Math.min(1, Math.max(0.25, Math.min(fitW, fitH)));
    setZoom(Number(next.toFixed(2)));
    setPan({ x: 0, y: 0 });
  }, []);

  useEffect(() => {
    if (!activeWs || typeof window === 'undefined') return;
    if (window.innerWidth >= 1024) return;
    const t = setTimeout(handleFitCanvas, 80);
    return () => clearTimeout(t);
  }, [activeWs?.id, handleFitCanvas]);

  useEffect(() => {
    if (!wsMenuOpen && !insertMenuOpen && !exportMenuOpen) return;
    const onDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (wsMenuRef.current && !wsMenuRef.current.contains(target)) setWsMenuOpen(false);
      if (insertMenuRef.current && !insertMenuRef.current.contains(target)) setInsertMenuOpen(false);
      if (exportMenuRef.current && !exportMenuRef.current.contains(target)) setExportMenuOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setWsMenuOpen(false);
        setInsertMenuOpen(false);
        setExportMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [wsMenuOpen, insertMenuOpen, exportMenuOpen]);

  const handleExplicitSave = async () => {
    if (!activeWs) return;
    setSaveState('saving');
    try {
      const { workspace } = await api.saveWorkspace(activeWs.id, {
        name: activeWs.name,
        expectedVersion: activeWs.version,
        canvas: activeWs.canvas,
        blocks: activeWs.blocks,
      });
      await clearWorkspaceDraft(workspace.id);
      setActiveWs(workspace);
      setSaveState('saved');
      await loadWorkspaceList();
      onNotify(`Saved "${workspace.name}" (v${workspace.version}).`);
    } catch (err) {
      setSaveState('unsaved');
      onNotify(err instanceof Error ? err.message : 'Save failed', 'error');
    }
  };

  const handleUndo = () => {
    if (undoStack.length === 0 || !activeWs) return;
    const prev = undoStack[undoStack.length - 1];
    setUndoStack((u) => u.slice(0, -1));
    setRedoStack((r) => [...r, activeWs]);
    setActiveWs(prev);
    setSaveState('unsaved');
  };

  const handleRedo = () => {
    if (redoStack.length === 0 || !activeWs) return;
    const next = redoStack[redoStack.length - 1];
    setRedoStack((r) => r.slice(0, -1));
    setUndoStack((u) => [...u, activeWs]);
    setActiveWs(next);
    setSaveState('unsaved');
  };

  const addVisualizationBlock = () => {
    if (!activeWs) return;
    const maxZ = activeWs.blocks.reduce((m, b) => Math.max(m, b.zIndex), 0);
    const offset = (activeWs.blocks.length % 6) * 28;
    const x = Math.min(Math.max(0, activeWs.canvas.width - 240), 60 + offset);
    const y = Math.min(Math.max(0, activeWs.canvas.height - 180), 60 + offset);
    const mins = getVisualizationConstraints('bar');
    const sized = clampBlockDimensionsToCanvas(
      520,
      360,
      x,
      y,
      activeWs.canvas.width,
      activeWs.canvas.height,
      mins.minWidth,
      mins.minHeight
    );
    const newBlock: VisualizationBlock = {
      id: `viz-${Date.now()}`,
      kind: 'visualization',
      title: 'New Visualization',
      x,
      y,
      width: sized.width,
      height: sized.height,
      zIndex: maxZ + 1,
      groupId: null,
      config: {
        schemaVersion: 1,
        model: 'bar',
        query: JSON.parse(JSON.stringify(DEFAULT_QUERY_CONFIG)),
        encoding: JSON.parse(JSON.stringify(DEFAULT_ENCODING_CONFIG)),
      },
    };
    mutateWorkspace((ws) => ({ ...ws, blocks: [...ws.blocks, newBlock] }));
    setSelectedIds([newBlock.id]);
  };

  const addEditorialBlock = (variant: EditorialBlock['variant']) => {
    if (!activeWs) return;
    const maxZ = activeWs.blocks.reduce((m, b) => Math.max(m, b.zIndex), 0);
    const offset = (activeWs.blocks.length % 6) * 28;
    const defaults: Record<EditorialBlock['variant'], { text: string; size: number; weight: 400 | 600 | 700; bg: string; w: number; h: number }> = {
      title: { text: 'Listening Study Title', size: 28, weight: 700, bg: '#FFFFFF', w: 460, h: 72 },
      subtitle: { text: 'Scope & methodology summary', size: 16, weight: 600, bg: '#FFFFFF', w: 420, h: 56 },
      body: { text: 'Editorial reflection on observed patterns and data scope.', size: 14, weight: 400, bg: '#FFFFFF', w: 380, h: 120 },
      annotation: { text: 'Annotation: peak activity window', size: 12, weight: 600, bg: '#FFE8A3', w: 260, h: 76 },
      legend: { text: 'Legend: Solid = Count · Cream = Zero', size: 12, weight: 400, bg: '#F5F4EF', w: 280, h: 64 },
    };
    const d = defaults[variant];
    const newBlock: EditorialBlock = {
      id: `ed-${Date.now()}`,
      kind: 'editorial',
      variant,
      text: d.text,
      attachedToBlockId: null,
      x: 80 + offset,
      y: 80 + offset,
      width: d.w,
      height: d.h,
      zIndex: maxZ + 1,
      groupId: null,
      style: {
        fontFamily: variant === 'annotation' || variant === 'legend' ? 'mono' : 'sans',
        fontSize: d.size,
        fontWeight: d.weight,
        color: '#111111',
        backgroundColor: d.bg,
        backgroundOpacity: 1,
        borderColor: '#DDDCD5',
        borderWidth: variant === 'title' ? 0 : 1,
        padding: 12,
        textAlign: 'left',
        lineHeight: 1.4,
        letterSpacing: 0,
      },
    };
    mutateWorkspace((ws) => ({ ...ws, blocks: [...ws.blocks, newBlock] }));
    setSelectedIds([newBlock.id]);
  };

  // Keyboard shortcuts for selection nudge / delete / undo
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName)) return;
      if (!activeWs) return;

      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        if (e.shiftKey) handleRedo();
        else handleUndo();
        return;
      }

      if (selectedIds.length === 0) return;

      if (e.key === 'Delete' || e.key === 'Backspace') {
        e.preventDefault();
        mutateWorkspace((ws) => ({
          ...ws,
          blocks: clearDanglingAttachments(ws.blocks.filter((b) => !selectedIds.includes(b.id))),
        }));
        setSelectedIds([]);
      } else if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(e.key)) {
        e.preventDefault();
        const step = e.shiftKey ? 20 : 4;
        const dx = e.key === 'ArrowLeft' ? -step : e.key === 'ArrowRight' ? step : 0;
        const dy = e.key === 'ArrowUp' ? -step : e.key === 'ArrowDown' ? step : 0;
        mutateWorkspace((ws) => {
          const attachedIds = getAttachedEditorialIds(ws.blocks, selectedIds);
          return {
            ...ws,
            blocks: ws.blocks.map((b) =>
              selectedIds.includes(b.id) || attachedIds.has(b.id)
                ? {
                    ...b,
                    x: Math.max(0, Math.min(ws.canvas.width - b.width, b.x + dx)),
                    y: Math.max(0, Math.min(ws.canvas.height - b.height, b.y + dy)),
                  }
                : b
            ),
          };
        });
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [activeWs, selectedIds, undoStack, redoStack]);

  // Ref-stabilized pointer drag / resize / pan handling (never tears down mid-drag)
  useEffect(() => {
    const onPointerMove = (e: PointerEvent) => {
      const drag = dragRef.current;
      const ws = activeWsRef.current;
      if (!drag || !ws) return;
      if (ws.canvas.locked && drag.type === 'pan') return;

      const curZoom = zoomRef.current;
      const dxPx = e.clientX - drag.startX;
      const dyPx = e.clientY - drag.startY;
      if (!drag.hasMoved && Math.abs(dxPx) + Math.abs(dyPx) > 2) {
        drag.hasMoved = true;
        if (drag.type === 'move' || drag.type === 'resize') {
          setUndoStack((u) => [...u.slice(-29), drag.snapshotBeforeDrag]);
          setRedoStack([]);
        }
      }

      if (drag.type === 'pan') {
        setPan({
          x: drag.initialPan.x + dxPx,
          y: drag.initialPan.y + dyPx,
        });
        return;
      }

      const dx = dxPx / curZoom;
      const dy = dyPx / curZoom;
      const snap = (v: number) =>
        ws.canvas.snapToGrid
          ? Math.round(v / ws.canvas.gridSize) * ws.canvas.gridSize
          : Math.round(v);
      const wsGuides = normalizeWorkspaceGuides(ws.canvas.guides);
      const guideLines =
        ws.canvas.snapToGuides && wsGuides.enabled
          ? getWorkspaceGuideSnapLines(ws.canvas, wsGuides)
          : null;
      const guideThreshold = Math.max(4, 8 / Math.max(0.25, curZoom));

      if (drag.type === 'move') {
        setActiveWs((prev) => {
          if (!prev) return prev;
          return {
            ...prev,
            blocks: prev.blocks.map((b) => {
              const init = drag.initialBlocks.get(b.id);
              if (!init) return b;
              let nextX = snap(init.x + dx);
              let nextY = snap(init.y + dy);
              if (guideLines) {
                const snapped = snapRectToGuides(
                  nextX,
                  nextY,
                  b.width,
                  b.height,
                  guideLines,
                  guideThreshold
                );
                nextX = snapped.x;
                nextY = snapped.y;
              }
              return {
                ...b,
                x: Math.max(0, Math.min(prev.canvas.width - b.width, nextX)),
                y: Math.max(0, Math.min(prev.canvas.height - b.height, nextY)),
              };
            }),
          };
        });
        setSaveState('unsaved');
      } else if (drag.type === 'resize' && drag.targetId) {
        const init = drag.initialBlocks.get(drag.targetId);
        if (!init) return;
        setActiveWs((prev) => {
          if (!prev) return prev;
          return {
            ...prev,
            blocks: prev.blocks.map((b) => {
              if (b.id !== drag.targetId) return b;
              const mins =
                b.kind === 'visualization'
                  ? getVisualizationConstraints(b.config.model)
                  : EDITORIAL_MIN_DIMENSIONS;
              let nextW = snap(init.w + dx);
              let nextH = snap(init.h + dy);
              if (guideLines) {
                const snapped = snapSizeToGuides(
                  b.x,
                  b.y,
                  nextW,
                  nextH,
                  guideLines,
                  guideThreshold
                );
                nextW = snapped.width;
                nextH = snapped.height;
              }
              const clamped = clampBlockDimensionsToCanvas(
                nextW,
                nextH,
                b.x,
                b.y,
                prev.canvas.width,
                prev.canvas.height,
                mins.minWidth,
                mins.minHeight
              );
              return {
                ...b,
                width: clamped.width,
                height: clamped.height,
              };
            }),
          };
        });
        setSaveState('unsaved');
      }
    };

    const onPointerUp = () => {
      dragRef.current = null;
    };

    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerup', onPointerUp);
    window.addEventListener('pointercancel', onPointerUp);
    return () => {
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', onPointerUp);
      window.removeEventListener('pointercancel', onPointerUp);
    };
  }, []);

  // Two-finger pinch-to-zoom (touchscreen & trackpad ctrl+wheel)
  useEffect(() => {
    const el = viewportRef.current;
    if (!el) return;

    const getTouchDist = (t1: Touch, t2: Touch) =>
      Math.hypot(t2.clientX - t1.clientX, t2.clientY - t1.clientY);

    const onTouchStart = (e: TouchEvent) => {
      const ws = activeWsRef.current;
      if (!ws) return;
      if (e.touches.length === 2) {
        e.preventDefault();
        if (ws.canvas.locked) return;
        dragRef.current = null;
        const t1 = e.touches[0];
        const t2 = e.touches[1];
        pinchRef.current = {
          startDist: Math.max(1, getTouchDist(t1, t2)),
          startZoom: zoomRef.current,
          startMidX: (t1.clientX + t2.clientX) / 2,
          startMidY: (t1.clientY + t2.clientY) / 2,
          startPan: { ...panRef.current },
        };
      }
    };

    const onTouchMove = (e: TouchEvent) => {
      const ws = activeWsRef.current;
      const pinch = pinchRef.current;
      if (!ws || !pinch) return;
      if (e.touches.length === 2) {
        e.preventDefault();
        if (ws.canvas.locked) return;
        const t1 = e.touches[0];
        const t2 = e.touches[1];
        const dist = getTouchDist(t1, t2);
        const ratio = dist / pinch.startDist;
        const nextZoom = Math.min(2.5, Math.max(0.25, Number((pinch.startZoom * ratio).toFixed(3))));
        const midX = (t1.clientX + t2.clientX) / 2;
        const midY = (t1.clientY + t2.clientY) / 2;

        setZoom(nextZoom);
        setPan({
          x: pinch.startPan.x + (midX - pinch.startMidX),
          y: pinch.startPan.y + (midY - pinch.startMidY),
        });
      }
    };

    const onTouchEnd = (e: TouchEvent) => {
      if (e.touches.length < 2) {
        pinchRef.current = null;
      }
    };

    const onWheel = (e: WheelEvent) => {
      const ws = activeWsRef.current;
      if (!ws) return;
      // Trackpad 2-finger pinch sends wheel with ctrlKey=true (or metaKey)
      if (e.ctrlKey || e.metaKey) {
        e.preventDefault();
        if (ws.canvas.locked) return;
        const factor = 1 - e.deltaY * 0.006;
        setZoom((z) => Math.min(2.5, Math.max(0.25, Number((z * factor).toFixed(3)))));
      }
    };

    el.addEventListener('touchstart', onTouchStart, { passive: false });
    el.addEventListener('touchmove', onTouchMove, { passive: false });
    el.addEventListener('touchend', onTouchEnd);
    el.addEventListener('touchcancel', onTouchEnd);
    el.addEventListener('wheel', onWheel, { passive: false });

    return () => {
      el.removeEventListener('touchstart', onTouchStart);
      el.removeEventListener('touchmove', onTouchMove);
      el.removeEventListener('touchend', onTouchEnd);
      el.removeEventListener('touchcancel', onTouchEnd);
      el.removeEventListener('wheel', onWheel);
    };
  }, [activeWs?.id, mobileView]);

  useEffect(() => {
    if (!exportMenuOpen) return;
    const onDown = (e: MouseEvent) => {
      if (exportMenuRef.current && !exportMenuRef.current.contains(e.target as Node)) {
        setExportMenuOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setExportMenuOpen(false);
    };
    window.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [exportMenuOpen]);

  const exportCompositionJson = () => {
    if (!activeWs) return;
    const blob = new Blob([JSON.stringify(activeWs, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${activeWs.name.toLowerCase().replace(/\s+/g, '-')}.neecap.json`;
    a.click();
    URL.revokeObjectURL(url);
    setExportMenuOpen(false);
  };

  const handleExportSvg = () => {
    if (!activeWs || !canvasRef.current) return;
    try {
      exportWorkbenchAsSvg(canvasRef.current, activeWs);
      setExportMenuOpen(false);
      onNotify(`Exported "${activeWs.name}" as SVG.`);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'SVG export failed', 'error');
    }
  };

  const handleExportPng = async () => {
    if (!activeWs || !canvasRef.current || isExportingCanvas) return;
    setIsExportingCanvas(true);
    try {
      await exportWorkbenchAsPng(canvasRef.current, activeWs, 2);
      setExportMenuOpen(false);
      onNotify(`Exported "${activeWs.name}" as PNG.`);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'PNG export failed', 'error');
    } finally {
      setIsExportingCanvas(false);
    }
  };

  return (
    <div className="flex flex-col flex-1 min-h-0 h-[calc(100dvh-52px)] lg:h-auto overflow-hidden bg-bg">
      <WorkbenchToolbar
        activeWs={activeWs}
        workspaces={workspaces}
        saveState={saveState}
        isExportingCanvas={isExportingCanvas}
        canUndo={undoStack.length > 0}
        canRedo={redoStack.length > 0}
        zoom={zoom}
        mobileView={mobileView}
        onMobileViewChange={setMobileView}
        onOpenWorkspace={(id) => { void openWorkspace(id); }}
        onRenameWorkspace={(name) => mutateWorkspace((ws) => ({ ...ws, name }), false)}
        onCreateWorkspace={() => { void handleCreateBlankWorkspace(); }}
        onDuplicateWorkspace={() => { void handleDuplicateWorkspace(); }}
        onRequestDelete={() => setDeleteDialogOpen(true)}
        onInsertVisualization={addVisualizationBlock}
        onInsertEditorial={(kind) => addEditorialBlock(kind)}
        onUndo={handleUndo}
        onRedo={handleRedo}
        onZoomBy={(delta) => setZoom((z) => Math.min(2.5, Math.max(0.25, Number((z + delta).toFixed(2))))) }
        onResetZoom={() => { setZoom(1); setPan({ x: 0, y: 0 }); }}
        onFit={handleFitCanvas}
        onToggleLock={() => mutateWorkspace((ws) => ({ ...ws, canvas: { ...ws.canvas, locked: !ws.canvas.locked } }))}
        onSave={() => { void handleExplicitSave(); }}
        onExportSvg={handleExportSvg}
        onExportPng={() => { void handleExportPng(); }}
        onExportJson={exportCompositionJson}
      />

      {/* Main Workbench Area: Blank Empty Prompt or Canvas + Fixed Right Inspector */}
      {!activeWs ? (
        <div className="flex-1 flex items-center justify-center p-6 md:p-12 bg-bg overflow-y-auto">
          <div className="w-full max-w-xl border-t-2 border-ink pt-6">
            <div className="font-mono text-[11px] leading-[14px] text-accent font-semibold">03 / Studio</div>
            <h1 className="mt-3 font-display text-[40px] leading-[44px] md:text-[56px] md:leading-[58px] font-bold tracking-[-0.035em] text-ink">
              Workbench
            </h1>
            <p className="mt-4 text-[14px] leading-[22px] text-ink-muted max-w-[56ch]">
              Workspaces start blank with zero starter blocks. Create a named workspace to compose visualizations,
              editorial text, and annotations freely, or transfer a chart directly from Data Explorer.
            </p>
            <button
              type="button"
              onClick={handleCreateBlankWorkspace}
              className="mt-6 inline-flex items-center gap-2 h-11 px-5 rounded-[2px] text-[14px] font-medium bg-accent text-accent-ink hover:bg-accent-hover cursor-pointer"
            >
              <Plus className="w-4 h-4" aria-hidden="true" />
              <span>Create blank workspace</span>
            </button>
          </div>
        </div>
      ) : (
        <div className="flex-1 flex min-h-0 overflow-hidden">
          {/* Freeform Canvas Viewport */}
          <div
            ref={viewportRef}
            className={`flex-1 ${
              activeWs.canvas.locked ? 'overflow-hidden' : 'overflow-auto'
            } nc-desk bg-surface-muted p-4 md:p-8 relative ${
              mobileView === 'inspector' ? 'hidden lg:block' : 'block'
            }`}
            style={{ touchAction: 'none' }}
            onPointerDown={(e) => {
              if (e.target === e.currentTarget) {
                setSelectedIds([]);
                if (!activeWs.canvas.locked) {
                  dragRef.current = {
                    type: 'pan',
                    startX: e.clientX,
                    startY: e.clientY,
                    initialBlocks: new Map(),
                    initialPan: { ...pan },
                    snapshotBeforeDrag: activeWs,
                    hasMoved: false,
                  };
                }
              }
            }}
          >
            <div
              ref={canvasRef}
              className="mx-auto relative border border-border-strong shadow-[var(--shadow-float)] origin-top-left"
              style={{
                width: activeWs.canvas.width,
                height: activeWs.canvas.height,
                backgroundColor: activeWs.canvas.backgroundColor,
                transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})`,
                backgroundImage: activeWs.canvas.showGrid
                  ? `radial-gradient(${activeWs.canvas.backgroundColor.toLowerCase() === '#111111' ? '#2B3742' : '#D5DBDE'} 1px, transparent 1px)`
                  : undefined,
                backgroundSize: activeWs.canvas.showGrid
                  ? `${activeWs.canvas.gridSize}px ${activeWs.canvas.gridSize}px`
                  : undefined,
              }}
              onPointerDown={(e) => {
                if (e.target === e.currentTarget) {
                  setSelectedIds([]);
                  if (!activeWs.canvas.locked) {
                    dragRef.current = {
                      type: 'pan',
                      startX: e.clientX,
                      startY: e.clientY,
                      initialBlocks: new Map(),
                      initialPan: { ...pan },
                      snapshotBeforeDrag: activeWs,
                      hasMoved: false,
                    };
                  }
                }
              }}
            >
              {(() => {
                const guides = normalizeWorkspaceGuides(activeWs.canvas.guides);
                if (!guides.enabled) return null;
                const rects = computeWorkspaceGuideRects(activeWs.canvas, guides);
                if (rects.length === 0) return null;
                const isDarkBg = activeWs.canvas.backgroundColor.toLowerCase() === '#111111';
                return (
                  <div
                    className="absolute inset-0 pointer-events-none overflow-hidden"
                    style={{ zIndex: 0 }}
                    aria-hidden="true"
                  >
                    {rects.map((rect, idx) => (
                      <div
                        key={idx}
                        className="absolute"
                        style={{
                          left: rect.x,
                          top: rect.y,
                          width: rect.width,
                          height: rect.height,
                          boxSizing: 'border-box',
                          backgroundColor:
                            guides.style === 'filled'
                              ? isDarkBg
                                ? 'rgba(225,220,201,0.10)'
                                : 'rgba(17,17,17,0.06)'
                              : 'transparent',
                          border:
                            guides.style === 'outline'
                              ? `1px solid ${isDarkBg ? 'rgba(225,220,201,0.4)' : 'rgba(17,17,17,0.3)'}`
                              : 'none',
                        }}
                      />
                    ))}
                  </div>
                );
              })()}

              {activeWs.blocks.length === 0 && (
                <div className="absolute inset-0 flex items-center justify-center pointer-events-none p-6">
                  <div className="text-center space-y-2">
                    <div className="font-display text-[28px] leading-[30px] md:text-[36px] md:leading-[38px] font-bold tracking-[-0.03em] text-ink">
                      Blank canvas
                    </div>
                    <div className="font-mono text-[11px] leading-[14px] text-ink-muted tabular-nums">
                      {activeWs.canvas.width} × {activeWs.canvas.height}
                    </div>
                    <div className="text-[12px] leading-[17px] text-ink-muted pt-1">
                      Insert a visualization, editorial block, or annotation to start.
                    </div>
                  </div>
                </div>
              )}

              <svg
                className="absolute inset-0 pointer-events-none overflow-visible"
                width={activeWs.canvas.width}
                height={activeWs.canvas.height}
                style={{ zIndex: 0 }}
                aria-hidden="true"
              >
                {activeWs.blocks.map((block) => {
                  if (block.kind !== 'editorial' || !block.attachedToBlockId) return null;
                  const target = activeWs.blocks.find(
                    (b) => b.id === block.attachedToBlockId && b.kind === 'visualization'
                  );
                  if (!target) return null;
                  const x1 = block.x + block.width / 2;
                  const y1 = block.y + block.height / 2;
                  const x2 = target.x + target.width / 2;
                  const y2 = target.y + target.height / 2;
                  return (
                    <g key={`attach-${block.id}`}>
                      <line
                        x1={x1}
                        y1={y1}
                        x2={x2}
                        y2={y2}
                        stroke="var(--color-border-strong)"
                        strokeWidth={1.5}
                        strokeDasharray="4 4"
                      />
                      <circle cx={x2} cy={y2} r={3.5} fill="var(--color-signal)" stroke="var(--color-surface)" strokeWidth={1} />
                    </g>
                  );
                })}
              </svg>

              {[...activeWs.blocks]
                .sort((a, b) => a.zIndex - b.zIndex)
                .map((block) => {
                  const isSelected = selectedIds.includes(block.id);

                  return (
                    <div
                      key={block.id}
                      data-block-id={block.id}
                      onPointerDown={(e) => {
                        e.stopPropagation();
                        let nextSelection = selectedIds;
                        if (e.shiftKey) {
                          nextSelection = selectedIds.includes(block.id)
                            ? selectedIds.filter((id) => id !== block.id)
                            : [...selectedIds, block.id];
                        } else if (!selectedIds.includes(block.id)) {
                          if (block.groupId) {
                            nextSelection = activeWs.blocks
                              .filter((b) => b.groupId === block.groupId)
                              .map((b) => b.id);
                          } else {
                            nextSelection = [block.id];
                          }
                        }
                        setSelectedIds(nextSelection);

                        const map = new Map<string, { x: number; y: number; w: number; h: number }>();
                        const movedIds = new Set(nextSelection);
                        getAttachedEditorialIds(activeWs.blocks, nextSelection).forEach((id) => movedIds.add(id));
                        activeWs.blocks.forEach((b) => {
                          if (movedIds.has(b.id)) {
                            map.set(b.id, { x: b.x, y: b.y, w: b.width, h: b.height });
                          }
                        });
                        dragRef.current = {
                          type: 'move',
                          startX: e.clientX,
                          startY: e.clientY,
                          initialBlocks: map,
                          initialPan: pan,
                          snapshotBeforeDrag: activeWs,
                          hasMoved: false,
                        };
                      }}
                      className={`absolute select-none group cursor-grab active:cursor-grabbing ${
                        isSelected
                          ? 'ring-2 ring-accent'
                          : 'hover:ring-1 hover:ring-ink-muted'
                      }`}
                      style={{
                        left: block.x,
                        top: block.y,
                        width: block.width,
                        height: block.height,
                        zIndex: block.zIndex,
                        touchAction: 'none',
                      }}
                    >
                      {block.kind === 'visualization' ? (
                        <div className="w-full h-full bg-surface border border-border pointer-events-none">
                          <VizBlockContent block={block} refreshToken={refreshToken} />
                        </div>
                      ) : (
                        <div
                          className="w-full h-full overflow-hidden whitespace-pre-wrap break-words"
                          style={{
                            fontFamily:
                              block.style.fontFamily === 'mono'
                                ? 'var(--font-mono)'
                                : 'var(--font-sans)',
                            fontSize: block.style.fontSize,
                            fontWeight: block.style.fontWeight,
                            color: block.style.color,
                            backgroundColor: block.style.backgroundColor,
                            opacity: block.style.backgroundOpacity,
                            borderColor: block.style.borderColor,
                            borderWidth: block.style.borderWidth,
                            borderStyle: block.style.borderWidth > 0 ? 'solid' : 'none',
                            padding: block.style.padding,
                            textAlign: block.style.textAlign,
                            lineHeight: block.style.lineHeight,
                            letterSpacing: `${block.style.letterSpacing}px`,
                          }}
                        >
                          {block.text}
                        </div>
                      )}

                      {/* Corner Resize Handle */}
                      {isSelected && (
                        <div
                          onPointerDown={(e) => {
                            e.stopPropagation();
                            const map = new Map<string, { x: number; y: number; w: number; h: number }>();
                            map.set(block.id, {
                              x: block.x,
                              y: block.y,
                              w: block.width,
                              h: block.height,
                            });
                            dragRef.current = {
                              type: 'resize',
                              startX: e.clientX,
                              startY: e.clientY,
                              initialBlocks: map,
                              initialPan: pan,
                              snapshotBeforeDrag: activeWs,
                              hasMoved: false,
                              targetId: block.id,
                            };
                          }}
                          className="absolute -right-1.5 -bottom-1.5 w-4 h-4 bg-accent border border-accent-ink cursor-nwse-resize"
                          style={{ touchAction: 'none' }}
                          title="Resize block"
                        />
                      )}
                    </div>
                  );
                })}
            </div>
          </div>

          {/* Permanent Fixed Right-Side Inspector Panel */}
          <aside
            aria-label="Contextual Inspector"
            className={`w-full lg:w-[320px] bg-surface border-l border-border overflow-y-auto shrink-0 ${
              mobileView === 'canvas' ? 'hidden lg:block' : 'block'
            }`}
          >
            <WorkbenchInspector
              workspace={activeWs}
              selectedIds={selectedIds}
              onUpdateCanvas={(patch) =>
                mutateWorkspace((ws) => ({ ...ws, canvas: { ...ws.canvas, ...patch } }))
              }
              onUpdateBlock={(id, updater) =>
                mutateWorkspace((ws) => ({
                  ...ws,
                  blocks: ws.blocks.map((b) => (b.id === id ? updater(b) : b)),
                }))
              }
              onDuplicateSelected={() => {
                const copies: WorkspaceBlock[] = [];
                let maxZ = activeWs.blocks.reduce((m, b) => Math.max(m, b.zIndex), 0);
                activeWs.blocks.forEach((b) => {
                  if (selectedIds.includes(b.id)) {
                    maxZ++;
                    copies.push({
                      ...JSON.parse(JSON.stringify(b)),
                      id: `blk-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
                      x: b.x + 24,
                      y: b.y + 24,
                      zIndex: maxZ,
                      groupId: null,
                    });
                  }
                });
                mutateWorkspace((ws) => ({ ...ws, blocks: [...ws.blocks, ...copies] }));
                setSelectedIds(copies.map((c) => c.id));
              }}
              onDeleteSelected={() => {
                mutateWorkspace((ws) => ({
                  ...ws,
                  blocks: clearDanglingAttachments(ws.blocks.filter((b) => !selectedIds.includes(b.id))),
                }));
                setSelectedIds([]);
              }}
              onLayerChange={(dir) => {
                mutateWorkspace((ws) => ({
                  ...ws,
                  blocks: ws.blocks.map((b) =>
                    selectedIds.includes(b.id)
                      ? { ...b, zIndex: Math.max(1, b.zIndex + (dir === 'up' ? 1 : -1)) }
                      : b
                  ),
                }));
              }}
              onAlign={(mode) => {
                const sel = activeWs.blocks.filter((b) => selectedIds.includes(b.id));
                if (sel.length < 2) return;
                const minX = Math.min(...sel.map((b) => b.x));
                const maxX = Math.max(...sel.map((b) => b.x + b.width));
                const minY = Math.min(...sel.map((b) => b.y));
                const maxY = Math.max(...sel.map((b) => b.y + b.height));
                const midX = (minX + maxX) / 2;
                const midY = (minY + maxY) / 2;

                mutateWorkspace((ws) => ({
                  ...ws,
                  blocks: ws.blocks.map((b) => {
                    if (!selectedIds.includes(b.id)) return b;
                    if (mode === 'left') return { ...b, x: minX };
                    if (mode === 'center') return { ...b, x: midX - b.width / 2 };
                    if (mode === 'right') return { ...b, x: maxX - b.width };
                    if (mode === 'top') return { ...b, y: minY };
                    if (mode === 'middle') return { ...b, y: midY - b.height / 2 };
                    return { ...b, y: maxY - b.height };
                  }),
                }));
              }}
              onDistribute={(axis) => {
                const sel = activeWs.blocks
                  .filter((b) => selectedIds.includes(b.id))
                  .sort((a, b) => (axis === 'horizontal' ? a.x - b.x : a.y - b.y));
                if (sel.length < 3) return;
                const first = sel[0];
                const last = sel[sel.length - 1];
                const span =
                  axis === 'horizontal' ? last.x - first.x : last.y - first.y;
                const step = span / (sel.length - 1);
                const coords = new Map(
                  sel.map((b, i) => [
                    b.id,
                    axis === 'horizontal' ? first.x + i * step : first.y + i * step,
                  ])
                );
                mutateWorkspace((ws) => ({
                  ...ws,
                  blocks: ws.blocks.map((b) => {
                    const v = coords.get(b.id);
                    if (v === undefined) return b;
                    return axis === 'horizontal' ? { ...b, x: v } : { ...b, y: v };
                  }),
                }));
              }}
              onGroupToggle={() => {
                const sel = activeWs.blocks.filter((b) => selectedIds.includes(b.id));
                const allSameGroup =
                  sel[0]?.groupId !== null && sel.every((b) => b.groupId === sel[0].groupId);
                const newGroupId = allSameGroup ? null : `grp-${Date.now()}`;
                mutateWorkspace((ws) => ({
                  ...ws,
                  blocks: ws.blocks.map((b) =>
                    selectedIds.includes(b.id) ? { ...b, groupId: newGroupId } : b
                  ),
                }));
              }}
            />
          </aside>
        </div>
      )}
      <Dialog
        open={deleteDialogOpen}
        title={activeWs ? `Delete “${activeWs.name}”?` : 'Delete workspace?'}
        description="The canvas and local draft are removed. This cannot be undone."
        onClose={() => setDeleteDialogOpen(false)}
        footer={
          <>
            <Button variant="secondary" data-autofocus onClick={() => setDeleteDialogOpen(false)}>
              Cancel
            </Button>
            <Button variant="danger" onClick={() => { void handleDeleteWorkspace(); }}>
              Delete workspace
            </Button>
          </>
        }
      />

    </div>
  );
};
