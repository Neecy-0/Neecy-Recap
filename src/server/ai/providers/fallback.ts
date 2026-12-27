/**
 * Conditional fallback provider.
 * Tries providers in priority order (Gemini -> OpenRouter -> Workers AI).
 * Fallback only runs when the error type meets the fallback policy and the
 * next provider meets the task's capability requirements.
 * Invalid input or configuration errors stop without fallback.
 * Implements the AiProvider port.
 */

import type {
  AiProvider,
  AiProviderCapabilities,
  AiCompletionRequest,
  AiCompletionResult,
} from '../ports/aiProvider.ts';
import {
  AiConfigurationError,
  AiInputError,
  AiProviderError,
  AiOutputError,
  AiUnsupportedCapabilityError,
} from '../ports/errors.ts';

export interface FallbackAttempt {
  providerId: string;
  modelId: string;
  status: 'completed' | 'error' | 'skipped';
  error?: string;
  inputTokens?: number;
  outputTokens?: number;
  latencyMs?: number;
  retries: number;
}

export interface FallbackProviderConfig {
  /** Providers in priority order. Highest priority first. */
  providers: AiProvider[];
  /** Default retry limit for transient errors per provider. */
  defaultRetryLimit: number;
}

export class FallbackProvider implements AiProvider {
  public readonly id = 'fallback';
  public readonly capabilities: AiProviderCapabilities = {
    structuredOutput: true,
    streaming: false,
    supportsBatch: false,
  };

  private readonly providers: AiProvider[];
  private readonly defaultRetryLimit: number;
  public lastAttempts: FallbackAttempt[] = [];

  constructor(config: FallbackProviderConfig) {
    this.providers = config.providers;
    this.defaultRetryLimit = config.defaultRetryLimit;
  }

  async complete(request: AiCompletionRequest): Promise<AiCompletionResult> {
    this.lastAttempts = [];

    // Invalid input: stop without fallback (contract 6.1).
    if (request.input === undefined || request.input === null) {
      throw new AiInputError('AI request input is missing or invalid.');
    }

    const modelConfig = request.modelConfig ?? {};
    const required = (modelConfig.requiredCapabilities as Record<string, unknown> | undefined) ?? {};
    const retryLimit =
      (typeof modelConfig.retryLimit === 'number' ? modelConfig.retryLimit : undefined) ??
      this.defaultRetryLimit;

    let overallLastError: Error | null = null;

    for (const provider of this.providers) {
      // Skip providers that do not meet capability requirements (contract 6.1).
      if (!this.meetsCapabilities(provider.capabilities, required)) {
        this.lastAttempts.push({
          providerId: provider.id,
          modelId: '',
          status: 'skipped',
          error: 'unsupported_capability',
          retries: 0,
        });
        continue;
      }

      let lastError: Error | null = null;
      let attemptsUsed = 0;

      // Try this provider, with limited retries on transient errors only.
      for (let attempt = 0; attempt <= retryLimit; attempt++) {
        attemptsUsed = attempt;
        try {
          const result = await provider.complete(request);
          this.lastAttempts.push({
            providerId: provider.id,
            modelId: result.modelId,
            status: 'completed',
            inputTokens: result.inputTokens,
            outputTokens: result.outputTokens,
            latencyMs: result.latencyMs,
            retries: attempt,
          });
          return result;
        } catch (err) {
          lastError = err instanceof Error ? err : new Error(String(err));
          overallLastError = lastError;

          // Invalid input or configuration: stop entirely, no fallback.
          if (err instanceof AiInputError || err instanceof AiConfigurationError) {
            this.lastAttempts.push({
              providerId: provider.id,
              modelId: '',
              status: 'error',
              error: lastError.message,
              retries: attempt,
            });
            throw lastError;
          }

          // Budget exhausted: stop request, no fallback.
          if (lastError.message.includes('budget')) {
            this.lastAttempts.push({
              providerId: provider.id,
              modelId: '',
              status: 'error',
              error: lastError.message,
              retries: attempt,
            });
            throw lastError;
          }

          // Unsupported capability: skip this provider, try next.
          if (err instanceof AiUnsupportedCapabilityError) {
            this.lastAttempts.push({
              providerId: provider.id,
              modelId: '',
              status: 'skipped',
              error: lastError.message,
              retries: attempt,
            });
            break;
          }

          // Transient provider error: retry only when retryable (skip retries on 400/404).
          if (err instanceof AiProviderError) {
            if (err.retryable && attempt < retryLimit) continue;
            // Retries exhausted or non-retryable: fall through to fallback.
            break;
          }

          // Invalid output: retry within this provider.
          if (err instanceof AiOutputError) {
            if (attempt < retryLimit) continue;
            break;
          }

          // Any other error: do not retry, try next provider.
          break;
        }
      }

      // Record the failed attempt for this provider before moving to the next.
      this.lastAttempts.push({
        providerId: provider.id,
        modelId: '',
        status: 'error',
        error: lastError?.message ?? 'Provider failed.',
        retries: attemptsUsed,
      });
    }

    // All providers failed — report each provider's error so root cause isn't hidden.
    const details = this.lastAttempts
      .filter((a) => a.status === 'error' && a.error)
      .map((a) => a.error);
    const summary = details.length > 0 ? details.join(' | ') : overallLastError?.message ?? 'unknown';
    throw new AiProviderError('All AI providers failed. ' + summary, false);
  }

  private meetsCapabilities(
    actual: AiProviderCapabilities,
    required: Record<string, unknown>
  ): boolean {
    if (required.structuredOutput === true && !actual.structuredOutput) return false;
    if (required.streaming === true && !actual.streaming) return false;
    if (required.supportsBatch === true && !actual.supportsBatch) return false;
    return true;
  }
}
