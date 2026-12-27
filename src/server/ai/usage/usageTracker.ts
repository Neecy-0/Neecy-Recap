/**
 * AI usage tracking.
 *
 * Records token counts, latency, provider, and task for each completed AI
 * request. No monetary budget is used; this is infrastructure usage accounting
 * only. Safe to call from multiple concurrent requests.
 */

export interface AiUsageRecord {
  taskId: string;
  providerId: string;
  modelId: string;
  inputTokens: number;
  outputTokens: number;
  latencyMs: number;
  timestamp: string;
}

export interface UsageSummary {
  totalRequests: number;
  totalInputTokens: number;
  totalOutputTokens: number;
  totalLatencyMs: number;
  byProvider: Record<string, { requests: number; inputTokens: number; outputTokens: number }>;
  byTask: Record<string, { requests: number; inputTokens: number; outputTokens: number }>;
  records: AiUsageRecord[];
}

export class UsageTracker {
  private readonly records: AiUsageRecord[] = [];

  /**
   * Records one completed AI request.
   * Kept to a bounded ring buffer so long-running processes do not grow unboundedly.
   */
  record(input: {
    taskId: string;
    providerId: string;
    modelId: string;
    inputTokens: number;
    outputTokens: number;
    latencyMs: number;
  }): void {
    const record: AiUsageRecord = {
      taskId: input.taskId,
      providerId: input.providerId,
      modelId: input.modelId,
      inputTokens: Math.max(0, input.inputTokens),
      outputTokens: Math.max(0, input.outputTokens),
      latencyMs: Math.max(0, input.latencyMs),
      timestamp: new Date().toISOString(),
    };
    const maxRecords = 10_000;
    if (this.records.length >= maxRecords) {
      this.records.shift();
    }
    this.records.push(record);
  }

  /** Returns a snapshot of all recorded usage. */
  summary(): UsageSummary {
    const byProvider: Record<string, { requests: number; inputTokens: number; outputTokens: number }> = {};
    const byTask: Record<string, { requests: number; inputTokens: number; outputTokens: number }> = {};

    let totalInputTokens = 0;
    let totalOutputTokens = 0;
    let totalLatencyMs = 0;

    for (const r of this.records) {
      totalInputTokens += r.inputTokens;
      totalOutputTokens += r.outputTokens;
      totalLatencyMs += r.latencyMs;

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