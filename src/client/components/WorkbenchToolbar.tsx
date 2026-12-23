import React, { useEffect, useRef, useState } from 'react';
import {
  BarChart2,
  Check,
  ChevronDown,
  Download,
  FileText,
  Lock,
  MessageSquare,
  MoreHorizontal,
  Redo2,
  Save,
  Trash2,
  Undo2,
  Unlock,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import type { WorkspaceConfig } from '../../shared/types.ts';

interface WorkbenchToolbarProps {
  activeWs: WorkspaceConfig | null;
  workspaces: WorkspaceConfig[];
  saveState: 'saved' | 'unsaved' | 'saving';
  isExportingCanvas: boolean;
  canUndo: boolean;
  canRedo: boolean;
  zoom: number;
  mobileView: 'canvas' | 'inspector';
  onMobileViewChange: (view: 'canvas' | 'inspector') => void;
  onOpenWorkspace: (id: string) => void;
  onRenameWorkspace: (name: string) => void;
  onCreateWorkspace: () => void;
  onDuplicateWorkspace: () => void;
  onRequestDelete: () => void;
  onInsertVisualization: () => void;
  onInsertEditorial: (kind: 'title' | 'annotation') => void;
  onUndo: () => void;
  onRedo: () => void;
  onZoomBy: (delta: number) => void;
  onResetZoom: () => void;
  onFit: () => void;
  onToggleLock: () => void;
  onSave: () => void;
  onExportSvg: () => void;
  onExportPng: () => void;
  onExportJson: () => void;
}

const menuItemClass =
  'w-full h-11 md:h-9 px-3 text-left text-[13px] text-ink hover:bg-surface-muted cursor-pointer inline-flex items-center gap-2 whitespace-nowrap';

const iconToolClass =
  'inline-flex items-center justify-center w-11 h-11 md:w-9 md:h-9 text-ink hover:bg-surface-muted disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer';

const insertToolClass =
  'inline-flex items-center gap-1.5 h-11 md:h-9 px-2.5 md:px-3 rounded-[2px] border border-border-strong bg-surface text-[13px] font-medium text-ink hover:bg-surface-muted cursor-pointer whitespace-nowrap shrink-0';

export const WorkbenchToolbar: React.FC<WorkbenchToolbarProps> = ({
  activeWs,
  workspaces,
  saveState,
  isExportingCanvas,
  canUndo,
  canRedo,
  zoom,
  mobileView,
  onMobileViewChange,
  onOpenWorkspace,
  onRenameWorkspace,
  onCreateWorkspace,
  onDuplicateWorkspace,
  onRequestDelete,
  onInsertVisualization,
  onInsertEditorial,
  onUndo,
  onRedo,
  onZoomBy,
  onResetZoom,
  onFit,
  onToggleLock,
  onSave,
  onExportSvg,
  onExportPng,
  onExportJson,
}) => {
  const [wsMenuOpen, setWsMenuOpen] = useState(false);
  const [exportMenuOpen, setExportMenuOpen] = useState(false);
  const wsMenuRef = useRef<HTMLDivElement | null>(null);
  const exportMenuRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!wsMenuOpen && !exportMenuOpen) return;
    const onDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (wsMenuRef.current && !wsMenuRef.current.contains(target)) setWsMenuOpen(false);
      if (exportMenuRef.current && !exportMenuRef.current.contains(target)) setExportMenuOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setWsMenuOpen(false);
        setExportMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [wsMenuOpen, exportMenuOpen]);

  const locked = Boolean(activeWs?.canvas.locked);

  return (
    <>
      <div className="bg-surface border-b border-border shrink-0">
        {/* Row 1: workspace identity + save/export */}
        <div className="flex items-center justify-between gap-3 px-4 md:px-6 h-[52px] bg-surface">
          <div className="flex items-center gap-2 md:gap-3 min-w-0 flex-1">
            <span className="hidden xl:inline font-mono text-[11px] leading-[14px] text-ink-muted shrink-0">
              03 / Studio
            </span>
            <select
              aria-label="Active workspace"
              value={activeWs?.id || ''}
              onChange={(e) => e.target.value && onOpenWorkspace(e.target.value)}
              className="h-11 md:h-9 max-w-[112px] md:max-w-[190px] pl-0 pr-6 bg-transparent border-0 border-b border-border-strong rounded-none text-[12px] font-mono text-ink-muted hover:text-ink cursor-pointer truncate shrink-0"
            >
              {workspaces.length === 0 && <option value="">No workspaces yet</option>}
              {workspaces.map((w) => (
                <option key={w.id} value={w.id}>
                  {w.name}
                </option>
              ))}
            </select>

            {activeWs && (
              <>
                <input
                  type="text"
                  aria-label="Workspace name"
                  value={activeWs.name}
                  onChange={(e) => onRenameWorkspace(e.target.value)}
                  className="hidden sm:block h-9 px-1 bg-transparent border-0 border-b border-transparent hover:border-border-strong focus:border-accent rounded-none font-display text-[17px] leading-none font-semibold tracking-[-0.02em] text-ink w-[150px] md:w-[220px] min-w-0"
                />
                <div ref={wsMenuRef} className="relative shrink-0">
                  <button
                    type="button"
                    aria-label="Workspace actions"
                    aria-haspopup="menu"
                    aria-expanded={wsMenuOpen}
                    title="Workspace actions"
                    onClick={() => setWsMenuOpen((v) => !v)}
                    className="inline-flex items-center justify-center w-11 h-11 md:w-9 md:h-9 rounded-[2px] border border-border-strong bg-surface text-ink hover:bg-surface-muted cursor-pointer"
                  >
                    <MoreHorizontal className="w-4 h-4" aria-hidden="true" />
                  </button>
                  {wsMenuOpen && (
                    <div
                      role="menu"
                      aria-label="Workspace actions"
                      className="nc-menu-panel absolute left-0 mt-1 z-50 w-52 bg-surface border border-border-strong rounded-[2px] shadow-[var(--shadow-float)] py-1"
                    >
                      <button
                        type="button"
                        role="menuitem"
                        onClick={() => {
                          setWsMenuOpen(false);
                          onCreateWorkspace();
                        }}
                        className={menuItemClass}
                      >
                        New workspace
                      </button>
                      <button
                        type="button"
                        role="menuitem"
                        onClick={() => {
                          setWsMenuOpen(false);
                          onDuplicateWorkspace();
                        }}
                        className={menuItemClass}
                      >
                        Duplicate workspace
                      </button>
                      <div className="my-1 border-t border-border" />
                      <button
                        type="button"
                        role="menuitem"
                        onClick={() => {
                          setWsMenuOpen(false);
                          onRequestDelete();
                        }}
                        className={`${menuItemClass} text-danger hover:bg-signal-soft`}
                      >
                        <Trash2 className="w-4 h-4" aria-hidden="true" />
                        Delete workspace…
                      </button>
                    </div>
                  )}
                </div>
              </>
            )}
          </div>

          {activeWs && (
            <div className="flex items-center gap-1.5 md:gap-2 shrink-0">
              <span
                role="status"
                aria-live="polite"
                className="hidden sm:inline-flex items-center gap-1 text-[12px] text-ink-muted whitespace-nowrap"
              >
                {saveState === 'saved' && <Check className="w-3.5 h-3.5 text-success" aria-hidden="true" />}
                {saveState === 'saving' ? 'Saving…' : saveState === 'unsaved' ? 'Unsaved changes' : 'Saved'}
              </span>
              <button
                type="button"
                onClick={onSave}
                disabled={saveState === 'saving'}
                className="inline-flex items-center gap-1.5 h-11 md:h-9 px-3 rounded-[2px] bg-accent text-accent-ink text-[13px] font-medium hover:bg-accent-hover disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer whitespace-nowrap"
              >
                <Save className="w-4 h-4" aria-hidden="true" />
                Save
              </button>
              <div ref={exportMenuRef} className="relative">
                <button
                  type="button"
                  onClick={() => setExportMenuOpen((v) => !v)}
                  aria-expanded={exportMenuOpen}
                  aria-haspopup="menu"
                  className="inline-flex items-center gap-1 h-11 md:h-9 px-2 md:px-3 rounded-[2px] border border-border-strong bg-surface text-ink text-[13px] font-medium hover:bg-surface-muted cursor-pointer whitespace-nowrap"
                >
                  <Download className="w-4 h-4" aria-hidden="true" />
                  <span className="hidden sm:inline">{isExportingCanvas ? 'Exporting…' : 'Export'}</span>
                  <ChevronDown className="w-3.5 h-3.5" aria-hidden="true" />
                </button>
                {exportMenuOpen && (
                  <div
                    role="menu"
                    aria-label="Export options"
                    className="nc-menu-panel absolute right-0 mt-1 w-52 z-50 bg-surface border border-border-strong rounded-[2px] shadow-[var(--shadow-float)] py-1"
                  >
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setExportMenuOpen(false);
                        onExportSvg();
                      }}
                      className={menuItemClass}
                    >
                      Export SVG
                    </button>
                    <button
                      type="button"
                      role="menuitem"
                      disabled={isExportingCanvas}
                      onClick={() => {
                        setExportMenuOpen(false);
                        onExportPng();
                      }}
                      className={`${menuItemClass} disabled:opacity-50 disabled:cursor-not-allowed`}
                    >
                      Export PNG (2×)
                    </button>
                    <div className="my-1 border-t border-border" />
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setExportMenuOpen(false);
                        onExportJson();
                      }}
                      className={`${menuItemClass} text-ink-muted`}
                    >
                      Export config (.json)
                    </button>
                  </div>
                )}
              </div>
            </div>
          )}
        </div>

        {/* Row 2: canvas tools */}
        {activeWs && (
          <div className="flex items-center gap-1.5 md:gap-2 px-4 md:px-6 h-11 border-t border-border bg-surface overflow-x-auto">
            <button
              type="button"
              onClick={onInsertVisualization}
              title="Insert visualization block"
              className={insertToolClass}
            >
              <BarChart2 className="w-4 h-4" aria-hidden="true" />
              Visualization
            </button>
            <button
              type="button"
              onClick={() => onInsertEditorial('title')}
              title="Insert editorial block"
              className={insertToolClass}
            >
              <FileText className="w-4 h-4" aria-hidden="true" />
              Editorial
            </button>
            <button
              type="button"
              onClick={() => onInsertEditorial('annotation')}
              title="Insert annotation block"
              className={insertToolClass}
            >
              <MessageSquare className="w-4 h-4" aria-hidden="true" />
              Annotation
            </button>

            <span className="h-6 w-px bg-border shrink-0" aria-hidden="true" />

            <div className="flex items-center border border-border-strong bg-surface rounded-[2px] shrink-0">
              <button
                type="button"
                onClick={onUndo}
                disabled={!canUndo}
                title="Undo"
                aria-label="Undo"
                className={iconToolClass}
              >
                <Undo2 className="w-4 h-4" aria-hidden="true" />
              </button>
              <button
                type="button"
                onClick={onRedo}
                disabled={!canRedo}
                title="Redo"
                aria-label="Redo"
                className={`${iconToolClass} border-l border-border`}
              >
                <Redo2 className="w-4 h-4" aria-hidden="true" />
              </button>
            </div>

            <div className="flex items-center border border-border-strong bg-surface rounded-[2px] shrink-0">
              <button
                type="button"
                disabled={locked}
                onClick={() => onZoomBy(-0.1)}
                title="Zoom out"
                aria-label="Zoom out"
                className={iconToolClass}
              >
                <ZoomOut className="w-4 h-4" aria-hidden="true" />
              </button>
              <button
                type="button"
                disabled={locked}
                onClick={onResetZoom}
                title="Zoom to 100%"
                className="h-11 md:h-9 w-[52px] text-[12px] font-mono text-ink-muted hover:text-ink disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer tabular-nums"
              >
                {Math.round(zoom * 100)}%
              </button>
              <button
                type="button"
                disabled={locked}
                onClick={() => onZoomBy(0.1)}
                title="Zoom in"
                aria-label="Zoom in"
                className={`${iconToolClass} border-l border-border`}
              >
                <ZoomIn className="w-4 h-4" aria-hidden="true" />
              </button>
            </div>

            <button
              type="button"
              onClick={onFit}
              title="Fit canvas to view"
              className="inline-flex items-center h-11 md:h-9 px-2.5 md:px-3 rounded-[2px] border border-border-strong bg-surface text-[13px] font-medium text-ink-muted hover:text-ink hover:bg-surface-muted cursor-pointer shrink-0"
            >
              Fit
            </button>

            <button
              type="button"
              aria-pressed={locked}
              onClick={onToggleLock}
              title={locked ? 'Unlock canvas pan and zoom' : 'Lock canvas pan and zoom'}
              className={`inline-flex items-center gap-1.5 h-11 md:h-9 px-2.5 md:px-3 rounded-[2px] border text-[13px] font-medium cursor-pointer whitespace-nowrap shrink-0 ${
                locked
                  ? 'bg-accent-soft border-accent text-ink font-semibold'
                  : 'border-border-strong bg-surface text-ink-muted hover:text-ink hover:bg-surface-muted'
              }`}
            >
              {locked ? (
                <Lock className="w-4 h-4" aria-hidden="true" />
              ) : (
                <Unlock className="w-4 h-4" aria-hidden="true" />
              )}
              <span className="hidden md:inline">{locked ? 'Locked' : 'Lock'}</span>
            </button>
          </div>
        )}
      </div>

      {/* Mobile view switch */}
      {activeWs && (
        <div
          role="group"
          aria-label="Workbench view"
          className="lg:hidden bg-surface border-b border-border px-4 py-1 flex gap-1 shrink-0"
        >
          {(['canvas', 'inspector'] as const).map((view) => {
            const active = mobileView === view;
            return (
              <button
                key={view}
                type="button"
                aria-pressed={active}
                onClick={() => onMobileViewChange(view)}
                className={`relative flex-1 h-11 text-[13px] font-medium cursor-pointer rounded-[2px] ${
                  active ? 'text-ink font-semibold' : 'text-ink-muted hover:text-ink'
                }`}
              >
                {view === 'canvas' ? 'Canvas' : 'Inspector'}
                <span
                  aria-hidden="true"
                  className={`absolute left-3 right-3 bottom-0 h-[2px] bg-accent origin-left transition-transform duration-200 ease-[var(--nc-ease-standard)] ${
                    active ? 'scale-x-100' : 'scale-x-0'
                  }`}
                />
              </button>
            );
          })}
        </div>
      )}
    </>
  );
};
