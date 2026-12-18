import type { FlowLink } from '../../../shared/types.ts';

export interface TreemapInputItem<T = unknown> {
  key: string;
  label: string;
  value: number;
  data: T;
}

export interface TreemapRect<T = unknown> {
  x: number;
  y: number;
  w: number;
  h: number;
  item: TreemapInputItem<T>;
  index: number;
}

function worstAspectRatio(rowAreas: number[], shortSide: number): number {
  if (rowAreas.length === 0 || shortSide <= 0) return Infinity;
  let sum = 0;
  let minA = Infinity;
  let maxA = 0;
  for (const a of rowAreas) {
    sum += a;
    if (a < minA) minA = a;
    if (a > maxA) maxA = a;
  }
  if (sum <= 0 || minA <= 0) return Infinity;
  const s2 = shortSide * shortSide;
  return Math.max((s2 * maxA) / (sum * sum), (sum * sum) / (s2 * minA));
}

export function squarifyTreemap<T>(
  rawItems: TreemapInputItem<T>[],
  x: number,
  y: number,
  width: number,
  height: number
): TreemapRect<T>[] {
  const positive = rawItems
    .map((item, index) => ({ item, index }))
    .filter((entry) => Number.isFinite(entry.item.value) && entry.item.value > 0)
    .sort((a, b) => b.item.value - a.item.value);

  if (positive.length === 0 || width <= 0 || height <= 0) return [];

  const totalVal = positive.reduce((acc, p) => acc + p.item.value, 0);
  const totalArea = width * height;
  if (totalVal <= 0 || totalArea <= 0) return [];

  const itemsWithArea = positive.map((p) => ({
    ...p,
    area: (p.item.value / totalVal) * totalArea,
  }));

  const rects: TreemapRect<T>[] = [];
  let rx = x;
  let ry = y;
  let rw = width;
  let rh = height;
  let cursor = 0;

  const layoutRow = (row: typeof itemsWithArea) => {
    const rowArea = row.reduce((acc, r) => acc + r.area, 0);
    if (rowArea <= 0 || rw <= 0 || rh <= 0) return;

    if (rw >= rh) {
      const colW = Math.min(rw, rowArea / rh);
      let cy = ry;
      for (const entry of row) {
        const ch = colW > 0 ? entry.area / colW : 0;
        rects.push({
          x: rx,
          y: cy,
          w: colW,
          h: Math.max(0, Math.min(ry + rh - cy, ch)),
          item: entry.item,
          index: entry.index,
        });
        cy += ch;
      }
      rx += colW;
      rw = Math.max(0, rw - colW);
    } else {
      const rowH = Math.min(rh, rowArea / rw);
      let cx = rx;
      for (const entry of row) {
        const cw = rowH > 0 ? entry.area / rowH : 0;
        rects.push({
          x: cx,
          y: ry,
          w: Math.max(0, Math.min(rx + rw - cx, cw)),
          h: rowH,
          item: entry.item,
          index: entry.index,
        });
        cx += cw;
      }
      ry += rowH;
      rh = Math.max(0, rh - rowH);
    }
  };

  while (cursor < itemsWithArea.length) {
    const shortSide = Math.max(1, Math.min(rw, rh));
    const currentRow = [itemsWithArea[cursor]];
    let curWorst = worstAspectRatio(
      currentRow.map((r) => r.area),
      shortSide
    );
    cursor++;

    while (cursor < itemsWithArea.length) {
      const next = itemsWithArea[cursor];
      const nextRow = [...currentRow, next];
      const nextWorst = worstAspectRatio(
        nextRow.map((r) => r.area),
        shortSide
      );
      if (nextWorst <= curWorst) {
        currentRow.push(next);
        curWorst = nextWorst;
        cursor++;
      } else {
        break;
      }
    }
    layoutRow(currentRow);
  }

  return rects;
}

export interface BoxStatsComputed {
  min: number;
  q1: number;
  median: number;
  q3: number;
  max: number;
  whiskerLow: number;
  whiskerHigh: number;
  outliers: number[];
}

