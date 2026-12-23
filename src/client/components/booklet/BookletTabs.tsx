import React from 'react';
import type { BookletReportType } from '../../../shared/types.ts';

interface BookletTabsProps {
  activeTab: BookletReportType;
  onSelectTab: (tab: BookletReportType) => void;
}

const TABS: { id: BookletReportType; index: string; label: string; subtitle: string }[] = [
  { id: 'weekly', index: '01', label: 'Weekly', subtitle: 'ISO 8601 · Mon–Sun' },
  { id: 'monthly', index: '02', label: 'Monthly', subtitle: 'Calendar month' },
  { id: 'yearly', index: '03', label: 'Yearly', subtitle: 'Jan 1 – Dec 31' },
];

const EDITION_LINE: Record<BookletReportType, string> = {
  weekly: 'bg-[var(--color-edition-weekly)]',
  monthly: 'bg-[var(--color-edition-monthly)]',
  yearly: 'bg-[var(--color-edition-yearly)]',
};

/** Edition picker as three underlined chapters, each with its own edition color. */
export const BookletTabs: React.FC<BookletTabsProps> = ({ activeTab, onSelectTab }) => {
  return (
    <div role="tablist" aria-label="Booklet report types" className="grid grid-cols-3 border-b border-paper-border">
      {TABS.map((tab) => {
        const selected = activeTab === tab.id;
        return (
          <button
            key={tab.id}
            type="button"
            role="tab"
            aria-selected={selected}
            onClick={() => onSelectTab(tab.id)}
            className={`relative text-left pt-3 pb-3 md:pt-4 md:pb-4 pr-3 md:pr-6 min-h-11 cursor-pointer ${
              selected ? 'text-ink' : 'text-ink-muted hover:text-ink'
            }`}
          >
            <div className="flex items-baseline gap-2">
              <span
                className={`font-mono text-[11px] leading-[14px] tabular-nums ${
                  selected ? 'text-accent font-semibold' : ''
                }`}
              >
                {tab.index}
              </span>
              <span className="font-serif font-medium text-[18px] leading-[24px] md:text-[24px] md:leading-[28px]">
                {tab.label}
              </span>
            </div>
            <div className="hidden sm:block mt-1 font-mono text-[11px] leading-[14px] text-ink-muted">
              {tab.subtitle}
            </div>
            <span
              aria-hidden="true"
              className={`absolute left-0 right-3 md:right-6 bottom-0 h-[3px] origin-left transition-transform duration-200 ease-[var(--nc-ease-standard)] ${
                EDITION_LINE[tab.id]
              } ${selected ? 'scale-x-100' : 'scale-x-0'}`}
            />
          </button>
        );
      })}
    </div>
  );
};
