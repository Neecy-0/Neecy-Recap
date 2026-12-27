/**
 * AI runtime composition.
 *
 * The only place in the AI module that reads environment and assembles concrete
 * providers, cache, budget, and usage tracking. Tasks and providers never read
 * process.env directly; they receive config through this layer.
 *
 * Provider priority (fallback chain): Gemini -> OpenRouter -> Workers AI.
 * A provider that is not configured is simply absent from the chain.
 */

import { createBudgetPort } from '../ports/budgetPort.ts';
import { createR2Cache } from '../cache/r2Cache.ts';
import { GeminiProvider } from '../providers/gemini.ts';
import { OpenRouterProvider } from '../providers/openAiCompatible.ts';
import { WorkersAiProvider } from '../providers/workersAi.ts';
import { FallbackProvider } from '../providers/fallback.ts';
import { DEFAULT_PROVIDER_MODELS, MODEL_PRESETS, type ModelPreset } from '../providers/presets.ts';
import { UsageTracker, type UsageSink } from '../usage/usageTracker.ts';
import { genreClassifyTask } from '../tasks/genreClassify.ts';
import { bookletSummaryTask } from '../tasks/bookletSummary.ts';
import { translateBookletTask } from '../tasks/translateBooklet.ts';
import { metadataCorrectionTask } from '../tasks/metadataCorrection.ts';
import { runTask } from '../application/aiService.ts';
import type { AiProvider, AiProviderCapabilities } from '../ports/aiProvider.ts';
import type { AiCachePort } from '../ports/aiCachePort.ts';
import type { BudgetPort } from '../ports/budgetPort.ts';
import type { ArtworkR2Bucket } from '../../platform/workerBindings.ts';
import type { AiTask } from '../ports/aiTask.ts';

export interface AiProviderStatus {
  id: string;
  configured: boolean;
  modelId: string;
  capabilities: AiProviderCapabilities;
}

export interface AiRuntime {
  provider: AiProvider;
  cache: AiCachePort;
  budget: BudgetPort;
  usage: UsageTracker;
  presets: ModelPreset[];
  getPreset: (taskId: string) => ModelPreset | undefined;
  tasks: Map<string, AiTask>;
  providerStatuses?: AiProviderStatus[];
  cacheConfigured?: boolean;
  queueConfigured?: boolean;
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
 * task registry and runs it through the full pipeline.
 */
export async function runTaskById<Input = unknown, Output = unknown>(
  runtime: AiRuntime,
  taskId: string,
  input: Input,
  options?: { requestId?: string }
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
    validationRules: task.validationRules,
    requestLimits: task.requestLimits,
    buildPrompt: task.buildPrompt as ((input: Input) => { systemPrompt: string; prompt: string }) | undefined,
    requestId: options?.requestId,
  }) as Promise<RunTaskByIdResult<Output>>;
}

export interface AiRuntimeConfig {
  geminiApiKey?: string;
  geminiModelId?: string;
  openRouterApiKey?: string;
  openRouterModelId?: string;
  workersAiBinding:
    | { run(model: string, input: { prompt: string; [key: string]: unknown }): Promise<unknown> }
    | null;
  workersAiModelId?: string;
  fallbackRetryLimit?: number;
  usageSink?: UsageSink;
  queueConfigured?: boolean;
}

