import type { EditorialBlock, VisualizationBlock, WorkspaceConfig } from '../../shared/types.ts';
import { computeWorkspaceGuideRects, normalizeWorkspaceGuides } from '../../shared/guides.ts';

const SVG_NS = 'http://www.w3.org/2000/svg';

function slugifyFilename(name: string): string {
  return (
    name
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '') || 'neecap-workbench'
  );
}

function escapeXml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function resolveCssVarMap(): Record<string, string> {
  const styles = getComputedStyle(document.documentElement);
  const vars = [
    '--neecap-chart',
    '--neecap-chart-hover',
    '--neecap-chart-secondary',
    '--neecap-chart-zero',
    '--neecap-chart-missing',
    '--neecap-chart-grid',
    '--neecap-chart-ring',
    '--neecap-chart-axis',
    '--neecap-surface',
    '--neecap-ink',
    '--neecap-muted',
    '--neecap-border',
    '--font-sans',
    '--font-display',
    '--font-mono',
  ];
  const map: Record<string, string> = {};
  for (const v of vars) {
    const val = styles.getPropertyValue(v).trim();
    if (val) map[v] = val;
  }
  return map;
}

function replaceCssVars(value: string, varMap: Record<string, string>): string {
  return value.replace(/var\((--[a-zA-Z0-9_-]+)\)/g, (_, varName) => varMap[varName] || '');
}

function inlineSvgComputedStyles(
  sourceEl: Element,
  cloneEl: Element,
  varMap: Record<string, string>
) {
  const computed = getComputedStyle(sourceEl);

  // Resolve CSS vars on explicit attributes
  for (const attr of ['fill', 'stroke', 'color', 'stop-color']) {
    const raw = cloneEl.getAttribute(attr);
    if (raw && raw.includes('var(')) {
      cloneEl.setAttribute(attr, replaceCssVars(raw, varMap));
    }
  }

  // Inline computed Tailwind styles for text & vector primitives so standalone SVG/PNG matches theme
  const tag = sourceEl.tagName.toLowerCase();
  if (tag === 'text' || tag === 'tspan') {
    if (!cloneEl.getAttribute('fill')) {
      cloneEl.setAttribute('fill', computed.fill && computed.fill !== 'none' ? computed.fill : varMap['--neecap-ink'] || '#111111');
    }
    if (!cloneEl.getAttribute('font-family')) {
      cloneEl.setAttribute('font-family', computed.fontFamily || 'Archivo, sans-serif');
    }
    if (!cloneEl.getAttribute('font-size')) {
      cloneEl.setAttribute('font-size', computed.fontSize || '11px');
    }
    if (!cloneEl.getAttribute('font-weight')) {
      cloneEl.setAttribute('font-weight', computed.fontWeight || '400');
    }
  } else if (tag !== 'svg' && tag !== 'g' && tag !== 'defs' && tag !== 'title') {
    if (!cloneEl.getAttribute('fill') && computed.fill && computed.fill !== 'rgb(0, 0, 0)') {
      cloneEl.setAttribute('fill', computed.fill);
    }
    if (!cloneEl.getAttribute('stroke') && computed.stroke && computed.stroke !== 'none') {
      cloneEl.setAttribute('stroke', computed.stroke);
    }
  }

  // Remove Tailwind utility classes so external SVG viewers rely on explicit attributes
  cloneEl.removeAttribute('class');

  const srcChildren = Array.from(sourceEl.children);
  const clnChildren = Array.from(cloneEl.children);
  for (let i = 0; i < srcChildren.length && i < clnChildren.length; i++) {
    inlineSvgComputedStyles(srcChildren[i], clnChildren[i], varMap);
  }
}

function wrapTextLines(
  text: string,
  maxWidth: number,
  fontCss: string,
  letterSpacingPx: number
): string[] {
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d');
  if (!ctx) return text.split('\n');
  ctx.font = fontCss;

  const measure = (s: string) =>
    ctx.measureText(s).width + Math.max(0, s.length - 1) * Math.max(0, letterSpacingPx);

  const lines: string[] = [];
  for (const rawParagraph of text.split('\n')) {
    if (!rawParagraph.trim()) {
      lines.push('');
      continue;
    }
    const words = rawParagraph.split(/\s+/);
    let current = '';
    for (const w of words) {
      const candidate = current ? `${current} ${w}` : w;
      if (!current || measure(candidate) <= maxWidth) {
        current = candidate;
      } else {
        lines.push(current);
        current = w;
      }
    }
    if (current) lines.push(current);
  }
  return lines.length > 0 ? lines : [''];
}

