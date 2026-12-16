export function getBrowserTimeZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  } catch {
    return 'UTC';
  }
}

export function toDateFromIsoOrEpoch(value: string | number | null | undefined): Date | null {
  if (value === null || value === undefined || value === '') return null;
  if (typeof value === 'number') {
    const dt = new Date(value * 1000);
    return Number.isNaN(dt.getTime()) ? null : dt;
  }
  const trimmed = String(value).trim();
  if (/^\d+$/.test(trimmed)) {
    const num = Number(trimmed);
    const ms = trimmed.length <= 10 ? num * 1000 : num;
    const dt = new Date(ms);
    return Number.isNaN(dt.getTime()) ? null : dt;
  }
  const dt = new Date(trimmed);
  return Number.isNaN(dt.getTime()) ? null : dt;
}

/**
 * Formats a scrobble timestamp to match ListenBrainz display conventions:
 * converted to the user's browser local timezone (e.g. "Dec 16, 2026, 21:14").
 */
export function formatListenBrainzTimestamp(value: string | number | null | undefined): string {
  const dt = toDateFromIsoOrEpoch(value);
  if (!dt) return '—';
  return new Intl.DateTimeFormat('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(dt);
}

export function formatListenBrainzTooltip(
  isoValue: string,
  originalTimestamp?: string | null
): string {
  const dt = toDateFromIsoOrEpoch(isoValue);
  if (!dt) return isoValue;
  const fullLocal = new Intl.DateTimeFormat('en-US', {
    dateStyle: 'medium',
    timeStyle: 'long',
  }).format(dt);
  return originalTimestamp
    ? `${fullLocal} (ListenBrainz ts: ${originalTimestamp})`
    : fullLocal;
}

export function formatLocalDate(epochSeconds: number): string {
  const dt = new Date(epochSeconds * 1000);
  if (Number.isNaN(dt.getTime())) return '—';
  return new Intl.DateTimeFormat('en-CA', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(dt);
}

export function formatLocalDateTime(iso: string): string {
  const dt = toDateFromIsoOrEpoch(iso);
  if (!dt) return iso;
  return new Intl.DateTimeFormat('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  }).format(dt);
}
