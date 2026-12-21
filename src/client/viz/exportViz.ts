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

export type VizExportResult = { ok: true; filename: string } | { ok: false; error: string };

/**
 * Error-reporting SVG export (CON-CF-018 Section 15.4 / 23.10).
 * Always cleans up object URLs on both success and failure.
 */
export function exportSvgElementSafe(
  svgEl: SVGSVGElement | null,
  filenameBase: string
): VizExportResult {
  if (!svgEl) {
    return { ok: false, error: 'Visualization SVG element is not available for export.' };
  }
  let url: string | null = null;
  try {
    const source = serializeSvgForExport(svgEl);
    if (!source || source.trim().length === 0) {
      return { ok: false, error: 'SVG serialization returned empty content.' };
    }
    const blob = new Blob([source], { type: 'image/svg+xml;charset=utf-8' });
    const filename = `${filenameBase}.svg`;
    url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    try {
      a.click();
    } finally {
      document.body.removeChild(a);
    }
    return { ok: true, filename };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'SVG export failed.',
    };
  } finally {
    if (url) {
      const toRevoke = url;
      setTimeout(() => URL.revokeObjectURL(toRevoke), 1000);
    }
  }
}

/**
 * Error-reporting PNG export (CON-CF-018 Section 15.4 / 23.10).
 * Handles serialization errors, image.onerror, null Canvas 2D context, null toBlob,
 * and cleans up all object URLs across success and failure paths.
 */
export function exportSvgAsPngSafe(
  svgEl: SVGSVGElement | null,
  filenameBase: string,
  options?: {
    width?: number;
    height?: number;
    backgroundColor?: string;
    scale?: number;
  }
): Promise<VizExportResult> {
  if (!svgEl) {
    return Promise.resolve({
      ok: false,
      error: 'Visualization SVG element is not available for PNG export.',
    });
  }

  let svgUrl: string | null = null;
  try {
    const dims = getSvgDimensions(svgEl);
    const scale = options?.scale && options.scale > 0 ? options.scale : 1;
    const targetWidth = Math.max(
      100,
      Math.round((options?.width ?? dims.width) * scale)
    );
    const targetHeight = Math.max(
      100,
      Math.round(
        options?.height !== undefined
          ? options.height * scale
          : (targetWidth * dims.height) / Math.max(1, dims.width)
      )
    );
    const resolvedBg =
      options?.backgroundColor ||
      svgEl.style.backgroundColor ||
      (typeof document !== 'undefined' && document.documentElement.classList.contains('dark')
        ? '#1A1A18'
        : '#FFFFFF');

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
    svgUrl = URL.createObjectURL(svgBlob);
    const localSvgUrl = svgUrl;

    return new Promise<VizExportResult>((resolve) => {
      const img = new Image();
      const cleanupSvgUrl = () => {
        URL.revokeObjectURL(localSvgUrl);
      };

      img.onload = () => {
        try {
          const canvas = document.createElement('canvas');
          canvas.width = targetWidth;
          canvas.height = targetHeight;
          const ctx = canvas.getContext('2d');
          if (!ctx) {
            cleanupSvgUrl();
            resolve({ ok: false, error: 'Canvas 2D context is unavailable.' });
            return;
          }
          ctx.fillStyle = resolvedBg;
          ctx.fillRect(0, 0, targetWidth, targetHeight);
          ctx.drawImage(img, 0, 0, targetWidth, targetHeight);
          canvas.toBlob((pngBlob) => {
            cleanupSvgUrl();
            if (!pngBlob) {
              resolve({ ok: false, error: 'PNG blob creation failed.' });
              return;
            }
            const filename = `${filenameBase}.png`;
            try {
              triggerBlobDownload(pngBlob, filename);
              resolve({ ok: true, filename });
            } catch (err) {
              resolve({
                ok: false,
                error: err instanceof Error ? err.message : 'Failed to trigger PNG download.',
              });
            }
          }, 'image/png');
        } catch (err) {
          cleanupSvgUrl();
          resolve({
            ok: false,
            error: err instanceof Error ? err.message : 'PNG rendering failed.',
          });
        }
      };

      img.onerror = () => {
        cleanupSvgUrl();
        resolve({ ok: false, error: 'Failed to load serialized SVG into image for PNG export.' });
      };

      img.src = localSvgUrl;
    });
  } catch (err) {
    if (svgUrl) URL.revokeObjectURL(svgUrl);
    return Promise.resolve({
      ok: false,
      error: err instanceof Error ? err.message : 'PNG export failed.',
    });
  }
}

