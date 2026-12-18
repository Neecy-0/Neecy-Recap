import { useEffect, useState } from 'react';
import type { VizPaletteId } from '../../../shared/types.ts';
import { isLightHex as isLightHexColor } from '../color/contrast.ts';
import { resolveThemePalette } from '../color/resolver.ts';
import type { VizResolvedPalette } from './types.ts';

export const VIZ_FONT_MONO = "'IBM Plex Mono', ui-monospace, SFMono-Regular, monospace";
export const VIZ_FONT_SANS = "'DM Sans', -apple-system, BlinkMacSystemFont, sans-serif";
export const VIZ_FONT_DISPLAY = "'Plus Jakarta Sans', -apple-system, BlinkMacSystemFont, sans-serif";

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
  return resolveThemePalette(paletteId, isDark);
}

export function isLightHex(hex: string): boolean {
  return isLightHexColor(hex);
}
