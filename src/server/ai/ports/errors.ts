/**
 * AI error types port.
 * Defines the error contract shared by providers, tasks, and application services.
 * No dependency on concrete providers or tasks.
 */

export class AiError extends Error {
  public readonly code: string;
  public readonly retryable: boolean;

  constructor(message: string, code: string, options: { retryable?: boolean } = {}) {
    super(message);
    this.name = 'AiError';
    this.code = code;
    this.retryable = options.retryable ?? false;
  }
}

/** Configuration or environment problem: stop without fallback. */
export class AiConfigurationError extends AiError {
  constructor(message: string) {
    super(message, 'provider_configuration_error', { retryable: false });
    this.name = 'AiConfigurationError';
  }
}

/** Invalid input from caller: stop without fallback. */
export class AiInputError extends AiError {
  constructor(message: string) {
    super(message, 'invalid_input', { retryable: false });
    this.name = 'AiInputError';
  }
}

/** Provider returned output that failed validation: retry limited, then fallback. */
export class AiOutputError extends AiError {
  constructor(message: string) {
    super(message, 'invalid_output', { retryable: true });
    this.name = 'AiOutputError';
  }
}

/** Provider transient failure (network, 429, 5xx): retry limited, then fallback. */
export class AiProviderError extends AiError {
  constructor(message: string, retryable = true) {
    super(message, 'provider_error', { retryable });
    this.name = 'AiProviderError';
  }
}

/** Provider does not meet task capability requirements: skip provider. */
export class AiUnsupportedCapabilityError extends AiError {
  constructor(message: string) {
    super(message, 'unsupported_capability', { retryable: false });
    this.name = 'AiUnsupportedCapabilityError';
  }
}

/** Request or invocation budget exhausted: stop request. */
export class AiBudgetExceededError extends AiError {
  constructor(message: string) {
    super(message, 'budget_exceeded', { retryable: false });
    this.name = 'AiBudgetExceededError';
  }
}
