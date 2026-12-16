function triggerBlobDownload(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function getSvgDimensions(svgEl: SVGSVGElement): { width: number; height: number } {
  const vb = svgEl.viewBox?.baseVal;
  if (vb && vb.width > 0 && vb.height > 0) {
    return { width: vb.width, height: vb.height };
  }
  const attrW = Number(svgEl.getAttribute('width'));
  const attrH = Number(svgEl.getAttribute('height'));
  if (attrW > 0 && attrH > 0) {
    return { width: attrW, height: attrH };
  }
  const rect = svgEl.getBoundingClientRect();
  return {
    width: Math.max(120, Math.round(rect.width) || 680),
    height: Math.max(100, Math.round(rect.height) || 410),
  };
}

export function serializeSvgForExport(svgEl: SVGSVGElement): string {
  const clone = svgEl.cloneNode(true) as SVGSVGElement;
  const dims = getSvgDimensions(svgEl);
  clone.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
  if (!clone.getAttribute('viewBox')) {
    clone.setAttribute('viewBox', `0 0 ${dims.width} ${dims.height}`);
  }
  clone.setAttribute('width', String(dims.width));
  clone.setAttribute('height', String(dims.height));
  clone.removeAttribute('class');

  const serializer = new XMLSerializer();
  return '<?xml version="1.0" standalone="no"?>\r\n' + serializer.serializeToString(clone);
}

export function exportSvgElement(svgEl: SVGSVGElement | null, filenameBase: string) {
  if (!svgEl) return;
  const source = serializeSvgForExport(svgEl);
  const blob = new Blob([source], { type: 'image/svg+xml;charset=utf-8' });
  triggerBlobDownload(blob, `${filenameBase}.svg`);
}

export function exportSvgAsPng(
  svgEl: SVGSVGElement | null,
  filenameBase: string,
  width = 1400,
  height?: number,
  backgroundColor?: string
) {
  if (!svgEl) return;
  const dims = getSvgDimensions(svgEl);
  const targetWidth = Math.max(100, Math.round(width));
  const targetHeight =
    height !== undefined
      ? Math.max(100, Math.round(height))
      : Math.max(100, Math.round((targetWidth * dims.height) / Math.max(1, dims.width)));
  const resolvedBg =
    backgroundColor ||
    svgEl.style.backgroundColor ||
    (document.documentElement.classList.contains('dark') ? '#1A1A18' : '#FFFFFF');

  const clone = svgEl.cloneNode(true) as SVGSVGElement;
  clone.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
  if (!clone.getAttribute('viewBox')) {
    clone.setAttribute('viewBox', `0 0 ${dims.width} ${dims.height}`);
  }
  clone.setAttribute('width', String(targetWidth));
  clone.setAttribute('height', String(targetHeight));
  clone.removeAttribute('class');

  const serializer = new XMLSerializer();
  const svgStr = serializer.serializeToString(clone);
  const svgBlob = new Blob([svgStr], { type: 'image/svg+xml;charset=utf-8' });
  const url = URL.createObjectURL(svgBlob);

  const img = new Image();
  img.onload = () => {
    const canvas = document.createElement('canvas');
    canvas.width = targetWidth;
    canvas.height = targetHeight;
    const ctx = canvas.getContext('2d');
    if (ctx) {
      ctx.fillStyle = resolvedBg;
      ctx.fillRect(0, 0, targetWidth, targetHeight);
      ctx.drawImage(img, 0, 0, targetWidth, targetHeight);
      canvas.toBlob((pngBlob) => {
        if (!pngBlob) return;
        triggerBlobDownload(pngBlob, `${filenameBase}.png`);
      }, 'image/png');
    }
    URL.revokeObjectURL(url);
  };
  img.onerror = () => {
    URL.revokeObjectURL(url);
  };
  img.src = url;
}
