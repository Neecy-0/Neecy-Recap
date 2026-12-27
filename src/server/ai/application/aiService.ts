/**
 * AI application service.
 *
 * Orchestrates one AI task end-to-end:
 *  1. Look up the task preset (model, versions, capabilities).
 *  2. Validate input against the task's input schema and rules.
 *  3. Check contract-versioned cache (including modelId) before spending provider budget.
 *  4. Build structured prompt & call the provider (fallback chain).
 *  5. Validate output against the task's output schema (throws AiOutputError on invalid output).
 *  6. Cache validated output (best-effort, <= 64 KB).
 *  7. Track usage (including cache hits and failures).
 */

import { validateTaskInput } from '../validation/validateTaskInput.ts';
import { validateTaskOutput } from '../validation/validateTaskOutput.ts';
import { aiCacheKey, type CacheKeyParts } from '../ports/aiCachePort.ts';
import { AI_CACHE_MAX_BYTES, hashInput } from '../aiCache.ts';
import { AiConfigurationError, AiInputError, AiOutputError } from '../ports/errors.ts';
import type { AiRuntime } from '../composition/createAiRuntime.ts';
import type { AiPromptParts, AiTaskRequestLimits, AiTaskValidationRules } from '../ports/aiTask.ts';

export interface RunTaskResult<Output = unknown> {
  output: Output;
  providerId: string;
  modelId: string;
  cached: boolean;
  inputTokens: number;
  outputTokens: number;
  latencyMs: number;
}

const AI_SPEND = { allowReserved: true } as const;
const BATCH_RESERVE = 1;

export interface RunTaskOptions<Input = unknown> {
  taskId: string;
  input: unknown;
  inputSchema: { encode(input: unknown): string; decode(input: unknown): unknown };
  outputSchema: { parse(output: unknown): unknown };
  taskVersion: number;
  promptVersion: number;
  schemaVersion: number;
  validationRules?: AiTaskValidationRules;
  requestLimits?: AiTaskRequestLimits;
  buildPrompt?: (input: Input) => AiPromptParts;
  requestId?: string;
}

/**
 * Runs a single AI task through the full pipeline:
 * validate -> cache lookup -> prompt -> provider -> validate -> cache put -> track.
 */
