/**
 * Reads a concise, key-safe error message from a non-OK AI provider HTTP response.
 * Never echoes raw API keys, Authorization headers, or long payloads.
 */

export function sanitizeProviderMessage(raw: string): string {
  return raw
    .replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer [redacted]')
    .replace(/\b(sk-[A-Za-z0-9_-]{8,}|AIza[A-Za-z0-9_-]{12,})\b/g, '[redacted]')
    .replace(/([?&]key=)[^&\s]+/gi, '$1[redacted]')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 240);
}

export async function readSanitizedProviderError(res: Response): Promise<string> {
  try {
    const text = await res.text();
    if (!text) return '';
    try {
      const parsed = JSON.parse(text) as {
        error?: { message?: unknown } | string;
        message?: unknown;
      };
      if (typeof parsed.error === 'string' && parsed.error.trim()) {
        return sanitizeProviderMessage(parsed.error);
      }
      if (
        parsed.error &&
        typeof parsed.error === 'object' &&
        typeof parsed.error.message === 'string' &&
        parsed.error.message.trim()
      ) {
        return sanitizeProviderMessage(parsed.error.message);
      }
      if (typeof parsed.message === 'string' && parsed.message.trim()) {
        return sanitizeProviderMessage(parsed.message);
      }
    } catch {
      // Fall back to sanitized plain text.
    }
    return sanitizeProviderMessage(text);
  } catch {
    return '';
  }
}
