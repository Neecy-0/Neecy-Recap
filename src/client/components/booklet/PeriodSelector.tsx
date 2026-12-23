import React, { useMemo } from 'react';
import { BookOpen } from 'lucide-react';
import type {
  BookletAvailablePeriodsResponse,
  BookletReportType,
} from '../../../shared/types.ts';
import { Button } from '../ui/Button.tsx';
import { selectClass } from '../ui/Field.tsx';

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
    <div className="bg-paper border border-paper-border rounded-none p-4 md:p-5">
      <div className="grid grid-cols-1 sm:grid-cols-12 gap-5 sm:gap-4 items-end">
        <div className={reportType === 'yearly' ? 'sm:col-span-7' : 'sm:col-span-3'}>
          <label
            htmlFor="booklet-year-select"
            className="block text-[12px] leading-[16px] font-medium text-ink-muted mb-2"
          >
            {reportType === 'weekly' ? 'ISO week-year' : 'Calendar year'}
          </label>
          <select
            id="booklet-year-select"
            value={year}
            disabled={isLoadingPeriods || isGenerating}
            onChange={(e) => onChangeYear(Number(e.target.value))}
            className={`${selectClass} h-11 md:h-10 bg-surface`}
          >
            {years.map((y) => (
              <option key={y} value={y}>
                {y}
                {periodsMeta && y === periodsMeta.currentCalendarYear ? ' (current)' : ''}
              </option>
            ))}
          </select>
        </div>

        {reportType === 'weekly' && (
          <div className="sm:col-span-5">
            <label
              htmlFor="booklet-week-select"
              className="block text-[12px] leading-[16px] font-medium text-ink-muted mb-2"
            >
              ISO week (1–{maxWeeks}, Mon–Sun WITA)
            </label>
            <select
              id="booklet-week-select"
              value={Math.min(week, maxWeeks)}
              disabled={isLoadingPeriods || isGenerating}
              onChange={(e) => onChangeWeek(Number(e.target.value))}
              className={`${selectClass} h-11 md:h-10 bg-surface`}
            >
              {weekOptions.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>
          </div>
        )}

        {reportType === 'monthly' && (
          <div className="sm:col-span-5">
            <label
              htmlFor="booklet-month-select"
              className="block text-[12px] leading-[16px] font-medium text-ink-muted mb-2"
            >
              Calendar month (WITA)
            </label>
            <select
              id="booklet-month-select"
              value={month}
              disabled={isLoadingPeriods || isGenerating}
              onChange={(e) => onChangeMonth(Number(e.target.value))}
              className={`${selectClass} h-11 md:h-10 bg-surface`}
            >
              {MONTH_OPTIONS.map((m) => (
                <option key={m.value} value={m.value}>
                  {String(m.value).padStart(2, '0')} · {m.label}
                </option>
              ))}
            </select>
          </div>
        )}

        <div className={reportType === 'yearly' ? 'sm:col-span-5' : 'sm:col-span-4'}>
          <Button
            variant="primary"
            fullWidth
            loading={isGenerating}
            iconLeft={!isGenerating ? <BookOpen /> : undefined}
            disabled={isLoadingPeriods}
            onClick={onGenerate}
            className="h-11"
          >
            {isGenerating ? 'Generating booklet…' : 'Generate booklet'}
          </Button>
        </div>
      </div>

      <div className="mt-4 pt-3 border-t border-paper-rule flex flex-col gap-1 sm:flex-row sm:items-center sm:justify-between text-[12px] leading-[16px] text-ink-muted">
        <span>
          Reporting calendar: Asia/Makassar (WITA)
          {maxWeeks === 53 && reportType === 'weekly' ? ` · ISO year ${year} includes week 53` : ''}
        </span>
        {hasUnsavedSelectionChange && (
          <span className="font-medium text-warning">
            Selection changed. Generate the booklet to compile this edition.
          </span>
        )}
      </div>
    </div>
  );
};