export async function runTask<Input = unknown, Output = unknown>(
  runtime: AiRuntime,
  options: RunTaskOptions<Input>
): Promise<RunTaskResult<Output>> {
  const {
    taskId,
    input,
    inputSchema,
    outputSchema,
    taskVersion,
    promptVersion,
    schemaVersion,
    validationRules,
    requestLimits,
    buildPrompt,
    requestId,
  } = options;

  const preset = runtime.getPreset(taskId);
  if (!preset) {
    throw new AiConfigurationError(`No model preset registered for task "${taskId}".`);
  }
  if (!preset.modelId) {
    throw new AiConfigurationError(
      `No model ID set for task "${taskId}" preset. Set it in src/server/ai/providers/presets.ts or environment.`
    );
  }

  // 1. Validate input.
  const inputValidation = validateTaskInput(input, inputSchema, validationRules);
  if (!inputValidation.ok) {
    throw new AiInputError(
      `Invalid input for task "${taskId}": ${inputValidation.errors.join('; ')}`
    );
  }
  const decodedInput = inputValidation.input as Input;

  // Enforce max request size before hitting cache or provider.
  const encodedInput = inputSchema.encode(decodedInput);
  if (
    requestLimits?.maxRequestSizeBytes &&
    Buffer.byteLength(encodedInput, 'utf8') > requestLimits.maxRequestSizeBytes
  ) {
    throw new AiInputError(
      `Input exceeds max request size (${requestLimits.maxRequestSizeBytes} bytes) for task "${taskId}".`
    );
  }

  // 2. Build contract key for caching (includes modelId so model swaps miss cache).
  const effectivePromptVersion = preset.promptVersion ?? promptVersion;
  const effectiveSchemaVersion = preset.schemaVersion ?? schemaVersion;
  const inputHash = hashInput(encodedInput);
  const cacheKeyParts: CacheKeyParts = {
    taskId,
    taskVersion,
    promptVersion: effectivePromptVersion,
    schemaVersion: effectiveSchemaVersion,
    modelId: preset.modelId,
    inputHash,
  };
  const cacheKey = aiCacheKey(cacheKeyParts);

  // 3. Check cache first (does not consume provider budget).
  if (runtime.cache) {
    try {
      const hit = await runtime.cache.get(cacheKey);
      if (hit !== null) {
        const parsed = validateTaskOutput(hit, outputSchema);
        if (parsed.ok) {
          runtime.usage.record({
            requestId,
            taskId,
            providerId: 'cache',
            modelId: preset.modelId,
            inputTokens: 0,
            outputTokens: 0,
            latencyMs: 0,
            cacheHit: true,
            retryCount: 0,
            status: 'cached',
          });
          return {
            output: parsed.output as Output,
            providerId: 'cache',
            modelId: preset.modelId,
            cached: true,
            inputTokens: 0,
            outputTokens: 0,
            latencyMs: 0,
          };
        }
      }
    } catch {
      // Best-effort cache read: treat failure as miss.
    }
  }

  // 4. Build prompt and call the provider.
  const promptParts = buildPrompt ? buildPrompt(decodedInput) : undefined;
  const request = {
    taskId,
    taskVersion,
    promptVersion: effectivePromptVersion,
    schemaVersion: effectiveSchemaVersion,
    input: decodedInput,
    systemPrompt: promptParts?.systemPrompt,
    prompt: promptParts?.prompt,
    maxOutputTokens: requestLimits?.maxOutputTokens,
    timeoutMs: requestLimits?.requestTimeoutMs,
    modelConfig: {
      requiredCapabilities: preset.requiredCapabilities,
      modelId: preset.modelId,
      openRouterModelId: preset.providerModels?.openrouter,
      retryLimit: requestLimits?.retryLimit,
    },
  };

  let result;
  try {
    result = await runtime.provider.complete(request);
  } catch (err) {
    runtime.usage.record({
      requestId,
      taskId,
      providerId: runtime.provider.id,
      modelId: preset.modelId,
      inputTokens: 0,
      outputTokens: 0,
      latencyMs: 0,
      cacheHit: false,
      retryCount: requestLimits?.retryLimit ?? 0,
      status: 'failed',
    });
    throw err;
  }

  // 5. Validate output (throw AiOutputError so retry/fallback policies classify correctly).
  const outputValidation = validateTaskOutput(result.output, outputSchema);
  if (!outputValidation.ok) {
    runtime.usage.record({
      requestId,
      taskId,
      providerId: result.providerId,
      modelId: result.modelId,
      inputTokens: result.inputTokens,
      outputTokens: result.outputTokens,
      latencyMs: result.latencyMs,
      cacheHit: false,
      retryCount: 0,
      status: 'failed',
    });
    throw new AiOutputError(
      `Provider output failed validation for task "${taskId}": ${outputValidation.errors.join('; ')}`
    );
  }
  const validatedOutput = outputValidation.output as Output;

  // 6. Cache validated output (best-effort, respecting size limit and budget port).
  const serialized = JSON.stringify(validatedOutput);
  if (
    runtime.cache &&
    Buffer.byteLength(serialized, 'utf8') <= AI_CACHE_MAX_BYTES &&
    runtime.budget.canSpend(1, AI_SPEND)
  ) {
    try {
      runtime.budget.spend(1, AI_SPEND);
      await runtime.cache.put(cacheKey, serialized);
    } catch {
      // Best-effort cache write: result is still returned.
    }
  }

  // 7. Track usage.
  runtime.usage.record({
    requestId,
    taskId,
    providerId: result.providerId,
    modelId: result.modelId,
    inputTokens: result.inputTokens,
    outputTokens: result.outputTokens,
    latencyMs: result.latencyMs,
    cacheHit: false,
    retryCount: 0,
    status: 'completed',
  });

  return {
    output: validatedOutput,
    providerId: result.providerId,
    modelId: result.modelId,
    cached: false,
    inputTokens: result.inputTokens,
    outputTokens: result.outputTokens,
    latencyMs: result.latencyMs,
  };
}

