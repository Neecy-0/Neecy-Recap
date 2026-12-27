/**
 * AI application service.
 *
 * Orchestrates one AI task end-to-end:
 *  1. Look up the task preset (model, versions, capabilities).
 *  2. Validate input against the task's input schema.
 *  3. Run the provider (fallback chain).
 *  4. Validate output against the task's output schema.
 *  5. Cache the result using the contract key format.
 *  6. Track usage.
 *
 * AI output is never the final result until it passes validation.
 * Tasks only import ports; they never access the database directly or know
 * concrete providers.
 */

import { validateTaskInput } from '../validation/validateTaskInput.ts';
import { validateTaskOutput } from '../validation/validateTaskOutput.ts';
import { aiCacheKey, type CacheKeyParts } from '../ports/aiCachePort.ts';
import { hashInput, putCachedAiResult, type AiCacheDeps } from '../aiCache.ts';
import { createBudgetPort } from '../ports/budgetPort.ts';
import { AiConfigurationError, AiInputError } from '../ports/errors.ts';
import type { AiRuntime } from '../composition/createAiRuntime.ts';
import type { AiCachePort } from '../ports/aiCachePort.ts';
import type { BudgetPort } from '../ports/budgetPort.ts';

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

/**
 * Runs a single AI task through the full pipeline: validate -> provider ->
 * validate -> cache -> track.
 *
 * @param runtime - Assembled AI runtime (composition layer).
 * @param taskId - Task identifier (must match a preset).
 * @param input - Raw task input (untrusted).
 * @param inputSchema - Task input schema (encode/decode).
 * @param outputSchema - Task output schema (parse).
 * @param taskVersion - Task version.
 * @param promptVersion - Prompt version.
 * @param schemaVersion - Schema/model contract version.
 */
export async function runTask<Input = unknown, Output = unknown>(
  runtime: AiRuntime,
  {
    taskId,
    input,
    inputSchema,
    outputSchema,
    taskVersion,
    promptVersion,
    schemaVersion,
  }: {
    taskId: string;
    input: unknown;
    inputSchema: { encode(input: unknown): string; decode(input: unknown): unknown };
    outputSchema: { parse(output: unknown): unknown };
    taskVersion: number;
    promptVersion: number;
    schemaVersion: number;
  },
): Promise<RunTaskResult<Output>> {
  const preset = runtime.getPreset(taskId);
  if (!preset) {
    throw new AiConfigurationError(`No model preset registered for task "${taskId}".`);
  }
  if (!preset.modelId) {
    throw new AiConfigurationError(
      `No model ID set for task "${taskId}" preset. Set it in src/server/ai/providers/presets.ts.`,
    );
  }

  // 1. Validate input.
  const inputValidation = validateTaskInput(input, inputSchema);
  if (!inputValidation.ok) {
    throw new AiInputError(
      `Invalid input for task "${taskId}": ${inputValidation.errors.join('; ')}`,
    );
  }
  const decodedInput = inputValidation.input;

  // 2. Build the contract key for caching.
  const inputHash = hashInput(JSON.stringify(decodedInput ?? ''));
  const cacheKeyParts: CacheKeyParts = {
    taskId,
    taskVersion,
    promptVersion: preset.promptVersion,
    schemaVersion: preset.schemaVersion,
    inputHash,
  };
  const cacheKey = aiCacheKey(cacheKeyParts);

  // 3. Check cache first.
  if (runtime.cache) {
    try {
      const hit = await runtime.cache.get(cacheKey);
      if (hit !== null) {
        const parsed = validateTaskOutput(hit, outputSchema);
        if (parsed.ok) {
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
        // Cached value failed validation: treat as miss.
      }
    } catch {
      // Best-effort cache read: a failure is a miss.
    }
  }

  // 4. Run the provider.
  const request = {
    taskId,
    taskVersion,
    promptVersion: preset.promptVersion,
    schemaVersion: preset.schemaVersion,
    input: decodedInput,
    modelConfig: {
      requiredCapabilities: preset.requiredCapabilities,
      modelId: preset.modelId,
    },
  };

  let result;
  try {
    result = await runtime.provider.complete(request);
  } catch (err) {
    if (err instanceof AiConfigurationError) throw err;
    throw err;
  }

  // 5. Validate output.
  const outputValidation = validateTaskOutput(result.output, outputSchema);
  if (!outputValidation.ok) {
    throw new AiConfigurationError(
      `Provider output failed validation for task "${taskId}": ${outputValidation.errors.join('; ')}`,
    );
  }
  const validatedOutput = outputValidation.output as Output;

  // 6. Cache the result (best-effort).
  const serialized = JSON.stringify(validatedOutput);
  if (runtime.cache) {
    const budget = createBudgetPort({ allowReserved: true });
    try {
      await putCachedAiResult(cacheKey, serialized, runtime.cache as unknown as AiCacheDeps, budget);
    } catch {
      // Best-effort cache write: result is still returned.
    }
  }

  // 7. Track usage.
  runtime.usage.record({
    taskId,
    providerId: result.providerId,
    modelId: result.modelId,
    inputTokens: result.inputTokens,
    outputTokens: result.outputTokens,
    latencyMs: result.latencyMs,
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

export interface BatchOptions {
  taskId: string;
  inputs: unknown[];
  inputSchema: { encode(input: unknown): string; decode(input: unknown): unknown };
  outputSchema: { parse(output: unknown): unknown };
  taskVersion: number;
  promptVersion: number;
  schemaVersion: number;
}

/**
 * Runs one task over many inputs. Each input is processed independently through
 * `runTask`. One failure does not stop the batch. Budget exhaustion leaves the
 * rest pending.
 */
export async function runTaskBatch(
  runtime: AiRuntime,
  options: BatchOptions,
): Promise<BatchResult> {
  const { taskId, inputs, inputSchema, outputSchema, taskVersion, promptVersion, schemaVersion } =
    options;

  const items: BatchItemResult[] = inputs.map((_, index) => ({
    index,
    status: 'pending' as const,
  }));

  const budget = createBudgetPort({ allowReserved: true });
  let budgetStopped = false;

  for (let i = 0; i < inputs.length && !budgetStopped; i++) {
    if (!budget.canSpend(BATCH_RESERVE)) {
      budgetStopped = true;
      break;
    }

    try {
      budget.spend(BATCH_RESERVE);
      const result = await runTask(runtime, {
        taskId,
        input: inputs[i],
        inputSchema,
        outputSchema,
        taskVersion,
        promptVersion,
        schemaVersion,
      });

      if (result.cached) {
        items[i].status = 'cached';
        items[i].output = result.output;
      } else {
        items[i].status = 'completed';
        items[i].output = result.output;
      }
    } catch (err) {
      items[i].status = 'error';
      items[i].error =
        err instanceof Error ? err.message : 'Provider call failed.';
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