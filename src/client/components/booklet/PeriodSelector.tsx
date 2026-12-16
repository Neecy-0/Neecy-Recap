import React, { useMemo } from 'react';
import { BookOpen, Loader2 } from 'lucide-react';
import type {
  BookletAvailablePeriodsResponse,
  BookletReportType,
} from '../../../shared/types.ts';
import { getEditionPalette } from './editorialTheme.ts';

const MONTH_OPTIONS = [
  { value: 1, label: 'January' },
  { value: 2, label: 'February' },
  { value: 3, label: 'March' },
  { value: 4, label: 'April' },
  { value: 5, label: 'May' },
  { value: 6, label: 'June' },
  { value: 7, label: 'July' },
  { value: 8, label: 'August' },
  { value: 9, label: 'September' },
  { value: 10, label: 'October' },
  { value: 11, label: 'November' },
  { value: 12, label: 'December' },
];

const SHORT_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function clientIsoWeeksInYear(isoYear: number): 52 | 53 {
  const d = new Date(Date.UTC(isoYear, 11, 28));
  const dayNum = d.getUTCDay() || 7;
  d.setUTCDate(d.getUTCDate() + 4 - dayNum);
  const yearStart = new Date(Date.UTC(d.getUTCFullYear(), 0, 1));
  const week = Math.ceil(((d.getTime() - yearStart.getTime()) / 86400_000 + 1) / 7);
  return week === 53 ? 53 : 52;
}

function getIsoWeekRangePreview(isoYear: number, isoWeek: number): string {
  const jan4 = new Date(Date.UTC(isoYear, 0, 4));
  const jan4Weekday = jan4.getUTCDay() || 7;
  const mondayW1 = new Date(Date.UTC(isoYear, 0, 4 - (jan4Weekday - 1)));
  const start = new Date(mondayW1.getTime() + (isoWeek - 1) * 7 * 86400_000);
  const end = new Date(start.getTime() + 6 * 86400_000);
  const fmt = (dt: Date) => `${SHORT_MONTHS[dt.getUTCMonth()]} ${dt.getUTCDate()}`;
  if (start.getUTCFullYear() !== end.getUTCFullYear()) {
    return `${fmt(start)}, ${start.getUTCFullYear()} – ${fmt(end)}, ${end.getUTCFullYear()}`;
  }
  return `${fmt(start)} – ${fmt(end)}`;
}

interface PeriodSelectorProps {
  reportType: BookletReportType;
  year: number;
  week: number;
  month: number;
  periodsMeta: BookletAvailablePeriodsResponse | null;
  isLoadingPeriods: boolean;
  isGenerating: boolean;
  hasUnsavedSelectionChange: boolean;
  onChangeYear: (year: number) => void;
  onChangeWeek: (week: number) => void;
  onChangeMonth: (month: number) => void;
  onGenerate: () => void;
}

