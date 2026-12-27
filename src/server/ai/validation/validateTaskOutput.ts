/**
 * Task output validation.
 * Validates provider output against the task's output schema before the
 * result is returned or cached. Output that fails validation is not stored
 * as a final result.
 */

export type OutputValidationResult<Output> =
  | { ok: true; output: Output }
  | { ok: false; errors: string[] };

export function validateTaskOutput<Output>(
  output: unknown,
  schema: { parse(output: unknown): unknown }
): OutputValidationResult<Output> {
  const errors: string[] = [];

  if (output === null || output === undefined) {
    return { ok: false, errors: ['Output is required.'] };
  }

  // A cached value is stored as a JSON string; parse it before validation.
  let parsedInput: unknown = output;
  if (typeof output === 'string') {
    const trimmed = output.trim();
    const fenceMatch = /^```(?:json)?\s*\r?\n([\s\S]*?)\r?\n```$/i.exec(trimmed);
    const jsonCandidate = fenceMatch ? fenceMatch[1].trim() : trimmed;
    try {
      parsedInput = JSON.parse(jsonCandidate);
    } catch (err) {
      errors.push(`Output failed schema validation: ${err instanceof Error ? err.message : String(err)}`);
      return { ok: false, errors };
    }
  }

  try {
    const parsed = schema.parse(parsedInput);
    return { ok: true, output: parsed as Output };
  } catch (err) {
    errors.push(`Output failed schema validation: ${err instanceof Error ? err.message : String(err)}`);
    return { ok: false, errors };
  }
}

export function isOutputValid<Output>(result: OutputValidationResult<Output>): result is { ok: true; output: Output } {
  return result.ok === true;
}