export function computeBoxStats(values: number[]): BoxStatsComputed {
  const sorted = values.filter((v) => Number.isFinite(v)).sort((a, b) => a - b);
  if (sorted.length === 0) {
    return {
      min: 0,
      q1: 0,
      median: 0,
      q3: 0,
      max: 0,
      whiskerLow: 0,
      whiskerHigh: 0,
      outliers: [],
    };
  }

  const quantile = (p: number) => {
    const idx = (sorted.length - 1) * p;
    const lo = Math.floor(idx);
    const hi = Math.ceil(idx);
    return lo === hi ? sorted[lo] : sorted[lo] + (sorted[hi] - sorted[lo]) * (idx - lo);
  };

  const q1 = quantile(0.25);
  const median = quantile(0.5);
  const q3 = quantile(0.75);
  const iqr = Math.max(0, q3 - q1);
  const lowFence = q1 - 1.5 * iqr;
  const highFence = q3 + 1.5 * iqr;

  const inliers = sorted.filter((v) => v >= lowFence && v <= highFence);
  const outliers = sorted.filter((v) => v < lowFence || v > highFence);

  return {
    min: sorted[0],
    q1: Number(q1.toFixed(2)),
    median: Number(median.toFixed(2)),
    q3: Number(q3.toFixed(2)),
    max: sorted[sorted.length - 1],
    whiskerLow: inliers.length > 0 ? inliers[0] : sorted[0],
    whiskerHigh: inliers.length > 0 ? inliers[inliers.length - 1] : sorted[sorted.length - 1],
    outliers,
  };
}

export interface ForceNodePos {
  id: string;
  colorKey: string;
  x: number;
  y: number;
  degree: number;
  weight: number;
  role: 'source' | 'target' | 'both';
}

export function computeForceLayout(
  links: FlowLink[],
  xMin: number,
  yMin: number,
  width: number,
  height: number
): ForceNodePos[] {
  const sourceSet = new Set<string>();
  const targetSet = new Set<string>();
  const degreeMap = new Map<string, number>();
  const weightMap = new Map<string, number>();
  const nodeColorKeyMap = new Map<string, string>();

  for (const l of links) {
    sourceSet.add(l.source);
    targetSet.add(l.target);
    degreeMap.set(l.source, (degreeMap.get(l.source) ?? 0) + 1);
    degreeMap.set(l.target, (degreeMap.get(l.target) ?? 0) + 1);
    weightMap.set(l.source, (weightMap.get(l.source) ?? 0) + l.value);
    weightMap.set(l.target, (weightMap.get(l.target) ?? 0) + l.value);
    if (l.sourceColorKey && !nodeColorKeyMap.has(l.source)) {
      nodeColorKeyMap.set(l.source, l.sourceColorKey);
    }
    if (l.targetColorKey && !nodeColorKeyMap.has(l.target)) {
      nodeColorKeyMap.set(l.target, l.targetColorKey);
    }
  }

  const nodeIds = Array.from(degreeMap.keys());
  if (nodeIds.length === 0) return [];

  const cx = xMin + width / 2;
  const cy = yMin + height / 2;
  const rx = Math.max(24, width * 0.36);
  const ry = Math.max(24, height * 0.36);

  const nodes: ForceNodePos[] = nodeIds.map((id, idx) => {
    const isSrc = sourceSet.has(id);
    const isTgt = targetSet.has(id);
    const angle = (idx / nodeIds.length) * Math.PI * 2 - Math.PI / 2;
    const ringFactor = isSrc && !isTgt ? 0.68 : 1;
    return {
      id,
      colorKey: nodeColorKeyMap.get(id) ?? id,
      x: cx + Math.cos(angle) * rx * ringFactor,
      y: cy + Math.sin(angle) * ry * ringFactor,
      degree: degreeMap.get(id) ?? 1,
      weight: weightMap.get(id) ?? 1,
      role: isSrc && isTgt ? 'both' : isSrc ? 'source' : 'target',
    };
  });

  const nodeIndex = new Map(nodes.map((n, i) => [n.id, i]));
  const area = Math.max(100, width * height);
  const k = Math.sqrt(area / Math.max(1, nodes.length)) * 0.85;
  const maxLink = Math.max(1, ...links.map((l) => l.value));

  const iterations = 64;
  for (let iter = 0; iter < iterations; iter++) {
    const dispX = new Float64Array(nodes.length);
    const dispY = new Float64Array(nodes.length);
    const temp = Math.max(1.2, (Math.min(width, height) * 0.14) * (1 - iter / iterations));

    // Repulsion between every pair
    for (let i = 0; i < nodes.length; i++) {
      for (let j = i + 1; j < nodes.length; j++) {
        let dx = nodes[i].x - nodes[j].x;
        let dy = nodes[i].y - nodes[j].y;
        let dist = Math.hypot(dx, dy);
        if (dist < 0.5) {
          dx = (i % 2 === 0 ? 1 : -1) * 0.7;
          dy = (j % 2 === 0 ? 1 : -1) * 0.7;
          dist = Math.hypot(dx, dy);
        }
        const force = (k * k) / dist;
        const fx = (dx / dist) * force;
        const fy = (dy / dist) * force;
        dispX[i] += fx;
        dispY[i] += fy;
        dispX[j] -= fx;
        dispY[j] -= fy;
      }
    }

    // Attraction along edges
    for (const l of links) {
      const si = nodeIndex.get(l.source);
      const ti = nodeIndex.get(l.target);
      if (si === undefined || ti === undefined || si === ti) continue;
      const dx = nodes[si].x - nodes[ti].x;
      const dy = nodes[si].y - nodes[ti].y;
      const dist = Math.max(0.5, Math.hypot(dx, dy));
      const weightBoost = 0.75 + 0.5 * (l.value / maxLink);
      const force = ((dist * dist) / k) * weightBoost;
      const fx = (dx / dist) * force;
      const fy = (dy / dist) * force;
      dispX[si] -= fx;
      dispY[si] -= fy;
      dispX[ti] += fx;
      dispY[ti] += fy;
    }

    // Gentle centering gravity
    for (let i = 0; i < nodes.length; i++) {
      dispX[i] += (cx - nodes[i].x) * 0.08;
      dispY[i] += (cy - nodes[i].y) * 0.08;

      const dLen = Math.hypot(dispX[i], dispY[i]);
      if (dLen > 0) {
        const clamped = Math.min(dLen, temp);
        nodes[i].x += (dispX[i] / dLen) * clamped;
        nodes[i].y += (dispY[i] / dLen) * clamped;
      }

      nodes[i].x = Math.max(xMin + 14, Math.min(xMin + width - 14, nodes[i].x));
      nodes[i].y = Math.max(yMin + 14, Math.min(yMin + height - 14, nodes[i].y));
    }
  }

  return nodes;
}

