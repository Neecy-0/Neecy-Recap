import { useEffect, useState } from 'react';
import type { VizPaletteId } from '../../../shared/types.ts';
import { VIZ_PALETTES } from '../catalog.ts';
import type { VizResolvedPalette } from './types.ts';

export const VIZ_FONT_MONO = "'IBM Plex Mono', ui-monospace, SFMono-Regular, monospace";
export const VIZ_FONT_SANS = "'DM Sans', -apple-system, BlinkMacSystemFont, sans-serif";
export const VIZ_FONT_DISPLAY = "'Plus Jakarta Sans', -apple-system, BlinkMacSystemFont, sans-serif";

const DARK_PALETTE_COLOR_MAP: Record<string, string> = {
  '#111111': '#FFFFFF',
  '#454542': '#D4D0C2',
  '#26231F': '#F5EFE2',
  '#1E3A5F': '#7FB3E6',
  '#274C77': '#93C5FD',
  '#1B4332': '#6EE7B7',
  '#2D6A4F': '#95D5B2',
  '#495057': '#B8B8B0',
};

export function useIsDarkTheme(): boolean {
  const [isDark, setIsDark] = useState<boolean>(() =>
    typeof document !== 'undefined' && document.documentElement.classList.contains('dark')
  );

  useEffect(() => {
    if (typeof document === 'undefined') return;
    const root = document.documentElement;
    const sync = () => setIsDark(root.classList.contains('dark'));
    sync();
    const obs = new MutationObserver(sync);
    obs.observe(root, { attributes: true, attributeFilter: ['class'] });
    return () => obs.disconnect();
  }, []);

  return isDark;
}

export function resolveVizPalette(paletteId: VizPaletteId, isDark: boolean): VizResolvedPalette {
  const base = VIZ_PALETTES[paletteId] || VIZ_PALETTES.swiss_ink;
  if (!isDark) {
    return {
      id: paletteId in VIZ_PALETTES ? paletteId : 'swiss_ink',
      name: base.name,
      colors: [...base.colors],
      ink: base.ink,
      muted: '#5C5C58',
      grid: base.grid,
      bg: base.bg,
      surfaceMuted: '#F3F3EF',
      zeroFill: '#D4C9A8',
      missingStroke: '#A3A39E',
      refLine: '#B45309',
      isDark: false,
    };
  }

  return {
    id: paletteId in VIZ_PALETTES ? paletteId : 'swiss_ink',
    name: base.name,
    colors:
      paletteId === 'swiss_ink'
        ? ['#FFFFFF', '#D4D0C2', '#A1A19A', '#73736E', '#FFE8A3', '#7BA4D9']
        : base.colors.map((c) => DARK_PALETTE_COLOR_MAP[c.toUpperCase()] || c),
    ink: '#E1DCC9',
    muted: '#A1A19A',
    grid: '#2C2C29',
    bg: '#1A1A18',
    surfaceMuted: '#232320',
    zeroFill: '#4B4B45',
    missingStroke: '#7A7A72',
    refLine: '#FBBF24',
    isDark: true,
  };
}

export function isLightHex(hex: string): boolean {
  const clean = hex.replace('#', '');
  if (clean.length !== 6) return false;
  const r = parseInt(clean.slice(0, 2), 16);
  const g = parseInt(clean.slice(2, 4), 16);
  const b = parseInt(clean.slice(4, 6), 16);
  return (r * 299 + g * 587 + b * 114) / 1000 >= 155;
}
