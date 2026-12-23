import React, { useEffect, useMemo, useRef, useState } from 'react';
import type {
  BookletAvailablePeriodsResponse,
  BookletDocument,
  BookletReportType,
} from '../../shared/types.ts';
import { api } from '../lib/api.ts';
import { BookletTabs } from '../components/booklet/BookletTabs.tsx';
import { PeriodSelector } from '../components/booklet/PeriodSelector.tsx';
import { BookletReader } from '../components/booklet/BookletReader.tsx';
import { BookletStandby } from '../components/booklet/BookletEmptyState.tsx';
import type { AppRoute } from '../components/TopBar.tsx';
import { PageMasthead } from '../components/editorial.tsx';
import { Reveal } from '../components/motion/Reveal.tsx';

interface BookletViewProps {
  refreshToken: number;
  onNavigate: (route: AppRoute, path?: string) => void;
  onNotify: (msg: string, tone?: 'info' | 'error') => void;
}

function clientIsoWeeksInYear(isoYear: number): 52 | 53 {
  const d = new Date(Date.UTC(isoYear, 11, 28));
  const dayNum = d.getUTCDay() || 7;
  d.setUTCDate(d.getUTCDate() + 4 - dayNum);
  const yearStart = new Date(Date.UTC(d.getUTCFullYear(), 0, 1));
  const week = Math.ceil(((d.getTime() - yearStart.getTime()) / 86400_000 + 1) / 7);
  return week === 53 ? 53 : 52;
}

const MONTH_NAMES = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
];

