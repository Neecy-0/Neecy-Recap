import React, { useEffect, useMemo, useRef, useState } from 'react';
import { CalendarDays, ChevronDown } from 'lucide-react';
import {
  SCOPE_PRESETS,
  defaultCustomRange,
  shiftIsoDate,
  useTimeScope,
  type ScopePreset,
  type SpineDay,
} from './TimeScope';
import { getBrowserTimeZone } from '../lib/time.ts';

interface Bucket {
  start: string;
  end: string;
  count: number;
  isMissing: boolean;
  isZero: boolean;
}

function buildBuckets(days: SpineDay[]): Bucket[] {
  if (days.length === 0) return [];
  if (days.length <= 366) {
    return days.map((d) => ({ start: d.date, end: d.date, count: d.count, isMissing: d.isMissing, isZero: d.isZero }));
  }
  const size = Math.ceil(days.length / 366);
  const out: Bucket[] = [];
  for (let i = 0; i < days.length; i += size) {
    const chunk = days.slice(i, i + size);
    const count = chunk.reduce((acc, d) => acc + d.count, 0);
    const allMissing = chunk.every((d) => d.isMissing);
    out.push({
      start: chunk[0].date,
      end: chunk[chunk.length - 1].date,
      count,
      isMissing: allMissing,
      isZero: count === 0 && !allMissing,
    });
  }
  return out;
}

function formatDay(iso: string, withYear = true): string {
  const [y, m, d] = iso.split('-').map(Number);
  if (!y || !m || !d) return iso;
  const dt = new Date(y, m - 1, d);
  return new Intl.DateTimeFormat('en-GB', {
    day: 'numeric',
    month: 'short',
    ...(withYear ? { year: 'numeric' as const } : {}),
  }).format(dt);
}

function bucketLabel(bucket: Bucket): string {
  if (bucket.start === bucket.end) {
    return `${formatDay(bucket.start, false)}: ${bucket.isMissing ? 'before first scrobble' : `${bucket.count} plays`}`;
  }
  return `${formatDay(bucket.start, false)} – ${formatDay(bucket.end, false)}: ${
    bucket.isMissing ? 'before first scrobble' : `${bucket.count} plays`
  }`;
}

/**
 * Time Spine: one honest mark per day across the whole archive. It is the only
 * time control on Dashboard and Explorer. No card box: it sits on the page as
 * a ruled band between the masthead and the first module.
 */
