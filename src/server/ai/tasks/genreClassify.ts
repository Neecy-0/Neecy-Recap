/**
 * genreClassify task: classify a track's main genre and sub-genre.
 *
 * Input:  { trackName, artistName, albumName?, existingMainGenre?, existingSubGenre? }
 * Output: { mainGenre: string, subGenre: string | null, confidence: number }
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

export interface GenreClassifyInput {
  trackName: string;
  artistName: string;
  albumName?: string | null;
  existingMainGenre?: string | null;
  existingSubGenre?: string | null;
}

export interface GenreClassifyOutput {
  mainGenre: string;
  subGenre: string | null;
  confidence: number; // 0..1
}

// ---------------------------------------------------------------------------
// Input schema (encode/decode)
// ---------------------------------------------------------------------------

const genreClassifyInputSchema = {
  encode(input: unknown): string {
    const record = input as Record<string, unknown>;
    return JSON.stringify({
      trackName: String(record.trackName ?? '').trim(),
      artistName: String(record.artistName ?? '').trim(),
      albumName: String(record.albumName ?? '').trim(),
      existingMainGenre: String(record.existingMainGenre ?? '').trim(),
      existingSubGenre: String(record.existingSubGenre ?? '').trim(),
    });
  },
  decode(input: unknown): unknown {
    const record = input as Record<string, unknown>;
    return {
      trackName: String(record.trackName ?? '').trim(),
      artistName: String(record.artistName ?? '').trim(),
      albumName: record.albumName ? String(record.albumName).trim() : null,
      existingMainGenre: record.existingMainGenre ? String(record.existingMainGenre).trim() : null,
      existingSubGenre: record.existingSubGenre ? String(record.existingSubGenre).trim() : null,
    };
  },
};

// ---------------------------------------------------------------------------
// Output schema (parse)
// ---------------------------------------------------------------------------

const genreClassifyOutputSchema = {
  parse(output: unknown): unknown {
    const record = output as Record<string, unknown>;
    const mainGenre = String(record.mainGenre ?? '').trim();
    if (!mainGenre) {
      throw new Error('genreClassify output missing mainGenre');
    }
    const subGenre =
      record.subGenre === null || record.subGenre === undefined
        ? null
        : String(record.subGenre).trim() || null;
    const confidence = Number(record.confidence);
    if (!Number.isFinite(confidence) || confidence < 0 || confidence > 1) {
      throw new Error('genreClassify output confidence must be a number between 0 and 1');
    }
    return { mainGenre, subGenre, confidence };
  },
};

// ---------------------------------------------------------------------------
// Request limits and validation rules
// ---------------------------------------------------------------------------

const GENRE_CLASSIFY_LIMITS = {
  maxInputTokens: 512,
  maxOutputTokens: 256,
  requestTimeoutMs: 15_000,
  retryLimit: 2,
  maxRequestSizeBytes: 4 * 1024,
};

const GENRE_CLASSIFY_VALIDATION_RULES = {
  allowUnknownFields: false,
  requiredFields: ['trackName', 'artistName'],
};

// ---------------------------------------------------------------------------
// AiTask implementation
// ---------------------------------------------------------------------------

export const genreClassifyTask: AiTask<GenreClassifyInput, GenreClassifyOutput> = {
  id: 'genreClassify',
  version: 1,
  promptVersion: 1,
  schemaVersion: 1,
  inputSchema: genreClassifyInputSchema,
  outputSchema: genreClassifyOutputSchema,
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
  requestLimits: GENRE_CLASSIFY_LIMITS,
  validationRules: GENRE_CLASSIFY_VALIDATION_RULES,
};

// ---------------------------------------------------------------------------
// Public API: run one input, run many inputs
// ---------------------------------------------------------------------------

/**
 * Classifies one track's genre. Validates input, calls the provider through
 * the fallback chain, validates output, caches the result, and tracks usage.
 */
export async function runGenreClassify(
  runtime: AiRuntime,
  input: GenreClassifyInput,
): Promise<{ output: GenreClassifyOutput; providerId: string; modelId: string; cached: boolean; inputTokens: number; outputTokens: number; latencyMs: number }> {
  const validation = validateTaskInput(input, genreClassifyInputSchema, genreClassifyTask.validationRules);
  if (!validation.ok) {
    const errors = validation.errors.map((e) => `genreClassify: ${e}`).join('; ');
    throw new Error(errors);
  }

  return runTask<GenreClassifyInput, GenreClassifyOutput>(runtime, {
    taskId: 'genreClassify',
    input,
    inputSchema: genreClassifyInputSchema,
    outputSchema: genreClassifyOutputSchema,
    taskVersion: 1,
    promptVersion: 1,
    schemaVersion: 1,
  }) as Promise<{ output: GenreClassifyOutput; providerId: string; modelId: string; cached: boolean; inputTokens: number; outputTokens: number; latencyMs: number }>;
}

/**
 * Classifies many tracks in sequence. One provider request per input.
 * Budget exhaustion leaves remaining items pending.
 */
export async function runGenreClassifyBatch(
  runtime: AiRuntime,
  inputs: GenreClassifyInput[],
): Promise<BatchResult> {
  return runTaskBatch(runtime, {
    taskId: 'genreClassify',
    inputs: inputs as unknown[],
    inputSchema: genreClassifyInputSchema,
    outputSchema: genreClassifyOutputSchema,
    taskVersion: 1,
    promptVersion: 1,
    schemaVersion: 1,
  });
}