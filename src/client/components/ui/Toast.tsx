import React from 'react';
import { AlertCircle, CheckCircle2, X } from 'lucide-react';

interface ToastProps {
  message: string;
  tone: 'info' | 'error';
  onDismiss: () => void;
}

export const Toast: React.FC<ToastProps> = ({ message, tone, onDismiss }) => (
  <div
    role="status"
    aria-live="polite"
    className="fixed bottom-4 left-4 right-4 md:left-auto md:right-4 z-[80] md:max-w-md px-4 py-3 bg-surface border border-border-strong rounded-[2px] shadow-[var(--shadow-float)] flex items-start gap-3 text-[13px] leading-[18px] text-ink"
  >
    <span className={`mt-0.5 shrink-0 ${tone === 'error' ? 'text-danger' : 'text-success'}`} aria-hidden="true">
      {tone === 'error' ? <AlertCircle className="w-4 h-4" /> : <CheckCircle2 className="w-4 h-4" />}
    </span>
    <span className="flex-1 min-w-0 break-words">{message}</span>
    <button
      type="button"
      onClick={onDismiss}
      aria-label="Dismiss notification"
      className="inline-flex items-center justify-center w-8 h-8 -m-1 shrink-0 rounded-[2px] text-ink-muted hover:text-ink hover:bg-surface-muted cursor-pointer"
    >
      <X className="w-4 h-4" aria-hidden="true" />
    </button>
  </div>
);