export const TimeSpine: React.FC<{ className?: string }> = ({ className = '' }) => {
  const { scope, setScope, range, label, spineDays, spineStatus, latest, earliest } = useTimeScope();
  const [panelOpen, setPanelOpen] = useState(false);
  const [customStart, setCustomStart] = useState(() => scope.startDate || defaultCustomRange().start);
  const [customEnd, setCustomEnd] = useState(() => scope.endDate || defaultCustomRange().end);
  const [draft, setDraft] = useState<{ anchor: string; end: string } | null>(null);
  const [focusIdx, setFocusIdx] = useState<number | null>(null);
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);
  const dragRef = useRef<{ anchor: string; moved: boolean } | null>(null);
  const draftRef = useRef<{ anchor: string; end: string } | null>(null);
  const suppressClickRef = useRef(false);
  const barsRef = useRef<HTMLDivElement | null>(null);
  const panelRef = useRef<HTMLDivElement | null>(null);

  draftRef.current = draft;

  const buckets = useMemo(() => buildBuckets(spineDays), [spineDays]);
  const maxCount = useMemo(() => Math.max(1, ...buckets.map((b) => b.count)), [buckets]);
  const timeZone = getBrowserTimeZone();
  const playheadDate = range.end <= (latest || range.end) ? range.end : latest || range.end;

  useEffect(() => {
    if (!panelOpen) return;
    const onDocDown = (e: MouseEvent) => {
      if (panelRef.current && !panelRef.current.contains(e.target as Node)) setPanelOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setPanelOpen(false);
    };
    document.addEventListener('mousedown', onDocDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDocDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [panelOpen]);

  useEffect(() => {
    const onUp = () => {
      const drag = dragRef.current;
      if (!drag) return;
      dragRef.current = null;
      const current = draftRef.current;
      if (current) {
        const a = drag.anchor <= current.end ? drag.anchor : current.end;
        const b = drag.anchor <= current.end ? current.end : drag.anchor;
        setScope({ preset: 'custom', startDate: a, endDate: b });
      }
      setDraft(null);
      if (drag.moved) suppressClickRef.current = true;
    };
    window.addEventListener('pointerup', onUp);
    return () => window.removeEventListener('pointerup', onUp);
  }, [setScope]);

  const applyRange = (a: string, b: string) => {
    const start = a <= b ? a : b;
    const end = a <= b ? b : a;
    setScope({ preset: 'custom', startDate: start, endDate: end });
    setPanelOpen(false);
  };

  const applyPreset = (preset: ScopePreset) => {
    if (preset === 'custom') {
      setPanelOpen(true);
      return;
    }
    setScope({ preset });
    setPanelOpen(false);
  };

  const focusBucket = (idx: number) => {
    const clamped = Math.max(0, Math.min(buckets.length - 1, idx));
    setFocusIdx(clamped);
    const el = barsRef.current?.querySelector<HTMLButtonElement>(`[data-idx="${clamped}"]`);
    el?.focus();
  };

  const onBarKeyDown = (e: React.KeyboardEvent<HTMLButtonElement>, idx: number, bucket: Bucket) => {
    if (e.key === 'ArrowLeft' || e.key === 'ArrowRight' || e.key === 'Home' || e.key === 'End') {
      e.preventDefault();
      const next =
        e.key === 'Home' ? 0 : e.key === 'End' ? buckets.length - 1 : e.key === 'ArrowLeft' ? idx - 1 : idx + 1;
      const target = buckets[Math.max(0, Math.min(buckets.length - 1, next))];
      if (!target) return;
      if (e.shiftKey && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
        const anchor = draftRef.current?.anchor || bucket.start;
        setDraft({ anchor, end: e.key === 'ArrowLeft' ? target.start : target.end });
      }
      focusBucket(next);
    } else if (e.key === 'Enter' && draft) {
      e.preventDefault();
      applyRange(draft.anchor, draft.end);
      setDraft(null);
    } else if (e.key === 'Escape' && draft) {
      e.preventDefault();
      setDraft(null);
    }
  };

  const draftRange = draft
    ? { start: draft.anchor <= draft.end ? draft.anchor : draft.end, end: draft.anchor <= draft.end ? draft.end : draft.anchor }
    : null;
  const activeIdx = focusIdx ?? hoverIdx ?? Math.max(0, buckets.findIndex((b) => b.start <= playheadDate && b.end >= playheadDate));
  const hoverBucket = hoverIdx !== null ? buckets[hoverIdx] : null;
  const hoverLeft = hoverIdx !== null && buckets.length > 0 ? (hoverIdx / buckets.length) * 100 : 0;

  return (
    <section
      role="group"
      aria-label={`Time range: ${label}, ${formatDay(range.start)} to ${formatDay(range.end)}`}
      className={`relative border-y border-ink ${className}`}
    >
      <div className="flex items-start justify-between gap-3 md:items-center py-3 md:py-4">
        <div className="min-w-0">
          <div className="font-mono text-[11px] leading-[14px] text-ink-muted">Time range</div>
          <p className="mt-1 text-[15px] leading-[22px] md:text-[18px] md:leading-[24px] text-ink min-w-0">
            <span className="font-semibold">{label}</span>
            <span className="text-ink-muted">
              {' '}
              · {formatDay(range.start)} – {formatDay(range.end)} · {timeZone}
            </span>
          </p>
        </div>

        {/* Desktop inline presets, as underlined text tabs */}
        <div className="hidden md:flex items-center gap-1 shrink-0">
          {SCOPE_PRESETS.map((p) => {
            const active = scope.preset === p.value;
            return (
              <button
                key={p.value}
                type="button"
                aria-pressed={active}
                onClick={() => applyPreset(p.value)}
                className={`relative h-10 px-3 rounded-[2px] text-[12px] font-mono font-medium whitespace-nowrap cursor-pointer ${
                  active ? 'text-ink' : 'text-ink-muted hover:text-ink hover:bg-surface-muted'
                }`}
              >
                {p.label}
                <span
                  aria-hidden="true"
                  className={`absolute left-3 right-3 bottom-1 h-[2px] bg-accent origin-left transition-transform duration-200 ease-[var(--nc-ease-standard)] ${
                    active ? 'scale-x-100' : 'scale-x-0'
                  }`}
                />
              </button>
            );
          })}
          <span className="h-5 w-px bg-border mx-1" aria-hidden="true" />
          <button
            type="button"
            aria-expanded={panelOpen}
            onClick={() => setPanelOpen((v) => !v)}
            className={`inline-flex items-center gap-2 h-10 px-3 rounded-[2px] text-[12px] font-medium whitespace-nowrap cursor-pointer ${
              scope.preset === 'custom'
                ? 'text-accent bg-accent-soft'
                : 'text-ink-muted hover:text-ink hover:bg-surface-muted'
            }`}
          >
            <CalendarDays className="w-3.5 h-3.5" aria-hidden="true" />
            Calendar range
          </button>
        </div>

        {/* Mobile scope button */}
        <button
          type="button"
          aria-expanded={panelOpen}
          aria-label={`Change time range. Current: ${label}`}
          onClick={() => setPanelOpen((v) => !v)}
          className="md:hidden inline-flex items-center justify-center gap-1 h-11 px-3 rounded-[2px] border border-border-strong bg-surface text-ink shrink-0 cursor-pointer"
        >
          <ChevronDown className="w-4 h-4" aria-hidden="true" />
        </button>
      </div>

      {panelOpen && (
        <div
          ref={panelRef}
          className="mb-3 md:mb-0 md:absolute md:right-0 md:top-[64px] md:z-30 md:w-[340px] bg-surface border border-border-strong rounded-[2px] shadow-[var(--shadow-float)] p-4 space-y-4"
        >
          <div>
            <div className="font-mono text-[11px] uppercase tracking-[0.04em] text-ink-muted mb-2">Preset range</div>
            <div className="grid grid-cols-2 gap-2">
              {SCOPE_PRESETS.map((p) => {
                const active = scope.preset === p.value;
                return (
                  <button
                    key={p.value}
                    type="button"
                    aria-pressed={active}
                    onClick={() => applyPreset(p.value)}
                    className={`h-11 md:h-9 px-3 rounded-[2px] border text-[12px] font-mono font-medium cursor-pointer ${
                      active
                        ? 'bg-accent-soft border-accent text-ink font-semibold'
                        : 'bg-surface border-border-strong text-ink-muted hover:text-ink hover:bg-surface-muted'
                    }`}
                  >
                    {p.label}
                  </button>
                );
              })}
            </div>
          </div>

          <div>
            <div className="font-mono text-[11px] uppercase tracking-[0.04em] text-ink-muted mb-2">Calendar range</div>
            <div className="grid grid-cols-2 gap-2">
              <label className="flex flex-col gap-1 text-[12px] text-ink-muted">
                <span>From</span>
                <input
                  type="date"
                  value={customStart}
                  onChange={(e) => setCustomStart(e.target.value)}
                  className="h-11 md:h-9 px-2 bg-surface-muted border border-border-strong rounded-[2px] text-[12px] font-mono text-ink"
                />
              </label>
              <label className="flex flex-col gap-1 text-[12px] text-ink-muted">
                <span>To</span>
                <input
                  type="date"
                  value={customEnd}
                  onChange={(e) => setCustomEnd(e.target.value)}
                  className="h-11 md:h-9 px-2 bg-surface-muted border border-border-strong rounded-[2px] text-[12px] font-mono text-ink"
                />
              </label>
            </div>
            <div className="mt-3 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setPanelOpen(false)}
                className="h-11 md:h-9 px-3 rounded-[2px] border border-border-strong bg-surface text-[12px] font-medium text-ink hover:bg-surface-muted cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => applyRange(customStart, customEnd)}
                className="h-11 md:h-9 px-3 rounded-[2px] border border-transparent bg-accent text-accent-ink text-[12px] font-medium hover:bg-accent-hover cursor-pointer"
              >
                Apply range
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Live readout row (reserved height so the layout does not jump) */}
      <div className="relative h-6 md:h-7" aria-hidden={hoverBucket ? undefined : true}>
        {hoverBucket && (
          <div
            className="absolute bottom-0 -translate-x-1/2 z-10 pointer-events-none px-2 py-1 bg-ink text-bg text-[11px] leading-[14px] font-mono whitespace-nowrap tabular-nums"
            style={{ left: `${Math.min(88, Math.max(12, hoverLeft))}%` }}
            role="tooltip"
          >
            {bucketLabel(hoverBucket)}
          </div>
        )}
      </div>

      {/* Spine: one honest mark per day (or week when the archive is long) */}
      <div
        ref={barsRef}
        className={`flex items-end gap-px md:gap-[2px] h-[76px] md:h-[96px] w-full select-none border-b border-ink ${
          spineStatus === 'ready' && buckets.length > 0 ? 'nc-spine-draw' : ''
        }`}
        onPointerLeave={() => {
          setHoverIdx(null);
          if (dragRef.current) setDraft(null);
        }}
      >
        {spineStatus === 'loading' || spineStatus === 'idle' ? (
          <div className="w-full h-full flex items-end gap-[2px]" aria-hidden="true">
            {Array.from({ length: 48 }).map((_, i) => (
              <span
                key={i}
                className="flex-1 bg-surface-sunken animate-pulse"
                style={{ height: `${18 + ((i * 13) % 46)}px`, animationDelay: `${(i % 6) * 90}ms` }}
              />
            ))}
          </div>
        ) : spineStatus === 'error' || buckets.length === 0 ? (
          <div className="w-full h-full flex items-center justify-center text-[12px] text-ink-muted">
            No daily activity to draw yet.
          </div>
        ) : (
          buckets.map((bucket, idx) => {
            const inRange = bucket.end >= range.start && bucket.start <= range.end;
            const inDraft = draftRange
              ? bucket.end >= draftRange.start && bucket.start <= draftRange.end
              : false;
            const isPlayhead = bucket.start <= playheadDate && bucket.end >= playheadDate;
            const height = bucket.isMissing
              ? 3
              : bucket.count === 0
              ? 3
              : Math.max(4, Math.round((bucket.count / maxCount) * 84));
            const barClass = bucket.isMissing
              ? 'w-full border-t border-dashed border-chart-missing'
              : bucket.count === 0
              ? 'w-full bg-chart-zero'
              : inDraft
              ? 'w-full bg-signal'
              : inRange
              ? 'w-full bg-accent'
              : 'w-full bg-ink-muted/40';
            return (
              <button
                key={`${bucket.start}-${bucket.end}`}
                type="button"
                data-idx={idx}
                tabIndex={idx === activeIdx ? 0 : -1}
                aria-label={bucketLabel(bucket)}
                aria-pressed={inRange}
                title={bucketLabel(bucket)}
                onPointerDown={(e) => {
                  if (e.button !== 0) return;
                  dragRef.current = { anchor: bucket.start, moved: false };
                  setDraft({ anchor: bucket.start, end: bucket.end });
                }}
                onPointerEnter={() => {
                  setHoverIdx(idx);
                  if (!dragRef.current) return;
                  dragRef.current.moved = true;
                  setDraft({ anchor: dragRef.current.anchor, end: bucket.end });
                }}
                onClick={() => {
                  if (suppressClickRef.current) {
                    suppressClickRef.current = false;
                    return;
                  }
                  applyRange(bucket.start, bucket.end);
                }}
                onKeyDown={(e) => onBarKeyDown(e, idx, bucket)}
                className="group flex-1 min-w-0 h-full flex items-end relative cursor-pointer focus-visible:outline-offset-2"
              >
                <span
                  className={`block rounded-none transition-colors ${barClass} group-hover:bg-ink`}
                  style={bucket.isMissing ? { height: '3px' } : { height: `${height}px` }}
                />
                {isPlayhead && (
                  <span className="absolute right-0 top-0 bottom-0 w-[2px] bg-signal pointer-events-none" aria-hidden="true" />
                )}
              </button>
            );
          })
        )}
      </div>

      <div className="flex items-center justify-between gap-4 pt-2 pb-3">
        <div className="font-mono text-[11px] leading-[14px] text-ink-muted tabular-nums">
          {earliest ? formatDay(earliest) : '—'}
          <span className="mx-2 text-border-strong" aria-hidden="true">
            →
          </span>
          {latest ? formatDay(latest) : '—'}
        </div>
        <div className="hidden md:flex flex-wrap items-center justify-end gap-4 text-[11px] leading-[14px] text-ink-muted">
          <span className="inline-flex items-center gap-1.5">
            <span className="inline-block w-2.5 h-2.5 bg-accent" aria-hidden="true" /> Active range
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="inline-block w-2.5 h-2.5 bg-chart-zero" aria-hidden="true" /> No plays
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="inline-block w-3 h-0 border-t border-dashed border-chart-missing" aria-hidden="true" /> Before first scrobble
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="inline-block w-[2px] h-3 bg-signal" aria-hidden="true" /> Playhead
          </span>
        </div>
      </div>
    </section>
  );
};

export { shiftIsoDate };
