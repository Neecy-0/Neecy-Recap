import React from 'react';
import { Loader2 } from 'lucide-react';

export type ButtonVariant = 'primary' | 'secondary' | 'quiet' | 'danger';
export type ButtonSize = 'md' | 'sm';

export interface ButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: ButtonSize;
  loading?: boolean;
  iconLeft?: React.ReactNode;
  fullWidth?: boolean;
}

const VARIANT_CLASSES: Record<ButtonVariant, string> = {
  primary: 'nc-hard-hover bg-accent text-accent-ink border border-accent hover:bg-accent-hover hover:border-accent-hover',
  secondary: 'bg-surface text-ink border border-border-strong hover:border-ink hover:bg-surface-muted',
  quiet: 'bg-transparent text-ink-muted border border-transparent hover:bg-surface-muted hover:text-ink',
  danger: 'bg-surface text-danger border border-danger hover:bg-signal-soft',
};

const SIZE_CLASSES: Record<ButtonSize, string> = {
  md: 'h-11 md:h-10 px-4 text-sm',
  sm: 'h-11 md:h-9 px-3 text-[13px]',
};

export const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  {
    variant = 'secondary',
    size = 'md',
    loading = false,
    iconLeft,
    fullWidth = false,
    className = '',
    children,
    disabled,
    type = 'button',
    ...rest
  },
  ref
) {
  return (
    <button
      ref={ref}
      type={type}
      disabled={disabled || loading}
      aria-busy={loading || undefined}
      className={`inline-flex items-center justify-center gap-2 rounded-[2px] font-medium whitespace-nowrap shrink-0 select-none cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed ${VARIANT_CLASSES[variant]} ${SIZE_CLASSES[size]} ${fullWidth ? 'w-full' : ''} ${className}`}
      {...rest}
    >
      {loading ? (
        <Loader2 className="w-3.5 h-3.5 shrink-0 animate-spin" aria-hidden="true" />
      ) : iconLeft ? (
        <span className="inline-flex shrink-0 [&>svg]:w-4 [&>svg]:h-4" aria-hidden="true">
          {iconLeft}
        </span>
      ) : null}
      {children}
    </button>
  );
});
