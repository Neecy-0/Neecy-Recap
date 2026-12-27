/**
 * AI task contract port.
 * Every task must define: id, version, input/output schemas, prompt version,
 * model configuration, required capabilities, request limits, validation rules.
 * Tasks only import ports; they never access the database directly or know
 * concrete providers.
 */
import type { AiProviderCapabilities } from './aiProvider.ts';

export interface AiTaskInputSchema {
  encode(input: unknown): string;
  decode(input: unknown): unknown;
}

export interface AiTaskOutputSchema {
  parse(output: unknown): unknown;
}

export interface AiTaskRequestLimits {
  maxInputTokens: number;
  maxOutputTokens: number;
  requestTimeoutMs: number;
  retryLimit: number;
  maxRequestSizeBytes: number;
  providerSpecificLimits?: Record<string, number>;
}

export interface AiTaskValidationRules {
  allowUnknownFields: boolean;
  requiredFields: string[];
}

export interface AiPromptParts {
  systemPrompt: string;
  prompt: string;
}

export interface AiTask<Input = unknown, Output = unknown> {
  readonly id: string;
  readonly version: number;
  readonly promptVersion: number;
  readonly schemaVersion: number;
  readonly inputSchema: AiTaskInputSchema;
  readonly outputSchema: AiTaskOutputSchema;
  readonly modelConfig: Record<string, unknown>;
  readonly requiredCapabilities: AiProviderCapabilities;
  readonly requestLimits: AiTaskRequestLimits;
  readonly validationRules: AiTaskValidationRules;
  buildPrompt?(input: Input): AiPromptParts;
}