function renderEditorialBlockSvg(block: EditorialBlock, varMap: Record<string, string>): string {
  const st = block.style;
  const fontFamily =
    st.fontFamily === 'mono'
      ? varMap['--font-mono'] || 'Martian Mono, monospace'
      : varMap['--font-sans'] || 'Archivo, sans-serif';
  const fontCss = `${st.fontWeight} ${st.fontSize}px ${fontFamily}`;
  const innerWidth = Math.max(20, block.width - st.padding * 2);
  const lines = wrapTextLines(block.text || '', innerWidth, fontCss, st.letterSpacing);
  const lineStep = st.fontSize * st.lineHeight;

  let textX = block.x + st.padding;
  let anchor: 'start' | 'middle' | 'end' = 'start';
  if (st.textAlign === 'center') {
    textX = block.x + block.width / 2;
    anchor = 'middle';
  } else if (st.textAlign === 'right') {
    textX = block.x + block.width - st.padding;
    anchor = 'end';
  }

  const clipId = `clip-${block.id.replace(/[^a-zA-Z0-9_-]/g, '')}`;
  const bgOpacity = Math.max(0, Math.min(1, st.backgroundOpacity ?? 1));
  const strokeAttr =
    st.borderWidth > 0
      ? `stroke="${escapeXml(st.borderColor)}" stroke-width="${st.borderWidth}"`
      : '';

  const tspans = lines
    .map((line, idx) => {
      const ly = block.y + st.padding + st.fontSize * 0.88 + idx * lineStep;
      return `<text x="${textX.toFixed(1)}" y="${ly.toFixed(1)}" text-anchor="${anchor}" fill="${escapeXml(
        st.color
      )}" font-family="${escapeXml(fontFamily)}" font-size="${st.fontSize}" font-weight="${
        st.fontWeight
      }" letter-spacing="${st.letterSpacing}px">${escapeXml(line)}</text>`;
    })
    .join('');

  return `<g>
    <defs><clipPath id="${clipId}"><rect x="${block.x}" y="${block.y}" width="${block.width}" height="${block.height}" /></clipPath></defs>
    <rect x="${block.x}" y="${block.y}" width="${block.width}" height="${block.height}" fill="${escapeXml(
    st.backgroundColor
  )}" fill-opacity="${bgOpacity}" ${strokeAttr} />
    <g clip-path="url(#${clipId})">${tspans}</g>
  </g>`;
}

function renderVisualizationBlockSvg(
  block: VisualizationBlock,
  canvasEl: HTMLElement,
  isDark: boolean,
  varMap: Record<string, string>
): string {
  const cardBg = isDark ? '#1A222A' : '#FFFFFF';
  const cardBorder = isDark ? '#2E3943' : '#D2D7DA';
  const titleColor = isDark ? '#EBEEF1' : '#12161A';
  const modelColor = isDark ? '#9AA4AE' : '#5E666E';
  const displayFont = varMap['--font-display'] || 'Archivo, sans-serif';
  const monoFont = varMap['--font-mono'] || 'Martian Mono, monospace';

  const blockNode = canvasEl.querySelector(`[data-block-id="${CSS.escape(block.id)}"]`);
  const liveSvg = blockNode?.querySelector('svg');

  let innerSvgMarkup = '';
  if (liveSvg) {
    const clone = liveSvg.cloneNode(true) as SVGSVGElement;
    inlineSvgComputedStyles(liveSvg, clone, varMap);
    const padX = 12;
    const headerH = 34;
    const padBottom = 12;
    const targetW = Math.max(40, block.width - padX * 2);
    const targetH = Math.max(40, block.height - headerH - padBottom);
    clone.setAttribute('xmlns', SVG_NS);
    clone.setAttribute('x', String(block.x + padX));
    clone.setAttribute('y', String(block.y + headerH));
    clone.setAttribute('width', String(targetW));
    clone.setAttribute('height', String(targetH));
    if (!clone.getAttribute('viewBox')) {
      const rect = liveSvg.getBoundingClientRect();
      const vw = Math.max(1, Math.round(rect.width) || 720);
      const vh = Math.max(1, Math.round(rect.height) || 340);
      clone.setAttribute('viewBox', `0 0 ${vw} ${vh}`);
    }
    innerSvgMarkup = new XMLSerializer().serializeToString(clone);
  } else {
    innerSvgMarkup = `<text x="${block.x + block.width / 2}" y="${
      block.y + block.height / 2
    }" text-anchor="middle" fill="${modelColor}" font-family="${escapeXml(
      monoFont
    )}" font-size="11">Visualization pending</text>`;
  }

  const clipId = `clip-viz-${block.id.replace(/[^a-zA-Z0-9_-]/g, '')}`;
  return `<g>
    <defs><clipPath id="${clipId}"><rect x="${block.x}" y="${block.y}" width="${block.width}" height="${block.height}" /></clipPath></defs>
    <rect x="${block.x}" y="${block.y}" width="${block.width}" height="${block.height}" fill="${cardBg}" stroke="${cardBorder}" stroke-width="1" />
    <g clip-path="url(#${clipId})">
      <text x="${block.x + 12}" y="${block.y + 22}" fill="${titleColor}" font-family="${escapeXml(
    displayFont
  )}" font-size="13" font-weight="700">${escapeXml(block.title)}</text>
      <text x="${block.x + block.width - 12}" y="${
    block.y + 21
  }" text-anchor="end" fill="${modelColor}" font-family="${escapeXml(
    monoFont
  )}" font-size="11">${escapeXml(block.config.model)}</text>
      ${innerSvgMarkup}
    </g>
  </g>`;
}

