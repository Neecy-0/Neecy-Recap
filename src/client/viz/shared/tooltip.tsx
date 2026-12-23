import React from 'react';
import type { VizTooltipData } from './types.ts';

interface VizTooltipOverlayProps {
  tooltip: VizTooltipData | null;
}

export const VizTooltipOverlay: React.FC<VizTooltipOverlayProps> = ({ tooltip }) => {
  if (!tooltip) return null;

  return (
    <div
      role="status"
      aria-live="polite"
      className="pointer-events-none absolute top-2 right-2 z-20 max-w-[min(300px,calc(100%-16px))] px-3 py-2 bg-surface border border-border-strong rounded-[2px] shadow-[var(--shadow-float)] text-[12px] leading-[16px]"
    >
      <div className="flex items-center gap-2 font-mono font-semibold text-ink truncate">
        {tooltip.swatch && (
          <span
            className="inline-block w-2 h-2 shrink-0"
            style={{ backgroundColor: tooltip.swatch }}
            aria-hidden="true"
          />
        )}
        <span className="truncate">{tooltip.label}</span>
      </div>
      <div className="font-mono text-[12px] text-ink-muted tabular-nums truncate">
        {tooltip.detail}
      </div>
    </div>
  );
};
