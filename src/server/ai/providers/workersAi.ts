/**
 * Cloudflare Workers AI provider adapter.
 * Uses the native Cloudflare AI binding (WORKERS_AI_BINDING). No extra API key
 * is required; the binding is injected by the composition layer. Implements the
 * AiProvider port. Raw provider responses are normalized; the raw response is
 * never passed to a task.
 */

import type {
  AiProvider,
  AiProviderCapabilities,
  AiCompletionRequest,
  AiCompletionResult,
} from '../ports/aiProvider.ts';
import { AiConfigurationError, AiProviderError, AiOutputError } from '../ports/errors.ts';

/** Shape of the Cloudflare AI binding used for Workers AI model inference. */
export interface WorkersAiBinding {
  run(
    model: string,
    input: { prompt: string; [key: string]: unknown }
  ): Promise<unknown>;
}

export interface WorkersAiProviderConfig {
  binding: WorkersAiBinding | null;
  modelId: string;
}

function serializeWorkersPrompt(request: AiCompletionRequest): string {
  const userContent =
    typeof request.prompt === 'string' && request.prompt.trim()
      ? request.prompt
      : typeof request.input === 'string'
      ? request.input
      : JSON.stringify(request.input ?? {});
  return request.systemPrompt ? `${request.systemPrompt}\n\n${userContent}` : userContent;
}

export class WorkersAiProvider implements AiProvider {
  public readonly id = 'workers-ai';
  public readonly capabilities: AiProviderCapabilities = {
    structuredOutput: false,
    streaming: false,
    supportsBatch: false,
  };

  private readonly binding: WorkersAiBinding | null;
  public readonly modelId: string;

  constructor(config: WorkersAiProviderConfig) {
    if (!config.binding) {
      throw new AiConfigurationError(
        'Workers AI provider requires WORKERS_AI_BINDING (only available on Cloudflare Workers).'
      );
    }
    if (!config.modelId) {
      throw new AiConfigurationError('Workers AI provider requires a model ID (set via presets).');
    }
    this.binding = config.binding;
    this.modelId = config.modelId;
  }

  async complete(request: AiCompletionRequest): Promise<AiCompletionResult> {
    if (!this.binding) {
      throw new AiConfigurationError('Workers AI binding is not available.');
    }

    const start = Date.now();
    let result: unknown;
    try {
      result = await this.binding.run(this.modelId, {
        prompt: serializeWorkersPrompt(request),
        ...(request.maxOutputTokens ? { max_tokens: request.maxOutputTokens } : {}),
      });
    } catch (err) {
      throw new AiProviderError(
        `Workers AI request failed: ${err instanceof Error ? err.message : String(err)}`,
        true
      );
    }

    const latencyMs = Date.now() - start;

    const text = WorkersAiProvider.extractText(result);
    if (text === null) {
      throw new AiOutputError('Workers AI returned no output text.');
    }

    return {
      output: text,
      providerId: this.id,
      modelId: this.modelId,
      inputTokens: 0,
      outputTokens: 0,
      latencyMs,
    };
  }

  /** Extracts text from the varied shapes Workers AI can return. */
  private static extractText(result: unknown): string | null {
    if (result === null || result === undefined) return null;
    if (typeof result === 'string') return result;
    if (typeof result === 'object') {
      const obj = result as Record<string, unknown>;
      if (typeof obj.response === 'string') return obj.response;
      if (typeof obj.text === 'string') return obj.text;
      if (typeof obj.answer === 'string') return obj.answer;
      if (Array.isArray(obj.responses)) {
        const first = obj.responses[0];
        if (typeof first === 'string') return first;
        if (first && typeof first === 'object' && typeof (first as Record<string, unknown>).response === 'string') {
          return (first as Record<string, unknown>).response as string;
        }
      }
    }
    return null;
  }
}
