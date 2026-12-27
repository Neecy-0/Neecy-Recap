/**
 * Provider registry.
 * Exports provider adapters and the fallback chain. The composition layer
 * (createAiRuntime) assembles providers with environment configuration.
 */

export type { AiProvider, AiProviderCapabilities, AiCompletionRequest, AiCompletionResult } from '../ports/aiProvider.ts';
export { GeminiProvider, type GeminiProviderConfig } from './gemini.ts';
export { OpenRouterProvider, type OpenRouterProviderConfig } from './openAiCompatible.ts';
export { WorkersAiProvider, type WorkersAiProviderConfig, type WorkersAiBinding } from './workersAi.ts';
export { FallbackProvider, type FallbackProviderConfig, type FallbackAttempt } from './fallback.ts';
export type { ModelPreset } from './presets.ts';
export { MODEL_PRESETS, getPreset, getPresetModelId } from './presets.ts';
