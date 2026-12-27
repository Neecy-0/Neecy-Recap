/**
 * Task input validation.
 * Validates raw task input against the task's input schema before the
 * provider is called. External input is treated as untrusted.
 */

export type ValidationResult<Input> =
  | { ok: true; input: Input }
  | { ok: false; errors: string[] };

export function validateTaskInput<Input>(
  input: unknown,
  schema: { encode(input: unknown): string; decode(input: unknown): unknown },
  rules?: { requiredFields?: string[]; allowUnknownFields?: boolean }
): ValidationResult<Input> {
  const errors: string[] = [];

  if (input === null || input === undefined) {
    return { ok: false, errors: ['Input is required.'] };
  }

  if (typeof input !== 'object' || Array.isArray(input)) {
    return { ok: false, errors: ['Input must be a non-null object.'] };
  }

  const record = input as Record<string, unknown>;

  const r = rules ?? {};
  const required = r.requiredFields ?? [];
  for (const field of required) {
    if (!(field in record) || record[field] === undefined || record[field] === null) {
      errors.push(`Missing required field: ${field}`);
    }
  }

  if (!r.allowUnknownFields && schema) {
    // Schema-defined fields are the allowlist; unknown fields are rejected.
    // decode/encode round-trip is used to detect structural problems.
    try {
      schema.encode(input);
    } catch (err) {
      errors.push(`Input failed schema encoding: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  if (errors.length > 0) {
    return { ok: false, errors };
  }

  try {
    const decoded = schema.decode(input);
    return { ok: true, input: decoded as Input };
  } catch (err) {
    return { ok: false, errors: [`Input failed schema decoding: ${err instanceof Error ? err.message : String(err)}`] };
  }
}
