import React from 'react';
import type { BookletReportType } from '../../../shared/types.ts';
import { getEditionPalette } from './editorialTheme.ts';

interface BookletTabsProps {
  activeTab: BookletReportType;
  onSelectTab: (tab: BookletReportType) => void;
}

const TABS: { id: BookletReportType; label: string; subtitle: string }[] = [
  { id: 'weekly', label: 'Weekly', subtitle: 'ISO 8601 · Mon–Sun' },
  { id: 'monthly', label: 'Monthly', subtitle: 'Calendar Month' },
  { id: 'yearly', label: 'Yearly', subtitle: 'Jan 1 – Dec 31' },
];

export const BookletTabs: React.FC<BookletTabsProps> = ({ activeTab, onSelectTab }) => {
  const palette = getEditionPalette(activeTab);

  return (
    <div
      role="tablist"
      aria-label="Booklet Report Types"
      className="flex border-b border-[#DDD7C9] dark:border-[#2E2C27] bg-[#FBF9F4] dark:bg-[#181714]"
    >
      {TABS.map((tab) => {
        const selected = activeTab === tab.id;
        return (
          <button
            key={tab.id}
            type="button"
            role="tab"
            aria-selected={selected}
            onClick={() => onSelectTab(tab.id)}
            className={`flex-1 sm:flex-initial sm:min-w-[170px] px-4 py-3 text-left border-b-2 transition-colors cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-[#171614] dark:focus-visible:outline-[#EBE7DC] ${
              selected
                ? 'text-[#171614] dark:text-[#EBE7DC] bg-[#F4F0E6]/70 dark:bg-[#22201C]'
                : 'border-transparent text-[#6B6860] dark:text-[#9E9A8F] hover:text-[#171614] dark:hover:text-[#EBE7DC]'
            }`}
            style={
              selected
                ? { borderBottomColor: palette.accentLight }
                : undefined
            }
          >
            <div className="font-serif font-medium text-base leading-tight">
              {tab.label}
            </div>
            <div className="font-sans text-[11px] opacity-80 hidden sm:block mt-0.5">
              {tab.subtitle}
            </div>
          </button>
        );
      })}
    </div>
  );
};
