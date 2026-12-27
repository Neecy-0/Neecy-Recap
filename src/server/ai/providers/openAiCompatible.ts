/**
 * OpenRouter provider adapter.
 * Uses the OpenAI-compatible API. Authentication via OPENROUTER_API_KEY, injected
 * by the composition layer. Implements the AiProvider port. Raw provider responses
 * are normalized; the raw response is never passed to a task.
 */

import type {
  AiProvider,
  AiProviderCapabilities,
  AiCompletionRequest,
  AiCompletionResult,
} from '../ports/aiProvider.ts';
import { AiConfigurationError, AiProviderError, AiOutputError } from '../ports/errors.ts';
import { budgetedFetch } from '../../platform/budgetedFetch.ts';
import { providerTimeoutSignal } from '../../integrations/providerErrors.ts';
import { readSanitizedProviderError, sanitizeProviderMessage } from './errorMessage.ts';

const OPENROUTER_BASE = 'https://openrouter.ai/api/v1';

export interface OpenRouterProviderRouting {
  sort: 'latency' | 'throughput' | 'price';
  preferred_max_latency?: {
    p50?: number;
    p75?: number;
    p90?: number;
    p99?: number;
  };
  order?: string[];
  allow_fallbacks: boolean;
}

export interface OpenRouterChatRequest {
  model: string;
  models?: string[];
  messages: { role: string; content: string }[];
  temperature?: number;
  max_tokens?: number;
  response_format?: { type: string };
  provider: OpenRouterProviderRouting;
}

interface OpenRouterChatResponse {
  id?: string;
  model?: string;
  error?: { message?: string; code?: number | string };
  choices?: {
    finish_reason?: string | null;
    native_finish_reason?: string | null;
    message?: {
      content?: string | Array<{ type?: string; text?: string }> | null;
      reasoning?: string | null;
    };
  }[];
  usage?: {
    prompt_tokens?: number;
    completion_tokens?: number;
    completion_tokens_details?: { reasoning_tokens?: number };
  };
}

export interface OpenRouterProviderConfig {
  apiKey: string;
  modelId: string;
}

function parsePriorityModels(raw: string): string[] {
  const unique: string[] = [];
  for (const part of raw.split(',')) {
    const trimmed = part.trim();
    if (trimmed && !unique.includes(trimmed)) {
      unique.push(trimmed);
    }
    if (unique.length >= 3) break;
  }
  return unique;
}

export function buildOpenRouterRequestBody(
  request: AiCompletionRequest,
  fallbackModelId: string
): { body: OpenRouterChatRequest; primaryModelId: string } {
  const rawModel =
    typeof request.modelConfig?.openRouterModelId === 'string' &&
    request.modelConfig.openRouterModelId.trim()
      ? request.modelConfig.openRouterModelId.trim()
      : fallbackModelId;

  const priorityModels = parsePriorityModels(rawModel);
  const primaryModelId = priorityModels[0] ?? fallbackModelId;

  const messages: { role: string; content: string }[] = [];
  if (request.systemPrompt) {
    messages.push({ role: 'system', content: request.systemPrompt });
  }
  messages.push({ role: 'user', content: serializeRequestPrompt(request) });

  const orderRaw = request.modelConfig?.openRouterProviderOrder;
  const order = Array.isArray(orderRaw)
    ? orderRaw.map((p) => String(p).trim()).filter(Boolean)
    : undefined;

  const provider: OpenRouterProviderRouting = {
    sort: 'latency',
    preferred_max_latency: { p90: 5 },
    allow_fallbacks: true,
    ...(order && order.length > 0 ? { order } : {}),
  };

  const body: OpenRouterChatRequest = {
    model: primaryModelId,
    ...(priorityModels.length > 1 ? { models: priorityModels } : {}),
    messages,
    temperature: 0.2,
    // Keep generous headroom so reasoning-capable models don't exhaust tokens before finishing JSON.
    max_tokens: Math.max(request.maxOutputTokens ?? 4096, 4096),
    response_format: { type: 'json_object' },
    provider,
  };

  return { body, primaryModelId };
}

function serializeRequestPrompt(request: AiCompletionRequest): string {
  if (typeof request.prompt === 'string' && request.prompt.trim()) {
    return request.prompt;
  }
  if (typeof request.input === 'string') {
    return request.input;
  }
  return JSON.stringify(request.input ?? {});
}

export class OpenRouterProvider implements AiProvider {
  public readonly id = 'openrouter';
  public readonly capabilities: AiProviderCapabilities = {
    structuredOutput: true,
    streaming: false,
    supportsBatch: false,
  };

