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
  /** Model ID used by the provider. Not embedded in task code. */
  readonly modelId: string;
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

/** Registered model presets. Numeric limits are open items from the contract;
 * they must be set through model audit and testing, not guessed. */
export const MODEL_PRESETS: ModelPreset[] = [
  {
    taskId: 'genreClassify',
    providerId: 'gemini',
    modelId: '', // Open item: final model ID set after audit
    requiredCapabilities: { structuredOutput: true, streaming: false, supportsBatch: false },
    promptVersion: 1,
    schemaVersion: 1,
  },
  {
    taskId: 'bookletSummary',
    providerId: 'gemini',
    modelId: '', // Open item
    requiredCapabilities: { structuredOutput: true, streaming: false, supportsBatch: false },
    promptVersion: 1,
    schemaVersion: 1,
  },
  {
    taskId: 'translateBooklet',
    providerId: 'gemini',
    modelId: '', // Open item
    requiredCapabilities: { structuredOutput: true, streaming: false, supportsBatch: false },
    promptVersion: 1,
    schemaVersion: 1,
  },
  {
    taskId: 'metadataCorrection',
    providerId: 'gemini',
    modelId: '', // Open item
    requiredCapabilities: { structuredOutput: true, streaming: false, supportsBatch: false },
    promptVersion: 1,
    schemaVersion: 1,
  },
];

export function getPreset(taskId: string): ModelPreset | undefined {
  return MODEL_PRESETS.find((p) => p.taskId === taskId);
}

export function getPresetModelId(taskId: string): string | undefined {
  const preset = getPreset(taskId);
  return preset?.modelId;
}