function normalizeSecret(raw?: string): string | undefined {
  if (!raw) return undefined;
  let value = raw.trim();
  if (
    value.length >= 2 &&
    ((value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'")))
  ) {
    value = value.slice(1, -1).trim();
  }
  return value || undefined;
}

function readRuntimeConfig(env: NodeJS.ProcessEnv): AiRuntimeConfig {
  return {
    geminiApiKey: normalizeSecret(env.GEMINI_API_KEY),
    geminiModelId: normalizeSecret(env.GEMINI_MODEL_ID),
    openRouterApiKey: normalizeSecret(env.OPENROUTER_API_KEY),
    openRouterModelId: normalizeSecret(env.OPENROUTER_MODEL_ID),
    workersAiBinding: null,
    workersAiModelId: normalizeSecret(env.WORKERS_AI_MODEL_ID),
    fallbackRetryLimit: 1,
  };
}

/**
 * Builds the AI runtime from Node environment variables only.
 */
export function createAiRuntime(
  env: NodeJS.ProcessEnv = process.env,
  options: { usageSink?: UsageSink } = {}
): AiRuntime {
  const config = readRuntimeConfig(env);
  if (options.usageSink) config.usageSink = options.usageSink;
  return buildRuntime(config);
}

/**
 * Builds the AI runtime from a Cloudflare Worker environment that includes bindings.
 */
export function createAiRuntimeFromBindings(
  env: {
    GEMINI_API_KEY?: string;
    GEMINI_MODEL_ID?: string;
    OPENROUTER_API_KEY?: string;
    OPENROUTER_MODEL_ID?: string;
    WORKERS_AI_BINDING?: unknown;
    WORKERS_AI_MODEL_ID?: string;
    SUBREQUEST_BUDGET?: string;
    AI_JOB_QUEUE?: unknown;
  },
  bindings: { ARTWORK_STORAGE?: unknown; AI_JOB_QUEUE?: unknown },
  options: { usageSink?: UsageSink } = {}
): AiRuntime {
  const config: AiRuntimeConfig = {
    geminiApiKey: normalizeSecret(env.GEMINI_API_KEY),
    geminiModelId: normalizeSecret(env.GEMINI_MODEL_ID),
    openRouterApiKey: normalizeSecret(env.OPENROUTER_API_KEY),
    openRouterModelId: normalizeSecret(env.OPENROUTER_MODEL_ID),
    workersAiBinding:
      env.WORKERS_AI_BINDING && typeof env.WORKERS_AI_BINDING === 'object'
        ? (env.WORKERS_AI_BINDING as {
            run(model: string, input: { prompt: string; [key: string]: unknown }): Promise<unknown>;
          })
        : null,
    workersAiModelId: normalizeSecret(env.WORKERS_AI_MODEL_ID),
    fallbackRetryLimit: 1,
    usageSink: options.usageSink,
    queueConfigured: Boolean(bindings.AI_JOB_QUEUE ?? env.AI_JOB_QUEUE),
  };
  return buildRuntime(config, bindings);
}

function buildRuntime(
  config: AiRuntimeConfig,
  bindings?: { ARTWORK_STORAGE?: unknown }
): AiRuntime {
  const geminiModel = config.geminiModelId || DEFAULT_PROVIDER_MODELS.gemini;
  const openRouterModel = config.openRouterModelId || DEFAULT_PROVIDER_MODELS.openrouter;
  const workersAiModel = config.workersAiModelId || DEFAULT_PROVIDER_MODELS['workers-ai'];

  const presets: ModelPreset[] = MODEL_PRESETS.map((p) => ({
    ...p,
    modelId: p.providerId === 'gemini' ? geminiModel : p.providerId === 'openrouter' ? openRouterModel : workersAiModel,
    providerModels: {
      gemini: geminiModel,
      openrouter: openRouterModel,
      'workers-ai': workersAiModel,
    },
  }));

  const providers: AiProvider[] = [];
  const providerStatuses: AiProviderStatus[] = [
    {
      id: 'gemini',
      configured: Boolean(config.geminiApiKey),
      modelId: geminiModel,
      capabilities: { structuredOutput: true, streaming: false, supportsBatch: false },
    },
    {
      id: 'openrouter',
      configured: Boolean(config.openRouterApiKey),
      modelId: openRouterModel,
      capabilities: { structuredOutput: true, streaming: false, supportsBatch: false },
    },
    {
      id: 'workers-ai',
      configured: Boolean(config.workersAiBinding),
      modelId: workersAiModel,
      capabilities: { structuredOutput: false, streaming: false, supportsBatch: false },
    },
  ];

  if (config.geminiApiKey) {
    providers.push(new GeminiProvider({ apiKey: config.geminiApiKey, modelId: geminiModel }));
  }
  if (config.openRouterApiKey) {
    providers.push(new OpenRouterProvider({ apiKey: config.openRouterApiKey, modelId: openRouterModel }));
  }
  if (config.workersAiBinding) {
    providers.push(new WorkersAiProvider({ binding: config.workersAiBinding, modelId: workersAiModel }));
  }

  const provider =
    providers.length > 1
      ? new FallbackProvider({
          providers,
          defaultRetryLimit: config.fallbackRetryLimit ?? 2,
        })
      : providers[0] ?? new FallbackProvider({ providers: [], defaultRetryLimit: 0 });

  const hasR2 = Boolean(bindings?.ARTWORK_STORAGE);
  const cache = createR2Cache({ bucket: bindings?.ARTWORK_STORAGE as ArtworkR2Bucket | null });
  const budget = createBudgetPort({ allowReserved: true });
  const usage = new UsageTracker({ sink: config.usageSink });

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
    presets,
    getPreset: (taskId: string) => presets.find((p) => p.taskId === taskId),
    tasks,
    providerStatuses,
    cacheConfigured: hasR2,
    queueConfigured: config.queueConfigured ?? false,
  };
}
