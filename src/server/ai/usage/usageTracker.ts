/**
 * AI usage tracking.
 *
 * Records token counts, latency, provider, cache hit, retry count, and task for
 * each AI request. No monetary budget is used; this is infrastructure usage
 * accounting only. Safe to call from multiple concurrent requests.
 */

export interface AiUsageRecord {
  requestId?: string;
  taskId: string;
  providerId: string;
  modelId: string;
  inputTokens: number;
  outputTokens: number;
  latencyMs: number;
  cacheHit: boolean;
  retryCount: number;
  status: 'completed' | 'cached' | 'failed';
  timestamp: string;
}

export interface UsageSummary {
  totalRequests: number;
  totalCacheHits: number;
  totalInputTokens: number;
  totalOutputTokens: number;
  totalLatencyMs: number;
  byProvider: Record<string, { requests: number; inputTokens: number; outputTokens: number }>;
  byTask: Record<string, { requests: number; inputTokens: number; outputTokens: number }>;
  records: AiUsageRecord[];
}

export type UsageSink = (record: AiUsageRecord) => void | Promise<void>;

export class UsageTracker {
  private readonly records: AiUsageRecord[] = [];
  private sink?: UsageSink;

  constructor(options: { sink?: UsageSink } = {}) {
    this.sink = options.sink;
  }

  public setSink(sink: UsageSink | undefined): void {
    this.sink = sink;
  }

  /**
   * Records one AI request attempt.
   * Kept to a bounded ring buffer so long-running processes do not grow unboundedly.
   */
  record(input: {
    requestId?: string;
    taskId: string;
    providerId: string;
    modelId: string;
    inputTokens: number;
    outputTokens: number;
    latencyMs: number;
    cacheHit?: boolean;
    retryCount?: number;
    status?: 'completed' | 'cached' | 'failed';
  }): void {
    const record: AiUsageRecord = {
      requestId: input.requestId,
      taskId: input.taskId,
      providerId: input.providerId,
      modelId: input.modelId,
      inputTokens: Math.max(0, input.inputTokens),
      outputTokens: Math.max(0, input.outputTokens),
      latencyMs: Math.max(0, input.latencyMs),
      cacheHit: input.cacheHit ?? input.providerId === 'cache',
      retryCount: Math.max(0, input.retryCount ?? 0),
      status: input.status ?? (input.providerId === 'cache' ? 'cached' : 'completed'),
      timestamp: new Date().toISOString(),
    };
    const maxRecords = 10_000;
    if (this.records.length >= maxRecords) {
      this.records.shift();
    }
    this.records.push(record);
    if (this.sink) {
      try {
        const res = this.sink(record);
        if (res && typeof (res as Promise<void>).catch === 'function') {
          (res as Promise<void>).catch(() => {});
        }
      } catch {
        // Usage persistence must never fail the caller's request.
      }
    }
  }

  /** Returns a snapshot of all recorded usage. */
  summary(): UsageSummary {
    const byProvider: Record<string, { requests: number; inputTokens: number; outputTokens: number }> = {};
    const byTask: Record<string, { requests: number; inputTokens: number; outputTokens: number }> = {};

    let totalInputTokens = 0;
    let totalOutputTokens = 0;
    let totalLatencyMs = 0;
    let totalCacheHits = 0;

    for (const r of this.records) {
      totalInputTokens += r.inputTokens;
      totalOutputTokens += r.outputTokens;
      totalLatencyMs += r.latencyMs;
      if (r.cacheHit) totalCacheHits++;

      const p = byProvider[r.providerId] ?? { requests: 0, inputTokens: 0, outputTokens: 0 };
      p.requests++;
      p.inputTokens += r.inputTokens;
      p.outputTokens += r.outputTokens;
      byProvider[r.providerId] = p;

      const t = byTask[r.taskId] ?? { requests: 0, inputTokens: 0, outputTokens: 0 };
      t.requests++;
      t.inputTokens += r.inputTokens;
      t.outputTokens += r.outputTokens;
      byTask[r.taskId] = t;
    }

    return {
      totalRequests: this.records.length,
      totalCacheHits,
      totalInputTokens,
      totalOutputTokens,
      totalLatencyMs,
      byProvider,
      byTask,
      records: [...this.records],
    };
  }

  /** Clears all recorded usage (mainly for tests). */
  reset(): void {
    this.records.length = 0;
  }
}