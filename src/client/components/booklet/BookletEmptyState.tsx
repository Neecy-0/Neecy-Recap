import React from 'react';
import { BookOpen, Database } from 'lucide-react';
import type { BookletReportType } from '../../../shared/types.ts';
import type { AppRoute } from '../TopBar.tsx';
import { getEditionPalette } from './editorialTheme.ts';

interface BookletStandbyProps {
  reportType: BookletReportType;
  selectedLabel: string;
  totalNormalizedScrobbles: number;
  onGenerate: () => void;
  onNavigate: (route: AppRoute, path?: string) => void;
}

export const BookletStandby: React.FC<BookletStandbyProps> = ({
  reportType,
  selectedLabel,
  totalNormalizedScrobbles,
  onGenerate,
  onNavigate,
}) => {
  const palette = getEditionPalette(reportType);

  return (
    <div className="bg-[#FBF9F4] dark:bg-[#181714] border border-[#DDD7C9] dark:border-[#2E2C27] p-7 sm:p-12">
      <div className="max-w-2xl space-y-5">
        <div
          className="font-sans text-[11px] uppercase tracking-[0.14em] font-medium"
          style={{ color: palette.accentLight }}
        >
          <span className="dark:hidden">Edition Standby · On-Demand Publication</span>
          <span className="hidden dark:inline" style={{ color: palette.accentDark }}>
            Edition Standby · On-Demand Publication
          </span>
        </div>

        <h2 className="font-serif font-medium text-3xl sm:text-4xl leading-[1.08] tracking-[-0.02em] text-[#171614] dark:text-[#EBE7DC]">
          Select a period to compose your four-page edition.
        </h2>

        <p className="font-sans text-sm text-[#6B6860] dark:text-[#9E9A8F] leading-relaxed">
          Booklets are compiled explicitly on request rather than generated automatically. Currently staged for{' '}
          <span className="font-semibold text-[#171614] dark:text-[#EBE7DC]">
            {reportType.charAt(0).toUpperCase() + reportType.slice(1)} · {selectedLabel}
          </span>{' '}
          in Asia/Makassar (WITA).
        </p>

        {totalNormalizedScrobbles === 0 ? (
          <div className="pt-2 flex flex-wrap items-center gap-3">
            <button
              type="button"
              onClick={() => onNavigate('settings', '/settings')}
              className="inline-flex items-center gap-2 px-4 py-2.5 bg-[#171614] dark:bg-[#EBE7DC] text-xs font-sans font-semibold text-[#FBF9F4] dark:text-[#171614] hover:opacity-90 transition-opacity cursor-pointer"
            >
              <Database className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Sync Listening History in Settings</span>
            </button>
            <button
              type="button"
              onClick={onGenerate}
              className="inline-flex items-center gap-2 px-4 py-2.5 border border-[#D8D2C5] dark:border-[#36332D] text-xs font-sans font-medium text-[#171614] dark:text-[#EBE7DC] hover:bg-[#F4F0E6] dark:hover:bg-[#22201C] transition-colors cursor-pointer"
            >
              <BookOpen className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Preview Empty-State Booklet</span>
            </button>
          </div>
        ) : (
          <div className="pt-5 grid grid-cols-2 sm:grid-cols-4 gap-5 border-t border-[#E6E1D6] dark:border-[#2D2B26]">
            <div>
              <div className="font-serif italic text-sm text-[#6B6860] dark:text-[#9E9A8F]">01</div>
              <div className="font-sans font-medium text-xs mt-0.5">Editorial Cover</div>
            </div>
            <div>
              <div className="font-serif italic text-sm text-[#6B6860] dark:text-[#9E9A8F]">02</div>
              <div className="font-sans font-medium text-xs mt-0.5">Listening Journey</div>
            </div>
            <div>
              <div className="font-serif italic text-sm text-[#6B6860] dark:text-[#9E9A8F]">03</div>
              <div className="font-sans font-medium text-xs mt-0.5">Artists & Albums</div>
            </div>
            <div>
              <div className="font-serif italic text-sm text-[#6B6860] dark:text-[#9E9A8F]">04</div>
              <div className="font-sans font-medium text-xs mt-0.5">Musical Landscape</div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