export interface SankeyNodeLayout {
  name: string;
  colorKey: string;
  side: 'left' | 'right';
  x: number;
  y: number;
  height: number;
  totalValue: number;
  colorIdx: number;
}

export interface SankeyLinkLayout {
  source: string;
  target: string;
  sourceColorKey: string;
  targetColorKey: string;
  value: number;
  y1Top: number;
  y1Bottom: number;
  y2Top: number;
  y2Bottom: number;
  colorIdx: number;
}

export function computeSankeyLayout(
  links: FlowLink[],
  leftX: number,
  rightX: number,
  nodeWidth: number,
  yTop: number,
  plotHeight: number
): { leftNodes: SankeyNodeLayout[]; rightNodes: SankeyNodeLayout[]; ribbons: SankeyLinkLayout[] } {
  const positiveLinks = links.filter((l) => l.value > 0);
  if (positiveLinks.length === 0) {
    return { leftNodes: [], rightNodes: [], ribbons: [] };
  }

  const leftTotals = new Map<string, number>();
  const rightTotals = new Map<string, number>();
  const leftKeys = new Map<string, string>();
  const rightKeys = new Map<string, string>();
  for (const l of positiveLinks) {
    leftTotals.set(l.source, (leftTotals.get(l.source) ?? 0) + l.value);
    rightTotals.set(l.target, (rightTotals.get(l.target) ?? 0) + l.value);
    if (l.sourceColorKey && !leftKeys.has(l.source)) leftKeys.set(l.source, l.sourceColorKey);
    if (l.targetColorKey && !rightKeys.has(l.target)) rightKeys.set(l.target, l.targetColorKey);
  }

  const leftNames = Array.from(leftTotals.keys()).sort(
    (a, b) => (leftTotals.get(b) ?? 0) - (leftTotals.get(a) ?? 0)
  );
  const leftOrderIndex = new Map(leftNames.map((n, i) => [n, i]));

  // Sort right nodes by weighted barycenter of their source indices to reduce link crossings
  const rightNames = Array.from(rightTotals.keys()).sort((a, b) => {
    const bary = (targetName: string) => {
      let sumW = 0;
      let sumPos = 0;
      for (const l of positiveLinks) {
        if (l.target === targetName) {
          sumW += l.value;
          sumPos += l.value * (leftOrderIndex.get(l.source) ?? 0);
        }
      }
      return sumW > 0 ? sumPos / sumW : 0;
    };
    return bary(a) - bary(b);
  });

  const gap = Math.min(10, Math.max(4, plotHeight * 0.025));
  const totalFlow = Math.max(
    1,
    Array.from(leftTotals.values()).reduce((a, b) => a + b, 0)
  );

  const leftAvail = Math.max(20, plotHeight - Math.max(0, leftNames.length - 1) * gap);
  const rightAvail = Math.max(20, plotHeight - Math.max(0, rightNames.length - 1) * gap);
  const scale = Math.min(leftAvail / totalFlow, rightAvail / totalFlow);

  let curLeftY = yTop;
  const leftNodes: SankeyNodeLayout[] = leftNames.map((name, idx) => {
    const val = leftTotals.get(name) ?? 0;
    const h = Math.max(4, val * scale);
    const node: SankeyNodeLayout = {
      name,
      colorKey: leftKeys.get(name) ?? name,
      side: 'left',
      x: leftX,
      y: curLeftY,
      height: h,
      totalValue: val,
      colorIdx: idx,
    };
    curLeftY += h + gap;
    return node;
  });

  let curRightY = yTop;
  const rightNodes: SankeyNodeLayout[] = rightNames.map((name, idx) => {
    const val = rightTotals.get(name) ?? 0;
    const h = Math.max(4, val * scale);
    const node: SankeyNodeLayout = {
      name,
      colorKey: rightKeys.get(name) ?? name,
      side: 'right',
      x: rightX,
      y: curRightY,
      height: h,
      totalValue: val,
      colorIdx: idx,
    };
    curRightY += h + gap;
    return node;
  });

  const leftMap = new Map(leftNodes.map((n) => [n.name, n]));
  const rightMap = new Map(rightNodes.map((n) => [n.name, n]));
  const leftCursor = new Map(leftNodes.map((n) => [n.name, n.y]));
  const rightCursor = new Map(rightNodes.map((n) => [n.name, n.y]));

  const sortedLinks = [...positiveLinks].sort((a, b) => {
    const la = leftMap.get(a.source)?.y ?? 0;
    const lb = leftMap.get(b.source)?.y ?? 0;
    if (la !== lb) return la - lb;
    return (rightMap.get(a.target)?.y ?? 0) - (rightMap.get(b.target)?.y ?? 0);
  });

  const ribbons: SankeyLinkLayout[] = [];
  for (const l of sortedLinks) {
    const ln = leftMap.get(l.source);
    const rn = rightMap.get(l.target);
    if (!ln || !rn) continue;
    const y1 = leftCursor.get(l.source) ?? ln.y;
    const y2 = rightCursor.get(l.target) ?? rn.y;
    const h1 = (l.value / Math.max(1, ln.totalValue)) * ln.height;
    const h2 = (l.value / Math.max(1, rn.totalValue)) * rn.height;
    leftCursor.set(l.source, y1 + h1);
    rightCursor.set(l.target, y2 + h2);
    ribbons.push({
      source: l.source,
      target: l.target,
      sourceColorKey: ln.colorKey,
      targetColorKey: rn.colorKey,
      value: l.value,
      y1Top: y1,
      y1Bottom: y1 + h1,
      y2Top: y2,
      y2Bottom: y2 + h2,
      colorIdx: ln.colorIdx,
    });
  }

  void nodeWidth;
  return { leftNodes, rightNodes, ribbons };
}

