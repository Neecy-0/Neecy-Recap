/**
 * Gemini provider adapter.
 * Uses the native Gemini REST API. Authentication via GEMINI_API_KEY (sent in the
 * x-goog-api-key header, never in the URL query string), injected by the
 * composition layer. Implements the AiProvider port. Raw provider responses are
 * normalized; the raw response is never passed to a task.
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
import { readSanitizedProviderError } from './errorMessage.ts';

const GEMINI_BASE = 'https://generativelanguage.googleapis.com/v1beta';

interface GeminiGenerateContentRequest {
  systemInstruction?: { parts: { text: string }[] };
  contents: { parts: { text: string }[] }[];
  generationConfig?: {
    temperature?: number;
    maxOutputTokens?: number;
    responseMimeType?: string;
    responseSchema?: unknown;
  };
}

interface GeminiGenerateContentResponse {
  promptFeedback?: { blockReason?: string };
  candidates?: {
    content?: { parts?: { text?: string; thought?: boolean }[] };
    finishReason?: string;
  }[];
  usageMetadata?: {
    promptTokenCount?: number;
    candidatesTokenCount?: number;
    thoughtsTokenCount?: number;
  };
}

export interface GeminiProviderConfig {
  apiKey: string;
  modelId: string;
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

export class GeminiProvider implements AiProvider {
  public readonly id = 'gemini';
  public readonly capabilities: AiProviderCapabilities = {
    structuredOutput: true,
    streaming: false,
    supportsBatch: false,
  };

  private readonly apiKey: string;
  public readonly modelId: string;

  constructor(config: GeminiProviderConfig) {
    if (!config.apiKey) {
      throw new AiConfigurationError('Gemini provider requires GEMINI_API_KEY.');
    }
    if (!config.modelId) {
      throw new AiConfigurationError('Gemini provider requires a model ID (set via presets).');
    }
    this.apiKey = config.apiKey;
    this.modelId = config.modelId;
  }

  async complete(request: AiCompletionRequest): Promise<AiCompletionResult> {
    const start = Date.now();
    const effectiveModelId =
      typeof request.modelConfig?.modelId === 'string' && request.modelConfig.modelId.trim()
        ? request.modelConfig.modelId.trim()
        : this.modelId;
    const url = `${GEMINI_BASE}/models/${encodeURIComponent(effectiveModelId)}:generateContent`;

    const body: GeminiGenerateContentRequest = {
      ...(request.systemPrompt
        ? { systemInstruction: { parts: [{ text: request.systemPrompt }] } }
        : {}),
      contents: [{ parts: [{ text: serializeRequestPrompt(request) }] }],
      generationConfig: {
        temperature: 0.2,
        // Keep generous headroom so reasoning-capable models don't exhaust tokens before finishing JSON.
        maxOutputTokens: Math.max(request.maxOutputTokens ?? 4096, 4096),
        responseMimeType: 'application/json',
      },
    };

    const timeoutMs = Math.max(request.timeoutMs ?? 45_000, 45_000);
    let res: Response;
    try {
      res = await budgetedFetch(
        url,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-goog-api-key': this.apiKey,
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
          `Gemini timed out after ${Math.round(timeoutMs / 1000)}s (model=${effectiveModelId}).`,
          false
        );
      }
      throw new AiProviderError(`Gemini request failed: ${msg}`, true);
    }

    if (!res.ok) {
      const status = res.status;
      const detail = await readSanitizedProviderError(res);
      const suffix = detail ? `: ${detail}` : '.';
      if (status === 401) {
        throw new AiConfigurationError(`Gemini authentication failed (HTTP ${status})${suffix}`);
      }
      if (status === 403) {
        throw new AiConfigurationError(`Gemini authorization denied (HTTP ${status})${suffix}`);
      }
      if (status === 400) {
        throw new AiProviderError(`Gemini rejected the request (HTTP ${status})${suffix}`, false);
      }
      if (status === 429 || status >= 500) {
        const retryAfter = res.headers.get('retry-after');
        throw new AiProviderError(
          `Gemini transient error (HTTP ${status}${retryAfter ? `, retry-after=${retryAfter}` : ''})${suffix}`,
          true
        );
      }
      throw new AiProviderError(`Gemini error (HTTP ${status}, model=${effectiveModelId})${suffix}`, false);
    }

    const data = (await res.json()) as GeminiGenerateContentResponse;
    const latencyMs = Date.now() - start;

    const candidate = data.candidates?.[0];
    const parts = candidate?.content?.parts ?? [];
    const text =
      parts
        .filter((p) => !p.thought && typeof p.text === 'string')
        .map((p) => p.text as string)
        .join('')
        .trim() || null;

    const reason = candidate?.finishReason ?? data.promptFeedback?.blockReason ?? 'unknown';
    const thoughtTokens = data.usageMetadata?.thoughtsTokenCount ?? 0;

    if (text === null) {
      throw new AiOutputError(
        `Gemini returned no output text (model=${effectiveModelId}, finishReason=${reason}, thoughtsTokens=${thoughtTokens}).`
      );
    }

    if (reason === 'MAX_TOKENS') {
      throw new AiOutputError(
        `Gemini response was truncated before completing JSON (model=${effectiveModelId}, thoughtsTokens=${thoughtTokens}).`
      );
    }

    return {
      output: text,
      providerId: this.id,
      modelId: effectiveModelId,
      inputTokens: data.usageMetadata?.promptTokenCount ?? 0,
      outputTokens: data.usageMetadata?.candidatesTokenCount ?? 0,
      latencyMs,
    };
  }
}
