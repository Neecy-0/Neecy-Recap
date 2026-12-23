import React from 'react';

interface PageMastheadProps {
  index: string;
  section: string;
  title: React.ReactNode;
  deck?: React.ReactNode;
  meta?: React.ReactNode;
  actions?: React.ReactNode;
  titleClassName?: string;
}

/**
 * Front-page masthead: section folio, display headline, deck, and an aligned
 * meta/actions column. Ends with a 2 px ink rule shared by every route.
 */
export const PageMasthead: React.FC<PageMastheadProps> = ({
  index,
  section,
  title,
  deck,
  meta,
  actions,
  titleClassName = 'font-display font-bold text-[36px] leading-[38px] md:text-[54px] md:leading-[54px] tracking-[-0.035em]',
}) => (
  <header className="pt-6 md:pt-10 pb-5 md:pb-6 border-b-2 border-ink">
    <div className="flex flex-col gap-5 md:flex-row md:items-end md:justify-between md:gap-10">
      <div className="min-w-0">
        <div className="flex items-center gap-3 font-mono text-[11px] leading-[14px] text-ink-muted">
          <span className="text-accent font-semibold tabular-nums">{index}</span>
          <span className="w-6 h-px bg-border-strong" aria-hidden="true" />
          <span>{section}</span>
        </div>
        <h1 className={`mt-3 text-ink text-balance ${titleClassName}`}>{title}</h1>
        {deck && (
          <p className="mt-3 max-w-[62ch] text-[14px] leading-[21px] text-ink-muted">{deck}</p>
        )}
      </div>
      {(meta || actions) && (
        <div className="flex flex-col items-start md:items-end gap-3 shrink-0">
          {meta && <div className="hidden md:block">{meta}</div>}
          {actions}
        </div>
      )}
    </div>
  </header>
);

interface SectionMarkProps {
  index: string;
  title: React.ReactNode;
  meta?: React.ReactNode;
  action?: React.ReactNode;
  className?: string;
}

/** Numbered module heading used inside a route. */
export const SectionMark: React.FC<SectionMarkProps> = ({
  index,
  title,
  meta,
  action,
  className = '',
}) => (
  <div
    className={`flex flex-wrap items-end justify-between gap-x-4 gap-y-2 pb-3 border-b border-border ${className}`}
  >
    <div className="flex items-baseline gap-3 min-w-0">
      <span className="font-mono text-[11px] leading-[14px] text-accent font-semibold tabular-nums">
        {index}
      </span>
      <h2 className="font-display text-[22px] leading-[26px] md:text-[26px] md:leading-[30px] font-semibold tracking-[-0.02em] text-ink">
        {title}
      </h2>
      {meta && (
        <span className="hidden sm:inline font-mono text-[11px] leading-[14px] text-ink-muted">
          {meta}
        </span>
      )}
    </div>
    {action && <div className="flex items-center gap-2 shrink-0">{action}</div>}
  </div>
);

/** Corner registration marks that frame a figure like a print crop. */
export const CropMarks: React.FC = () => (
  <>
    {[
      '-top-1 -left-1 border-t border-l',
      '-top-1 -right-1 border-t border-r',
      '-bottom-1 -left-1 border-b border-l',
      '-bottom-1 -right-1 border-b border-r',
    ].map((cls) => (
      <span
        key={cls}
        aria-hidden="true"
        className={`pointer-events-none absolute w-2.5 h-2.5 border-ink ${cls}`}
      />
    ))}
  </>
);

/** Short reading-time-free caption under a figure. */
export const FigureCaption: React.FC<{ label: string; children: React.ReactNode }> = ({
  label,
  children,
}) => (
  <figcaption className="mt-3 flex flex-col gap-1 sm:flex-row sm:items-baseline sm:gap-3 text-[12px] leading-[17px] text-ink-muted">
    <span className="font-mono text-[11px] text-ink shrink-0">{label}</span>
    <span>{children}</span>
  </figcaption>
);
