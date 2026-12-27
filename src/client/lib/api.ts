import type {
  AiCandidateStatus,
  AiJobSummary,
  AiMetadataCandidate,
  AiRunTaskResponse,
  AiStatusResponse,
  AiTaskId,
  AppSettings,
  BookletAvailablePeriodsResponse,
  BookletDocument,
  BookletGenerateRequest,
  ContinuityFlowDataset,
  ContinuityFlowRequest,
  DashboardSummary,
  DataQueryConfig,
  DataQueryResult,
  DataStatusSummary,
  DimensionKey,
  ListenBrainzSyncMode,
  PaginatedScrobblesResult,
  ScrobbleMetadataPatch,
  ScrobblePageSize,
  ScrobbleSortColumn,
  ScrobbleSortDirection,
  SyncCheckpoint,
  SyncJob,
  TimePreset,
  WorkspaceConfig,
} from '../../shared/types.ts';
import { getBrowserTimeZone } from './time.ts';

async function requestJson<T>(url: string, options?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    headers: { 'Content-Type': 'application/json', ...(options?.headers || {}) },
    ...options,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const msg = (data as { error?: string }).error || `Request failed (${res.status})`;
    const err = new Error(msg) as Error & { status?: number; data?: unknown };
    err.status = res.status;
    err.data = data;
    throw err;
  }
  return data as T;
}