export interface ChordArcNode {
  name: string;
  colorKey: string;
  startAngle: number;
  endAngle: number;
  midAngle: number;
  totalValue: number;
  index: number;
}

export interface ChordRibbon {
  source: string;
  target: string;
  sourceColorKey: string;
  targetColorKey: string;
  value: number;
  sStart: number;
  sEnd: number;
  tStart: number;
  tEnd: number;
  sourceIndex: number;
}

export function computeChordLayout(
  links: FlowLink[],
  maxNodes = 14
): { nodes: ChordArcNode[]; ribbons: ChordRibbon[] } {
  const positive = links.filter((l) => l.value > 0);
  if (positive.length === 0) return { nodes: [], ribbons: [] };

  const nodeWeights = new Map<string, number>();
  const nodeColorKeys = new Map<string, string>();
  for (const l of positive) {
    nodeWeights.set(l.source, (nodeWeights.get(l.source) ?? 0) + l.value);
    nodeWeights.set(l.target, (nodeWeights.get(l.target) ?? 0) + l.value);
    if (l.sourceColorKey && !nodeColorKeys.has(l.source)) nodeColorKeys.set(l.source, l.sourceColorKey);
    if (l.targetColorKey && !nodeColorKeys.has(l.target)) nodeColorKeys.set(l.target, l.targetColorKey);
  }

  const topNames = Array.from(nodeWeights.entries())
    .sort((a, b) => b[1] - a[1])
    .slice(0, maxNodes)
    .map(([n]) => n);
  const allowed = new Set(topNames);
  const filteredLinks = positive.filter((l) => allowed.has(l.source) && allowed.has(l.target));
  if (filteredLinks.length === 0) return { nodes: [], ribbons: [] };

  const totals = new Map<string, number>();
  for (const n of topNames) totals.set(n, 0);
  for (const l of filteredLinks) {
    totals.set(l.source, (totals.get(l.source) ?? 0) + l.value);
    totals.set(l.target, (totals.get(l.target) ?? 0) + l.value);
  }

  const activeNames = topNames.filter((n) => (totals.get(n) ?? 0) > 0);
  const totalMass = Math.max(
    1,
    activeNames.reduce((acc, n) => acc + (totals.get(n) ?? 0), 0)
  );
  const padAngle = Math.min(0.06, (Math.PI * 0.35) / Math.max(1, activeNames.length));
  const availAngle = Math.max(Math.PI, Math.PI * 2 - padAngle * activeNames.length);

  let angleCursor = -Math.PI / 2;
  const nodes: ChordArcNode[] = activeNames.map((name, index) => {
    const val = totals.get(name) ?? 0;
    const span = Math.max(0.04, (val / totalMass) * availAngle);
    const startAngle = angleCursor;
    const endAngle = startAngle + span;
    angleCursor = endAngle + padAngle;
    return {
      name,
      colorKey: nodeColorKeys.get(name) ?? name,
      startAngle,
      endAngle,
      midAngle: (startAngle + endAngle) / 2,
      totalValue: val,
      index,
    };
  });

  const nodeMap = new Map(nodes.map((n) => [n.name, n]));
  const subCursor = new Map(nodes.map((n) => [n.name, n.startAngle]));

  const ribbons: ChordRibbon[] = [];
  for (const l of filteredLinks) {
    const sn = nodeMap.get(l.source);
    const tn = nodeMap.get(l.target);
    if (!sn || !tn) continue;
    const sSpan = ((l.value / Math.max(1, sn.totalValue)) * (sn.endAngle - sn.startAngle));
    const tSpan = ((l.value / Math.max(1, tn.totalValue)) * (tn.endAngle - tn.startAngle));
    const sStart = subCursor.get(l.source) ?? sn.startAngle;
    const tStart = subCursor.get(l.target) ?? tn.startAngle;
    subCursor.set(l.source, sStart + sSpan);
    subCursor.set(l.target, tStart + tSpan);

    ribbons.push({
      source: l.source,
      target: l.target,
      sourceColorKey: sn.colorKey,
      targetColorKey: tn.colorKey,
      value: l.value,
      sStart,
      sEnd: sStart + sSpan,
      tStart,
      tEnd: tStart + tSpan,
      sourceIndex: sn.index,
    });
  }

  return { nodes, ribbons };
}
