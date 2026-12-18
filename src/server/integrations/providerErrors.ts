/**
 * Error types shared by provider integrations so background workers can classify
 * failures accurately (see the provider failure table in CHANGELOG 2026-12-18 corrections):
 *
 *  - HTTP 429 / 408 / 5xx, network timeout, network failure -> ProviderTransientError (retry + backoff)
 *  - HTTP 401 -> ProviderPermanentError 'provider_configuration_error' (no unbounded retry)
 *  - HTTP 403 -> ProviderPermanentError 'provider_authorization_error'
 *  - HTTP 400 (and other 4xx request errors) -> ProviderPermanentError 'provider_request_error'
 *  - HTTP 404 and HTTP 200 with an empty result set are NOT errors: they are definitive
 *    "no data" (Unavailable) results and are returned by the integration as empty results.
 */

import { SubrequestBudgetExceeded } from '../platform/subrequestBudget.ts';

export class ProviderTransientError extends Error {
  public readonly retryable = true;
  public readonly status?: number;

  constructor(message: string, status?: number) {
    super(message);
    this.name = 'ProviderTransientError';
    this.status = status;
  }
}

export type ProviderPermanentErrorCode =
  | 'provider_configuration_error'
  | 'provider_authorization_error'
  | 'provider_request_error';

export class ProviderPermanentError extends Error {
  public readonly retryable = false;
  public readonly code: ProviderPermanentErrorCode;
  public readonly status?: number;

  constructor(message: string, code: ProviderPermanentErrorCode, status?: number) {
    super(message);
    this.name = 'ProviderPermanentError';
    this.code = code;
    this.status = status;
  }
}

export function isTransientHttpStatus(status: number): boolean {
  return status === 429 || status === 408 || status >= 500;
}

/**
 * Subrequest budget exhaustion is neither a provider failure nor "no data". Catch blocks that
 * would otherwise turn an error into an empty or null result must call this first, so the error
 * reaches the worker, which defers the job without consuming an attempt.
 */
export function rethrowIfBudgetExhausted(err: unknown): void {
  if (err instanceof SubrequestBudgetExceeded) throw err;
}

export function isPermanentProviderError(err: unknown): err is ProviderPermanentError {
  return err instanceof ProviderPermanentError;
}

/**
 * Maps a non-OK HTTP status to the classified provider error.
 * Returns `null` for HTTP 404, which callers treat as a definitive "no data" (Unavailable) result.
 */
export function providerErrorForHttpStatus(
  provider: string,
  status: number
): ProviderTransientError | ProviderPermanentError | null {
  if (status === 404) return null;
  if (isTransientHttpStatus(status)) {
    return new ProviderTransientError(`${provider} API error (${status})`, status);
  }
  if (status === 401) {
    return new ProviderPermanentError(
      `${provider} API authentication failed (401): provider credentials/configuration are missing or invalid`,
      'provider_configuration_error',
      status
    );
  }
  if (status === 403) {
    return new ProviderPermanentError(
      `${provider} API authorization denied (403): the request is not permitted`,
      'provider_authorization_error',
      status
    );
  }
  return new ProviderPermanentError(
    `${provider} API rejected the request (${status})`,
    'provider_request_error',
    status
  );
}

/**
 * Explicit per-request timeout (ms) for provider integrations.
 * Configurable via PROVIDER_REQUEST_TIMEOUT_MS (default 15000, clamped 1000..60000).
 */
export function providerRequestTimeoutMs(fallback = 15_000): number {
  const raw = process.env.PROVIDER_REQUEST_TIMEOUT_MS;
  if (raw === undefined || raw.trim() === '') return fallback;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(60_000, Math.max(1_000, Math.floor(parsed)));
}

/** AbortSignal that fires after the provider request timeout. */
export function providerTimeoutSignal(defaultMs = 15_000): AbortSignal {
  return AbortSignal.timeout(providerRequestTimeoutMs(defaultMs));
}
