import React from 'react';

export interface SegmentedOption<T extends string> {
  value: T;
  label: React.ReactNode;
  title?: string;
}

interface SegmentedProps<T extends string> {
  options: SegmentedOption<T>[];
  value: T;
  onChange: (value: T) => void;
  ariaLabel: string;
  className?: string;
  fullWidth?: boolean;
}

/** Compact instrument switch: one hard border, cobalt fill for the chosen value. */
export function Segmented<T extends string>({
  options,
  value,
  onChange,
  ariaLabel,
  className = '',
  fullWidth = false,
}: SegmentedProps<T>) {
  return (
    <div
      role="group"
      aria-label={ariaLabel}
      className={`inline-flex items-stretch border border-border-strong rounded-[2px] bg-surface overflow-hidden ${
        fullWidth ? 'w-full' : ''
      } ${className}`}
    >
      {options.map((option) => {
        const active = option.value === value;
        return (
          <button
            key={option.value}
            type="button"
            title={option.title}
            aria-pressed={active}
            onClick={() => onChange(option.value)}
            className={`inline-flex items-center justify-center h-11 md:h-9 px-3 text-[12px] font-medium whitespace-nowrap cursor-pointer border-l border-border-strong first:border-l-0 ${
              fullWidth ? 'flex-1' : ''
            } ${
              active
                ? 'bg-accent text-accent-ink font-semibold'
                : 'bg-surface text-ink-muted hover:text-ink hover:bg-surface-muted'
            }`}
          >
            {option.label}
          </button>
        );
      })}
    </div>
  );
}
