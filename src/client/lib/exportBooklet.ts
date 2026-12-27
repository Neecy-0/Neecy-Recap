import { toPng } from 'html-to-image';
import { jsPDF } from 'jspdf';
import type { BookletDocument } from '../../shared/types.ts';
import {
  BOOKLET_CANVAS_HEIGHT,
  BOOKLET_CANVAS_WIDTH,
} from '../components/booklet/editorialTheme.ts';

function slugifyBooklet(doc: BookletDocument): string {
  const base = `neecap-booklet-${doc.period.periodLabel}`
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return base || 'neecap-booklet';
}

function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => {
      if (typeof reader.result === 'string') resolve(reader.result);
      else reject(new Error('Failed to encode image as data URI'));
    };
    reader.onerror = () => reject(new Error('FileReader error'));
    reader.readAsDataURL(blob);
  });
}

async function prepareImagesForCapture(
  roots: HTMLElement[]
): Promise<() => void> {
  const restorers: (() => void)[] = [];
  const imgs: HTMLImageElement[] = [];
  for (const r of roots) {
    imgs.push(...Array.from(r.querySelectorAll('img')));
  }

  await Promise.all(
    imgs.map(async (img) => {
      const origSrc = img.getAttribute('src') || '';
      if (!origSrc || origSrc.startsWith('data:') || origSrc.startsWith('blob:')) {
        return;
      }
      const origVisibility = img.style.visibility;
      try {
        const isSameOrigin = origSrc.startsWith('/') || origSrc.startsWith(window.location.origin);
        const fetchUrl = isSameOrigin
          ? origSrc
          : `/api/v1/booklet/image-proxy?url=${encodeURIComponent(origSrc)}`;
        const resp = await fetch(fetchUrl);
        if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
        const blob = await resp.blob();
        const dataUrl = await blobToDataUrl(blob);
        img.setAttribute('src', dataUrl);
        await img.decode().catch(() => {});
        restorers.push(() => {
          img.setAttribute('src', origSrc);
        });
      } catch {
        // Hide unproxied/broken third-party images during capture so canvas is never tainted
        img.style.visibility = 'hidden';
        restorers.push(() => {
          img.style.visibility = origVisibility;
        });
      }
    })
  );

  return () => {
    for (const restore of restorers) {
      restore();
    }
  };
}

async function capturePageDataUrl(el: HTMLElement, backgroundColor: string): Promise<string> {
  return toPng(el, {
    pixelRatio: 1,
    width: BOOKLET_CANVAS_WIDTH,
    height: BOOKLET_CANVAS_HEIGHT,
    backgroundColor,
    cacheBust: false,
  });
}

function triggerDataUrlDownload(dataUrl: string, filename: string) {
  const a = document.createElement('a');
  a.href = dataUrl;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
}

export async function exportBookletPagesAsPng(
  pageElements: HTMLElement[],
  doc: BookletDocument,
  pageIndices: number[] = [0, 1, 2, 3]
): Promise<void> {
  if (pageElements.length === 0) {
    throw new Error('No Booklet pages available for export');
  }
  await document.fonts?.ready?.catch(() => {});
  const isDark = document.documentElement.classList.contains('dark');
  const bg = isDark ? '#101418' : '#FAFAF7';
  const slug = slugifyBooklet(doc);
  const targets = pageIndices
    .map((idx) => ({ idx, el: pageElements[idx] }))
    .filter((item): item is { idx: number; el: HTMLElement } => Boolean(item.el));

  const restore = await prepareImagesForCapture(targets.map((t) => t.el));
  try {
    for (let i = 0; i < targets.length; i++) {
      const { idx, el } = targets[i];
      const dataUrl = await capturePageDataUrl(el, bg);
      const folioTag = `page-${String(idx + 1).padStart(2, '0')}`;
      triggerDataUrlDownload(dataUrl, `${slug}-${folioTag}.png`);
      if (i < targets.length - 1) {
        await new Promise((r) => setTimeout(r, 180));
      }
    }
  } finally {
    restore();
  }
}

export async function exportBookletAsPdf(
  pageElements: HTMLElement[],
  doc: BookletDocument
): Promise<void> {
  if (pageElements.length !== 4) {
    throw new Error('Expected all 4 Booklet pages for PDF export');
  }
  await document.fonts?.ready?.catch(() => {});
  const isDark = document.documentElement.classList.contains('dark');
  const bg = isDark ? '#101418' : '#FAFAF7';
  const slug = slugifyBooklet(doc);

  const restore = await prepareImagesForCapture(pageElements);
  try {
    const pdf = new jsPDF({
      orientation: 'portrait',
      unit: 'pt',
      format: [BOOKLET_CANVAS_WIDTH, BOOKLET_CANVAS_HEIGHT],
      compress: true,
    });

    for (let i = 0; i < pageElements.length; i++) {
      if (i > 0) {
        pdf.addPage([BOOKLET_CANVAS_WIDTH, BOOKLET_CANVAS_HEIGHT], 'portrait');
      }
      const dataUrl = await capturePageDataUrl(pageElements[i], bg);
      pdf.addImage(dataUrl, 'PNG', 0, 0, BOOKLET_CANVAS_WIDTH, BOOKLET_CANVAS_HEIGHT, undefined, 'FAST');
    }

    pdf.save(`${slug}.pdf`);
  } finally {
    restore();
  }
}
