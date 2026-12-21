import { useEffect, useState } from 'react';
import type React from 'react';
import type { VizModelId } from '../../../shared/types.ts';
import type { PresentationMode, VizMinDimensions } from './types.ts';

export const MODEL_MIN_DIMENSIONS: Record<VizModelId, VizMinDimensions> = {
  bar: { minWidth: 240, minHeight: 180 },
  lollipop: { minWidth: 260, minHeight: 180 },
  pie: { minWidth: 180, minHeight: 180 },
  treemap: { minWidth: 220, minHeight: 180 },
  histogram: { minWidth: 240, minHeight: 180 },
  box_plot: { minWidth: 260, minHeight: 200 },
  line: { minWidth: 240, minHeight: 180 },
  area: { minWidth: 240, minHeight: 180 },
  calendar_heatmap: { minWidth: 260, minHeight: 200 },
  scatter: { minWidth: 240, minHeight: 200 },
  network_graph: { minWidth: 280, minHeight: 220 },
  tree: { minWidth: 280, minHeight: 200 },
  sunburst: { minWidth: 200, minHeight: 200 },
  sankey: { minWidth: 300, minHeight: 220 },
  chord: { minWidth: 220, minHeight: 220 },
  radar: { minWidth: 220, minHeight: 220 },
  parallel_coordinates: { minWidth: 300, minHeight: 220 },
  continuity_flow: { minWidth: 260, minHeight: 360 },
};

export const EDITORIAL_MIN_DIMENSIONS: VizMinDimensions = {
  minWidth: 80,
  minHeight: 40,
};

export function getVisualizationConstraints(model: VizModelId): VizMinDimensions {
  return MODEL_MIN_DIMENSIONS[model] ?? { minWidth: 240, minHeight: 180 };
}

/**
 * Enforces positive, model-specific minimum dimensions while respecting canvas boundaries.
 * When remaining canvas space from (x, y) is smaller than the model's minimum, we still
 * protect against zero/negative sizes and clamp cleanly to available canvas space.
 */
export function clampBlockDimensionsToCanvas(
  desiredWidth: number,
  desiredHeight: number,
  x: number,
  y: number,
  canvasWidth: number,
  canvasHeight: number,
  minWidth: number,
  minHeight: number
): { width: number; height: number } {
  const safeCanvasW = Math.max(1, Math.round(canvasWidth));
  const safeCanvasH = Math.max(1, Math.round(canvasHeight));
  const maxAvailW = Math.max(1, safeCanvasW - Math.max(0, Math.round(x)));
  const maxAvailH = Math.max(1, safeCanvasH - Math.max(0, Math.round(y)));

  const effectiveMinW = Math.min(Math.max(1, minWidth), maxAvailW);
  const effectiveMinH = Math.min(Math.max(1, minHeight), maxAvailH);

  const width = Math.max(effectiveMinW, Math.min(maxAvailW, Math.round(desiredWidth)));
  const height = Math.max(effectiveMinH, Math.min(maxAvailH, Math.round(desiredHeight)));

  return { width, height };
}

export function getPresentationMode(width: number, height: number): PresentationMode {
  if (width < 340 || height < 230) return 'compact';
  if (width >= 600 && height >= 330) return 'expanded';
  return 'standard';
}

export function useContainerSize(
  ref: React.RefObject<HTMLElement | null>,
  fallbackWidth = 680,
  fallbackHeight = 360
): { width: number; height: number; measured: boolean } {
  const [size, setSize] = useState<{ width: number; height: number; measured: boolean }>({
    width: fallbackWidth,
    height: fallbackHeight,
    measured: false,
  });

  useEffect(() => {
    const el = ref.current;
    if (!el) return;

    let rafId: number | null = null;
    const commitSize = (rawW: number, rawH: number) => {
      const nextW = Math.max(120, Math.round(rawW));
      const nextH = Math.max(100, Math.round(rawH));
      setSize((prev) => {
        if (prev.measured && Math.abs(prev.width - nextW) < 1 && Math.abs(prev.height - nextH) < 1) {
          return prev;
        }
        return { width: nextW, height: nextH, measured: true };
      });
    };

    const rect = el.getBoundingClientRect();
    if (rect.width > 0 && rect.height > 0) {
      commitSize(rect.width, rect.height);
    }

    if (typeof ResizeObserver === 'undefined') return;

    const ro = new ResizeObserver((entries) => {
      const entry = entries[0];
      if (!entry) return;
      const { width: w, height: h } = entry.contentRect;
      if (w <= 0 || h <= 0) return;

      if (rafId !== null) cancelAnimationFrame(rafId);
      rafId = requestAnimationFrame(() => {
        rafId = null;
        commitSize(w, h);
      });
    });

    ro.observe(el);
    return () => {
      if (rafId !== null) cancelAnimationFrame(rafId);
      ro.disconnect();
    };
  }, [ref]);

  return size;
}
