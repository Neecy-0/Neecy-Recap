import React, { useId } from 'react';

export const inputClass =
  'w-full h-11 md:h-9 px-3 bg-surface-muted border border-border-strong rounded-[2px] text-[13px] text-ink placeholder:text-ink-muted focus:border-accent disabled:opacity-50 disabled:cursor-not-allowed';

export const selectClass = `${inputClass} cursor-pointer`;

export const textareaClass =
  'w-full p-3 bg-surface-sunken border border-border-strong rounded-[2px] text-[13px] text-ink placeholder:text-ink-muted focus:border-accent disabled:opacity-50 disabled:cursor-not-allowed';

interface FieldProps {
  label: string;
  htmlFor?: string;
  helper?: string;
  error?: string;
  required?: boolean;
  className?: string;
  children: React.ReactNode;
}

export const Field: React.FC<FieldProps> = ({ label, htmlFor, helper, error, required, className = '', children }) => {
  const autoId = useId();
  const helperId = `${htmlFor || autoId}-helper`;
  const errorId = `${htmlFor || autoId}-error`;
  return (
    <div className={`flex flex-col gap-2 ${className}`}>
      <label htmlFor={htmlFor} className="text-[12px] font-medium text-ink">
        {label}
        {required && <span className="text-danger ml-1" aria-hidden="true">*</span>}
      </label>
      {children}
      {error ? (
        <p id={errorId} className="text-[12px] text-danger" role="alert">
          {error}
        </p>
      ) : helper ? (
        <p id={helperId} className="text-[12px] text-ink-muted">
          {helper}
        </p>
      ) : null}
    </div>
  );
};
