/**
 * Gemini provider adapter.
 * Uses the native Gemini API. Authentication via GEMINI_API_KEY, injected by
 * the composition layer (not read from process.env here).
 * Implements the AiProvider port. Raw provider responses are normalized;
 * the raw response is never passed to a task.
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

const GEMINI_BASE = 'https://generativelanguage.googleapis.com/v1beta';

interface GeminiGenerateContentRequest {
  contents: { parts: { text: string }[] }[];
  generationConfig?: {
    temperature?: number;
    maxOutputTokens?: number;
    responseMimeType?: string;
    responseSchema?: unknown;
  };
}

interface GeminiGenerateContentResponse {
  candidates?: {
    content?: { parts?: { text?: string }[] };
    finishReason?: string;
  }[];
  usageMetadata?: {
    promptTokenCount?: number;
    candidatesTokenCount?: number;
  };
}

export interface GeminiProviderConfig {
  apiKey: string;
  modelId: string;
}

export class GeminiProvider implements AiProvider {
  public readonly id = 'gemini';
  public readonly capabilities: AiProviderCapabilities = {
    structuredOutput: true,
    streaming: false,
    supportsBatch: false,
  };

  private readonly apiKey: string;
  private readonly modelId: string;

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
    const url = `${GEMINI_BASE}/models/${this.modelId}:generateContent?key=${this.apiKey}`;

    const body: GeminiGenerateContentRequest = {
      contents: [{ parts: [{ text: String(request.input ?? '') }] }],
      generationConfig: {
        temperature: 0.2,
        maxOutputTokens: 2048,
        responseMimeType: 'application/json',
      },
    };

    let res: Response;
    try {
      res = await budgetedFetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        signal: providerTimeoutSignal(),
      });
    } catch (err) {
      throw new AiProviderError(
        `Gemini request failed: ${err instanceof Error ? err.message : String(err)}`,
        true
      );
    }

    if (!res.ok) {
      const status = res.status;
      if (status === 401) {
        throw new AiConfigurationError(`Gemini authentication failed (HTTP ${status}).`);
      }
      if (status === 403) {
        throw new AiConfigurationError(`Gemini authorization denied (HTTP ${status}).`);
      }
      if (status === 400) {
        throw new AiProviderError(`Gemini rejected the request (HTTP ${status}).`, false);
      }
      if (status === 429 || status >= 500) {
        throw new AiProviderError(`Gemini transient error (HTTP ${status}).`, true);
      }
      throw new AiProviderError(`Gemini error (HTTP ${status}).`, false);
    }

    const data = (await res.json()) as GeminiGenerateContentResponse;
    const latencyMs = Date.now() - start;

    const text = data.candidates?.[0]?.content?.parts?.[0]?.text ?? null;
    if (text === null) {
      throw new AiOutputError('Gemini returned no output text.');
    }

    return {
      output: text,
      providerId: this.id,
      modelId: this.modelId,
      inputTokens: data.usageMetadata?.promptTokenCount ?? 0,
      outputTokens: data.usageMetadata?.candidatesTokenCount ?? 0,
      latencyMs,
    };
  }
}
