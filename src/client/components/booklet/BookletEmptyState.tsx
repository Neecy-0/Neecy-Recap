import React from 'react';
import { BookOpen, Settings } from 'lucide-react';
import type { BookletReportType } from '../../../shared/types.ts';
import type { AppRoute } from '../TopBar.tsx';
import { Button } from '../ui/Button.tsx';

interface BookletStandbyProps {
  reportType: BookletReportType;
  selectedLabel: string;
  totalNormalizedScrobbles: number;
  onGenerate: () => void;
  onNavigate: (route: AppRoute, path?: string) => void;
}

const PAGE_INDEX = [
  ['01', 'Editorial cover'],
  ['02', 'Listening journey'],
  ['03', 'Artists and albums'],
  ['04', 'Musical landscape'],
];

export const BookletStandby: React.FC<BookletStandbyProps> = ({
  reportType,
  selectedLabel,
  totalNormalizedScrobbles,
  onGenerate,
  onNavigate,
}) => {
  return (
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 lg:gap-10 items-start">
      <div className="lg:col-span-7 bg-paper border border-paper-border p-6 md:p-10">
        <div className="font-mono text-[11px] leading-[14px] text-ink-muted">
          Edition standby · Compiled on request
        </div>

        <h2 className="mt-4 font-serif font-medium text-[28px] leading-[32px] md:text-[40px] md:leading-[44px] tracking-[-0.02em] text-ink">
          Select a period to compose your four-page edition.
        </h2>

        <p className="mt-4 text-[14px] leading-[22px] text-ink-muted max-w-[56ch]">
          Booklets are compiled only when you ask. Staged for{' '}
          <span className="font-semibold text-ink">
            {reportType.charAt(0).toUpperCase() + reportType.slice(1)} · {selectedLabel}
          </span>{' '}
          in Asia/Makassar (WITA).
        </p>

        {totalNormalizedScrobbles === 0 ? (
          <div className="mt-6 flex flex-wrap items-center gap-3">
            <Button variant="primary" iconLeft={<Settings />} onClick={() => onNavigate('settings', '/settings')}>
              Open Settings
            </Button>
            <Button variant="secondary" iconLeft={<BookOpen />} onClick={onGenerate}>
              Preview empty booklet
            </Button>
          </div>
        ) : (
          <ol className="mt-8 pt-5 grid grid-cols-2 sm:grid-cols-4 gap-5 border-t border-paper-rule">
            {PAGE_INDEX.map(([num, label]) => (
              <li key={num}>
                <div className="font-mono text-[11px] leading-[14px] text-ink-muted tabular-nums">{num}</div>
                <div className="mt-1.5 font-medium text-[13px] leading-[18px] text-ink">{label}</div>
              </li>
            ))}
          </ol>
        )}
      </div>

      {/* Empty cover proof, hidden on small screens */}
      <div className="hidden lg:flex lg:col-span-5 justify-center pt-2">
        <div
          aria-hidden="true"
          className="w-[250px] aspect-[9/16] bg-paper border border-paper-border shadow-[var(--shadow-record)] p-6 flex flex-col justify-between -rotate-[1.5deg]"
        >
          <div className="flex items-center justify-between font-mono text-[11px] text-ink-muted">
            <span>NEECAP</span>
            <span className="tabular-nums">04 · Standby</span>
          </div>
          <div>
            <div className="font-serif italic text-[13px] leading-[18px] text-ink-muted">The Listening Edition</div>
            <div className="mt-2 font-serif text-[26px] leading-[28px] text-ink tracking-[-0.02em]">
              Your listening, told in stories.
            </div>
          </div>
          <div className="space-y-1.5">
            {PAGE_INDEX.map(([num, label]) => (
              <div key={num} className="flex items-baseline gap-2 border-t border-paper-rule pt-1.5">
                <span className="font-mono text-[11px] text-ink-muted tabular-nums">{num}</span>
                <span className="text-[11px] leading-[14px] text-ink">{label}</span>
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
};