export function buildWorkbenchCompositionSvg(
  canvasEl: HTMLElement,
  ws: WorkspaceConfig
): string {
  const { width, height, backgroundColor, showGrid, gridSize } = ws.canvas;
  const isDark = document.documentElement.classList.contains('dark');
  const varMap = resolveCssVarMap();

  const dotColor = isDark ? '#2E3943' : '#D2D7DA';
  const gridDefs = showGrid
    ? `<defs>
        <pattern id="workbench-dot-grid" width="${gridSize}" height="${gridSize}" patternUnits="userSpaceOnUse">
          <circle cx="1" cy="1" r="1" fill="${dotColor}" />
        </pattern>
      </defs>`
    : '';
  const gridOverlay = showGrid
    ? `<rect width="${width}" height="${height}" fill="url(#workbench-dot-grid)" />`
    : '';
  const guides = normalizeWorkspaceGuides(ws.canvas.guides);
  const guideRects = guides.enabled ? computeWorkspaceGuideRects(ws.canvas, guides) : [];
  const darkBg = isDark;
  const guideFill = darkBg ? 'rgba(235,238,241,0.10)' : 'rgba(18,22,26,0.06)';
  const guideStroke = darkBg ? 'rgba(235,238,241,0.4)' : 'rgba(18,22,26,0.3)';
  const guidesMarkup = guideRects
    .map(
      (r) =>
        `<rect x="${r.x.toFixed(2)}" y="${r.y.toFixed(2)}" width="${r.width.toFixed(2)}" height="${r.height.toFixed(2)}" fill="${
          guides.style === 'filled' ? guideFill : 'none'
        }" stroke="${guides.style === 'outline' ? guideStroke : 'none'}" stroke-width="1" />`
    )
    .join('\n');

  const blocksMarkup = [...ws.blocks]
    .sort((a, b) => a.zIndex - b.zIndex)
    .map((block) =>
      block.kind === 'visualization'
        ? renderVisualizationBlockSvg(block, canvasEl, isDark, varMap)
        : renderEditorialBlockSvg(block, varMap)
    )
    .join('\n');

  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="${SVG_NS}" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">
  ${gridDefs}
  <rect width="${width}" height="${height}" fill="${escapeXml(backgroundColor)}" />
  ${gridOverlay}
  ${guidesMarkup}
  ${blocksMarkup}
</svg>`;
}

function triggerDownload(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function exportWorkbenchAsSvg(canvasEl: HTMLElement | null, ws: WorkspaceConfig) {
  if (!canvasEl) return;
  const svgSource = buildWorkbenchCompositionSvg(canvasEl, ws);
  const blob = new Blob([svgSource], { type: 'image/svg+xml;charset=utf-8' });
  triggerDownload(blob, `${slugifyFilename(ws.name)}.neecap.svg`);
}

export async function exportWorkbenchAsPng(
  canvasEl: HTMLElement | null,
  ws: WorkspaceConfig,
  scale = 2
): Promise<void> {
  if (!canvasEl) return;
  const svgSource = buildWorkbenchCompositionSvg(canvasEl, ws);
  const svgBlob = new Blob([svgSource], { type: 'image/svg+xml;charset=utf-8' });
  const url = URL.createObjectURL(svgBlob);

  try {
    await new Promise<void>((resolve, reject) => {
      const img = new Image();
      img.onload = () => {
        const canvas = document.createElement('canvas');
        canvas.width = Math.round(ws.canvas.width * scale);
        canvas.height = Math.round(ws.canvas.height * scale);
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          reject(new Error('Could not acquire 2D canvas context'));
          return;
        }
        ctx.fillStyle = ws.canvas.backgroundColor || '#FFFFFF';
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        ctx.scale(scale, scale);
        ctx.drawImage(img, 0, 0, ws.canvas.width, ws.canvas.height);
        canvas.toBlob((pngBlob) => {
          if (!pngBlob) {
            reject(new Error('PNG encoding failed'));
            return;
          }
          triggerDownload(pngBlob, `${slugifyFilename(ws.name)}.neecap.png`);
          resolve();
        }, 'image/png');
      };
      img.onerror = () => reject(new Error('Failed to rasterize SVG composition'));
      img.src = url;
    });
  } finally {
    URL.revokeObjectURL(url);
  }
}
