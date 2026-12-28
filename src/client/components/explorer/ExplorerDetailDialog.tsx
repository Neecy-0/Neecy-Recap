import React, { useEffect, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  AlertCircle,
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  ChevronLeft,
  ChevronRight,
  ClipboardPaste,
  Copy,
  Pencil,
  RefreshCw,
  Sparkles,
  Trash2,
  X,
  Check,
} from 'lucide-react';
import type {
  AiMetadataCandidate,
  DimensionKey,
  NormalizedScrobble,
  PaginatedScrobblesResult,
  ScrobbleMetadataPatch,
  ScrobblePageSize,
  ScrobbleSortColumn,
  ScrobbleSortDirection,
} from '../../../shared/types.ts';
import { api } from '../../lib/api.ts';
import { FermataHalfNoteIcon } from './ExplorerGroupVisual.tsx';
import { formatListenBrainzTooltip, getBrowserTimeZone } from '../../lib/time.ts';
import type { ApiTimeRequest } from '../TimeScope.tsx';
import { Button } from '../ui/Button.tsx';
import { Dialog } from '../ui/Dialog.tsx';
import { Segmented } from '../ui/Segmented.tsx';
import { StatusBadge, type StatusTone } from '../ui/StatusBadge.tsx';
import { Field, inputClass } from '../ui/Field.tsx';

interface ExplorerDetailDialogProps {
  dimension: DimensionKey;
  dimensionLabel: string;
  groupKey: string;
  groupLabel: string;
  timeScope: ApiTimeRequest;
  scopeLabel: string;
  onNotify: (msg: string, tone?: 'info' | 'error') => void;
  onDataChanged: () => void;
  onClose: () => void;
}

const PAGE_SIZE_OPTIONS: { value: string; label: string }[] = [
  { value: '10', label: '10' },
  { value: '15', label: '15' },
  { value: '30', label: '30' },
  { value: '50', label: '50' },
  { value: 'all', label: 'All' },
];

const SORT_COLUMNS: { id: ScrobbleSortColumn; label: string }[] = [
  { id: 'timestamp', label: 'Time' },
  { id: 'track', label: 'Track' },
  { id: 'artist', label: 'Artist' },
  { id: 'album', label: 'Album' },
  { id: 'genre', label: 'Genre (main / sub)' },
  { id: 'metadata', label: 'Metadata' },
];

const METADATA_FIELDS: { key: keyof ScrobbleMetadataPatch; label: string; maxLength: number }[] = [
  { key: 'trackName', label: 'Track title', maxLength: 300 },
  { key: 'artistName', label: 'Artist', maxLength: 300 },
  { key: 'albumName', label: 'Album', maxLength: 300 },
  { key: 'mainGenre', label: 'Genre (main)', maxLength: 100 },
  { key: 'subGenre', label: 'Genre (sub)', maxLength: 100 },
];

const EMPTY_EDIT_FIELDS: Record<keyof ScrobbleMetadataPatch, string> = {
  trackName: '',
  artistName: '',
  albumName: '',
  mainGenre: '',
  subGenre: '',
};

const FOCUSABLE =
  'a[href], button:not([disabled]), textarea:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])';

function buildPageNumbers(current: number, total: number): (number | 'ellipsis')[] {
  if (total <= 7) {
    return Array.from({ length: total }, (_, i) => i + 1);
  }
  const pages: (number | 'ellipsis')[] = [1];
  const left = Math.max(2, current - 1);
  const right = Math.min(total - 1, current + 1);
  if (left > 2) pages.push('ellipsis');
  for (let p = left; p <= right; p++) pages.push(p);
  if (right < total - 1) pages.push('ellipsis');
  pages.push(total);
  return pages;
}

function splitDateTime(iso: string): { time: string; date: string } {
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return { time: '—', date: iso };
  return {
    time: new Intl.DateTimeFormat('en-GB', {
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).format(dt),
    date: new Intl.DateTimeFormat('en-GB', {
      day: '2-digit',
      month: 'short',
      year: 'numeric',
    }).format(dt),
  };
}

function metadataTone(status: string): StatusTone {
  if (status === 'Available') return 'success';
  if (status === 'Pending') return 'warning';
  if (status === 'Error') return 'danger';
  return 'neutral';
}

function cleanTsvValue(value: string): string {
  return value.replace(/[\t\r\n]+/g, ' ');
}

function tryParseJsonLenient(text: string): unknown | undefined {
  try {
    return JSON.parse(text);
  } catch {
    // Continue with lenient normalization
  }

  const normalized = text
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/,\s*([}\]])/g, '$1')
    .replace(/,\s*$/, '');

  const candidates = [normalized];
  if (normalized.startsWith('{') && normalized.endsWith('}') && /\}\s*,?\s*\{/.test(normalized)) {
    candidates.push(`[${normalized.replace(/\}\s*\{/g, '},{')}]`);
  }
  if (!normalized.startsWith('{') && !normalized.startsWith('[') && /["']?\w+["']?\s*:/.test(normalized)) {
    candidates.push(`{${normalized}}`);
  }
  if (normalized.startsWith('{') && !normalized.endsWith('}')) {
    candidates.push(`${normalized}}`);
  }

  for (const candidate of candidates) {
    try {
      return JSON.parse(candidate);
    } catch {
      // Try next candidate
    }
  }
  return undefined;
}

function extractJsonLikeFields(text: string): Record<string, string> {
  const normalized = text
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/[\u2018\u2019]/g, "'");
  const out: Record<string, string> = {};
  for (const meta of METADATA_FIELDS) {
    const doubleQuoted = new RegExp(
      `["']?${meta.key}["']?\\s*:\\s*"((?:\\\\.|[^"\\\\])*)"`,
      's'
    ).exec(normalized);
    if (doubleQuoted) {
      const rawVal = doubleQuoted[1]
        .replace(/\r/g, '\\r')
        .replace(/\n/g, '\\n')
        .replace(/\t/g, '\\t');
      try {
        out[meta.key] = JSON.parse(`"${rawVal}"`) as string;
      } catch {
        out[meta.key] = doubleQuoted[1];
      }
      continue;
    }
    const singleQuoted = new RegExp(
      `["']?${meta.key}["']?\\s*:\\s*'((?:\\\\.|[^'\\\\])*)'`,
      's'
    ).exec(normalized);
    if (singleQuoted) {
      out[meta.key] = singleQuoted[1].replace(/\\'/g, "'");
    }
  }
  return out;
}

