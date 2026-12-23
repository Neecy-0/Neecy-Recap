import type { WorkspaceGuidesConfig } from './types.ts';

export const DEFAULT_WORKSPACE_GUIDES: WorkspaceGuidesConfig = {
  enabled: false,
  columns: 12,
  rows: 8,
  gutter: 16,
  marginTop: 40,
  marginRight: 40,
  marginBottom: 40,
  marginLeft: 40,
  style: 'outline',
};

const clampInt = (value: unknown, fallback: number, min: number, max: number): number => {
  const n = typeof value === 'number' && Number.isFinite(value) ? value : fallback;
  return Math.min(max, Math.max(min, Math.round(n)));
};

export function normalizeWorkspaceGuides(
  input?: Partial<WorkspaceGuidesConfig> | null
): WorkspaceGuidesConfig {
  return {
    enabled: typeof input?.enabled === 'boolean' ? input.enabled : DEFAULT_WORKSPACE_GUIDES.enabled,
    columns: clampInt(input?.columns, DEFAULT_WORKSPACE_GUIDES.columns, 1, 48),
    rows: clampInt(input?.rows, DEFAULT_WORKSPACE_GUIDES.rows, 1, 48),
    gutter: clampInt(input?.gutter, DEFAULT_WORKSPACE_GUIDES.gutter, 0, 400),
    marginTop: clampInt(input?.marginTop, DEFAULT_WORKSPACE_GUIDES.marginTop, 0, 1000),
    marginRight: clampInt(input?.marginRight, DEFAULT_WORKSPACE_GUIDES.marginRight, 0, 1000),
    marginBottom: clampInt(input?.marginBottom, DEFAULT_WORKSPACE_GUIDES.marginBottom, 0, 1000),
    marginLeft: clampInt(input?.marginLeft, DEFAULT_WORKSPACE_GUIDES.marginLeft, 0, 1000),
    style: input?.style === 'filled' ? 'filled' : 'outline',
  };
}

export interface WorkspaceGuideRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export function computeWorkspaceGuideRects(
  canvas: { width: number; height: number },
  guides: WorkspaceGuidesConfig
): WorkspaceGuideRect[] {
  const innerW = canvas.width - guides.marginLeft - guides.marginRight;
  const innerH = canvas.height - guides.marginTop - guides.marginBottom;
  if (innerW <= 0 || innerH <= 0) return [];
  const colW = (innerW - guides.gutter * (guides.columns - 1)) / guides.columns;
  const rowH = (innerH - guides.gutter * (guides.rows - 1)) / guides.rows;
  if (colW <= 0 || rowH <= 0) return [];
  const rects: WorkspaceGuideRect[] = [];
  for (let r = 0; r < guides.rows; r++) {
    for (let c = 0; c < guides.columns; c++) {
      rects.push({
        x: guides.marginLeft + c * (colW + guides.gutter),
        y: guides.marginTop + r * (rowH + guides.gutter),
        width: colW,
        height: rowH,
      });
    }
  }
  return rects;
}

export interface WorkspaceGuideSnapLines {
  vertical: number[];
  horizontal: number[];
}

export function getWorkspaceGuideSnapLines(
  canvas: { width: number; height: number },
  guides: WorkspaceGuidesConfig
): WorkspaceGuideSnapLines {
  const rects = computeWorkspaceGuideRects(canvas, guides);
  const vertical = new Set<number>();
  const horizontal = new Set<number>();
  const round = (n: number) => Math.round(n * 100) / 100;
  for (const rect of rects) {
    vertical.add(round(rect.x));
    vertical.add(round(rect.x + rect.width / 2));
    vertical.add(round(rect.x + rect.width));
    horizontal.add(round(rect.y));
    horizontal.add(round(rect.y + rect.height / 2));
    horizontal.add(round(rect.y + rect.height));
  }
  return {
    vertical: [...vertical].sort((a, b) => a - b),
    horizontal: [...horizontal].sort((a, b) => a - b),
  };
}

const snapAxis = (base: number, edges: number[], lines: number[], threshold: number): number => {
  let best = base;
  let bestDist = threshold + 1;
  for (const line of lines) {
    for (const edge of edges) {
      const delta = line - edge;
      const abs = Math.abs(delta);
      if (abs <= threshold && abs < bestDist) {
        bestDist = abs;
        best = base + delta;
      }
    }
  }
  return best;
};

export function snapRectToGuides(
  x: number,
  y: number,
  width: number,
  height: number,
  lines: WorkspaceGuideSnapLines,
  threshold: number
): { x: number; y: number } {
  return {
    x: snapAxis(x, [x, x + width / 2, x + width], lines.vertical, threshold),
    y: snapAxis(y, [y, y + height / 2, y + height], lines.horizontal, threshold),
  };
}

export function snapSizeToGuides(
  x: number,
  y: number,
  width: number,
  height: number,
  lines: WorkspaceGuideSnapLines,
  threshold: number
): { width: number; height: number } {
  let nextW = width;
  let bestW = threshold + 1;
  for (const line of lines.vertical) {
    const delta = line - (x + width);
    const abs = Math.abs(delta);
    if (abs <= threshold && abs < bestW) {
      bestW = abs;
      nextW = width + delta;
    }
  }
  let nextH = height;
  let bestH = threshold + 1;
  for (const line of lines.horizontal) {
    const delta = line - (y + height);
    const abs = Math.abs(delta);
    if (abs <= threshold && abs < bestH) {
      bestH = abs;
      nextH = height + delta;
    }
  }
  return { width: nextW, height: nextH };
}
