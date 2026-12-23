import React, { useEffect, useRef, useState } from 'react';
import { ChevronDown, ChevronLeft, ChevronRight, Download, FileText, Image as ImageIcon } from 'lucide-react';
import type { BookletDocument, BookletReportType } from '../../../shared/types.ts';
import {
  exportBookletAsPdf,
  exportBookletPagesAsPng,
} from '../../lib/exportBooklet.ts';
import { BookletPageRenderer } from './BookletPageRenderer.tsx';
import { Button } from '../ui/Button.tsx';
import { StatusBadge } from '../ui/StatusBadge.tsx';

interface BookletReaderProps {
  doc: BookletDocument;
  onNotify?: (msg: string, tone?: 'info' | 'error') => void;
}

const EDITION_TEXT: Record<BookletReportType, string> = {
  weekly: 'text-[var(--color-edition-weekly)]',
  monthly: 'text-[var(--color-edition-monthly)]',
  yearly: 'text-[var(--color-edition-yearly)]',
};

const PAGE_WIDTH = 540;
const PAGE_HEIGHT = 960;

export const BookletReader: React.FC<BookletReaderProps> = ({ doc, onNotify }) => {
  const [mobilePageIdx, setMobilePageIdx] = useState(0);
  const [desktopSpreadIdx, setDesktopSpreadIdx] = useState(0);
  const [exportMenuOpen, setExportMenuOpen] = useState(false);
  const [exportStatus, setExportStatus] = useState<'idle' | 'png' | 'pdf'>('idle');
  const [notesOpen, setNotesOpen] = useState(false);
  const [fitMobile, setFitMobile] = useState(false);
  const [scrollerWidth, setScrollerWidth] = useState(0);

  const exportMenuRef = useRef<HTMLDivElement | null>(null);
  const scrollerRef = useRef<HTMLDivElement | null>(null);
  const offscreenPageRefs = useRef<(HTMLDivElement | null)[]>([null, null, null, null]);

  // Reset to first spread / page whenever a newly generated booklet arrives
  useEffect(() => {
    setMobilePageIdx(0);
    setDesktopSpreadIdx(0);
    setExportMenuOpen(false);
    scrollerRef.current?.scrollTo({ left: 0 });
  }, [doc.id]);

  useEffect(() => {
    const el = scrollerRef.current;
    if (!el) return;
    const update = () => setScrollerWidth(el.clientWidth - 32);
    update();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(update);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    if (!exportMenuOpen) return;
    const onDown = (e: MouseEvent) => {
      if (exportMenuRef.current && !exportMenuRef.current.contains(e.target as Node)) {
        setExportMenuOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setExportMenuOpen(false);
    };
    window.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [exportMenuOpen]);

  const getExportNodes = (): HTMLElement[] => {
    return offscreenPageRefs.current.filter((el): el is HTMLDivElement => el !== null);
  };

  const handleExportPng = async (indices: number[]) => {
    if (exportStatus !== 'idle') return;
    setExportStatus('png');
    setExportMenuOpen(false);
    try {
      await exportBookletPagesAsPng(getExportNodes(), doc, indices);
      onNotify?.(
        indices.length === 4
          ? `Exported all 4 pages of “${doc.period.periodLabel}” as PNG.`
          : `Exported page 0${indices[0] + 1}/04 of “${doc.period.periodLabel}” as PNG.`
      );
    } catch (err) {
      onNotify?.(err instanceof Error ? err.message : 'Could not export the booklet as PNG. Try again.', 'error');
    } finally {
      setExportStatus('idle');
    }
  };

  const handleExportPdf = async () => {
    if (exportStatus !== 'idle') return;
    setExportStatus('pdf');
    setExportMenuOpen(false);
    try {
      await exportBookletAsPdf(getExportNodes(), doc);
      onNotify?.(`Exported “${doc.period.periodLabel}” as a 4-page PDF.`);
    } catch (err) {
      onNotify?.(err instanceof Error ? err.message : 'Could not export the booklet as PDF. Try again.', 'error');
    } finally {
      setExportStatus('idle');
    }
  };

  const scrollToMobilePage = (idx: number) => {
    const clamped = Math.max(0, Math.min(doc.pages.length - 1, idx));
    setMobilePageIdx(clamped);
    const el = scrollerRef.current;
    const target = el?.querySelector<HTMLElement>(`[data-page-idx="${clamped}"]`);
    if (el && target) {
      el.scrollTo({ left: target.offsetLeft - el.offsetLeft - 16, behavior: 'smooth' });
    }
  };

  // Arrow keys flip the spread on desktop and the page on small screens.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === 'INPUT' || t.tagName === 'SELECT' || t.tagName === 'TEXTAREA' || t.isContentEditable)) return;
      const delta = e.key === 'ArrowRight' ? 1 : -1;
      if (window.innerWidth >= 1024) {
        setDesktopSpreadIdx((s) => Math.max(0, Math.min(1, s + delta)));
      } else {
        scrollToMobilePage(mobilePageIdx + delta);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  const leftPage = doc.pages[desktopSpreadIdx * 2];
  const rightPage = doc.pages[desktopSpreadIdx * 2 + 1];
  const isExporting = exportStatus !== 'idle';
  const fitScale = scrollerWidth > 0 ? Math.min(1, scrollerWidth / PAGE_WIDTH) : 1;

  return (
    <section aria-label={`Booklet reader: ${doc.period.periodLabel}`} className="space-y-4 md:space-y-5">
      {/* Sticky edition bar */}
      <div
        ref={exportMenuRef}
        className="sticky top-[52px] lg:top-0 z-20 bg-paper border-t-2 border-ink border-x border-b border-paper-border rounded-none px-4 py-3 flex flex-col gap-3 xl:flex-row xl:items-center xl:justify-between"
      >
        <div className="min-w-0">
          <div className="font-mono text-[11px] leading-[14px] text-ink-muted">Published edition</div>
          <div className="mt-0.5 font-serif font-medium text-[20px] leading-[26px] text-ink truncate">
            {doc.period.periodLabel}
          </div>
          <div className="mt-1 flex flex-wrap items-center gap-2 text-[12px] leading-[16px] text-ink-muted">
            <span className={EDITION_TEXT[doc.period.reportType]}>{doc.period.status}</span>
            <span aria-hidden="true">·</span>
            <span>{doc.period.rangeDisplay}</span>
            <span aria-hidden="true">·</span>
            <span>{doc.period.timezoneLabel}</span>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {/* Desktop spread navigation */}
          <div className="hidden lg:flex items-center gap-2">
            <button
              type="button"
              disabled={desktopSpreadIdx === 0}
              onClick={() => setDesktopSpreadIdx((s) => Math.max(0, s - 1))}
              aria-label="Previous spread"
              className="inline-flex items-center justify-center w-11 h-11 border border-border-strong rounded-[2px] bg-surface text-ink hover:bg-surface-muted disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer"
            >
              <ChevronLeft className="w-4 h-4" aria-hidden="true" />
            </button>

            <div className="flex items-center border border-border-strong rounded-[2px] overflow-hidden">
              <button
                type="button"
                aria-pressed={desktopSpreadIdx === 0}
                onClick={() => setDesktopSpreadIdx(0)}
                className={`h-11 px-3 text-[13px] font-medium cursor-pointer ${
                  desktopSpreadIdx === 0
                    ? 'bg-accent-soft text-ink font-semibold'
                    : 'bg-surface text-ink-muted hover:text-ink'
                }`}
              >
                Pages 01–02
              </button>
              <button
                type="button"
                aria-pressed={desktopSpreadIdx === 1}
                onClick={() => setDesktopSpreadIdx(1)}
                className={`h-11 px-3 text-[13px] font-medium border-l border-border-strong cursor-pointer ${
                  desktopSpreadIdx === 1
                    ? 'bg-accent-soft text-ink font-semibold'
                    : 'bg-surface text-ink-muted hover:text-ink'
                }`}
              >
                Pages 03–04
              </button>
            </div>

            <button
              type="button"
              disabled={desktopSpreadIdx === 1}
              onClick={() => setDesktopSpreadIdx((s) => Math.min(1, s + 1))}
              aria-label="Next spread"
              className="inline-flex items-center justify-center w-11 h-11 border border-border-strong rounded-[2px] bg-surface text-ink hover:bg-surface-muted disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer"
            >
              <ChevronRight className="w-4 h-4" aria-hidden="true" />
            </button>
          </div>

          {/* Mobile snap page navigation */}
          <div className="flex lg:hidden items-center gap-1.5 flex-wrap">
            <button
              type="button"
              disabled={mobilePageIdx === 0}
              onClick={() => scrollToMobilePage(mobilePageIdx - 1)}
              aria-label="Previous page"
              className="inline-flex items-center justify-center w-11 h-11 border border-border-strong rounded-[2px] bg-surface text-ink hover:bg-surface-muted disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer"
            >
              <ChevronLeft className="w-4 h-4" aria-hidden="true" />
            </button>
            <div className="flex items-center border border-border-strong rounded-[2px] overflow-hidden">
              {doc.pages.map((p, idx) => (
                <button
                  key={p.folio}
                  type="button"
                  aria-label={`Go to page ${p.pageNumber}`}
                  aria-pressed={mobilePageIdx === idx}
                  onClick={() => scrollToMobilePage(idx)}
                  className={`w-11 h-11 text-[12px] font-mono tabular-nums cursor-pointer ${
                    idx > 0 ? 'border-l border-border-strong' : ''
                  } ${
                    mobilePageIdx === idx
                      ? 'bg-accent-soft text-ink font-semibold'
                      : 'bg-surface text-ink-muted hover:text-ink'
                  }`}
                >
                  0{p.pageNumber}
                </button>
              ))}
            </div>
            <button
              type="button"
              disabled={mobilePageIdx >= doc.pages.length - 1}
              onClick={() => scrollToMobilePage(mobilePageIdx + 1)}
              aria-label="Next page"
              className="inline-flex items-center justify-center w-11 h-11 border border-border-strong rounded-[2px] bg-surface text-ink hover:bg-surface-muted disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer"
            >
              <ChevronRight className="w-4 h-4" aria-hidden="true" />
            </button>
            <button
              type="button"
              aria-pressed={fitMobile}
              onClick={() => setFitMobile((v) => !v)}
              className={`h-11 px-3 rounded-[2px] border text-[13px] font-medium cursor-pointer ${
                fitMobile
                  ? 'bg-accent-soft border-accent text-ink font-semibold'
                  : 'border-border-strong bg-surface text-ink-muted hover:text-ink'
              }`}
            >
              {fitMobile ? 'Fit on' : 'Fit page'}
            </button>
          </div>

          {/* Export menu */}
          <div className="relative ml-auto lg:ml-0">
            <Button
              variant="primary"
              size="md"
              iconLeft={<Download />}
              disabled={isExporting}
              loading={isExporting}
              aria-expanded={exportMenuOpen}
              aria-haspopup="menu"
              onClick={() => setExportMenuOpen((v) => !v)}
            >
              {isExporting ? (exportStatus === 'pdf' ? 'Building PDF…' : 'Rendering PNG…') : 'Export'}
              <ChevronDown className="w-4 h-4 -mr-1" aria-hidden="true" />
            </Button>

            {exportMenuOpen && (
              <div
                role="menu"
                aria-label="Booklet export options"
                className="nc-menu-panel absolute right-0 mt-1 w-60 z-50 bg-paper border border-border-strong rounded-[2px] shadow-[var(--shadow-float)] py-1"
              >
                <button
                  type="button"
                  role="menuitem"
                  onClick={handleExportPdf}
                  className="w-full h-11 md:h-9 px-3 text-left text-[13px] text-ink hover:bg-surface-muted flex items-center gap-2 cursor-pointer"
                >
                  <FileText className="w-4 h-4 shrink-0" aria-hidden="true" />
                  Export PDF (4 pages)
                </button>
                <div className="my-1 border-t border-paper-rule" />
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => handleExportPng([0, 1, 2, 3])}
                  className="w-full h-11 md:h-9 px-3 text-left text-[13px] text-ink hover:bg-surface-muted flex items-center gap-2 cursor-pointer"
                >
                  <ImageIcon className="w-4 h-4 shrink-0" aria-hidden="true" />
                  Export PNG (all 4 pages)
                </button>
                <button
                  type="button"
                  role="menuitem"
                  onClick={() =>
                    handleExportPng(
                      typeof window !== 'undefined' && window.innerWidth >= 1024
                        ? [desktopSpreadIdx * 2, desktopSpreadIdx * 2 + 1]
                        : [mobilePageIdx]
                    )
                  }
                  className="w-full h-11 md:h-9 px-3 text-left text-[13px] text-ink-muted hover:bg-surface-muted hover:text-ink flex items-center gap-2 cursor-pointer"
                >
                  <ImageIcon className="w-4 h-4 shrink-0" aria-hidden="true" />
                  Export current view
                </button>
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Desktop 2-page spread */}
      <div className="hidden lg:block max-w-[1220px] mx-auto">
        <div className="flex items-center justify-between gap-4 pb-3 font-mono text-[11px] leading-[14px] text-ink-muted tabular-nums">
          <span>Spread {desktopSpreadIdx === 0 ? '01–02' : '03–04'} / 04</span>
          <span className="hidden xl:inline">Use ← → to turn the spread</span>
          <span>{doc.period.periodLabel}</span>
        </div>
        <div key={desktopSpreadIdx} className="nc-view-enter grid grid-cols-2 gap-7">
          {leftPage && <BookletPageRenderer doc={doc} page={leftPage} />}
          {rightPage && <BookletPageRenderer doc={doc} page={rightPage} />}
        </div>
      </div>

      {/* Mobile horizontal snap scroller (1:1 pages, or Fit toggle) */}
      <div
        ref={scrollerRef}
        className="lg:hidden -mx-4 md:-mx-8 px-4 md:px-8 flex gap-4 overflow-x-auto snap-x snap-mandatory overscroll-x-contain pb-2"
        onScroll={(e) => {
          const el = e.currentTarget;
          const center = el.scrollLeft + el.clientWidth / 2;
          let closest = 0;
          let closestDist = Infinity;
          el.querySelectorAll<HTMLElement>('[data-page-idx]').forEach((node) => {
            const mid = node.offsetLeft - el.offsetLeft + node.offsetWidth / 2;
            const dist = Math.abs(mid - center);
            if (dist < closestDist) {
              closestDist = dist;
              closest = Number(node.dataset.pageIdx);
            }
          });
          if (Number.isFinite(closest) && closest !== mobilePageIdx) setMobilePageIdx(closest);
        }}
      >
        {doc.pages.map((page, idx) => (
          <div
            key={`mobile-${page.folio}`}
            data-page-idx={idx}
            className="shrink-0 snap-start"
            style={
              fitMobile
                ? { width: scrollerWidth || PAGE_WIDTH, height: (scrollerWidth || PAGE_WIDTH) * (PAGE_HEIGHT / PAGE_WIDTH) }
                : { width: PAGE_WIDTH, height: PAGE_HEIGHT }
            }
          >
            <div
              style={
                fitMobile
                  ? { width: PAGE_WIDTH, height: PAGE_HEIGHT, transformOrigin: 'top left', transform: `scale(${fitScale})` }
                  : { width: PAGE_WIDTH, height: PAGE_HEIGHT }
              }
            >
              <BookletPageRenderer doc={doc} page={page} />
            </div>
          </div>
        ))}
      </div>

      {/* Offscreen 540x960 staging for PNG and PDF export (unchanged contract) */}
      <div aria-hidden="true" className="fixed -left-[9999px] top-0 pointer-events-none select-none flex gap-4">
        {doc.pages.map((page, idx) => (
          <div
            key={`export-${doc.id}-${page.folio}`}
            ref={(el) => {
              offscreenPageRefs.current[idx] = el;
            }}
            style={{ width: PAGE_WIDTH, height: PAGE_HEIGHT }}
          >
            <BookletPageRenderer doc={doc} page={page} />
          </div>
        ))}
      </div>

      {/* Data notes disclosure */}
      {doc.limitations.length > 0 && (
        <div className="max-w-[1220px] mx-auto border-t border-paper-border pt-3">
          <button
            type="button"
            aria-expanded={notesOpen}
            onClick={() => setNotesOpen((v) => !v)}
            className="inline-flex items-center gap-2 min-h-11 px-2 -ml-2 rounded-[2px] text-[13px] font-medium text-ink-muted hover:text-ink hover:bg-surface-muted cursor-pointer"
          >
            <ChevronDown
              className={`w-4 h-4 transition-transform ${notesOpen ? 'rotate-180' : ''}`}
              aria-hidden="true"
            />
            <span>Data notes &amp; schema transparency ({doc.limitations.length})</span>
          </button>

          {notesOpen && (
            <div className="mt-2 bg-paper border border-paper-border px-4 py-3 text-[13px] leading-[20px] text-ink-muted space-y-2">
              <div className="flex flex-wrap items-center gap-2 text-[12px] text-ink">
                <StatusBadge tone="neutral" label="Source: normalized scrobbles" />
                <StatusBadge tone="neutral" label={`Reporting authority: ${doc.period.timezoneLabel}`} />
              </div>
              <ul className="space-y-1 list-disc pl-5">
                {doc.limitations.map((note, idx) => (
                  <li key={idx}>{note}</li>
                ))}
              </ul>
            </div>
          )}
        </div>
      )}

      <span className="sr-only" aria-live="polite">
        {mobilePageIdx >= 0 ? `Viewing page ${mobilePageIdx + 1} of ${doc.pages.length}.` : ''}
      </span>
    </section>
  );
};
