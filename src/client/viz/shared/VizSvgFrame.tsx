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
      <defs>
        <pattern id="neecap-pat-diag" width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
          <line x1="0" y1="0" x2="0" y2="6" stroke={palette.bg} strokeOpacity={0.42} strokeWidth={1.5} />
        </pattern>
        <pattern id="neecap-pat-dots" width="6" height="6" patternUnits="userSpaceOnUse">
          <circle cx="3" cy="3" r="1.15" fill={palette.bg} fillOpacity={0.46} />
        </pattern>
        <pattern id="neecap-pat-cross" width="7" height="7" patternUnits="userSpaceOnUse">
          <path d="M 0 3.5 L 7 3.5 M 3.5 0 L 3.5 7" stroke={palette.bg} strokeOpacity={0.36} strokeWidth={1} />
        </pattern>
        <pattern id="neecap-pat-vert" width="5" height="5" patternUnits="userSpaceOnUse">
          <line x1="2.5" y1="0" x2="2.5" y2="5" stroke={palette.bg} strokeOpacity={0.38} strokeWidth={1.2} />
        </pattern>
      </defs>
      <rect x={0} y={0} width={safeW} height={safeH} fill={palette.bg} />
      {children}
    </svg>
  );
};
