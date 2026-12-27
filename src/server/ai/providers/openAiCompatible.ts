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
import { budgetedFetch } from '../../platform/budgetedFetch';
import { providerTimeoutSignal } from '../../integrations/providerErrors';

const OPENROUTER_BASE = 'https://openrouter.ai/api/v1';

interface OpenRouterChatRequest {
  model: string;
  messages: { role: string; content: string }[];
  temperature?: number;
  max_tokens?: number;
  response_format?: { type: string };
}

interface OpenRouterChatResponse {
  id?: string;
  choices?: { message?: { content?: string } }[];
  usage?: { prompt_tokens?: number; completion_tokens?: number };
}

export interface OpenRouterProviderConfig {
  apiKey: string;
  modelId: string;
}

export class OpenRouterProvider implements AiProvider {
  public readonly id = 'openrouter';
  public readonly capabilities: AiProviderCapabilities = {
    structuredOutput: true,
    streaming: false,
    supportsBatch: false,
  };

  private readonly apiKey: string;
  private readonly modelId: string;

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

    const body: OpenRouterChatRequest = {
      model: this.modelId,
      messages: [{ role: 'user', content: String(request.input ?? '') }],
      temperature: 0.2,
      max_tokens: 2048,
      response_format: { type: 'json_object' },
    };

    let res: Response;
    try {
      res = await budgetedFetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${this.apiKey}`,
        },
        body: JSON.stringify(body),
        signal: providerTimeoutSignal(),
      });
    } catch (err) {
      throw new AiProviderError(
        `OpenRouter request failed: ${err instanceof Error ? err.message : String(err)}`,
        true
      );
    }

    if (!res.ok) {
      const status = res.status;
      if (status === 401) {
        throw new AiConfigurationError(`OpenRouter authentication failed (HTTP ${status}).`);
      }
      if (status === 403) {
        throw new AiConfigurationError(`OpenRouter authorization denied (HTTP ${status}).`);
      }
      if (status === 400) {
        throw new AiProviderError(`OpenRouter rejected the request (HTTP ${status}).`, false);
      }
      if (status === 429 || status >= 500) {
        throw new AiProviderError(`OpenRouter transient error (HTTP ${status}).`, true);
      }
      throw new AiProviderError(`OpenRouter error (HTTP ${status}).`, false);
    }

    const data = (await res.json()) as OpenRouterChatResponse;
    const latencyMs = Date.now() - start;

    const text = data.choices?.[0]?.message?.content ?? null;
    if (text === null) {
      throw new AiOutputError('OpenRouter returned no output text.');
    }

    return {
      output: text,
      providerId: this.id,
      modelId: this.modelId,
      inputTokens: data.usage?.prompt_tokens ?? 0,
      outputTokens: data.usage?.completion_tokens ?? 0,
      latencyMs,
      providerRequestId: data.id,
    };
  }
}