  private readonly apiKey: string;
  public readonly modelId: string;

  constructor(config: OpenRouterProviderConfig) {
    if (!config.apiKey) {
      throw new AiConfigurationError('OpenRouter provider requires OPENROUTER_API_KEY.');
    }
    if (!config.modelId) {
      throw new AiConfigurationError('OpenRouter provider requires a model ID (set via presets).');
    }
    this.apiKey = config.apiKey;
    this.modelId = config.modelId;
  }

  async complete(request: AiCompletionRequest): Promise<AiCompletionResult> {
    const start = Date.now();
    const url = `${OPENROUTER_BASE}/chat/completions`;
    const { body, primaryModelId: effectiveModelId } = buildOpenRouterRequestBody(
      request,
      this.modelId
    );

    const timeoutMs = Math.max(request.timeoutMs ?? 45_000, 45_000);
    let res: Response;
    try {
      res = await budgetedFetch(
        url,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${this.apiKey}`,
          },
          body: JSON.stringify(body),
          signal: providerTimeoutSignal(timeoutMs),
        },
        { allowReserved: true }
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const isTimeout =
        (err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError')) ||
        /timeout|aborted/i.test(msg);
      if (isTimeout) {
        throw new AiProviderError(
          `OpenRouter timed out after ${Math.round(timeoutMs / 1000)}s (model=${effectiveModelId}).`,
          false
        );
      }
      throw new AiProviderError(`OpenRouter request failed: ${msg}`, true);
    }

    if (!res.ok) {
      const status = res.status;
      const detail = await readSanitizedProviderError(res);
      const suffix = detail ? `: ${detail}` : '.';
      if (status === 401) {
        throw new AiConfigurationError(`OpenRouter authentication failed (HTTP ${status})${suffix}`);
      }
      if (status === 403) {
        throw new AiConfigurationError(`OpenRouter authorization denied (HTTP ${status})${suffix}`);
      }
      if (status === 400) {
        throw new AiProviderError(`OpenRouter rejected the request (HTTP ${status})${suffix}`, false);
      }
      if (status === 429 || status >= 500) {
        const retryAfter = res.headers.get('retry-after');
        throw new AiProviderError(
          `OpenRouter transient error (HTTP ${status}${retryAfter ? `, retry-after=${retryAfter}` : ''})${suffix}`,
          true
        );
      }
      throw new AiProviderError(
        `OpenRouter error (HTTP ${status}, model=${effectiveModelId})${suffix}`,
        false
      );
    }

    const data = (await res.json()) as OpenRouterChatResponse;
    const latencyMs = Date.now() - start;

    if (data.error?.message) {
      throw new AiProviderError(
        `OpenRouter error (model=${effectiveModelId}): ${sanitizeProviderMessage(data.error.message)}`,
        false
      );
    }

    const choice = data.choices?.[0];
    const rawContent = choice?.message?.content;
    let text: string | null = null;
    if (typeof rawContent === 'string') {
      text = rawContent.trim() ? rawContent : null;
    } else if (Array.isArray(rawContent)) {
      const joined = rawContent
        .filter((part) => (!part.type || part.type === 'text') && typeof part.text === 'string')
        .map((part) => part.text as string)
        .join('')
        .trim();
      text = joined || null;
    }

    const resolvedModelId =
      typeof data.model === 'string' && data.model.trim() ? data.model.trim() : effectiveModelId;
    const finishReason = choice?.finish_reason ?? choice?.native_finish_reason ?? 'unknown';
    const completionTokens = data.usage?.completion_tokens ?? 0;
    const reasoningTokens = data.usage?.completion_tokens_details?.reasoning_tokens ?? 0;

    if (text === null) {
      throw new AiOutputError(
        `OpenRouter returned no output text (model=${resolvedModelId}, finish_reason=${finishReason}, completion_tokens=${completionTokens}, reasoning_tokens=${reasoningTokens}).`
      );
    }

    if (finishReason === 'length') {
      throw new AiOutputError(
        `OpenRouter response was truncated before completing JSON (model=${resolvedModelId}, completion_tokens=${completionTokens}, reasoning_tokens=${reasoningTokens}).`
      );
    }

    return {
      output: text,
      providerId: this.id,
      modelId: resolvedModelId,
      inputTokens: data.usage?.prompt_tokens ?? 0,
      outputTokens: data.usage?.completion_tokens ?? 0,
      latencyMs,
      providerRequestId: data.id,
    };
  }
}
