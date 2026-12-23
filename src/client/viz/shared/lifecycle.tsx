import React from 'react';
import type { VizModelId } from '../../../shared/types.ts';
import { VIZ_SKELETON_MAP } from '../registry.ts';

export const VizLoadingSkeleton: React.FC<{ model: VizModelId; label: string }> = ({
  model,
  label,
}) => {
  const archetype = VIZ_SKELETON_MAP[model] || 'cartesian_bars';

  return (
    <div
      className="w-full h-full flex flex-col items-center justify-center p-4 bg-surface select-none"
      role="status"
      aria-label={`Loading ${label} visualization`}
    >
      <div className="w-full max-w-[260px] space-y-2.5 animate-pulse">
        {archetype === 'cartesian_bars' && (
          <div className="h-24 flex items-end gap-2 px-3 pb-2 border-b border-l border-border">
            <div className="flex-1 h-[55%] bg-surface-sunken" />
            <div className="flex-1 h-[85%] bg-surface-sunken" />
            <div className="flex-1 h-[40%] bg-surface-sunken" />
            <div className="flex-1 h-[70%] bg-surface-sunken" />
            <div className="flex-1 h-[50%] bg-surface-sunken" />
          </div>
        )}
        {archetype === 'horizontal_stems' && (
          <div className="space-y-2.5 py-2">
            {[78, 62, 46, 32].map((w, i) => (
              <div key={i} className="flex items-center gap-2">
                <div className="w-14 h-2 bg-surface-sunken" />
                <div className="h-0.5 bg-border" style={{ width: `${w}%` }} />
                <div className="w-2.5 h-2.5 rounded-full bg-surface-sunken" />
              </div>
            ))}
          </div>
        )}
        {archetype === 'radial_ring' && (
          <div className="flex justify-center py-2">
            <div className="w-24 h-24 rounded-full border-[12px] border-border" />
          </div>
        )}
        {archetype === 'treemap_blocks' && (
          <div className="grid grid-cols-3 grid-rows-2 gap-1 h-24">
            <div className="col-span-2 row-span-2 bg-surface-sunken" />
            <div className="bg-border" />
            <div className="bg-surface-sunken" />
          </div>
        )}
        {archetype === 'line_trend' && (
          <div className="h-24 border-b border-l border-border flex items-center px-2">
            <div className="w-full h-12 bg-gradient-to-t from-border/70 to-transparent" />
          </div>
        )}
        {archetype === 'matrix_grid' && (
          <div className="grid grid-cols-7 gap-1 py-2">
            {Array.from({ length: 21 }).map((_, idx) => (
              <div key={idx} className="h-3 bg-surface-sunken" />
            ))}
          </div>
        )}
        {archetype === 'scatter_points' && (
          <div className="h-24 relative border-b border-l border-border">
            {[
              [22, 62],
              [42, 36],
              [58, 52],
              [78, 22],
            ].map(([left, top], i) => (
              <div
                key={i}
                className="absolute w-2.5 h-2.5 rounded-full bg-border"
                style={{ left: `${left}%`, top: `${top}%` }}
              />
            ))}
          </div>
        )}
        {(archetype === 'network_nodes' || archetype === 'flow_ribbons') && (
          <div className="h-24 flex items-center justify-between px-4">
            <div className="space-y-3">
              <div className="w-10 h-3 bg-surface-sunken" />
              <div className="w-10 h-3 bg-surface-sunken" />
            </div>
            <div className="flex-1 mx-3 h-8 border-y border-dashed border-border" />
            <div className="space-y-3">
              <div className="w-10 h-3 bg-surface-sunken" />
              <div className="w-10 h-3 bg-surface-sunken" />
            </div>
          </div>
        )}
        {archetype === 'multidim_axes' && (
          <div className="h-24 flex items-stretch justify-between px-4">
            {[0, 1, 2, 3, 4].map((ax) => (
              <div key={ax} className="w-0.5 bg-border" />
            ))}
          </div>
        )}
        <div className="text-center font-mono text-[11px] text-ink-muted">
          Loading {label}…
        </div>
      </div>
    </div>
  );
};

interface VizErrorBoundaryProps {
  model: VizModelId;
  children: React.ReactNode;
}

interface VizErrorBoundaryState {
  hasError: boolean;
  errorMessage: string;
}

export class VizErrorBoundary extends React.Component<
  VizErrorBoundaryProps,
  VizErrorBoundaryState
> {
  constructor(props: VizErrorBoundaryProps) {
    super(props);
    this.state = { hasError: false, errorMessage: '' };
  }

  static getDerivedStateFromError(error: unknown): VizErrorBoundaryState {
    return {
      hasError: true,
      errorMessage: error instanceof Error ? error.message : 'Failed to load visualization module',
    };
  }

  componentDidUpdate(prevProps: VizErrorBoundaryProps) {
    if (prevProps.model !== this.props.model && this.state.hasError) {
      this.setState({ hasError: false, errorMessage: '' });
    }
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="w-full h-full flex flex-col items-center justify-center p-4 bg-surface border border-danger/40 text-center space-y-2">
          <div className="font-mono text-xs font-semibold text-danger">
            Module Load Error ({this.props.model})
          </div>
          <p className="text-xs text-ink-muted max-w-xs">
            {this.state.errorMessage}
          </p>
          <button
            type="button"
            onClick={() => this.setState({ hasError: false, errorMessage: '' })}
            className="px-3 min-h-11 md:min-h-9 text-[12px] font-medium border border-border rounded-[2px] bg-surface text-ink hover:bg-accent-soft cursor-pointer pointer-events-auto"
          >
            Retry
          </button>
        </div>
      );
    }

    return this.props.children;
  }
}