function parsePastedMetadata(raw: string):
  | {
      ok: true;
      fields: Record<keyof ScrobbleMetadataPatch, string>;
      filledCount: number;
      rowCount: number;
    }
  | { ok: false; error: string } {
  const cleaned = raw
    .replace(/[\uFEFF\u200B-\u200D]/g, '')
    .trim()
    .replace(/^```(?:json|tsv)?\s*/i, '')
    .replace(/\s*```$/, '')
    .trim();
  if (!cleaned) {
    return {
      ok: false,
      error: 'No metadata found. Copy metadata from a scrobble first, or paste JSON/TSV below.',
    };
  }

  const fields: Record<keyof ScrobbleMetadataPatch, string> = { ...EMPTY_EDIT_FIELDS };
  let filledCount = 0;
  let rowCount = 1;

  const applyRecord = (record: Record<string, unknown>) => {
    for (const meta of METADATA_FIELDS) {
      const value = record[meta.key];
      if (typeof value !== 'string') continue;
      const val = value.trim().slice(0, meta.maxLength);
      if (val) {
        fields[meta.key] = val;
        filledCount++;
      }
    }
  };

  const looksJsonLike =
    cleaned.startsWith('{') ||
    cleaned.startsWith('[') ||
    METADATA_FIELDS.some((f) => new RegExp(`["']?${f.key}["']?\\s*:`).test(cleaned));

  if (looksJsonLike) {
    const parsed = tryParseJsonLenient(cleaned);
    if (parsed !== undefined) {
      if (Array.isArray(parsed)) {
        if (parsed.length === 0 || !parsed[0] || typeof parsed[0] !== 'object' || Array.isArray(parsed[0])) {
          return {
            ok: false,
            error: 'JSON array must contain at least one metadata object.',
          };
        }
        rowCount = parsed.length;
        applyRecord(parsed[0] as Record<string, unknown>);
      } else if (parsed && typeof parsed === 'object') {
        applyRecord(parsed as Record<string, unknown>);
      } else {
        return {
          ok: false,
          error: 'JSON must be a metadata object or an array of metadata objects.',
        };
      }
    } else {
      const extracted = extractJsonLikeFields(cleaned);
      if (Object.keys(extracted).length === 0) {
        return {
          ok: false,
          error: 'Could not parse JSON metadata. Paste valid JSON or TSV copied from Copy metadata.',
        };
      }
      applyRecord(extracted);
    }
  } else {
    const lines = cleaned.split(/\r?\n/).filter((line) => line.length > 0);
    if (lines.length < 2 || !lines[0].includes('\t')) {
      return {
        ok: false,
        error: 'Paste JSON (single scrobble) or TSV with header and data row (multiple scrobbles) from Copy metadata.',
      };
    }
    const headers = lines[0].split('\t').map((h) => h.trim());
    const editableKeys = new Set<string>(METADATA_FIELDS.map((f) => f.key));
    if (!headers.some((h) => editableKeys.has(h))) {
      return {
        ok: false,
        error:
          'TSV header must include at least one metadata column (trackName, artistName, albumName, mainGenre, or subGenre).',
      };
    }
    const cells = lines[1].split('\t');
    const record: Record<string, unknown> = {};
    headers.forEach((header, idx) => {
      if (editableKeys.has(header)) {
        record[header] = cells[idx] ?? '';
      }
    });
    rowCount = lines.length - 1;
    applyRecord(record);
  }

  if (filledCount === 0) {
    return {
      ok: false,
      error:
        'No editable metadata fields found (trackName, artistName, albumName, mainGenre, or subGenre).',
    };
  }

  return { ok: true, fields, filledCount, rowCount };
}

const TrackArtwork: React.FC<{ url?: string | null }> = ({ url }) => {
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    setFailed(false);
  }, [url]);

  return (
    <span className="w-10 h-10 shrink-0 bg-surface-muted border border-border overflow-hidden flex items-center justify-center">
      {url && !failed ? (
        <img
          src={url}
          alt=""
          loading="lazy"
          referrerPolicy="no-referrer"
          onError={() => setFailed(true)}
          className="w-full h-full object-cover"
        />
      ) : (
        <FermataHalfNoteIcon className="w-6 h-6 text-ink-muted" />
      )}
    </span>
  );
};

/**
 * Complete listening history for one group (e.g. one artist, album, genre, or
 * time bucket). Reads the normalized archive through the paginated scrobbles
 * endpoint with an exact group filter and the active Time Spine scope.
 * Selected rows can be deleted, copied as metadata, or edited in bulk.
 */
