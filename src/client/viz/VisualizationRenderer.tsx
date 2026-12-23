import React, { Suspense, useMemo, useRef, useState } from 'react';
import { AlertTriangle } from 'lucide-react';
import type {
  DataQueryConfig,
  DataQueryResult,
  VizEncodingConfig,
  VizModelId,
} from '../../shared/types.ts';
import { VIZ_CATALOG } from './catalog.ts';
import { VIZ_REGISTRY } from './registry.ts';
import { VizErrorBoundary, VizLoadingSkeleton } from './shared/lifecycle.tsx';
import { getPresentationMode, useContainerSize } from './shared/responsive.ts';
import { createColorResolver } from './color/resolver.ts';
import { resolveVizPalette, useIsDarkTheme } from './shared/theme.ts';
import { VizTooltipOverlay } from './shared/tooltip.tsx';
import type { VizTooltipData } from './shared/types.ts';

export interface VisualizationRendererProps {
  model: VizModelId;
  query: DataQueryConfig;
  encoding: VizEncodingConfig;
  result: DataQueryResult | null;
  loading?: boolean;
  error?: string | null;
  svgRef?: React.RefObject<SVGSVGElement | null>;
  compact?: boolean;
}

export const VisualizationRenderer: React.FC<VisualizationRendererProps> = ({
  model,
  query,
  encoding,
  result,
  loading = false,
  error = null,
  svgRef,
  compact = false,
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [tooltip, setTooltip] = useState<VizTooltipData | null>(null);
  const [warningsOpen, setWarningsOpen] = useState(false);

  const isDark = useIsDarkTheme();
  const { width, height } = useContainerSize(
    containerRef,
    compact ? 480 : 680,
    compact ? 280 : 410
  );

  const spec = useMemo(() => VIZ_CATALOG.find((m) => m.id === model) || VIZ_CATALOG[0], [model]);
  const palette = useMemo(
    () => resolveVizPalette(encoding.palette, isDark),
    [encoding.palette, isDark]
  );
  const colorResolver = useMemo(
    () => createColorResolver(palette, query, result),
    [palette, query, result]
  );

  const validation = useMemo(() => {
    if (!result) return { invalidReason: undefined, warnings: [] as string[] };
    return spec.validate(result, query, encoding);
  }, [result, spec, query, encoding]);

  const presentationMode = useMemo(() => getPresentationMode(width, height), [width, height]);
  const LazyModel = VIZ_REGISTRY[spec.id] || VIZ_REGISTRY.bar;

  const containerSizeClass = compact
    ? 'w-full h-full min-h-0'
    : 'w-full h-[380px] sm:h-[420px]';

  if (loading) {
    return (
      <div
        ref={containerRef}
        className={`${containerSizeClass} relative flex items-center justify-center bg-surface text-xs font-mono text-ink-muted`}
      >
        Computing query via Data Engine...
      </div>
    );
  }

  if (error) {
    return (
      <div
        ref={containerRef}
        className={`${containerSizeClass} relative flex flex-col items-center justify-center p-4 bg-surface border border-danger/40 text-center`}
      >
        <div className="text-xs font-mono font-semibold text-danger">
          Error State
        </div>
        <p className="mt-1 text-xs text-ink">{error}</p>
      </div>
    );
  }

  if (!result || result.summary.matchedScrobbles === 0 || result.rows.length === 0) {
    return (
      <div
        ref={containerRef}
        className={`${containerSizeClass} relative flex flex-col items-center justify-center p-4 bg-surface text-center`}
      >
        <div className="text-xs font-mono text-ink-muted">Empty Scope</div>
        <p className="mt-1 text-xs text-ink">
          No normalized scrobbles match the active time scope and filters.
        </p>
      </div>
    );
  }

  if (validation.invalidReason) {
    return (
      <div
        ref={containerRef}
        className={`${containerSizeClass} relative flex flex-col items-center justify-center p-4 bg-accent-soft text-center`}
      >
        <div className="text-xs font-mono font-semibold text-ink">
          Validation Blocked ({spec.name})
        </div>
        <p className="mt-1.5 text-xs text-ink-muted max-w-md">
          {validation.invalidReason}
        </p>
      </div>
    );
  }

  const allWarnings = [...result.warnings, ...validation.warnings];
  const accessibleText =
    encoding.accessibleDescription.trim() || spec.accessibleSummary(result);

  return (
    <div
      ref={containerRef}
      className={`${containerSizeClass} relative overflow-hidden`}
      onMouseLeave={() => setTooltip(null)}
    >
      <VizErrorBoundary model={spec.id}>
        <Suspense fallback={<VizLoadingSkeleton model={spec.id} label={spec.name} />}>
          <LazyModel
            width={width}
            height={height}
            mode={presentationMode}
            query={query}
            encoding={encoding}
            result={result}
            palette={palette}
            colorResolver={colorResolver}
            accessibleDescription={accessibleText}
            svgRef={svgRef}
            onHover={setTooltip}
          />
        </Suspense>
      </VizErrorBoundary>

      <VizTooltipOverlay tooltip={encoding.showTooltips ? tooltip : null} />

      {allWarnings.length > 0 && (
        <div className="absolute bottom-2 left-2 z-20 pointer-events-auto">
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              setWarningsOpen((v) => !v);
            }}
            aria-expanded={warningsOpen}
            title={allWarnings.join(' · ')}
            className="inline-flex items-center gap-1 px-2 py-0.5 text-[11px] font-mono bg-accent-soft border border-accent rounded-[2px] text-ink cursor-pointer"
          >
            <AlertTriangle className="w-3 h-3 shrink-0" aria-hidden="true" />
            <span>
              {allWarnings.length} note{allWarnings.length === 1 ? '' : 's'}
            </span>
          </button>

          {warningsOpen && (
            <div className="mt-1 w-64 max-w-[calc(100vw-48px)] p-2.5 bg-surface/95 border border-accent shadow-sm text-[11px] text-ink-muted space-y-1">
              {allWarnings.map((w, i) => (
                <div key={i}>• {w}</div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
};
