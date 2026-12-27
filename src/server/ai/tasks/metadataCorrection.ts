/**
 * metadataCorrection task: correct a single metadata field value.
 *
 * Input:  { field, currentValue, context? }
 * Output: { correctedValue: string, reason: string, confidence: number }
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

export interface MetadataCorrectionInput {
  field: string;
  currentValue: string;
  context?: Record<string, unknown> | null;
}

export interface MetadataCorrectionOutput {
  correctedValue: string;
  reason: string;
  confidence: number; // 0..1
}

// ---------------------------------------------------------------------------
// Input schema (encode/decode)
// ---------------------------------------------------------------------------

const metadataCorrectionInputSchema = {
  encode(input: unknown): string {
    const record = input as Record<string, unknown>;
    return JSON.stringify({
      field: String(record.field ?? '').trim(),
      currentValue: String(record.currentValue ?? '').trim(),
      context: record.context ?? {},
    });
  },
  decode(input: unknown): unknown {
    const record = input as Record<string, unknown>;
    return {
      field: String(record.field ?? '').trim(),
      currentValue: String(record.currentValue ?? '').trim(),
      context: record.context ?? {},
    };
  },
};

// ---------------------------------------------------------------------------
// Output schema (parse)
// ---------------------------------------------------------------------------

const metadataCorrectionOutputSchema = {
  parse(output: unknown): unknown {
    const record = output as Record<string, unknown>;
    const correctedValue = String(record.correctedValue ?? '').trim();
    if (!correctedValue) {
      throw new Error('metadataCorrection output missing correctedValue');
    }
    const reason = String(record.reason ?? '').trim();
    if (!reason) {
      throw new Error('metadataCorrection output missing reason');
    }
    const confidence = Number(record.confidence);
    if (!Number.isFinite(confidence) || confidence < 0 || confidence > 1) {
      throw new Error('metadataCorrection output confidence must be a number between 0 and 1');
    }
    return { correctedValue, reason, confidence };
  },
};

// ---------------------------------------------------------------------------
// Request limits and validation rules
// ---------------------------------------------------------------------------

const METADATA_CORRECTION_LIMITS = {
  maxInputTokens: 1024,
  maxOutputTokens: 512,
  requestTimeoutMs: 15_000,
  retryLimit: 2,
  maxRequestSizeBytes: 8 * 1024,
};

const METADATA_CORRECTION_VALIDATION_RULES = {
  allowUnknownFields: false,
  requiredFields: ['field', 'currentValue'],
};

// ---------------------------------------------------------------------------
// AiTask implementation
// ---------------------------------------------------------------------------

export const metadataCorrectionTask: AiTask<MetadataCorrectionInput, MetadataCorrectionOutput> = {
  id: 'metadataCorrection',
  version: 1,
  promptVersion: 1,
  schemaVersion: 1,
  inputSchema: metadataCorrectionInputSchema,
  outputSchema: metadataCorrectionOutputSchema,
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
  requestLimits: METADATA_CORRECTION_LIMITS,
  validationRules: METADATA_CORRECTION_VALIDATION_RULES,
};

// ---------------------------------------------------------------------------
// Public API: run one input, run many inputs
// ---------------------------------------------------------------------------

/**
 * Corrects one metadata field. Validates input, calls the provider through
 * the fallback chain, validates output, caches the result, and tracks usage.
 */
export async function runMetadataCorrection(
  runtime: AiRuntime,
  input: MetadataCorrectionInput,
): Promise<{ output: MetadataCorrectionOutput; providerId: string; modelId: string; cached: boolean; inputTokens: number; outputTokens: number; latencyMs: number }> {
  const validation = validateTaskInput(input, metadataCorrectionInputSchema, metadataCorrectionTask.validationRules);
  if (!validation.ok) {
    const errors = validation.errors.map((e) => `metadataCorrection: ${e}`).join('; ');
    throw new Error(errors);
  }

  return runTask<MetadataCorrectionInput, MetadataCorrectionOutput>(runtime, {
    taskId: 'metadataCorrection',
    input,
    inputSchema: metadataCorrectionInputSchema,
    outputSchema: metadataCorrectionOutputSchema,
    taskVersion: 1,
    promptVersion: 1,
    schemaVersion: 1,
  }) as Promise<{ output: MetadataCorrectionOutput; providerId: string; modelId: string; cached: boolean; inputTokens: number; outputTokens: number; latencyMs: number }>;
}

/**
 * Corrects many metadata fields in sequence. One provider request per input.
 * Budget exhaustion leaves remaining items pending.
 */
export async function runMetadataCorrectionBatch(
  runtime: AiRuntime,
  inputs: MetadataCorrectionInput[],
): Promise<BatchResult> {
  return runTaskBatch(runtime, {
    taskId: 'metadataCorrection',
    inputs: inputs as unknown[],
    inputSchema: metadataCorrectionInputSchema,
    outputSchema: metadataCorrectionOutputSchema,
    taskVersion: 1,
    promptVersion: 1,
    schemaVersion: 1,
  });
}