export const ExplorerDetailDialog: React.FC<ExplorerDetailDialogProps> = ({
  dimension,
  dimensionLabel,
  groupKey,
  groupLabel,
  timeScope,
  scopeLabel,
  onNotify,
  onDataChanged,
  onClose,
}) => {
  const titleId = useId();
  const panelRef = useRef<HTMLDivElement | null>(null);
  const closeRef = useRef<HTMLButtonElement | null>(null);
  const restoreRef = useRef<Element | null>(null);
  const headerCheckboxRef = useRef<HTMLInputElement | null>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState<ScrobblePageSize>(15);
  const [sortBy, setSortBy] = useState<ScrobbleSortColumn>('timestamp');
  const [sortDir, setSortDir] = useState<ScrobbleSortDirection>('desc');
  const [result, setResult] = useState<PaginatedScrobblesResult | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [retryToken, setRetryToken] = useState(0);
  const [reloadToken, setReloadToken] = useState(0);

  const [selected, setSelected] = useState<Map<string, NormalizedScrobble>>(() => new Map());
  const [subDialog, setSubDialog] = useState<'delete' | 'edit' | 'paste' | null>(null);
  const subDialogRef = useRef<'delete' | 'edit' | 'paste' | null>(null);
  subDialogRef.current = subDialog;
  const [busy, setBusy] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [editError, setEditError] = useState<string | null>(null);
  const [pasteText, setPasteText] = useState('');
  const [pasteError, setPasteError] = useState<string | null>(null);
  const [pasteNotice, setPasteNotice] = useState<string | null>(null);
  const [editFields, setEditFields] = useState<Record<keyof ScrobbleMetadataPatch, string>>(
    EMPTY_EDIT_FIELDS
  );
  const [announcement, setAnnouncement] = useState('');
  const [aiBusy, setAiBusy] = useState<'idle' | 'genreClassify' | 'metadataCorrection' | 'approve' | 'reject'>('idle');
  const [aiCandidate, setAiCandidate] = useState<AiMetadataCandidate | null>(null);

  const timeZone = getBrowserTimeZone();
  const formId = `${titleId}-edit-form`;
  const pasteFormId = `${titleId}-paste-form`;

  useEffect(() => {
    setSelected(new Map());
    setSubDialog(null);
    setAiCandidate(null);
  }, [dimension, groupKey]);

  const handleSuggestAi = async (taskId: 'genreClassify' | 'metadataCorrection') => {
    if (selected.size === 0 || aiBusy !== 'idle') return;
    const rows = Array.from(selected.values());
    const sample = rows[0];
    const ids = rows.map((r) => r.id);
    setAiBusy(taskId);
    setAiCandidate(null);
    try {
      const input =
        taskId === 'genreClassify'
          ? {
              artistName: sample.artistName,
              trackName: sample.trackName,
              albumName: sample.albumName ?? undefined,
              existingMainGenre: sample.mainGenre ?? undefined,
              existingSubGenre: sample.subGenre ?? undefined,
            }
          : {
              entityType: 'normalized_scrobble',
              entityId: sample.id,
              currentMetadata: {
                trackName: sample.trackName,
                artistName: sample.artistName,
                albumName: sample.albumName,
                mainGenre: sample.mainGenre,
                subGenre: sample.subGenre,
                releaseYear: sample.releaseYear,
              },
            };

      const res = await api.runAiTask(taskId, {
        input,
        targetScrobbleIds: ids,
        entityType: 'normalized_scrobble',
        entityId: sample.id,
        currentMetadata: {
          trackName: sample.trackName,
          artistName: sample.artistName,
          albumName: sample.albumName,
          mainGenre: sample.mainGenre,
          subGenre: sample.subGenre,
          releaseYear: sample.releaseYear,
        },
      });

      if (res.candidate) {
        setAiCandidate(res.candidate);
      } else {
        onNotify('AI returned no metadata changes to review.');
      }
    } catch (err) {
      onNotify(
        err instanceof Error ? err.message : 'Could not request AI metadata suggestion.',
        'error'
      );
    } finally {
      setAiBusy('idle');
    }
  };

  const handleApproveAiCandidate = async () => {
    if (!aiCandidate || aiBusy !== 'idle') return;
    setAiBusy('approve');
    try {
      let updatedCount = 0;
      if (aiCandidate.status === 'validated' || aiCandidate.status === 'proposed') {
        try {
          const res = await api.approveAiCandidate(aiCandidate.id);
          updatedCount = res.updated;
        } catch (approveErr) {
          const status = (approveErr as { status?: number })?.status;
          // Fall back only when Neon candidate persistence is unavailable (503) or candidate wasn't persisted (404).
          if (status === 503 || status === 404) {
            const res = await api.updateScrobblesMetadata(
              aiCandidate.targetScrobbleIds,
              aiCandidate.proposedChanges
            );
            updatedCount = res.updated;
          } else {
            throw approveErr;
          }
        }
      }
      onNotify(`Applied approved AI suggestion to ${updatedCount.toLocaleString()} plays.`);
      setAiCandidate(null);
      setSelected(new Map());
      setReloadToken((n) => n + 1);
      onDataChanged();
    } catch (err) {
      onNotify(
        err instanceof Error ? err.message : 'Could not apply AI suggestion.',
        'error'
      );
    } finally {
      setAiBusy('idle');
    }
  };

  const handleRejectAiCandidate = async () => {
    if (!aiCandidate || aiBusy !== 'idle') return;
    setAiBusy('reject');
    try {
      await api.rejectAiCandidate(aiCandidate.id).catch(() => {});
      setAiCandidate(null);
      onNotify('Dismissed AI suggestion. No plays were changed.');
    } finally {
      setAiBusy('idle');
    }
  };

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError(null);
    api
      .getScrobbles({
        page,
        pageSize,
        sortBy,
        sortDir,
        timeScope: {
          preset: timeScope.preset,
          startDate: timeScope.startDate,
          endDate: timeScope.endDate,
          timeZone,
        },
        dimension,
        value: groupKey,
      })
      .then((res) => {
        if (!active) return;
        setResult(res);
        if (res.page !== page) setPage(res.page);
        setSelected((prev) => {
          if (prev.size === 0) return prev;
          let changed = false;
          const next = new Map(prev);
          for (const item of res.items) {
            if (next.has(item.id)) {
              next.set(item.id, item);
              changed = true;
            }
          }
          return changed ? next : prev;
        });
        setLoading(false);
      })
      .catch((err) => {
        if (!active) return;
        setError(err instanceof Error ? err.message : 'Could not load this listening detail.');
        setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [page, pageSize, sortBy, sortDir, dimension, groupKey, timeScope.preset, timeScope.startDate, timeScope.endDate, timeZone, retryToken, reloadToken]);

  useEffect(() => {
    const previousOverflow = document.body.style.overflow;
    restoreRef.current = document.activeElement;
    document.body.style.overflow = 'hidden';
    closeRef.current?.focus();

    const onKeyDown = (e: KeyboardEvent) => {
      // A stacked confirmation or edit dialog handles its own Escape and focus trap.
      if (subDialogRef.current) return;
      if (e.key === 'Escape') {
        e.preventDefault();
        onCloseRef.current();
        return;
      }
      if (e.key !== 'Tab' || !panelRef.current) return;
      const focusables = Array.from(
        panelRef.current.querySelectorAll<HTMLElement>(FOCUSABLE)
      ).filter((el) => el.offsetParent !== null || el === document.activeElement);
      if (focusables.length === 0) return;
      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    };

    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('keydown', onKeyDown);
      document.body.style.overflow = previousOverflow;
      const restore = restoreRef.current;
      if (restore instanceof HTMLElement && document.contains(restore)) restore.focus();
    };
  }, []);

  const pageIds = result?.items.map((row) => row.id) ?? [];
  const allPageSelected = pageIds.length > 0 && pageIds.every((id) => selected.has(id));
  const somePageSelected = pageIds.some((id) => selected.has(id));

  useEffect(() => {
    if (headerCheckboxRef.current) {
      headerCheckboxRef.current.indeterminate = somePageSelected && !allPageSelected;
    }
  }, [somePageSelected, allPageSelected]);

  const handleSort = (column: ScrobbleSortColumn) => {
    setPage(1);
    if (sortBy === column) {
      setSortDir((d) => (d === 'asc' ? 'desc' : 'asc'));
    } else {
      setSortBy(column);
      setSortDir(column === 'timestamp' ? 'desc' : 'asc');
    }
  };

  const handlePageSize = (value: string) => {
    setPageSize(value === 'all' ? 'all' : (Number(value) as 10 | 15 | 30 | 50));
    setPage(1);
  };

  const toggleRow = (row: NormalizedScrobble) => {
    setSelected((prev) => {
      const next = new Map(prev);
      if (next.has(row.id)) {
        next.delete(row.id);
      } else {
        next.set(row.id, row);
      }
      return next;
    });
  };

  const togglePage = () => {
    if (!result || result.items.length === 0) return;
    setSelected((prev) => {
      const next = new Map(prev);
      if (allPageSelected) {
        for (const row of result.items) next.delete(row.id);
      } else {
        for (const row of result.items) next.set(row.id, row);
      }
      return next;
    });
  };

  const clearSelection = () => setSelected(new Map());

  const handleCopy = async () => {
    if (selected.size === 0) return;
    const rows = Array.from(selected.values());
    const columns = [
      'id',
      'trackName',
      'artistName',
      'albumName',
      'mainGenre',
      'subGenre',
      'metadataStatus',
    ] as const;
    let text: string;
    if (rows.length === 1) {
      const row = rows[0];
      text = JSON.stringify(
        {
          id: row.id,
          trackName: row.trackName,
          artistName: row.artistName,
          albumName: row.albumName ?? null,
          mainGenre: row.mainGenre ?? null,
          subGenre: row.subGenre ?? null,
          metadataStatus: row.metadataStatus,
        },
        null,
        2
      );
    } else {
      const lines = [columns.join('\t')];
      for (const row of rows) {
        lines.push(columns.map((col) => cleanTsvValue(String(row[col] ?? ''))).join('\t'));
      }
      text = lines.join('\n');
    }
    const okMessage = `Copied metadata for ${rows.length} ${rows.length === 1 ? 'scrobble' : 'scrobbles'}.`;
    try {
      if (!navigator.clipboard || typeof navigator.clipboard.writeText !== 'function') {
        throw new Error('Clipboard API unavailable');
      }
      await navigator.clipboard.writeText(text);
      setAnnouncement(okMessage);
      onNotify(okMessage);
    } catch {
      const errMessage =
        'Could not copy metadata: the browser blocked clipboard access. Allow clipboard permission and try again.';
      setAnnouncement(errMessage);
      onNotify(errMessage, 'error');
    }
  };

  const closeSubDialog = () => {
    if (busy) return;
    setDeleteError(null);
    setEditError(null);
    setPasteError(null);
    setPasteNotice(null);
    setSubDialog(null);
  };

  const applyPastedMetadata = (raw: string, source: 'clipboard' | 'manual'): boolean => {
    const parsed = parsePastedMetadata(raw);
    if (!parsed.ok) {
      setPasteText(raw);
      setPasteError(parsed.error);
      setSubDialog('paste');
      return false;
    }
    const notice =
      parsed.rowCount > 1
        ? `Loaded ${parsed.filledCount} ${parsed.filledCount === 1 ? 'field' : 'fields'} from the first of ${parsed.rowCount} copied rows. Clear any field you want to keep unchanged before saving.`
        : `Loaded ${parsed.filledCount} ${parsed.filledCount === 1 ? 'field' : 'fields'} from ${
            source === 'clipboard' ? 'clipboard' : 'pasted metadata'
          }. Clear any field you want to keep unchanged before saving.`;
    setEditFields(parsed.fields);
    setEditError(null);
    setPasteError(null);
    setPasteText('');
    setPasteNotice(notice);
    setSubDialog('edit');
    setAnnouncement(notice);
    return true;
  };

  const handlePaste = async () => {
    if (selected.size === 0) return;
    setPasteError(null);
    try {
      if (!navigator.clipboard || typeof navigator.clipboard.readText !== 'function') {
        throw new Error('Clipboard API unavailable');
      }
      const text = await navigator.clipboard.readText();
      applyPastedMetadata(text, 'clipboard');
    } catch {
      setPasteText('');
      setPasteError(
        'Browser blocked automatic clipboard reading. Paste your copied JSON or TSV metadata below.'
      );
      setSubDialog('paste');
    }
  };

  const handlePasteSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    applyPastedMetadata(pasteText, 'manual');
  };

  const openDelete = () => {
    setDeleteError(null);
    setSubDialog('delete');
  };

  const handleDelete = async () => {
    if (selected.size === 0) return;
    const ids = Array.from(selected.keys());
    setBusy(true);
    setDeleteError(null);
    try {
      const res = await api.deleteScrobbles(ids);
      setSelected((prev) => {
        const next = new Map(prev);
        for (const id of ids) next.delete(id);
        return next;
      });
      setSubDialog(null);
      const message = `Deleted ${res.deleted.toLocaleString()} ${
        res.deleted === 1 ? 'scrobble' : 'scrobbles'
      }.`;
      setAnnouncement(message);
      onNotify(message);
      setReloadToken((n) => n + 1);
      onDataChanged();
    } catch (err) {
      setDeleteError(
        err instanceof Error
          ? err.message
          : 'Could not delete the selected scrobbles. Nothing was removed.'
      );
    } finally {
      setBusy(false);
    }
  };

  const openEdit = () => {
    setEditError(null);
    setPasteNotice(null);
    setEditFields(EMPTY_EDIT_FIELDS);
    setSubDialog('edit');
  };

  const handleEditSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (selected.size === 0) return;
    const patch: ScrobbleMetadataPatch = {};
    for (const field of METADATA_FIELDS) {
      const value = editFields[field.key].trim();
      if (value) patch[field.key] = value;
    }
    if (Object.keys(patch).length === 0) {
      setEditError('Enter at least one field to update. Empty fields keep the current value.');
      return;
    }
    const ids = Array.from(selected.keys());
    setBusy(true);
    setEditError(null);
    try {
      const res = await api.updateScrobblesMetadata(ids, patch);
      setSelected((prev) => {
        if (prev.size === 0) return prev;
        const next = new Map(prev);
        for (const [id, row] of next) {
          const updatedRow: NormalizedScrobble = { ...row, metadataStatus: 'Available' };
          if (patch.trackName) updatedRow.trackName = patch.trackName;
          if (patch.artistName) updatedRow.artistName = patch.artistName;
          if (patch.albumName) updatedRow.albumName = patch.albumName;
          if (patch.mainGenre) updatedRow.mainGenre = patch.mainGenre;
          if (patch.subGenre) updatedRow.subGenre = patch.subGenre;
          next.set(id, updatedRow);
        }
        return next;
      });
      setSubDialog(null);
      setPasteNotice(null);
      const message = `Updated metadata for ${res.updated.toLocaleString()} ${
        res.updated === 1 ? 'scrobble' : 'scrobbles'
      }.`;
      setAnnouncement(message);
      onNotify(message);
      setReloadToken((n) => n + 1);
      onDataChanged();
    } catch (err) {
      setEditError(
        err instanceof Error
          ? err.message
          : 'Could not update the selected scrobbles. Nothing was changed.'
      );
    } finally {
      setBusy(false);
    }
  };

  const selectedCount = selected.size;

  const content = (
    <div
      className="fixed inset-0 z-[60] flex items-end justify-center md:items-center md:p-6 bg-ink/50"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        className="relative w-full md:w-[min(1280px,100%)] h-[92dvh] md:h-[88dvh] flex flex-col bg-surface border-t md:border border-border-strong nc-notch shadow-[var(--shadow-float)]"
      >
        <span className="sr-only" role="status" aria-live="polite">
          {announcement}
        </span>
        <header className="shrink-0 px-4 md:px-6 py-4 border-b-2 border-ink flex items-start justify-between gap-4">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2 font-mono text-[11px] leading-[14px] text-ink-muted">
              <span className="text-accent font-semibold">Listening history detail</span>
              <span aria-hidden="true">·</span>
              <span>{dimensionLabel}</span>
            </div>
            <h2
              id={titleId}
              className="mt-1.5 font-display text-[24px] leading-[28px] md:text-[32px] md:leading-[34px] font-bold tracking-[-0.03em] text-ink break-words"
            >
              {groupLabel}
            </h2>
            <p className="mt-1.5 font-mono text-[11px] leading-[16px] text-ink-muted tabular-nums">
              {result ? `${result.total.toLocaleString()} plays` : 'Loading plays'} · {scopeLabel} · {timeZone}
            </p>
          </div>
          <button
            ref={closeRef}
            type="button"
            onClick={onClose}
            aria-label="Close listening detail"
            className="inline-flex items-center justify-center w-11 h-11 shrink-0 border border-border-strong rounded-[2px] bg-surface text-ink hover:bg-surface-muted cursor-pointer"
          >
            <X className="w-4 h-4" aria-hidden="true" />
          </button>
        </header>

        <div className="shrink-0 px-4 md:px-6 py-3 border-b border-border flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <span className="font-mono text-[11px] text-ink-muted whitespace-nowrap">Rows</span>
            <Segmented
              ariaLabel="Rows per page"
              value={String(pageSize)}
              onChange={handlePageSize}
              options={PAGE_SIZE_OPTIONS}
            />
          </div>
          <span className="font-mono text-[11px] text-ink-muted tabular-nums" aria-live="polite">
            {loading
              ? 'Loading…'
              : result
              ? `Sorted by ${(SORT_COLUMNS.find((c) => c.id === sortBy)?.label || sortBy).toLowerCase()} ${
                  sortDir === 'asc' ? 'ascending' : 'descending'
                }`
              : ''}
          </span>
        </div>

        {selectedCount > 0 && (
          <div
            role="region"
            aria-label="Bulk actions"
            className="shrink-0 px-4 md:px-6 py-2 border-b border-border bg-accent-soft flex flex-wrap items-center gap-x-3 gap-y-2"
          >
            <span className="font-mono text-[11px] leading-[16px] text-ink font-semibold tabular-nums">
              {selectedCount.toLocaleString()} selected
            </span>
            <button
              type="button"
              onClick={clearSelection}
              className="min-h-11 md:min-h-9 px-2 text-[12px] leading-[16px] text-ink-muted hover:text-ink underline underline-offset-2 cursor-pointer"
            >
              Clear selection
            </button>
            <div className="ml-auto flex flex-wrap items-center gap-2">
              <Button variant="secondary" size="sm" iconLeft={<Copy />} onClick={() => { void handleCopy(); }}>
                Copy metadata
              </Button>
              <Button variant="secondary" size="sm" iconLeft={<ClipboardPaste />} onClick={() => { void handlePaste(); }}>
                Paste metadata
              </Button>
              <Button
                variant="secondary"
                size="sm"
                loading={aiBusy === 'genreClassify'}
                disabled={aiBusy !== 'idle'}
                iconLeft={aiBusy !== 'genreClassify' ? <Sparkles /> : undefined}
                onClick={() => { void handleSuggestAi('genreClassify'); }}
              >
                Suggest genre
              </Button>
              <Button
                variant="secondary"
                size="sm"
                loading={aiBusy === 'metadataCorrection'}
                disabled={aiBusy !== 'idle'}
                iconLeft={aiBusy !== 'metadataCorrection' ? <Sparkles /> : undefined}
                onClick={() => { void handleSuggestAi('metadataCorrection'); }}
              >
                Suggest fix
              </Button>
              <Button variant="secondary" size="sm" iconLeft={<Pencil />} onClick={openEdit}>
                Add or edit metadata
              </Button>
              <Button variant="danger" size="sm" iconLeft={<Trash2 />} onClick={openDelete}>
                Delete
              </Button>
            </div>
          </div>
        )}

        {aiCandidate && (
          <div
            role="region"
            aria-label="AI metadata suggestion"
            className="shrink-0 px-4 md:px-6 py-3 border-b border-border bg-paper flex flex-wrap items-start justify-between gap-3"
          >
            <div className="min-w-0 flex-1 space-y-1">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-mono text-[11px] uppercase tracking-[0.06em] text-ink-muted">
                  AI suggestion ({aiCandidate.taskId})
                </span>
                <StatusBadge
                  tone={aiCandidate.confidence >= 0.75 ? 'success' : 'neutral'}
                  label={`${Math.round(aiCandidate.confidence * 100)}% confidence`}
                />
                <span className="font-mono text-[11px] text-ink-muted">
                  Requires approval · {aiCandidate.targetScrobbleIds.length} plays
                </span>
              </div>
              <div className="font-mono text-[12px] text-ink break-words">
                {Object.entries(aiCandidate.proposedChanges)
                  .map(([k, v]) => `${k}: ${String(v)}`)
                  .join(' · ')}
              </div>
              {aiCandidate.reasoning && (
                <p className="text-[12px] text-ink-muted">{aiCandidate.reasoning}</p>
              )}
              {aiCandidate.evidence.length > 0 && (
                <p className="text-[11px] font-mono text-ink-muted">
                  Evidence: {aiCandidate.evidence.join('; ')}
                </p>
              )}
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <Button
                variant="secondary"
                size="sm"
                loading={aiBusy === 'approve'}
                disabled={aiBusy !== 'idle'}
                iconLeft={aiBusy !== 'approve' ? <Check /> : undefined}
                onClick={() => { void handleApproveAiCandidate(); }}
              >
                Approve &amp; apply
              </Button>
              <Button
                variant="danger"
                size="sm"
                disabled={aiBusy !== 'idle'}
                iconLeft={<X />}
                onClick={() => { void handleRejectAiCandidate(); }}
              >
                Reject
              </Button>
            </div>
          </div>
        )}

        <div className="flex-1 min-h-0 overflow-auto" aria-busy={loading || undefined}>
          {error ? (
            <div className="p-6 md:p-8" role="alert">
              <div className="flex items-start gap-3 max-w-xl">
                <AlertCircle className="w-5 h-5 text-danger shrink-0 mt-0.5" aria-hidden="true" />
                <div>
                  <p className="text-[13px] leading-[19px] text-ink font-medium">
                    Listening detail could not be loaded.
                  </p>
                  <p className="mt-1 text-[12px] leading-[17px] text-ink-muted">{error}</p>
                  <Button
                    variant="secondary"
                    size="sm"
                    className="mt-4"
                    iconLeft={<RefreshCw />}
                    onClick={() => setRetryToken((n) => n + 1)}
                  >
                    Try again
                  </Button>
                </div>
              </div>
            </div>
          ) : loading && !result ? (
            <div className="p-4 md:p-6 space-y-3" aria-label="Loading listening detail">
              {Array.from({ length: 8 }).map((_, i) => (
                <div key={i} className="h-11 bg-surface-sunken animate-pulse" aria-hidden="true" />
              ))}
            </div>
          ) : result && result.total === 0 ? (
            <div className="p-6 md:p-8">
              <p className="font-mono text-[11px] text-accent">00 / No plays</p>
              <p className="mt-2 text-[14px] leading-[21px] text-ink">
                No plays match this group in {scopeLabel.toLowerCase()}.
              </p>
            </div>
          ) : result ? (
            <div className="nc-table-scroll min-w-full" tabIndex={0} aria-label={`Listening detail table for ${groupLabel}`}>
              <table className="w-full min-w-[1040px] border-collapse text-left text-[13px] leading-[18px]">
                <thead className="sticky top-0 z-10 bg-surface-muted border-b border-border-strong text-[12px] font-medium text-ink-muted">
                  <tr>
                    <th className="w-12 h-11 md:h-10 px-2 md:px-3 font-medium">
                      <label className="inline-flex items-center justify-center w-11 h-11 md:w-9 md:h-9 cursor-pointer">
                        <input
                          ref={headerCheckboxRef}
                          type="checkbox"
                          checked={allPageSelected}
                          onChange={togglePage}
                          disabled={loading || result.items.length === 0}
                          aria-label={
                            allPageSelected
                              ? 'Deselect all rows on this page'
                              : 'Select all rows on this page'
                          }
                          className="w-4 h-4 cursor-pointer accent-[var(--color-accent)] disabled:cursor-not-allowed"
                        />
                      </label>
                    </th>
                    <th className="w-12 h-11 md:h-10 px-3 md:px-4 font-medium">
                      <span className="sr-only">Row number</span>
                      <span aria-hidden="true" className="font-mono text-[11px]">#</span>
                    </th>
                    {SORT_COLUMNS.map((col) => {
                      const active = sortBy === col.id;
                      return (
                        <th
                          key={col.id}
                          className="p-0 whitespace-nowrap"
                          aria-sort={active ? (sortDir === 'asc' ? 'ascending' : 'descending') : 'none'}
                        >
                          <button
                            type="button"
                            onClick={() => handleSort(col.id)}
                            className={`inline-flex items-center gap-1 h-11 md:h-10 px-3 text-left text-[12px] cursor-pointer select-none whitespace-nowrap ${
                              active ? 'text-ink font-semibold' : 'text-ink-muted hover:text-ink'
                            }`}
                          >
                            <span>{col.label}</span>
                            {active ? (
                              sortDir === 'asc' ? (
                                <ArrowUp className="w-3 h-3 shrink-0" strokeWidth={2.5} aria-hidden="true" />
                              ) : (
                                <ArrowDown className="w-3 h-3 shrink-0" strokeWidth={2.5} aria-hidden="true" />
                              )
                            ) : (
                              <ArrowUpDown className="w-3 h-3 shrink-0 opacity-60" aria-hidden="true" />
                            )}
                          </button>
                        </th>
                      );
                    })}
                  </tr>
                </thead>
                <tbody className={loading ? 'opacity-60 transition-opacity' : ''}>
                  {result.items.map((row, rowIdx) => {
                    const dt = splitDateTime(row.listenedAtUtc);
                    const isSelected = selected.has(row.id);
                    return (
                      <tr
                        key={row.id}
                        className={`border-b border-border align-top ${
                          isSelected ? 'bg-accent-soft/40' : 'hover:bg-surface-muted'
                        }`}
                      >
                        <td className="py-1.5 px-2 md:px-3 align-middle">
                          <label className="inline-flex items-center justify-center w-11 h-11 md:w-9 md:h-9 cursor-pointer">
                            <input
                              type="checkbox"
                              checked={isSelected}
                              onChange={() => toggleRow(row)}
                              aria-label={`Select ${row.trackName} by ${row.artistName} on ${dt.date} ${dt.time}`}
                              className="w-4 h-4 cursor-pointer accent-[var(--color-accent)]"
                            />
                          </label>
                        </td>
                        <td className="py-3 px-3 md:px-4 font-mono text-[11px] text-ink-muted tabular-nums">
                          {String(
                            (result.pageSize === 'all' ? 0 : (result.page - 1) * result.pageSize) +
                              rowIdx +
                              1
                          ).padStart(2, '0')}
                        </td>
                        <td
                          className="py-3 px-3 whitespace-nowrap align-top"
                          title={formatListenBrainzTooltip(row.listenedAtUtc, row.originalTimestamp)}
                        >
                          <div className="font-mono text-[12px] leading-[16px] text-ink tabular-nums">{dt.time}</div>
                          <div className="font-mono text-[11px] leading-[15px] text-ink-muted tabular-nums">{dt.date}</div>
                        </td>
                        <td className="py-3 px-3 max-w-[260px]">
                          <div className="flex items-center gap-3 min-w-0">
                            <TrackArtwork url={row.coverArtUrl} />
                            <span className="text-[13px] leading-[18px] font-medium text-ink break-words">
                              {row.trackName}
                            </span>
                          </div>
                        </td>
                        <td className="py-3 px-3 text-ink max-w-[200px] break-words">{row.artistName}</td>
                        <td className="py-3 px-3 text-ink-muted max-w-[220px] break-words">
                          {row.albumName || 'Unavailable'}
                        </td>
                        <td className="py-3 px-3 max-w-[200px]">
                          <div className="text-[12px] leading-[17px] text-ink break-words">
                            {row.mainGenre || 'Unavailable'}
                          </div>
                          <div className="mt-0.5 font-mono text-[11px] leading-[15px] text-ink-muted break-words">
                            {row.subGenre || '—'}
                          </div>
                        </td>
                        <td className="py-3 px-3 whitespace-nowrap">
                          <StatusBadge tone={metadataTone(row.metadataStatus)} label={row.metadataStatus} />
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          ) : null}
        </div>

        {result && result.total > 0 && (
          <footer className="shrink-0 px-4 md:px-6 py-3 border-t border-border flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3">
            <span className="font-mono text-[11px] text-ink-muted tabular-nums text-center lg:text-left">
              Showing{' '}
              {(result.pageSize === 'all' ? 0 : (result.page - 1) * result.pageSize) + 1}–
              {result.pageSize === 'all'
                ? result.total.toLocaleString()
                : Math.min(result.page * result.pageSize, result.total).toLocaleString()}{' '}
              of {result.total.toLocaleString()} · Page {result.page} / {result.totalPages}
            </span>

            <div className="flex items-center justify-between lg:justify-end gap-3">
              <nav
                aria-label="Listening detail pagination"
                className="inline-flex flex-wrap items-center justify-center gap-1"
              >
                <button
                  type="button"
                  onClick={() => setPage((p) => Math.max(1, p - 1))}
                  disabled={result.page <= 1}
                  aria-label="Previous page"
                  className="inline-flex items-center justify-center w-11 h-11 md:w-9 md:h-9 border border-border-strong rounded-[2px] bg-surface text-ink hover:bg-surface-muted disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer"
                >
                  <ChevronLeft className="w-4 h-4" aria-hidden="true" />
                </button>

                {buildPageNumbers(result.page, result.totalPages).map((entry, idx) =>
                  entry === 'ellipsis' ? (
                    <span
                      key={`e-${idx}`}
                      className="hidden sm:inline-flex items-center justify-center h-11 md:h-9 px-1 text-[12px] text-ink-muted select-none"
                    >
                      …
                    </span>
                  ) : (
                    <button
                      key={entry}
                      type="button"
                      onClick={() => setPage(entry)}
                      aria-current={result.page === entry ? 'page' : undefined}
                      className={`hidden sm:inline-flex items-center justify-center min-w-11 h-11 md:min-w-9 md:h-9 px-2 border rounded-[2px] text-[12px] font-mono tabular-nums cursor-pointer ${
                        result.page === entry
                          ? 'bg-accent-soft border-accent text-ink font-semibold'
                          : 'bg-surface border-border-strong text-ink-muted hover:text-ink hover:bg-surface-muted'
                      }`}
                    >
                      {entry}
                    </button>
                  )
                )}

                <button
                  type="button"
                  onClick={() => setPage((p) => Math.min(result.totalPages, p + 1))}
                  disabled={result.page >= result.totalPages}
                  aria-label="Next page"
                  className="inline-flex items-center justify-center w-11 h-11 md:w-9 md:h-9 border border-border-strong rounded-[2px] bg-surface text-ink hover:bg-surface-muted disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer"
                >
                  <ChevronRight className="w-4 h-4" aria-hidden="true" />
                </button>
              </nav>

              <Button variant="secondary" size="sm" iconLeft={<X />} onClick={onClose}>
                Close
              </Button>
            </div>
          </footer>
        )}

        {(!result || result.total === 0) && (
          <footer className="shrink-0 px-4 md:px-6 py-3 border-t border-border flex justify-end">
            <Button variant="secondary" size="sm" iconLeft={<X />} onClick={onClose}>
              Close
            </Button>
          </footer>
        )}
      </div>
    </div>
  );

  if (typeof document === 'undefined') return null;
  return createPortal(
    <>
      {content}
      {subDialog === 'delete' &&
        createPortal(
          <Dialog
            open
            title={`Delete ${selectedCount.toLocaleString()} ${
              selectedCount === 1 ? 'scrobble' : 'scrobbles'
            }?`}
            description="This action cannot be undone."
            onClose={closeSubDialog}
            overlayClassName="z-[70]"
            footer={
              <>
                <Button variant="secondary" data-autofocus onClick={closeSubDialog} disabled={busy}>
                  Cancel
                </Button>
                <Button variant="danger" loading={busy} onClick={() => { void handleDelete(); }}>
                  Delete
                </Button>
              </>
            }
          >
            {deleteError && (
              <div
                role="alert"
                className="flex items-start gap-2 border border-danger/40 bg-surface-muted p-3 text-[12px] leading-[18px] text-ink"
              >
                <AlertCircle className="w-4 h-4 text-danger shrink-0 mt-0.5" aria-hidden="true" />
                <span>{deleteError}</span>
              </div>
            )}
          </Dialog>,
          document.body
        )}
      {subDialog === 'paste' &&
        createPortal(
          <Dialog
            open
            title={`Paste metadata for ${selectedCount.toLocaleString()} ${
              selectedCount === 1 ? 'scrobble' : 'scrobbles'
            }`}
            description="Paste JSON or TSV copied with Copy metadata. Only track, artist, album, main genre, and sub genre are loaded for review before saving."
            onClose={closeSubDialog}
            overlayClassName="z-[70]"
            widthClass="max-w-lg"
            footer={
              <>
                <Button variant="secondary" onClick={closeSubDialog} disabled={busy}>
                  Cancel
                </Button>
                <Button type="submit" form={pasteFormId} variant="primary" disabled={busy}>
                  Review & apply
                </Button>
              </>
            }
          >
            <form id={pasteFormId} onSubmit={handlePasteSubmit} className="space-y-4" noValidate>
              <Field label="Copied metadata (JSON or TSV)" htmlFor={`${titleId}-paste-input`}>
                <textarea
                  id={`${titleId}-paste-input`}
                  data-autofocus
                  rows={8}
                  value={pasteText}
                  onChange={(e) => {
                    setPasteText(e.target.value);
                    if (pasteError) setPasteError(null);
                  }}
                  placeholder={`{\n  "trackName": "Highway to Hell",\n  "artistName": "AC/DC",\n  "albumName": "Highway to Hell",\n  "mainGenre": "Rock",\n  "subGenre": "Hard Rock"\n}`}
                  disabled={busy}
                  className={`${inputClass} min-h-[168px] py-2.5 font-mono text-[12px] leading-[18px] resize-y`}
                />
              </Field>
              {pasteError && (
                <p
                  role="alert"
                  className="flex items-start gap-2 text-[12px] leading-[18px] text-danger"
                >
                  <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
                  <span>{pasteError}</span>
                </p>
              )}
            </form>
          </Dialog>,
          document.body
        )}
      {subDialog === 'edit' &&
        createPortal(
          <Dialog
            open
            title={`Edit metadata for ${selectedCount.toLocaleString()} ${
              selectedCount === 1 ? 'scrobble' : 'scrobbles'
            }`}
            description={`New values apply to all ${selectedCount.toLocaleString()} selected ${
              selectedCount === 1 ? 'scrobble' : 'scrobbles'
            }. Leave a field empty to keep its current value. Edited scrobbles are marked Available.`}
            onClose={closeSubDialog}
            overlayClassName="z-[70]"
            widthClass="max-w-lg"
            footer={
              <>
                <Button variant="secondary" onClick={closeSubDialog} disabled={busy}>
                  Cancel
                </Button>
                <Button type="submit" form={formId} variant="primary" loading={busy}>
                  Save metadata
                </Button>
              </>
            }
          >
            <form id={formId} onSubmit={handleEditSubmit} className="space-y-4" noValidate>
              {pasteNotice && (
                <div
                  role="status"
                  className="border border-accent/40 bg-accent-soft/60 px-3 py-2 text-[12px] leading-[17px] text-ink"
                >
                  {pasteNotice}
                </div>
              )}
              {METADATA_FIELDS.map((field, idx) => (
                <Field key={field.key} label={field.label} htmlFor={`${titleId}-${field.key}`}>
                  <input
                    id={`${titleId}-${field.key}`}
                    data-autofocus={idx === 0 ? true : undefined}
                    type="text"
                    maxLength={field.maxLength}
                    value={editFields[field.key]}
                    onChange={(e) =>
                      setEditFields((prev) => ({ ...prev, [field.key]: e.target.value }))
                    }
                    placeholder="Keep current value"
                    disabled={busy}
                    className={inputClass}
                  />
                </Field>
              ))}
              {editError && (
                <p
                  role="alert"
                  className="flex items-start gap-2 text-[12px] leading-[18px] text-danger"
                >
                  <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
                  <span>{editError}</span>
                </p>
              )}
            </form>
          </Dialog>,
          document.body
        )}
    </>,
    document.body
  );
};
