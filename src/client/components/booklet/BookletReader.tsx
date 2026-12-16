import React, { useEffect, useRef, useState } from 'react';
import { ChevronDown, ChevronLeft, ChevronRight, Download, FileText, Image as ImageIcon, Loader2 } from 'lucide-react';
import type { BookletDocument } from '../../../shared/types.ts';
import {
  exportBookletAsPdf,
  exportBookletPagesAsPng,
} from '../../lib/exportBooklet.ts';
import { BookletPageRenderer } from './BookletPageRenderer.tsx';
import { getEditionPalette } from './editorialTheme.ts';

interface BookletReaderProps {
  doc: BookletDocument;
  onNotify?: (msg: string, tone?: 'info' | 'error') => void;
}

export const BookletReader: React.FC<BookletReaderProps> = ({ doc, onNotify }) => {
  // Desktop shows 2 spreads: 0 -> Pages [1, 2], 1 -> Pages [3, 4]
  // Mobile shows 1 page at a time: 0..3 -> Pages 1..4
  const [mobilePageIdx, setMobilePageIdx] = useState(0);
  const [desktopSpreadIdx, setDesktopSpreadIdx] = useState(0);
  const [exportMenuOpen, setExportMenuOpen] = useState(false);
  const [exportStatus, setExportStatus] = useState<'idle' | 'png' | 'pdf'>('idle');
  const [notesOpen, setNotesOpen] = useState(false);

  const exportMenuRef = useRef<HTMLDivElement | null>(null);
  const offscreenPageRefs = useRef<(HTMLDivElement | null)[]>([null, null, null, null]);

  const palette = getEditionPalette(doc.period.reportType);

  // Reset to first spread / page whenever a newly generated booklet arrives
  useEffect(() => {
    setMobilePageIdx(0);
    setDesktopSpreadIdx(0);
    setExportMenuOpen(false);
  }, [doc.id]);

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
          ? `Exported all 4 pages of "${doc.period.periodLabel}" as PNG.`
          : `Exported Page 0${indices[0] + 1}/04 of "${doc.period.periodLabel}" as PNG.`
      );
    } catch (err) {
      onNotify?.(err instanceof Error ? err.message : 'Booklet PNG export failed', 'error');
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
      onNotify?.(`Exported "${doc.period.periodLabel}" 4-page Booklet as PDF.`);
    } catch (err) {
      onNotify?.(err instanceof Error ? err.message : 'Booklet PDF export failed', 'error');
    } finally {
      setExportStatus('idle');
    }
  };

  const leftPage = doc.pages[desktopSpreadIdx * 2];
  const rightPage = doc.pages[desktopSpreadIdx * 2 + 1];
  const activeMobilePage = doc.pages[mobilePageIdx];
  const isExporting = exportStatus !== 'idle';

  return (
    <section aria-label={`Booklet Reader: ${doc.period.periodLabel}`} className="space-y-5">
      {/* Edition Metadata & Reader Controls Bar */}
      <div className="bg-[#FBF9F4] dark:bg-[#181714] border border-[#DDD7C9] dark:border-[#2E2C27] px-4 sm:px-5 py-3.5 flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="font-sans text-[11px] text-[#6B6860] dark:text-[#9E9A8F]">
            {doc.period.timezoneLabel} · {doc.period.rangeDisplay}
          </div>
          <div className="font-serif font-medium text-lg sm:text-xl text-[#171614] dark:text-[#EBE7DC]">
            {doc.period.periodLabel}
            <span
              className="ml-2.5 font-mono text-[10px] tracking-[0.08em] uppercase align-middle dark:hidden"
              style={{ color: palette.accentLight }}
            >
              {doc.period.status}
            </span>
            <span
              className="ml-2.5 font-mono text-[10px] tracking-[0.08em] uppercase align-middle hidden dark:inline"
              style={{ color: palette.accentDark }}
            >
              {doc.period.status}
            </span>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2.5 w-full lg:w-auto justify-between lg:justify-end">
          {/* Desktop Spread Navigation (hidden < lg) */}
          <div className="hidden lg:flex items-center gap-2">
            <button
              type="button"
              disabled={desktopSpreadIdx === 0}
              onClick={() => setDesktopSpreadIdx((s) => Math.max(0, s - 1))}
              className="h-9 px-3 inline-flex items-center gap-1.5 border border-[#D8D2C5] dark:border-[#36332D] bg-[#FFFFFF] dark:bg-[#22201C] text-xs font-sans font-medium disabled:opacity-40 hover:border-[#171614] dark:hover:border-[#EBE7DC] transition-colors cursor-pointer"
            >
              <ChevronLeft className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Previous</span>
            </button>

            <div className="flex items-center border border-[#D8D2C5] dark:border-[#36332D] font-sans text-xs">
              <button
                type="button"
                onClick={() => setDesktopSpreadIdx(0)}
                className={`h-9 px-3 cursor-pointer transition-colors ${
                  desktopSpreadIdx === 0
                    ? 'bg-[#171614] dark:bg-[#EBE7DC] font-semibold text-[#FBF9F4] dark:text-[#171614]'
                    : 'bg-[#FFFFFF] dark:bg-[#22201C] text-[#6B6860] dark:text-[#9E9A8F]'
                }`}
              >
                Pages 01–02
              </button>
              <button
                type="button"
                onClick={() => setDesktopSpreadIdx(1)}
                className={`h-9 px-3 border-l border-[#D8D2C5] dark:border-[#36332D] cursor-pointer transition-colors ${
                  desktopSpreadIdx === 1
                    ? 'bg-[#171614] dark:bg-[#EBE7DC] font-semibold text-[#FBF9F4] dark:text-[#171614]'
                    : 'bg-[#FFFFFF] dark:bg-[#22201C] text-[#6B6860] dark:text-[#9E9A8F]'
                }`}
              >
                Pages 03–04
              </button>
            </div>

            <button
              type="button"
              disabled={desktopSpreadIdx === 1}
              onClick={() => setDesktopSpreadIdx((s) => Math.min(1, s + 1))}
              className="h-9 px-3 inline-flex items-center gap-1.5 border border-[#D8D2C5] dark:border-[#36332D] bg-[#FFFFFF] dark:bg-[#22201C] text-xs font-sans font-medium disabled:opacity-40 hover:border-[#171614] dark:hover:border-[#EBE7DC] transition-colors cursor-pointer"
            >
              <span>Next</span>
              <ChevronRight className="w-3.5 h-3.5" aria-hidden="true" />
            </button>
          </div>

          {/* Mobile Single-Page Navigation (visible < lg, >=44px touch targets) */}
          <div className="flex lg:hidden items-center justify-between flex-1 sm:flex-initial gap-2">
            <button
              type="button"
              disabled={mobilePageIdx === 0}
              onClick={() => setMobilePageIdx((p) => Math.max(0, p - 1))}
              className="min-h-[44px] px-3 inline-flex items-center gap-1 border border-[#D8D2C5] dark:border-[#36332D] bg-[#FFFFFF] dark:bg-[#22201C] text-xs font-sans font-medium disabled:opacity-40 cursor-pointer"
            >
              <ChevronLeft className="w-4 h-4" aria-hidden="true" />
              <span>Prev</span>
            </button>

            <div className="flex items-center border border-[#D8D2C5] dark:border-[#36332D] font-sans text-xs">
              {doc.pages.map((p, idx) => (
                <button
                  key={p.folio}
                  type="button"
                  onClick={() => setMobilePageIdx(idx)}
                  className={`min-h-[44px] px-2.5 ${idx > 0 ? 'border-l border-[#D8D2C5] dark:border-[#36332D]' : ''} cursor-pointer ${
                    mobilePageIdx === idx
                      ? 'bg-[#171614] dark:bg-[#EBE7DC] font-semibold text-[#FBF9F4] dark:text-[#171614]'
                      : 'bg-[#FFFFFF] dark:bg-[#22201C] text-[#6B6860] dark:text-[#9E9A8F]'
                  }`}
                >
                  0{p.pageNumber}
                </button>
              ))}
            </div>

            <button
              type="button"
              disabled={mobilePageIdx === 3}
              onClick={() => setMobilePageIdx((p) => Math.min(3, p + 1))}
              className="min-h-[44px] px-3 inline-flex items-center gap-1 border border-[#D8D2C5] dark:border-[#36332D] bg-[#FFFFFF] dark:bg-[#22201C] text-xs font-sans font-medium disabled:opacity-40 cursor-pointer"
            >
              <span>Next</span>
              <ChevronRight className="w-4 h-4" aria-hidden="true" />
            </button>
          </div>

          {/* Booklet Export Dropdown (PNG & PDF) */}
          <div ref={exportMenuRef} className="relative">
            <button
              type="button"
              disabled={isExporting}
              onClick={() => setExportMenuOpen((v) => !v)}
              aria-expanded={exportMenuOpen}
              aria-haspopup="menu"
              style={{ backgroundColor: palette.accentLight }}
              className="min-h-[44px] lg:min-h-0 lg:h-9 px-3.5 inline-flex items-center gap-1.5 text-[#FBF9F4] hover:opacity-90 disabled:opacity-60 text-xs font-sans font-semibold tracking-[0.04em] uppercase transition-opacity cursor-pointer whitespace-nowrap"
            >
              {isExporting ? (
                <>
                  <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
                  <span>{exportStatus === 'pdf' ? 'Building PDF...' : 'Rendering PNG...'}</span>
                </>
              ) : (
                <>
                  <Download className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>Export</span>
                </>
              )}
            </button>

            {exportMenuOpen && (
              <div
                role="menu"
                aria-label="Booklet Export Options"
                className="absolute right-0 mt-1 w-56 z-50 bg-[#FBF9F4] dark:bg-[#1E1C18] border border-[#171614] dark:border-[#EBE7DC] shadow-lg py-1"
              >
                <button
                  type="button"
                  role="menuitem"
                  onClick={handleExportPdf}
                  className="w-full px-3.5 py-2.5 text-left text-xs font-sans text-[#171614] dark:text-[#EBE7DC] hover:bg-[#EFEBE0] dark:hover:bg-[#2A2721] flex items-center justify-between gap-2 cursor-pointer"
                >
                  <span className="inline-flex items-center gap-2 font-semibold">
                    <FileText className="w-3.5 h-3.5" aria-hidden="true" />
                    <span>Export PDF (4 Pages)</span>
                  </span>
                  <span className="font-mono text-[10px] text-[#6B6860] dark:text-[#9E9A8F]">.pdf</span>
                </button>
                <div className="my-1 border-t border-[#E6E1D6] dark:border-[#2D2B26]" />
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => handleExportPng([0, 1, 2, 3])}
                  className="w-full px-3.5 py-2 text-left text-xs font-sans text-[#171614] dark:text-[#EBE7DC] hover:bg-[#EFEBE0] dark:hover:bg-[#2A2721] flex items-center justify-between gap-2 cursor-pointer"
                >
                  <span className="inline-flex items-center gap-2">
                    <ImageIcon className="w-3.5 h-3.5" aria-hidden="true" />
                    <span>Export PNG (All 4 Pages)</span>
                  </span>
                  <span className="font-mono text-[10px] text-[#6B6860] dark:text-[#9E9A8F]">.png</span>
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
                  className="w-full px-3.5 py-2 text-left text-xs font-sans text-[#6B6860] dark:text-[#9E9A8F] hover:bg-[#EFEBE0] dark:hover:bg-[#2A2721] hover:text-[#171614] dark:hover:text-[#EBE7DC] flex items-center justify-between gap-2 cursor-pointer"
                >
                  <span className="inline-flex items-center gap-2">
                    <ImageIcon className="w-3.5 h-3.5" aria-hidden="true" />
                    <span>Export Current View</span>
                  </span>
                  <span className="font-mono text-[10px]">.png</span>
                </button>
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Desktop 2-Page Spread View (larger editorial 9:16 portrait pages side by side) */}
      <div className="hidden lg:grid lg:grid-cols-2 gap-7 max-w-[1220px] mx-auto">
        {leftPage && <BookletPageRenderer doc={doc} page={leftPage} />}
        {rightPage && <BookletPageRenderer doc={doc} page={rightPage} />}
      </div>

      {/* Mobile / Tablet Single-Page View (1 portrait 9:16 page at a time, zero horizontal overflow) */}
      <div className="lg:hidden max-w-[540px] mx-auto">
        {activeMobilePage && <BookletPageRenderer doc={doc} page={activeMobilePage} />}
      </div>

      {/* Offscreen uniform 9:16 (540x960) staging container for crisp PNG & 4-page PDF export */}
      <div
        aria-hidden="true"
        className="fixed -left-[9999px] top-0 pointer-events-none select-none flex gap-4"
      >
        {doc.pages.map((page, idx) => (
          <div
            key={`export-${doc.id}-${page.folio}`}
            ref={(el) => {
              offscreenPageRefs.current[idx] = el;
            }}
            style={{ width: 540, height: 960 }}
          >
            <BookletPageRenderer doc={doc} page={page} />
          </div>
        ))}
      </div>

      {/* Collapsible Subordinate Data Transparency Colophon */}
      {doc.limitations.length > 0 && (
        <div className="max-w-[1220px] mx-auto border-t border-[#DFDAD0] dark:border-[#2E2C27] pt-3">
          <button
            type="button"
            aria-expanded={notesOpen}
            onClick={() => setNotesOpen((v) => !v)}
            className="inline-flex items-center gap-1.5 text-[11px] font-sans text-[#6B6860] dark:text-[#9E9A8F] hover:text-[#171614] dark:hover:text-[#EBE7DC] cursor-pointer"
          >
            <ChevronDown
              className={`w-3.5 h-3.5 transition-transform ${notesOpen ? 'rotate-180' : ''}`}
              aria-hidden="true"
            />
            <span>Data Notes & Schema Transparency ({doc.limitations.length})</span>
          </button>

          {notesOpen && (
            <div className="mt-2.5 bg-[#FBF9F4] dark:bg-[#181714] border border-[#E6E1D6] dark:border-[#2D2B26] px-4 py-3 text-[11px] font-sans text-[#6B6860] dark:text-[#9E9A8F] space-y-1">
              <div className="font-mono text-[10px] uppercase tracking-[0.06em] text-[#171614] dark:text-[#EBE7DC]">
                Source: Normalized Scrobbles · Reporting Authority: {doc.period.timezoneLabel}
              </div>
              {doc.limitations.map((note, idx) => (
                <div key={idx}>• {note}</div>
              ))}
            </div>
          )}
        </div>
      )}
    </section>
  );
};
