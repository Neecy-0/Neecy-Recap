import React from 'react';
import { AlertCircle, Check, CircleDashed, Clock } from 'lucide-react';

export type StatusTone = 'success' | 'warning' | 'danger' | 'neutral';

const TONE_CLASSES: Record<StatusTone, string> = {
  success: 'text-success',
  warning: 'text-warning',
  danger: 'text-danger',
  neutral: 'text-ink-muted',
};

const TONE_ICONS: Record<StatusTone, React.ReactNode> = {
  success: <Check className="w-3 h-3" aria-hidden="true" />,
  warning: <Clock className="w-3 h-3" aria-hidden="true" />,
  danger: <AlertCircle className="w-3 h-3" aria-hidden="true" />,
  neutral: <CircleDashed className="w-3 h-3" aria-hidden="true" />,
};

interface StatusBadgeProps {
  tone: StatusTone;
  label: string;
  className?: string;
}

export const StatusBadge: React.FC<StatusBadgeProps> = ({ tone, label, className = '' }) => (
  <span
    className={`inline-flex items-center gap-1 h-6 px-2 rounded-[2px] bg-surface-muted text-[12px] font-medium whitespace-nowrap ${TONE_CLASSES[tone]} ${className}`}
  >
    {TONE_ICONS[tone]}
    <span>{label}</span>
  </span>
);
