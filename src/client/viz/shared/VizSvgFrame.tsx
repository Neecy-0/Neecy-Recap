import React from 'react';
import type { VizResolvedPalette } from './types.ts';
import { VIZ_FONT_SANS } from './theme.ts';

interface VizSvgFrameProps {
  width: number;
  height: number;
  palette: VizResolvedPalette;
  accessibleDescription: string;
  svgRef?: React.Ref<SVGSVGElement>;
  children: React.ReactNode;
}

export const VizSvgFrame: React.FC<VizSvgFrameProps> = ({
  width,
  height,
  palette,
  accessibleDescription,
  svgRef,
  children,
}) => {
  const safeW = Math.max(120, Math.round(width));
  const safeH = Math.max(100, Math.round(height));

  return (
    <svg
      ref={svgRef}
      xmlns="http://www.w3.org/2000/svg"
      width={safeW}
      height={safeH}
      viewBox={`0 0 ${safeW} ${safeH}`}
      className="block w-full h-full select-none"
      style={{ backgroundColor: palette.bg, fontFamily: VIZ_FONT_SANS }}
      role="img"
      aria-label={accessibleDescription}
    >
      <desc>{accessibleDescription}</desc>
      <rect x={0} y={0} width={safeW} height={safeH} fill={palette.bg} />
      {children}
    </svg>
  );
};