export const api = {
  getDashboard(preset: TimePreset, startDate?: string, endDate?: string): Promise<DashboardSummary> {
    const params = new URLSearchParams({ preset, tz: getBrowserTimeZone() });
    if (startDate) params.set('startDate', startDate);
    if (endDate) params.set('endDate', endDate);
    return requestJson<DashboardSummary>(`/api/v1/dashboard?${params.toString()}`);
  },

  getBookletPeriods(): Promise<BookletAvailablePeriodsResponse> {
    return requestJson<BookletAvailablePeriodsResponse>('/api/v1/booklet/periods');
  },

  generateBooklet(payload: BookletGenerateRequest): Promise<BookletDocument> {
    return requestJson<BookletDocument>('/api/v1/booklet/generate', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  getScrobbles(params: {
    page: number;
    pageSize: ScrobblePageSize;
    sortBy: ScrobbleSortColumn;
    sortDir: ScrobbleSortDirection;
    timeScope?: {
      preset: TimePreset;
      startDate?: string;
      endDate?: string;
      timeZone?: string;
    };
    dimension?: DimensionKey;
    value?: string;
  }): Promise<PaginatedScrobblesResult> {
    const q = new URLSearchParams({
      page: String(params.page),
      pageSize: String(params.pageSize),
      sortBy: params.sortBy,
      sortDir: params.sortDir,
    });
    if (params.timeScope) {
      q.set('preset', params.timeScope.preset);
      if (params.timeScope.startDate) q.set('startDate', params.timeScope.startDate);
      if (params.timeScope.endDate) q.set('endDate', params.timeScope.endDate);
      q.set('tz', params.timeScope.timeZone || getBrowserTimeZone());
    }
    if (params.dimension && params.value !== undefined) {
      q.set('dimension', params.dimension);
      q.set('value', params.value);
    }
    return requestJson<PaginatedScrobblesResult>(`/api/v1/scrobbles?${q.toString()}`);
  },

  deleteScrobbles(ids: string[]): Promise<{ deleted: number; requested: number }> {
    return requestJson('/api/v1/scrobbles', {
      method: 'DELETE',
      body: JSON.stringify({ ids }),
    });
  },

  updateScrobblesMetadata(
    ids: string[],
    patch: ScrobbleMetadataPatch
  ): Promise<{ updated: number; requested: number }> {
    return requestJson('/api/v1/scrobbles', {
      method: 'PATCH',
      body: JSON.stringify({ ids, patch }),
    });
  },

  runQuery(config: DataQueryConfig): Promise<DataQueryResult> {
    return requestJson<DataQueryResult>('/api/v1/query', {
      method: 'POST',
      body: JSON.stringify({ ...config, timeZone: config.timeZone || getBrowserTimeZone() }),
    });
  },

  runContinuityFlow(request: ContinuityFlowRequest): Promise<ContinuityFlowDataset> {
    return requestJson<ContinuityFlowDataset>('/api/v1/continuity-flow', {
      method: 'POST',
      body: JSON.stringify({ ...request, timeZone: request.timeZone || getBrowserTimeZone() }),
    });
  },

  getDataStatus(): Promise<DataStatusSummary> {
    return requestJson<DataStatusSummary>('/api/v1/data-status');
  },

  syncListenBrainz(
    username: string,
    options: { mode?: ListenBrainzSyncMode; pageSize?: number; maxPages?: number } = {}
  ): Promise<{ job: SyncJob }> {
    return requestJson<{ job: SyncJob }>('/api/v1/scrobbles/sync', {
      method: 'POST',
      body: JSON.stringify({ username, ...options }),
    });
  },

  loadSampleArchive(): Promise<{ inserted: number; duplicates: number; errors: number; dataStatus: DataStatusSummary }> {
    return requestJson('/api/v1/scrobbles/sample', { method: 'POST' });
  },

  importScrobbles(format: 'csv' | 'json', content: string): Promise<{ inserted: number; duplicates: number; errors: number; dataStatus: DataStatusSummary }> {
    return requestJson('/api/v1/scrobbles/import', {
      method: 'POST',
      body: JSON.stringify({ format, content }),
    });
  },

  enrichMetadata(): Promise<{ job: SyncJob }> {
    return requestJson<{ job: SyncJob }>('/api/v1/scrobbles/enrich', { method: 'POST' });
  },

  reprocessRawScrobbles(
    options: { reprocessAll?: boolean; limit?: number } = {}
  ): Promise<{
    ok: boolean;
    processed: number;
    normalized: number;
    failed: number;
    dataStatus: DataStatusSummary;
  }> {
    return requestJson('/api/v1/scrobbles/reprocess', {
      method: 'POST',
      body: JSON.stringify(options),
    });
  },

  getJob(jobId: string): Promise<{ job: SyncJob }> {
    return requestJson<{ job: SyncJob }>(`/api/v1/jobs/${jobId}`);
  },

  getJobs(): Promise<{ jobs: SyncJob[] }> {
    return requestJson<{ jobs: SyncJob[] }>('/api/v1/jobs');
  },

  getSettings(): Promise<{ settings: AppSettings; activeCheckpoint: SyncCheckpoint | null }> {
    return requestJson<{ settings: AppSettings; activeCheckpoint: SyncCheckpoint | null }>('/api/v1/settings');
  },

  updateSettings(
    patch: Partial<AppSettings>
  ): Promise<{ settings: AppSettings; activeCheckpoint: SyncCheckpoint | null }> {
    return requestJson<{ settings: AppSettings; activeCheckpoint: SyncCheckpoint | null }>('/api/v1/settings', {
      method: 'PUT',
      body: JSON.stringify(patch),
    });
  },

  listWorkspaces(): Promise<{ workspaces: WorkspaceConfig[] }> {
    return requestJson<{ workspaces: WorkspaceConfig[] }>('/api/v1/workspaces');
  },

  createWorkspace(input: {
    id?: string;
    name: string;
    canvas?: Partial<WorkspaceConfig['canvas']>;
    blocks?: WorkspaceConfig['blocks'];
  }): Promise<{ workspace: WorkspaceConfig }> {
    return requestJson<{ workspace: WorkspaceConfig }>('/api/v1/workspaces', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  },

  getWorkspace(id: string): Promise<{ workspace: WorkspaceConfig }> {
    return requestJson<{ workspace: WorkspaceConfig }>(`/api/v1/workspaces/${id}`);
  },

  saveWorkspace(
    id: string,
    payload: {
      name: string;
      expectedVersion: number;
      canvas: WorkspaceConfig['canvas'];
      blocks: WorkspaceConfig['blocks'];
    }
  ): Promise<{ workspace: WorkspaceConfig }> {
    return requestJson<{ workspace: WorkspaceConfig }>(`/api/v1/workspaces/${id}`, {
      method: 'PUT',
      body: JSON.stringify(payload),
    });
  },

  deleteWorkspace(id: string): Promise<{ ok: boolean }> {
    return requestJson<{ ok: boolean }>(`/api/v1/workspaces/${id}`, {
      method: 'DELETE',
    });
  },

  getAiStatus(): Promise<AiStatusResponse> {
    return requestJson<AiStatusResponse>('/api/v1/ai/status');
  },

  runAiTask<Output = unknown>(
    taskId: AiTaskId,
    payload: {
      input: Record<string, unknown>;
      targetScrobbleIds?: string[];
      entityType?: 'normalized_scrobble' | 'track' | 'album' | 'artist';
      entityId?: string;
      currentMetadata?: Record<string, unknown>;
    }
  ): Promise<AiRunTaskResponse<Output>> {
    return requestJson<AiRunTaskResponse<Output>>(`/api/v1/ai/tasks/${taskId}/run`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  getAiJobs(): Promise<{ jobs: AiJobSummary[]; source: 'neon' | 'memory' }> {
    return requestJson<{ jobs: AiJobSummary[]; source: 'neon' | 'memory' }>('/api/v1/ai/jobs');
  },

  getAiCandidates(
    status?: AiCandidateStatus
  ): Promise<{ candidates: AiMetadataCandidate[]; source: 'neon' | 'memory' }> {
    const q = status ? `?status=${encodeURIComponent(status)}` : '';
    return requestJson<{ candidates: AiMetadataCandidate[]; source: 'neon' | 'memory' }>(
      `/api/v1/ai/candidates${q}`
    );
  },

  approveAiCandidate(
    id: string
  ): Promise<{ candidate: AiMetadataCandidate; updated: number }> {
    return requestJson<{ candidate: AiMetadataCandidate; updated: number }>(
      `/api/v1/ai/candidates/${encodeURIComponent(id)}/approve`,
      { method: 'POST' }
    );
  },

  rejectAiCandidate(id: string): Promise<{ candidate: AiMetadataCandidate }> {
    return requestJson<{ candidate: AiMetadataCandidate }>(
      `/api/v1/ai/candidates/${encodeURIComponent(id)}/reject`,
      { method: 'POST' }
    );
  },
};
