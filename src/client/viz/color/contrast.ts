export interface RgbColor {
  r: number; // 0..255
  g: number; // 0..255
  b: number; // 0..255
}

export interface OklabColor {
  l: number;
  a: number;
  b: number;
}

export interface OklchColor {
  l: number; // 0..1
  c: number; // >= 0
  h: number; // 0..360
}

export function normalizeHue(h: number): number {
  const mod = h % 360;
  return mod < 0 ? mod + 360 : mod;
}

export function clamp01(v: number): number {
  if (!Number.isFinite(v)) return 0;
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

export function parseHex(hex: string): RgbColor | null {
  const clean = hex.trim().replace(/^#/, '');
  if (/^[0-9a-fA-F]{3}$/.test(clean)) {
    const r = parseInt(clean[0] + clean[0], 16);
    const g = parseInt(clean[1] + clean[1], 16);
    const b = parseInt(clean[2] + clean[2], 16);
    return { r, g, b };
  }
  if (/^[0-9a-fA-F]{6}$/.test(clean)) {
    const r = parseInt(clean.slice(0, 2), 16);
    const g = parseInt(clean.slice(2, 4), 16);
    const b = parseInt(clean.slice(4, 6), 16);
    return { r, g, b };
  }
  return null;
}

export function formatHex(r: number, g: number, b: number): string {
  const toHex = (n: number) => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, '0');
  return `#${toHex(r)}${toHex(g)}${toHex(b)}`.toUpperCase();
}

function srgbChannelToLinear(c255: number): number {
  const c = clamp01(c255 / 255);
  return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

function linearToSrgbChannel(lin: number): number {
  const clamped = clamp01(lin);
  const srgb =
    clamped <= 0.0031308
      ? 12.92 * clamped
      : 1.055 * Math.pow(clamped, 1 / 2.4) - 0.055;
  return Math.max(0, Math.min(255, Math.round(srgb * 255)));
}

function linearRgbToOklab(r: number, g: number, b: number): OklabColor {
  const l = 0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b;
  const m = 0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b;
  const s = 0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b;

  const l_ = Math.cbrt(Math.max(0, l));
  const m_ = Math.cbrt(Math.max(0, m));
  const s_ = Math.cbrt(Math.max(0, s));

  return {
    l: 0.2104542553 * l_ + 0.793617785 * m_ - 0.0040720468 * s_,
    a: 1.9779984951 * l_ - 2.428592205 * m_ + 0.4505937099 * s_,
    b: 0.0259040371 * l_ + 0.7827717662 * m_ - 0.808675766 * s_,
  };
}

function oklabToLinearRgb(lab: OklabColor): { r: number; g: number; b: number } {
  const l_ = lab.l + 0.3963377774 * lab.a + 0.2158037573 * lab.b;
  const m_ = lab.l - 0.1055613458 * lab.a - 0.0638541728 * lab.b;
  const s_ = lab.l - 0.0894841775 * lab.a - 1.291485548 * lab.b;

  const l = l_ * l_ * l_;
  const m = m_ * m_ * m_;
  const s = s_ * s_ * s_;

  return {
    r: +4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    g: -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    b: -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  };
}

export function oklchToOklab(lch: OklchColor): OklabColor {
  const rad = (normalizeHue(lch.h) * Math.PI) / 180;
  return {
    l: lch.l,
    a: lch.c * Math.cos(rad),
    b: lch.c * Math.sin(rad),
  };
}

export function oklabToOklch(lab: OklabColor): OklchColor {
  const c = Math.hypot(lab.a, lab.b);
  const h = c < 1e-6 ? 0 : normalizeHue((Math.atan2(lab.b, lab.a) * 180) / Math.PI);
  return { l: lab.l, c, h };
}

export function srgbToOklch(hex: string): OklchColor {
  const rgb = parseHex(hex);
  if (!rgb) return { l: 0.5, c: 0, h: 0 };
  const lab = linearRgbToOklab(
    srgbChannelToLinear(rgb.r),
    srgbChannelToLinear(rgb.g),
    srgbChannelToLinear(rgb.b)
  );
  return oklabToOklch(lab);
}

function isLinearRgbInGamut(rgb: { r: number; g: number; b: number }, eps = -1e-4): boolean {
  const maxEps = 1 + 1e-4;
  return (
    rgb.r >= eps &&
    rgb.r <= maxEps &&
    rgb.g >= eps &&
    rgb.g <= maxEps &&
    rgb.b >= eps &&
    rgb.b <= maxEps
  );
}

/**
 * Converts OKLCH to sRGB HEX with exact binary-search chroma gamut mapping
 * preserving Lightness (L) and Hue (H).
 */
export function oklchToSrgbHex(l: number, c: number, h: number): string {
  const safeL = clamp01(l);
  const safeH = normalizeHue(h);
  const safeC = Math.max(0, c);

  if (safeL <= 0.001) return '#000000';
  if (safeL >= 0.999) return '#FFFFFF';

  const direct = oklabToLinearRgb(oklchToOklab({ l: safeL, c: safeC, h: safeH }));
  if (isLinearRgbInGamut(direct)) {
    return formatHex(
      linearToSrgbChannel(direct.r),
      linearToSrgbChannel(direct.g),
      linearToSrgbChannel(direct.b)
    );
  }

  let lo = 0;
  let hi = safeC;
  for (let i = 0; i < 16; i++) {
    const mid = (lo + hi) * 0.5;
    const candidate = oklabToLinearRgb(oklchToOklab({ l: safeL, c: mid, h: safeH }));
    if (isLinearRgbInGamut(candidate, 0)) {
      lo = mid;
    } else {
      hi = mid;
    }
  }

  const mapped = oklabToLinearRgb(oklchToOklab({ l: safeL, c: lo, h: safeH }));
  return formatHex(
    linearToSrgbChannel(mapped.r),
    linearToSrgbChannel(mapped.g),
    linearToSrgbChannel(mapped.b)
  );
}

export function relativeLuminance(hex: string): number {
  const rgb = parseHex(hex);
  if (!rgb) return 0;
  const r = srgbChannelToLinear(rgb.r);
  const g = srgbChannelToLinear(rgb.g);
  const b = srgbChannelToLinear(rgb.b);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export function contrastRatio(hexA: string, hexB: string): number {
  const lumA = relativeLuminance(hexA);
  const lumB = relativeLuminance(hexB);
  const lighter = Math.max(lumA, lumB);
  const darker = Math.min(lumA, lumB);
  return (lighter + 0.05) / (darker + 0.05);
}

export function isLightHex(hex: string): boolean {
  const rgb = parseHex(hex);
  if (!rgb) return false;
  return (rgb.r * 299 + rgb.g * 587 + rgb.b * 114) / 1000 >= 155;
}

export function pickReadableTextColor(bgHex: string, lightText = '#FFFFFF', darkText = '#111111'): string {
  return contrastRatio(lightText, bgHex) >= contrastRatio(darkText, bgHex) ? lightText : darkText;
}

/**
 * Validates and adjusts OKLCH Lightness if needed so the resulting color meets
 * at least `minContrast` against `bgHex` on Light or Dark themes.
 */
export function ensureContrastOnBackground(
  oklch: OklchColor,
  bgHex: string,
  minContrast: number,
  isDark: boolean,
  lightnessBounds: readonly [number, number]
): string {
  const minL = Math.min(lightnessBounds[0], lightnessBounds[1]);
  const maxL = Math.max(lightnessBounds[0], lightnessBounds[1]);
  let candidateL = Math.max(minL, Math.min(maxL, oklch.l));
  let hex = oklchToSrgbHex(candidateL, oklch.c, oklch.h);
  if (contrastRatio(hex, bgHex) >= minContrast) {
    return hex;
  }

  // Binary search lightness toward higher contrast (darker on Light theme, lighter on Dark theme)
  let passL = isDark ? 0.96 : 0.12;
  let failL = candidateL;

  const extremeHex = oklchToSrgbHex(passL, oklch.c, oklch.h);
  if (contrastRatio(extremeHex, bgHex) < minContrast) {
    // Fallback reduce chroma slightly if saturated extremes are still close
    return oklchToSrgbHex(passL, oklch.c * 0.65, oklch.h);
  }

  for (let i = 0; i < 16; i++) {
    const midL = (failL + passL) * 0.5;
    const midHex = oklchToSrgbHex(midL, oklch.c, oklch.h);
    if (contrastRatio(midHex, bgHex) >= minContrast) {
      passL = midL;
      hex = midHex;
    } else {
      failL = midL;
    }
  }

  return hex;
}

/**
 * Derives a hierarchical child color from a parent color in OKLCH space
 * using controlled lightness & chroma modulation while respecting contrast.
 */
export function deriveHierarchicalHex(
  parentHex: string,
  depth: number,
  siblingHashUnit: number,
  isDark: boolean,
  bgHex: string,
  minContrast = 2.4
): string {
  const parent = srgbToOklch(parentHex);
  const hueOffset = (siblingHashUnit - 0.5) * 18;
  const targetHue = normalizeHue(parent.h + hueOffset);

  const d = Math.max(1, depth);
  const targetL = isDark
    ? Math.max(0.46, Math.min(0.88, parent.l - 0.08 * d + (siblingHashUnit - 0.5) * 0.06))
    : Math.max(0.32, Math.min(0.75, parent.l + 0.11 * d + (siblingHashUnit - 0.5) * 0.05));
  const targetC = Math.max(0.015, parent.c * (1 - Math.min(0.28, 0.14 * d)));

  return ensureContrastOnBackground(
    { l: targetL, c: targetC, h: targetHue },
    bgHex,
    minContrast,
    isDark,
    isDark ? [0.46, 0.88] : [0.28, 0.74]
  );
}

export function srgbToOklab(hex: string): OklabColor {
  const rgb = parseHex(hex);
  if (!rgb) return { l: 0.5, a: 0, b: 0 };
  return linearRgbToOklab(
    srgbChannelToLinear(rgb.r),
    srgbChannelToLinear(rgb.g),
    srgbChannelToLinear(rgb.b)
  );
}

export function oklabVectorDistance(labA: OklabColor, labB: OklabColor): number {
  return Math.hypot(labA.l - labB.l, labA.a - labB.a, labA.b - labB.b);
}

/**
 * Perceptual Delta E OK (Euclidean distance in OKLab space).
 */
export function deltaEOK(hexA: string, hexB: string): number {
  return oklabVectorDistance(srgbToOklab(hexA), srgbToOklab(hexB));
}

/**
 * Perceptual OKLab Euclidean distance for automated verification tests.
 */
export function oklabDistance(hexA: string, hexB: string): number {
  return deltaEOK(hexA, hexB);
}

/**
 * Vienot / Brettel sRGB linear CVD simulation matrices for automated CVD validation tests.
 */
export function simulateCvdHex(
  hex: string,
  deficiency: 'protanopia' | 'deuteranopia' | 'tritanopia'
): string {
  const rgb = parseHex(hex);
  if (!rgb) return hex;
  const r = srgbChannelToLinear(rgb.r);
  const g = srgbChannelToLinear(rgb.g);
  const b = srgbChannelToLinear(rgb.b);

  let sr = r;
  let sg = g;
  let sb = b;

  if (deficiency === 'protanopia') {
    sr = 0.152286 * r + 1.052583 * g - 0.204868 * b;
    sg = 0.114503 * r + 0.786281 * g + 0.099216 * b;
    sb = -0.003882 * r - 0.048116 * g + 1.051998 * b;
  } else if (deficiency === 'deuteranopia') {
    sr = 0.367322 * r + 0.860646 * g - 0.227968 * b;
    sg = 0.280085 * r + 0.672501 * g + 0.047413 * b;
    sb = -0.01182 * r + 0.04294 * g + 0.968881 * b;
  } else {
    sr = 1.255528 * r - 0.076749 * g - 0.178779 * b;
    sg = -0.078411 * r + 0.930809 * g + 0.147602 * b;
    sb = 0.004733 * r + 0.691367 * g + 0.3039 * b;
  }

  return formatHex(
    linearToSrgbChannel(sr),
    linearToSrgbChannel(sg),
    linearToSrgbChannel(sb)
  );
}
