/**
 * AI provider contract port.
 * Every provider must fulfil this same contract. No knowledge of task implementations.
 */

export interface AiProviderCapabilities {
  structuredOutput: boolean;
  streaming: boolean;
  supportsBatch: boolean;
  maxContextTokens?: number;
}

export interface AiCompletionRequest {
  taskId: string;
  taskVersion: number;
  promptVersion: number;
  schemaVersion: number;
  input: unknown;
  systemPrompt?: string;
  prompt?: string;
  maxOutputTokens?: number;
  timeoutMs?: number;
  modelConfig?: Record<string, unknown>;
}

export interface AiCompletionResult {
  output: unknown;
  providerId: string;
  modelId: string;
  inputTokens: number;
  outputTokens: number;
  latencyMs: number;
  providerRequestId?: string;
}

export interface AiProvider {
  readonly id: string;
  readonly capabilities: AiProviderCapabilities;
  complete(request: AiCompletionRequest): Promise<AiCompletionResult>;
}