export const BookletView: React.FC<BookletViewProps> = ({
  refreshToken,
  onNavigate,
  onNotify,
}) => {
  const [periodsMeta, setPeriodsMeta] = useState<BookletAvailablePeriodsResponse | null>(null);
  const [isLoadingPeriods, setIsLoadingPeriods] = useState(true);

  const [reportType, setReportType] = useState<BookletReportType>('weekly');
  const [year, setYear] = useState<number>(() => new Date().getFullYear());
  const [week, setWeek] = useState<number>(1);
  const [month, setMonth] = useState<number>(() => new Date().getMonth() + 1);

  // Generated booklet lives strictly in session memory — never auto-rendered or persisted to DB
  const [generatedDoc, setGeneratedDoc] = useState<BookletDocument | null>(null);
  const [lastGeneratedKey, setLastGeneratedKey] = useState<string | null>(null);
  const [isGenerating, setIsGenerating] = useState(false);
  const inFlightRef = useRef(false);
  const initializedDefaultsRef = useRef(false);

  useEffect(() => {
    let active = true;
    setIsLoadingPeriods(true);
    api
      .getBookletPeriods()
      .then((meta) => {
        if (!active) return;
        setPeriodsMeta(meta);
        if (!initializedDefaultsRef.current) {
          initializedDefaultsRef.current = true;
          setYear(meta.defaultYear);
          setMonth(meta.currentMonth);
          setWeek(meta.currentIsoWeek);
        }
      })
      .catch((err) => {
        if (active) {
          onNotify(err instanceof Error ? err.message : 'Failed to load Booklet periods', 'error');
        }
      })
      .finally(() => {
        if (active) setIsLoadingPeriods(false);
      });

    return () => {
      active = false;
    };
  }, [refreshToken, onNotify]);

  const maxWeeksForYear = useMemo(() => {
    return periodsMeta?.weeksInYear?.[year] ?? clientIsoWeeksInYear(year);
  }, [periodsMeta, year]);

  const effectiveWeek = Math.min(week, maxWeeksForYear);

  const currentSelectionKey = useMemo(() => {
    if (reportType === 'weekly') return `weekly:${year}:W${effectiveWeek}`;
    if (reportType === 'monthly') return `monthly:${year}:M${month}`;
    return `yearly:${year}`;
  }, [reportType, year, effectiveWeek, month]);

  const currentSelectionLabel = useMemo(() => {
    if (reportType === 'weekly') return `${year} · Week ${String(effectiveWeek).padStart(2, '0')}`;
    if (reportType === 'monthly') return `${MONTH_NAMES[month - 1]} ${year}`;
    return `Year ${year}`;
  }, [reportType, year, effectiveWeek, month]);

  const handleSelectTab = (nextTab: BookletReportType) => {
    setReportType(nextTab);
    // Keep existing generated booklet untouched; never auto-generate
    if (nextTab === 'weekly' && periodsMeta) {
      // Clamp week if needed
      const maxW = periodsMeta.weeksInYear?.[year] ?? clientIsoWeeksInYear(year);
      if (week > maxW) setWeek(maxW);
    }
  };

  const handleYearChange = (nextYear: number) => {
    setYear(nextYear);
    const maxW = periodsMeta?.weeksInYear?.[nextYear] ?? clientIsoWeeksInYear(nextYear);
    if (week > maxW) {
      setWeek(maxW);
    }
  };

  const handleGenerate = async () => {
    if (inFlightRef.current || isGenerating) return;
    inFlightRef.current = true;
    setIsGenerating(true);

    try {
      const payload =
        reportType === 'weekly'
          ? { reportType, year, week: effectiveWeek }
          : reportType === 'monthly'
          ? { reportType, year, month }
          : { reportType, year };

      const doc = await api.generateBooklet(payload);
      setGeneratedDoc(doc);
      setLastGeneratedKey(currentSelectionKey);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Failed to generate Booklet', 'error');
    } finally {
      inFlightRef.current = false;
      setIsGenerating(false);
    }
  };

  const hasUnsavedSelectionChange =
    generatedDoc !== null && lastGeneratedKey !== null && lastGeneratedKey !== currentSelectionKey;

  return (
    <main id="main" className="max-w-[1600px] w-full mx-auto px-4 md:px-8 pt-2 md:pt-4 pb-12 flex-1">
      {/* Editorial masthead */}
      <PageMasthead
        index="04"
        section="Booklet — four-page edition"
        title="Your listening, told in stories."
        titleClassName="font-serif font-medium text-[34px] leading-[38px] md:text-[58px] md:leading-[60px] tracking-[-0.025em]"
        deck="Compile one period into a four-page edition: cover, listening journey, artists and albums, and musical landscape."
        meta={
          <div className="font-mono text-[11px] leading-[17px] text-ink-muted md:text-right">
            <div className="text-ink">Edition in preparation</div>
            <div>Asia/Makassar (WITA)</div>
          </div>
        }
      />

      {/* Report type tabs + explicit period controls */}
      <Reveal className="mt-6 md:mt-8 space-y-4" as="section">
        <BookletTabs activeTab={reportType} onSelectTab={handleSelectTab} />
        <PeriodSelector
          reportType={reportType}
          year={year}
          week={effectiveWeek}
          month={month}
          periodsMeta={periodsMeta}
          isLoadingPeriods={isLoadingPeriods}
          isGenerating={isGenerating}
          hasUnsavedSelectionChange={hasUnsavedSelectionChange}
          onChangeYear={handleYearChange}
          onChangeWeek={setWeek}
          onChangeMonth={setMonth}
          onGenerate={handleGenerate}
        />
      </Reveal>

      {/* Output Area: Standby before first generation, or 4-page Reader after explicit click */}
      <Reveal className="mt-6 md:mt-8" delay={60}>
        {generatedDoc ? (
          <BookletReader doc={generatedDoc} onNotify={onNotify} />
        ) : (
          <BookletStandby
            reportType={reportType}
            selectedLabel={currentSelectionLabel}
            totalNormalizedScrobbles={periodsMeta?.totalNormalizedScrobbles ?? 0}
            onGenerate={handleGenerate}
            onNavigate={onNavigate}
          />
        )}
      </Reveal>
    </main>
  );
};
