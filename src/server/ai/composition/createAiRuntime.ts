/**
 * AI runtime composition.
 *
 * The only place in the AI module that reads environment and assembles concrete
 * providers, cache, budget, and usage tracking. Tasks and providers never read
 * process.env directly; they receive config through this layer.
 *
 * Provider priority (fallback chain): Gemini -> OpenRouter -> Workers AI.
 * A provider that is not configured is simply absent from the chain.
 * Model IDs are open items (empty strings) until set through presets.
 */

import { createBudgetPort } from '../ports/budgetPort.ts';
import { createR2Cache } from '../cache/r2Cache.ts';
import { GeminiProvider } from '../providers/gemini.ts';
import { OpenRouterProvider } from '../providers/openAiCompatible.ts';
import { WorkersAiProvider } from '../providers/workersAi.ts';
import { FallbackProvider } from '../providers/fallback.ts';
import { MODEL_PRESETS, getPreset } from '../providers/presets.ts';
import { UsageTracker } from '../usage/usageTracker.ts';
import { genreClassifyTask } from '../tasks/genreClassify.ts';
import { bookletSummaryTask } from '../tasks/bookletSummary.ts';
import { translateBookletTask } from '../tasks/translateBooklet.ts';
import { metadataCorrectionTask } from '../tasks/metadataCorrection.ts';
import { runTask } from '../application/aiService.ts';
import type { AiProvider } from '../ports/aiProvider.ts';
import type { AiCachePort } from '../ports/aiCachePort.ts';
import type { BudgetPort } from '../ports/budgetPort.ts';
import type { ModelPreset } from '../providers/presets.ts';
import type { ArtworkR2Bucket } from '../../platform/workerBindings.ts';
import type { AiTask } from '../ports/aiTask.ts';

export interface AiRuntime {
  provider: AiProvider;
  cache: AiCachePort;
  budget: BudgetPort;
  usage: UsageTracker;
  presets: ModelPreset[];
  getPreset: (taskId: string) => ModelPreset | undefined;
  tasks: Map<string, AiTask>;
}

export interface RunTaskByIdResult<Output = unknown> {
  output: Output;
  providerId: string;
  modelId: string;
  cached: boolean;
  inputTokens: number;
  outputTokens: number;
  latencyMs: number;
}

/**
 * Runs a registered task by its task id. Looks up the task in the runtime's
 * task registry and runs it through the full pipeline (validate -> provider ->
 * validate -> cache -> track).
 */
export async function runTaskById<Input = unknown, Output = unknown>(
  runtime: AiRuntime,
  taskId: string,
  input: Input,
): Promise<RunTaskByIdResult<Output>> {
  const task = runtime.tasks.get(taskId);
  if (!task) {
    throw new Error(`No task registered for task id "${taskId}".`);
  }

  return runTask<Input, Output>(runtime, {
    taskId: task.id,
    input,
    inputSchema: task.inputSchema,
    outputSchema: task.outputSchema,
    taskVersion: task.version,
    promptVersion: task.promptVersion,
    schemaVersion: task.schemaVersion,
  }) as Promise<RunTaskByIdResult<Output>>;
}

export interface AiRuntimeConfig {
  geminiApiKey?: string;
  openRouterApiKey?: string;
  workersAiBinding:
    | { run(model: string, input: { prompt: string; [key: string]: unknown }): Promise<unknown> }
    | null;
  fallbackRetryLimit?: number;
}

function readRuntimeConfig(env: NodeJS.ProcessEnv): AiRuntimeConfig {
  return {
    geminiApiKey: env.GEMINI_API_KEY?.trim() || undefined,
    openRouterApiKey: env.OPENROUTER_API_KEY?.trim() || undefined,
    workersAiBinding: null,
    fallbackRetryLimit: 2,
  };
}

/**
 * Builds the AI runtime from environment variables only.
 * Intended for Node.js entry points where no Worker bindings exist.
 * Workers AI is unavailable without a binding; Gemini/OpenRouter still work
 * if their API keys are set.
 */
export function createAiRuntime(env: NodeJS.ProcessEnv = process.env): AiRuntime {
  const config = readRuntimeConfig(env);
  return buildRuntime(config);
}

/**
 * Builds the AI runtime from a Worker environment that includes bindings.
 * Intended for the Cloudflare Worker entry point.
 */
export function createAiRuntimeFromBindings(
  env: {
    GEMINI_API_KEY?: string;
    OPENROUTER_API_KEY?: string;
    WORKERS_AI_BINDING?: unknown;
    SUBREQUEST_BUDGET?: string;
  },
  bindings: { ARTWORK_STORAGE?: unknown },
): AiRuntime {
  const config: AiRuntimeConfig = {
    geminiApiKey: env.GEMINI_API_KEY?.trim() || undefined,
    openRouterApiKey: env.OPENROUTER_API_KEY?.trim() || undefined,
    workersAiBinding:
      env.WORKERS_AI_BINDING && typeof env.WORKERS_AI_BINDING === 'object'
        ? (env.WORKERS_AI_BINDING as { run(model: string, input: { prompt: string; [key: string]: unknown }): Promise<unknown> })
        : null,
    fallbackRetryLimit: 2,
  };
  return buildRuntime(config, bindings);
}

function buildRuntime(
  config: AiRuntimeConfig,
  bindings?: { ARTWORK_STORAGE?: unknown },
): AiRuntime {
  const providers: AiProvider[] = [];

  if (config.geminiApiKey) {
    providers.push(
      new GeminiProvider({ apiKey: config.geminiApiKey, modelId: '' }),
    );
  }

  if (config.openRouterApiKey) {
    providers.push(
      new OpenRouterProvider({ apiKey: config.openRouterApiKey, modelId: '' }),
    );
  }

  if (config.workersAiBinding) {
    providers.push(
      new WorkersAiProvider({ binding: config.workersAiBinding, modelId: '' }),
    );
  }

  const provider =
    providers.length > 1
      ? new FallbackProvider({
          providers,
          defaultRetryLimit: config.fallbackRetryLimit ?? 2,
        })
      : providers[0] ?? new FallbackProvider({ providers: [], defaultRetryLimit: 0 });

  const cache = createR2Cache({ bucket: bindings?.ARTWORK_STORAGE as ArtworkR2Bucket | null });
  const budget = createBudgetPort({ allowReserved: true });
  const usage = new UsageTracker();

  const tasks = new Map<string, AiTask>();
  tasks.set(genreClassifyTask.id, genreClassifyTask);
  tasks.set(bookletSummaryTask.id, bookletSummaryTask);
  tasks.set(translateBookletTask.id, translateBookletTask);
  tasks.set(metadataCorrectionTask.id, metadataCorrectionTask);

  return {
    provider,
    cache,
    budget,
    usage,
    presets: MODEL_PRESETS,
    getPreset,
    tasks,
  };
}