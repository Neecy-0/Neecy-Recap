export function trunc(str: string, maxChars = 14): string {
  if (!str) return '';
  if (maxChars <= 1) return str.slice(0, 1);
  return str.length > maxChars ? `${str.slice(0, maxChars - 1)}…` : str;
}

export function computeAxisTickSkip(
  itemCount: number,
  availableSpanPx: number,
  minSpacingPx = 54
): number {
  if (itemCount <= 1 || availableSpanPx <= 0) return 1;
  const maxVisibleTicks = Math.max(2, Math.floor(availableSpanPx / Math.max(20, minSpacingPx)));
  if (itemCount <= maxVisibleTicks) return 1;
  return Math.ceil(itemCount / maxVisibleTicks);
}

export function measureApproxTextWidth(str: string, fontSizePx: number, mono = true): number {
  const factor = mono ? 0.61 : 0.54;
  return str.length * fontSizePx * factor;
}

export function fitLabelToWidth(
  str: string,
  maxWidthPx: number,
  fontSizePx: number,
  mono = true
): string {
  if (!str || maxWidthPx <= 0) return '';
  const charWidth = Math.max(4, fontSizePx * (mono ? 0.61 : 0.54));
  const maxChars = Math.max(3, Math.floor(maxWidthPx / charWidth));
  return trunc(str, maxChars);
}