export interface BatchItemResult {
  index: number;
  status: 'cached' | 'completed' | 'pending' | 'error';
  output?: unknown;
  error?: string;
}

export interface BatchResult {
  taskId: string;
  items: BatchItemResult[];
  budgetStopped: boolean;
  counts: Record<'cached' | 'completed' | 'pending' | 'error', number>;
}

export interface BatchOptions<Input = unknown> {
  taskId: string;
  inputs: unknown[];
  inputSchema: { encode(input: unknown): string; decode(input: unknown): unknown };
  outputSchema: { parse(output: unknown): unknown };
  taskVersion: number;
  promptVersion: number;
  schemaVersion: number;
  validationRules?: AiTaskValidationRules;
  requestLimits?: AiTaskRequestLimits;
  buildPrompt?: (input: Input) => AiPromptParts;
}

/**
 * Runs one task over many inputs. Checks cache hits before spending provider
 * budget so cached items never prematurely stop a batch.
 */
export async function runTaskBatch<Input = unknown>(
  runtime: AiRuntime,
  options: BatchOptions<Input>
): Promise<BatchResult> {
  const {
    taskId,
    inputs,
    inputSchema,
    outputSchema,
    taskVersion,
    promptVersion,
    schemaVersion,
    validationRules,
    requestLimits,
    buildPrompt,
  } = options;

  const items: BatchItemResult[] = inputs.map((_, index) => ({
    index,
    status: 'pending' as const,
  }));

  const preset = runtime.getPreset(taskId);
  let budgetStopped = false;

  for (let i = 0; i < inputs.length && !budgetStopped; i++) {
    // Check cache before spending provider budget.
    if (runtime.cache && preset?.modelId) {
      try {
        const inputCheck = validateTaskInput(inputs[i], inputSchema, validationRules);
        if (inputCheck.ok) {
          const encoded = inputSchema.encode(inputCheck.input);
          const key = aiCacheKey({
            taskId,
            taskVersion,
            promptVersion: preset.promptVersion ?? promptVersion,
            schemaVersion: preset.schemaVersion ?? schemaVersion,
            modelId: preset.modelId,
            inputHash: hashInput(encoded),
          });
          const hit = await runtime.cache.get(key);
          if (hit !== null) {
            const parsed = validateTaskOutput(hit, outputSchema);
            if (parsed.ok) {
              items[i].status = 'cached';
              items[i].output = parsed.output;
              runtime.usage.record({
                taskId,
                providerId: 'cache',
                modelId: preset.modelId,
                inputTokens: 0,
                outputTokens: 0,
                latencyMs: 0,
                cacheHit: true,
                retryCount: 0,
                status: 'cached',
              });
              continue;
            }
          }
        }
      } catch {
        // Fall through to normal execution on cache lookup error.
      }
    }

    if (!runtime.budget.canSpend(BATCH_RESERVE, AI_SPEND)) {
      budgetStopped = true;
      break;
    }

    try {
      runtime.budget.spend(BATCH_RESERVE, AI_SPEND);
      const result = await runTask(runtime, {
        taskId,
        input: inputs[i],
        inputSchema,
        outputSchema,
        taskVersion,
        promptVersion,
        schemaVersion,
        validationRules,
        requestLimits,
        buildPrompt,
      });

      items[i].status = result.cached ? 'cached' : 'completed';
      items[i].output = result.output;
    } catch (err) {
      items[i].status = 'error';
      items[i].error = err instanceof Error ? err.message : 'Provider call failed.';
    }
  }

  const counts: Record<'cached' | 'completed' | 'pending' | 'error', number> = {
    cached: 0,
    completed: 0,
    pending: 0,
    error: 0,
  };
  for (const item of items) counts[item.status]++;

  return { taskId, items, budgetStopped, counts };
}
