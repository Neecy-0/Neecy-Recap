import React, { useCallback, useEffect, useState } from 'react';
import { Check, Cpu, RefreshCw, X } from 'lucide-react';
import type {
  AiJobSummary,
  AiMetadataCandidate,
  AiStatusResponse,
} from '../../../shared/types.ts';
import { api } from '../../lib/api.ts';
import { Button } from '../ui/Button.tsx';
import { StatusBadge } from '../ui/StatusBadge.tsx';

function formatShortDateTime(iso: string): string {
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return iso;
  return new Intl.DateTimeFormat('en-GB', {
    day: '2-digit',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(dt);
}

interface AiSettingsSectionProps {
  onDataChanged: () => void;
  onNotify: (msg: string, tone?: 'info' | 'error') => void;
}

export const AiSettingsSection: React.FC<AiSettingsSectionProps> = ({
  onDataChanged,
  onNotify,
}) => {
  const [status, setStatus] = useState<AiStatusResponse | null>(null);
  const [jobs, setJobs] = useState<AiJobSummary[]>([]);
  const [candidates, setCandidates] = useState<AiMetadataCandidate[]>([]);
  const [loading, setLoading] = useState(true);
  const [busyCandidateId, setBusyCandidateId] = useState<string | null>(null);

  const loadAll = useCallback(async () => {
    setLoading(true);
    try {
      const [statusRes, jobsRes, candRes] = await Promise.all([
        api.getAiStatus(),
        api.getAiJobs(),
        api.getAiCandidates(),
      ]);
      setStatus(statusRes);
      setJobs(jobsRes.jobs);
      setCandidates(candRes.candidates);
    } catch {
      // Keep UI calm if AI routes fail transiently.
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const handleApprove = async (candidate: AiMetadataCandidate) => {
    setBusyCandidateId(candidate.id);
    try {
      const res = await api.approveAiCandidate(candidate.id);
      onNotify(`Applied AI suggestion to ${res.updated.toLocaleString()} plays.`);
      onDataChanged();
      await loadAll();
    } catch (err) {
      onNotify(
        err instanceof Error ? err.message : 'Could not apply AI suggestion.',
        'error'
      );
    } finally {
      setBusyCandidateId(null);
    }
  };

  const handleReject = async (candidate: AiMetadataCandidate) => {
    setBusyCandidateId(candidate.id);
    try {
      await api.rejectAiCandidate(candidate.id);
      onNotify('Dismissed AI metadata suggestion.');
      await loadAll();
    } catch (err) {
      onNotify(
        err instanceof Error ? err.message : 'Could not reject AI suggestion.',
        'error'
      );
    } finally {
      setBusyCandidateId(null);
    }
  };

  const pendingCandidates = candidates.filter(
    (c) => c.status === 'proposed' || c.status === 'validated'
  );

  return (
    <div className="mt-5 space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="max-w-2xl">
          <p className="text-[13px] leading-[19px] text-ink-muted">
            Provider credentials stay strictly on the server via Worker secrets or environment variables.
            AI never modifies scrobbles automatically; metadata suggestions always require manual approval.
          </p>
        </div>
        <Button
          variant="secondary"
          size="sm"
          loading={loading}
          iconLeft={!loading ? <RefreshCw /> : undefined}
          onClick={() => void loadAll()}
        >
          Refresh AI status
        </Button>
      </div>

      {status && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 lg:gap-8">
          <div className="space-y-3">
            <h3 className="font-display text-[17px] leading-[22px] font-semibold text-ink">
              Providers &amp; infrastructure
            </h3>
            <div className="bg-surface border border-border divide-y divide-border">
              {status.providers.map((p) => (
                <div key={p.id} className="px-4 py-3 flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <div className="flex items-center gap-2 text-[13px] font-medium text-ink">
                      <Cpu className="w-3.5 h-3.5 text-ink-muted shrink-0" aria-hidden="true" />
                      <span>{p.id}</span>
                    </div>
                    <div className="mt-0.5 font-mono text-[11px] text-ink-muted truncate">
                      {p.modelId}
                    </div>
                  </div>
                  <StatusBadge
                    tone={p.configured ? 'success' : 'neutral'}
                    label={p.configured ? 'Configured' : 'Not configured'}
                  />
                </div>
              ))}
            </div>
            <div className="font-mono text-[11px] leading-[18px] text-ink-muted tabular-nums space-y-0.5">
              <div>
                R2 Cache: {status.cacheConfigured ? 'Connected' : 'Off (no binding)'} · Queue:{' '}
                {status.queueConfigured ? 'Connected' : 'Off (sync mode)'}
              </div>
              <div>
                Usage ({status.usage.source}): {status.usage.totalRequests.toLocaleString()} req ·{' '}
                {status.usage.totalCacheHits.toLocaleString()} cache hits ·{' '}
                {status.usage.totalInputTokens.toLocaleString()} in /{' '}
                {status.usage.totalOutputTokens.toLocaleString()} out tokens
              </div>
            </div>
          </div>

          <div className="space-y-3 lg:border-l lg:border-border lg:pl-8">
            <h3 className="font-display text-[17px] leading-[22px] font-semibold text-ink">
              Task presets
            </h3>
            <div className="bg-surface border border-border divide-y divide-border">
              {status.presets.map((preset) => (
                <div key={preset.taskId} className="px-4 py-2.5 flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <div className="text-[13px] font-medium text-ink">{preset.taskId}</div>
                    <div className="font-mono text-[11px] text-ink-muted truncate">
                      {preset.providerId} · {preset.modelId}
                    </div>
                  </div>
                  <span className="font-mono text-[11px] text-ink-muted shrink-0">
                    p{preset.promptVersion} · s{preset.schemaVersion}
                  </span>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* Pending manual approval candidates */}
      <div className="space-y-3">
        <h3 className="font-display text-[17px] leading-[22px] font-semibold text-ink">
          Metadata suggestions awaiting review ({pendingCandidates.length})
        </h3>
        {pendingCandidates.length === 0 ? (
          <p className="text-[13px] text-ink-muted">
            No pending AI metadata suggestions. Run Suggest genre or Suggest fix from Data Explorer to review candidates here.
          </p>
        ) : (
          <div className="bg-surface border border-border divide-y divide-border">
            {pendingCandidates.map((cand) => (
              <div key={cand.id} className="px-4 py-3 flex flex-wrap items-start justify-between gap-3">
                <div className="min-w-0 flex-1 space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-[13px] font-medium text-ink">{cand.taskId}</span>
                    <StatusBadge
                      tone={cand.confidence >= 0.75 ? 'success' : 'neutral'}
                      label={`${Math.round(cand.confidence * 100)}% confidence`}
                    />
                    <span className="font-mono text-[11px] text-ink-muted">
                      {cand.targetScrobbleIds.length} plays
                    </span>
                  </div>
                  <div className="font-mono text-[12px] text-ink break-words">
                    {Object.entries(cand.proposedChanges)
                      .map(([k, v]) => `${k}: ${String(v)}`)
                      .join(' · ')}
                  </div>
                  {cand.reasoning && (
                    <div className="text-[12px] text-ink-muted">{cand.reasoning}</div>
                  )}
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <Button
                    variant="secondary"
                    size="sm"
                    loading={busyCandidateId === cand.id}
                    iconLeft={busyCandidateId !== cand.id ? <Check /> : undefined}
                    onClick={() => void handleApprove(cand)}
                  >
                    Approve &amp; apply
                  </Button>
                  <Button
                    variant="danger"
                    size="sm"
                    disabled={busyCandidateId === cand.id}
                    iconLeft={<X />}
                    onClick={() => void handleReject(cand)}
                  >
                    Reject
                  </Button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Recent AI jobs */}
      {jobs.length > 0 && (
        <div className="space-y-3">
          <h3 className="font-display text-[17px] leading-[22px] font-semibold text-ink">
            Recent AI jobs
          </h3>
          <div className="bg-surface border border-border divide-y divide-border">
            {jobs.slice(0, 8).map((j) => (
              <div key={j.id} className="px-4 py-2.5 flex flex-wrap items-center justify-between gap-2">
                <div className="min-w-0">
                  <div className="text-[13px] font-medium text-ink">
                    {j.taskId} · {j.status}
                  </div>
                  <div className="font-mono text-[11px] text-ink-muted">
                    {j.providerId || 'pending'} {j.modelId ? `· ${j.modelId}` : ''} ·{' '}
                    {formatShortDateTime(j.createdAt)}
                  </div>
                </div>
                {j.lastError && (
                  <span className="text-[12px] text-danger max-w-md truncate">{j.lastError}</span>
                )}
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
};
