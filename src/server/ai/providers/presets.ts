/**
 * Per-task model presets.
 * Model configuration lives here, not in task implementations. Tasks reference a
 * preset by task ID; the preset selects model ID, provider preference, and
 * required capabilities. Changing a model does not require changing a task as
 * long as input and output stay compatible.
 */

export interface ModelPreset {
  /** Task ID this preset applies to. */
  readonly taskId: string;
  /** Provider that should serve this task (primary choice). */
  readonly providerId: string;
  /** Default model ID used by the primary provider. Overridable via env/composition. */
  readonly modelId: string;
  /** Optional default model IDs per provider for fallback routing. */
  readonly providerModels?: Record<string, string>;
  /** Required provider capabilities for this task. */
  readonly requiredCapabilities: {
    structuredOutput: boolean;
    streaming: boolean;
    supportsBatch: boolean;
    maxContextTokens?: number;
  };
  /** Prompt version used with this model. */
  readonly promptVersion: number;
  /** Schema version used with this model. */
  readonly schemaVersion: number;
}

/** Default provider model IDs (can be overridden via GEMINI_MODEL_ID / OPENROUTER_MODEL_ID / WORKERS_AI_MODEL_ID). */
export const DEFAULT_PROVIDER_MODELS = {
  gemini: 'gemini-helium',
  openrouter: 'openrouter/free',
  'workers-ai': '@cf/meta/llama-3.1-8b-instruct',
} as const;

/** Registered model presets for all four AI tasks. */
export const MODEL_PRESETS: ModelPreset[] = [
  {
    taskId: 'genreClassify',
    providerId: 'gemini',
    modelId: DEFAULT_PROVIDER_MODELS.gemini,
    providerModels: { ...DEFAULT_PROVIDER_MODELS },
    requiredCapabilities: { structuredOutput: true, streaming: false, supportsBatch: false },
    promptVersion: 2,
    schemaVersion: 2,
  },
  {
    taskId: 'bookletSummary',
    providerId: 'gemini',
    modelId: DEFAULT_PROVIDER_MODELS.gemini,
    providerModels: { ...DEFAULT_PROVIDER_MODELS },
    requiredCapabilities: { structuredOutput: true, streaming: false, supportsBatch: false },
    promptVersion: 2,
    schemaVersion: 2,
  },
  {
    taskId: 'translateBooklet',
    providerId: 'gemini',
    modelId: DEFAULT_PROVIDER_MODELS.gemini,
    providerModels: { ...DEFAULT_PROVIDER_MODELS },
    requiredCapabilities: { structuredOutput: true, streaming: false, supportsBatch: false },
    promptVersion: 2,
    schemaVersion: 2,
  },
  {
    taskId: 'metadataCorrection',
    providerId: 'gemini',
    modelId: DEFAULT_PROVIDER_MODELS.gemini,
    providerModels: { ...DEFAULT_PROVIDER_MODELS },
    requiredCapabilities: { structuredOutput: true, streaming: false, supportsBatch: false },
    promptVersion: 2,
    schemaVersion: 2,
  },
];

export function getPreset(taskId: string): ModelPreset | undefined {
  return MODEL_PRESETS.find((p) => p.taskId === taskId);
}

export function getPresetModelId(taskId: string): string | undefined {
  const preset = getPreset(taskId);
  return preset?.modelId;
}
