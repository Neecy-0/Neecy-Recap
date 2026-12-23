import React from 'react';

interface TabsProps<T extends string> {
  items: { value: T; label: React.ReactNode }[];
  value: T;
  onChange: (value: T) => void;
  ariaLabel: string;
  className?: string;
}

/** Underline tabs; the active rule grows from the left instead of swapping boxes. */
export function Tabs<T extends string>({ items, value, onChange, ariaLabel, className = '' }: TabsProps<T>) {
  const handleKeyDown = (e: React.KeyboardEvent<HTMLElement>, index: number) => {
    if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
    e.preventDefault();
    const next = e.key === 'ArrowRight' ? (index + 1) % items.length : (index - 1 + items.length) % items.length;
    onChange(items[next].value);
    const buttons = e.currentTarget.parentElement?.querySelectorAll<HTMLButtonElement>('[role="tab"]');
    buttons?.[next]?.focus();
  };

  return (
    <div
      role="tablist"
      aria-label={ariaLabel}
      className={`flex items-stretch gap-5 border-b border-border overflow-x-auto ${className}`}
    >
      {items.map((item, index) => {
        const active = item.value === value;
        return (
          <button
            key={item.value}
            type="button"
            role="tab"
            aria-selected={active}
            tabIndex={active ? 0 : -1}
            onKeyDown={(e) => handleKeyDown(e, index)}
            onClick={() => onChange(item.value)}
            className={`relative h-11 md:h-10 text-[13px] whitespace-nowrap shrink-0 cursor-pointer rounded-[2px] ${
              active ? 'text-ink font-semibold' : 'text-ink-muted font-medium hover:text-ink'
            }`}
          >
            {item.label}
            <span
              aria-hidden="true"
              className={`absolute left-0 right-0 bottom-0 h-[2px] bg-accent origin-left transition-transform duration-200 ease-[var(--nc-ease-standard)] ${
                active ? 'scale-x-100' : 'scale-x-0'
              }`}
            />
          </button>
        );
      })}
    </div>
  );
}
