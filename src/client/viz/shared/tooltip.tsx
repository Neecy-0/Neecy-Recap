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
      className="pointer-events-none absolute top-2 right-2 z-20 max-w-[min(280px,calc(100%-16px))] px-2.5 py-1.5 bg-[#FFFFFF]/95 dark:bg-[#1A1A18]/95 border border-[#111111] dark:border-[#FFE8A3] shadow-sm text-[11px] leading-snug"
    >
      <div className="flex items-center gap-1.5 font-mono font-semibold text-[#111111] dark:text-[#FFE8A3] truncate">
        {tooltip.swatch && (
          <span
            className="inline-block w-2 h-2 shrink-0"
            style={{ backgroundColor: tooltip.swatch }}
            aria-hidden="true"
          />
        )}
        <span className="truncate">{tooltip.label}</span>
      </div>
      <div className="font-mono text-[10px] text-[#5C5C58] dark:text-[#E1DCC9] tabular-nums truncate">
        {tooltip.detail}
      </div>
    </div>
  );
};
