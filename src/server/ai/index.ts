/**
 * Neecap AI module public API.
 *
 * Re-exports the contracts, tasks, providers, composition, and application
 * services that make up the AI module. Consumers import from here instead of
 * reaching into internal files directly.
 *
 * Tasks only import ports; they never access the database or know concrete
 * providers. Composition is the only place that reads environment.
 */

// --- Ports (contracts) ---
export type {
  AiProvider,
  AiProviderCapabilities,
  AiCompletionRequest,
  AiCompletionResult,
} from './ports/aiProvider.ts';

export type {
  AiTask,
  AiTaskInputSchema,
  AiTaskOutputSchema,
  AiTaskRequestLimits,
  AiTaskValidationRules,
} from './ports/aiTask.ts';

export type { AiCachePort, CacheKeyParts, CacheInvalidationPolicy } from './ports/aiCachePort.ts';
export type { BudgetPort, BudgetPortOptions } from './ports/budgetPort.ts';
export type { AiTask as AiTaskType } from './ports/aiTask.ts';

export {
  AiConfigurationError,
  AiInputError,
  AiOutputError,
  AiProviderError,
  AiUnsupportedCapabilityError,
  AiBudgetExceededError,
  type AiError,
} from './ports/errors.ts';

// --- Tasks ---
export {
  genreClassifyTask,
  type GenreClassifyInput,
  type GenreClassifyOutput,
  runGenreClassify,
  runGenreClassifyBatch,
} from './tasks/genreClassify.ts';

export {
  bookletSummaryTask,
  type BookletSummaryInput,
  type BookletSummaryOutput,
  runBookletSummary,
  runBookletSummaryBatch,
} from './tasks/bookletSummary.ts';

export {
  translateBookletTask,
  type TranslateBookletInput,
  type TranslateBookletOutput,
  runTranslateBooklet,
  runTranslateBookletBatch,
} from './tasks/translateBooklet.ts';

export {
  metadataCorrectionTask,
  type MetadataCorrectionInput,
  type MetadataCorrectionOutput,
  runMetadataCorrection,
  runMetadataCorrectionBatch,
} from './tasks/metadataCorrection.ts';

export { TASKS } from './tasks/index.ts';

// --- Providers ---
export {
  GeminiProvider,
  type GeminiProviderConfig,
  OpenRouterProvider,
  type OpenRouterProviderConfig,
  WorkersAiProvider,
  type WorkersAiProviderConfig,
  type WorkersAiBinding,
  FallbackProvider,
  type FallbackProviderConfig,
  type FallbackAttempt,
  type ModelPreset,
  MODEL_PRESETS,
  getPreset,
  getPresetModelId,
} from './providers/index.ts';

// --- Composition ---
export {
  createAiRuntime,
  createAiRuntimeFromBindings,
  runTaskById,
  type AiRuntime,
  type AiRuntimeConfig,
  type RunTaskByIdResult,
} from './composition/createAiRuntime.ts';

// --- Application ---
export {
  runTask,
  runTaskBatch,
  type RunTaskResult,
  type BatchResult,
  type BatchItemResult,
  type BatchOptions,
} from './application/aiService.ts';

// --- Cache ---
export { createR2Cache, liveR2Cache, type R2CacheConfig } from './cache/r2Cache.ts';

// --- Usage ---
export { UsageTracker, type AiUsageRecord, type UsageSummary } from './usage/usageTracker.ts';

// --- Validation ---
export {
  validateTaskInput,
  type ValidationResult,
} from './validation/validateTaskInput.ts';
export {
  validateTaskOutput,
  type OutputValidationResult,
  isOutputValid,
} from './validation/validateTaskOutput.ts';