/**
 * translateBooklet task: translate booklet text content to a target language.
 *
 * Input:  { text, targetLanguage, sourceLanguage? }
 * Output: { translatedText: string, sourceLanguage: string }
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

export interface TranslateBookletInput {
  text: string;
  targetLanguage: string;
  sourceLanguage?: string | null;
}

export interface TranslateBookletOutput {
  translatedText: string;
  sourceLanguage: string;
}

// ---------------------------------------------------------------------------
// Input schema (encode/decode)
// ---------------------------------------------------------------------------

const translateBookletInputSchema = {
  encode(input: unknown): string {
    const record = input as Record<string, unknown>;
    return JSON.stringify({
      text: String(record.text ?? '').trim(),
      targetLanguage: String(record.targetLanguage ?? '').trim(),
      sourceLanguage: String(record.sourceLanguage ?? '').trim(),
    });
  },
  decode(input: unknown): unknown {
    const record = input as Record<string, unknown>;
    return {
      text: String(record.text ?? '').trim(),
      targetLanguage: String(record.targetLanguage ?? '').trim(),
      sourceLanguage: record.sourceLanguage ? String(record.sourceLanguage).trim() : null,
    };
  },
};

// ---------------------------------------------------------------------------
// Output schema (parse)
// ---------------------------------------------------------------------------

const translateBookletOutputSchema = {
  parse(output: unknown): unknown {
    const record = output as Record<string, unknown>;
    const translatedText = String(record.translatedText ?? '').trim();
    if (!translatedText) {
      throw new Error('translateBooklet output missing translatedText');
    }
    const sourceLanguage = String(record.sourceLanguage ?? 'unknown').trim() || 'unknown';
    return { translatedText, sourceLanguage };
  },
};

// ---------------------------------------------------------------------------
// Request limits and validation rules
// ---------------------------------------------------------------------------

const TRANSLATE_BOOKLET_LIMITS = {
  maxInputTokens: 8192,
  maxOutputTokens: 8192,
  requestTimeoutMs: 60_000,
  retryLimit: 2,
  maxRequestSizeBytes: 64 * 1024,
};

const TRANSLATE_BOOKLET_VALIDATION_RULES = {
  allowUnknownFields: false,
  requiredFields: ['text', 'targetLanguage'],
};

// ---------------------------------------------------------------------------
// AiTask implementation
// ---------------------------------------------------------------------------

export const translateBookletTask: AiTask<TranslateBookletInput, TranslateBookletOutput> = {
  id: 'translateBooklet',
  version: 1,
  promptVersion: 1,
  schemaVersion: 1,
  inputSchema: translateBookletInputSchema,
  outputSchema: translateBookletOutputSchema,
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
  requestLimits: TRANSLATE_BOOKLET_LIMITS,
  validationRules: TRANSLATE_BOOKLET_VALIDATION_RULES,
};

// ---------------------------------------------------------------------------
// Public API: run one input, run many inputs
// ---------------------------------------------------------------------------

/**
 * Translates one booklet text. Validates input, calls the provider through
 * the fallback chain, validates output, caches the result, and tracks usage.
 */
export async function runTranslateBooklet(
  runtime: AiRuntime,
  input: TranslateBookletInput,
): Promise<{ output: TranslateBookletOutput; providerId: string; modelId: string; cached: boolean; inputTokens: number; outputTokens: number; latencyMs: number }> {
  const validation = validateTaskInput(input, translateBookletInputSchema, translateBookletTask.validationRules);
  if (!validation.ok) {
    const errors = validation.errors.map((e) => `translateBooklet: ${e}`).join('; ');
    throw new Error(errors);
  }

  return runTask<TranslateBookletInput, TranslateBookletOutput>(runtime, {
    taskId: 'translateBooklet',
    input,
    inputSchema: translateBookletInputSchema,
    outputSchema: translateBookletOutputSchema,
    taskVersion: 1,
    promptVersion: 1,
    schemaVersion: 1,
  }) as Promise<{ output: TranslateBookletOutput; providerId: string; modelId: string; cached: boolean; inputTokens: number; outputTokens: number; latencyMs: number }>;
}

/**
 * Translates many booklet texts in sequence. One provider request per input.
 * Budget exhaustion leaves remaining items pending.
 */
export async function runTranslateBookletBatch(
  runtime: AiRuntime,
  inputs: TranslateBookletInput[],
): Promise<BatchResult> {
  return runTaskBatch(runtime, {
    taskId: 'translateBooklet',
    inputs: inputs as unknown[],
    inputSchema: translateBookletInputSchema,
    outputSchema: translateBookletOutputSchema,
    taskVersion: 1,
    promptVersion: 1,
    schemaVersion: 1,
  });
}