export const PeriodSelector: React.FC<PeriodSelectorProps> = ({
  reportType,
  year,
  week,
  month,
  periodsMeta,
  isLoadingPeriods,
  isGenerating,
  hasUnsavedSelectionChange,
  onChangeYear,
  onChangeWeek,
  onChangeMonth,
  onGenerate,
}) => {
  const years = periodsMeta?.years ?? [year];
  const palette = getEditionPalette(reportType);
  const maxWeeks = useMemo(() => {
    return periodsMeta?.weeksInYear?.[year] ?? clientIsoWeeksInYear(year);
  }, [periodsMeta, year]);

  const weekOptions = useMemo(() => {
    return Array.from({ length: maxWeeks }, (_, i) => {
      const wk = i + 1;
      return {
        value: wk,
        label: `Week ${String(wk).padStart(2, '0')} · ${getIsoWeekRangePreview(year, wk)}`,
      };
    });
  }, [maxWeeks, year]);

  return (
    <div className="bg-[#FBF9F4] dark:bg-[#181714] border border-[#DDD7C9] dark:border-[#2E2C27] p-4 sm:p-5">
      <div className="grid grid-cols-1 sm:grid-cols-12 gap-3 sm:gap-4 items-end">
        {/* Year selector */}
        <div className={reportType === 'yearly' ? 'sm:col-span-7' : 'sm:col-span-3'}>
          <label
            htmlFor="booklet-year-select"
            className="block font-sans text-[11px] font-medium text-[#6B6860] dark:text-[#9E9A8F] mb-1.5"
          >
            {reportType === 'weekly' ? 'ISO Week-Year' : 'Calendar Year'}
          </label>
          <select
            id="booklet-year-select"
            value={year}
            disabled={isLoadingPeriods || isGenerating}
            onChange={(e) => onChangeYear(Number(e.target.value))}
            className="w-full h-10 px-3 bg-[#FFFFFF] dark:bg-[#22201C] border border-[#D8D2C5] dark:border-[#36332D] text-sm font-sans font-medium text-[#171614] dark:text-[#EBE7DC] focus:outline-none focus:border-[#171614] dark:focus:border-[#EBE7DC]"
          >
            {years.map((y) => (
              <option key={y} value={y}>
                {y}
                {periodsMeta && y === periodsMeta.currentCalendarYear ? ' (Current)' : ''}
              </option>
            ))}
          </select>
        </div>

        {/* Week selector (Weekly only) */}
        {reportType === 'weekly' && (
          <div className="sm:col-span-5">
            <label
              htmlFor="booklet-week-select"
              className="block font-sans text-[11px] font-medium text-[#6B6860] dark:text-[#9E9A8F] mb-1.5"
            >
              ISO Week (1–{maxWeeks}, Mon–Sun WITA)
            </label>
            <select
              id="booklet-week-select"
              value={Math.min(week, maxWeeks)}
              disabled={isLoadingPeriods || isGenerating}
              onChange={(e) => onChangeWeek(Number(e.target.value))}
              className="w-full h-10 px-3 bg-[#FFFFFF] dark:bg-[#22201C] border border-[#D8D2C5] dark:border-[#36332D] text-sm font-sans font-medium text-[#171614] dark:text-[#EBE7DC] focus:outline-none focus:border-[#171614] dark:focus:border-[#EBE7DC]"
            >
              {weekOptions.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>
          </div>
        )}

        {/* Month selector (Monthly only) */}
        {reportType === 'monthly' && (
          <div className="sm:col-span-5">
            <label
              htmlFor="booklet-month-select"
              className="block font-sans text-[11px] font-medium text-[#6B6860] dark:text-[#9E9A8F] mb-1.5"
            >
              Calendar Month (WITA)
            </label>
            <select
              id="booklet-month-select"
              value={month}
              disabled={isLoadingPeriods || isGenerating}
              onChange={(e) => onChangeMonth(Number(e.target.value))}
              className="w-full h-10 px-3 bg-[#FFFFFF] dark:bg-[#22201C] border border-[#D8D2C5] dark:border-[#36332D] text-sm font-sans font-medium text-[#171614] dark:text-[#EBE7DC] focus:outline-none focus:border-[#171614] dark:focus:border-[#EBE7DC]"
            >
              {MONTH_OPTIONS.map((m) => (
                <option key={m.value} value={m.value}>
                  {String(m.value).padStart(2, '0')} · {m.label}
                </option>
              ))}
            </select>
          </div>
        )}

        {/* Explicit Generate Booklet Action */}
        <div className={reportType === 'yearly' ? 'sm:col-span-5' : 'sm:col-span-4'}>
          <button
            type="button"
            disabled={isGenerating || isLoadingPeriods}
            onClick={onGenerate}
            style={{ backgroundColor: palette.accentLight }}
            className="w-full h-10 px-4 inline-flex items-center justify-center gap-2 text-[#FBF9F4] hover:opacity-90 disabled:opacity-50 font-sans font-semibold text-xs tracking-[0.04em] uppercase transition-opacity cursor-pointer"
          >
            {isGenerating ? (
              <>
                <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
                <span>Compiling Edition...</span>
              </>
            ) : (
              <>
                <BookOpen className="w-3.5 h-3.5" aria-hidden="true" />
                <span>Generate Booklet</span>
              </>
            )}
          </button>
        </div>
      </div>

      {/* Authoritative Reporting Calendar & Explicit Trigger Notice */}
      <div className="mt-3 pt-2.5 border-t border-[#EAE5DA] dark:border-[#2B2925] flex flex-wrap items-center justify-between gap-2 text-[11px] font-sans text-[#6B6860] dark:text-[#9E9A8F]">
        <span>
          Reporting Calendar: Asia/Makassar (WITA)
          {maxWeeks === 53 && reportType === 'weekly'
            ? ` · ISO year ${year} includes Week 53`
            : ''}
        </span>
        {hasUnsavedSelectionChange && (
          <span
            className="font-medium dark:text-[#E38D6F]"
            style={{ color: palette.secondaryLight }}
          >
            Selection updated — click Generate Booklet to compile this edition
          </span>
        )}
      </div>
    </div>
  );
};
