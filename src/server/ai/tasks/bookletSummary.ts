/**
 * bookletSummary task: summarize booklet aggregated data into narrative text.
 *
 * Input:  { periodLabel, totals, topArtists, topTracks, topGenres, rhythm }
 * Output: { summary: string, highlights: string[] }
 *
 * Requires structuredOutput: true. Model ID comes from presets (not hardcoded here).
 * Tasks only import ports; they never access the database or know concrete providers.
 */

import type { AiTask } from '../ports/aiTask.ts';
import type { AiProviderCapabilities } from '../ports/aiProvider.ts';
import type { AiRuntime } from '../composition/createAiRuntime.ts';
import { runTask, runTaskBatch, type BatchResult } from '../application/aiService.ts';
import { validateTaskInput } from '../validation/validateTaskInput.ts';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface BookletSummaryInput {
  periodLabel: string;
  totals: { scrobbles: number; uniqueArtists: number; uniqueTracks: number; listeningDays: number };
  topArtists: Array<{ name: string; count: number; share: number; mainGenre?: string | null }>;
  topTracks: Array<{ name: string; artistName: string; count: number }>;
  topGenres: Array<{ name: string; count: number; share: number }>;
  rhythm?: { peakHour?: string | null; dominantDaypartLabel?: string | null } | null;
}

export interface BookletSummaryOutput {
  summary: string;
  highlights: string[];
}

// ---------------------------------------------------------------------------
// Input schema (encode/decode)
// ---------------------------------------------------------------------------

const bookletSummaryInputSchema = {
  encode(input: unknown): string {
    const record = input as Record<string, unknown>;
    return JSON.stringify({
      periodLabel: String(record.periodLabel ?? '').trim(),
      totals: record.totals ?? {},
      topArtists: record.topArtists ?? [],
      topTracks: record.topTracks ?? [],
      topGenres: record.topGenres ?? [],
      rhythm: record.rhythm ?? {},
    });
  },
  decode(input: unknown): unknown {
    const record = input as Record<string, unknown>;
    return {
      periodLabel: String(record.periodLabel ?? '').trim(),
      totals: record.totals ?? {},
      topArtists: Array.isArray(record.topArtists) ? record.topArtists : [],
      topTracks: Array.isArray(record.topTracks) ? record.topTracks : [],
      topGenres: Array.isArray(record.topGenres) ? record.topGenres : [],
      rhythm: record.rhythm ?? {},
    };
  },
};

// ---------------------------------------------------------------------------
// Output schema (parse)
// ---------------------------------------------------------------------------

const bookletSummaryOutputSchema = {
  parse(output: unknown): unknown {
    const record = output as Record<string, unknown>;
    const summary = String(record.summary ?? '').trim();
    if (!summary) {
      throw new Error('bookletSummary output missing summary');
    }
    const highlights = Array.isArray(record.highlights)
      ? record.highlights.map((h) => String(h ?? '').trim()).filter(Boolean)
      : [];
    return { summary, highlights };
  },
};

// ---------------------------------------------------------------------------
// Request limits and validation rules
// ---------------------------------------------------------------------------

const BOOKLET_SUMMARY_LIMITS = {
  maxInputTokens: 4096,
  maxOutputTokens: 1024,
  requestTimeoutMs: 30_000,
  retryLimit: 2,
  maxRequestSizeBytes: 16 * 1024,
};

const BOOKLET_SUMMARY_VALIDATION_RULES = {
  allowUnknownFields: false,
  requiredFields: ['periodLabel', 'totals'],
};

// ---------------------------------------------------------------------------
// AiTask implementation
// ---------------------------------------------------------------------------

export const bookletSummaryTask: AiTask<BookletSummaryInput, BookletSummaryOutput> = {
  id: 'bookletSummary',
  version: 1,
  promptVersion: 1,
  schemaVersion: 1,
  inputSchema: bookletSummaryInputSchema,
  outputSchema: bookletSummaryOutputSchema,
  modelConfig: {
    requiredCapabilities: {
      structuredOutput: true,
      streaming: false,
      supportsBatch: false,
    } as AiProviderCapabilities,
  },
  requiredCapabilities: {
    structuredOutput: true,
    streaming: false,
    supportsBatch: false,
  } as AiProviderCapabilities,
  requestLimits: BOOKLET_SUMMARY_LIMITS,
  validationRules: BOOKLET_SUMMARY_VALIDATION_RULES,
};

// ---------------------------------------------------------------------------
// Public API: run one input, run many inputs
// ---------------------------------------------------------------------------

/**
 * Summarizes one booklet's aggregated data. Validates input, calls the provider
 * through the fallback chain, validates output, caches the result, and tracks usage.
 */
export async function runBookletSummary(
  runtime: AiRuntime,
  input: BookletSummaryInput,
): Promise<{ output: BookletSummaryOutput; providerId: string; modelId: string; cached: boolean; inputTokens: number; outputTokens: number; latencyMs: number }> {
  const validation = validateTaskInput(input, bookletSummaryInputSchema, bookletSummaryTask.validationRules);
  if (!validation.ok) {
    const errors = validation.errors.map((e) => `bookletSummary: ${e}`).join('; ');
    throw new Error(errors);
  }

  return runTask<BookletSummaryInput, BookletSummaryOutput>(runtime, {
    taskId: 'bookletSummary',
    input,
    inputSchema: bookletSummaryInputSchema,
    outputSchema: bookletSummaryOutputSchema,
    taskVersion: 1,
    promptVersion: 1,
    schemaVersion: 1,
  }) as Promise<{ output: BookletSummaryOutput; providerId: string; modelId: string; cached: boolean; inputTokens: number; outputTokens: number; latencyMs: number }>;
}

/**
 * Summarizes many booklets in sequence. One provider request per input.
 * Budget exhaustion leaves remaining items pending.
 */
export async function runBookletSummaryBatch(
  runtime: AiRuntime,
  inputs: BookletSummaryInput[],
): Promise<BatchResult> {
  return runTaskBatch(runtime, {
    taskId: 'bookletSummary',
    inputs: inputs as unknown[],
    inputSchema: bookletSummaryInputSchema,
    outputSchema: bookletSummaryOutputSchema,
    taskVersion: 1,
    promptVersion: 1,
    schemaVersion: 1,
  });
}