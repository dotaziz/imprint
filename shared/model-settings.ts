export const reasoningEfforts = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra'] as const;
export type ReasoningEffort = typeof reasoningEfforts[number];
export const modelProviders = ['codex', 'claude', 'openai'] as const;
export type ModelProvider = typeof modelProviders[number];
export const modelProviderNames: Record<ModelProvider, string> = { codex: 'Codex (ChatGPT)', claude: 'Claude Code', openai: 'OpenAI API' };
/** Selections saved before providers were selectable omit `provider` and keep the server-configured one. */
export interface ModelSelection { provider?: ModelProvider; model: string; reasoningEffort: ReasoningEffort; }
export interface ModelOption {
  provider: ModelProvider; id: string; name: string; efforts: ReasoningEffort[]; defaultEffort: ReasoningEffort;
}
export interface ProviderStatus { id: ModelProvider; name: string; error?: string; }
export interface ModelSettingsView { selection: Required<ModelSelection>; models: ModelOption[]; providers: ProviderStatus[]; }
export const defaultModelSelection: Required<ModelSelection> = { provider: 'claude', model: 'claude-opus-5-5', reasoningEffort: 'high' };
export const defaultProviderModels: Record<ModelProvider, string> = { codex: 'gpt-6-astra', claude: 'claude-opus-5-5', openai: 'gpt-6-astra' };

/** `claude-opus-5-5` and `claude-opus-5-6` are both `claude-opus`; `gpt-6-astra` and `gpt-6.3-astra` are both `gpt-astra`. */
export const modelFamily = (id: string) => id.replace(/-\d+(?:[.-]\d+)*(?=-|$)/, '');
const modelVersion = (id: string) => (/-(\d+(?:[.-]\d+)*)(?=-|$)/.exec(id)?.[1] ?? '').split(/[.-]/).filter(part => part && part.length < 8).map(Number);
function newerFirst(a: ModelOption, b: ModelOption) {
  const left = modelVersion(a.id), right = modelVersion(b.id);
  for (let i = 0; i < Math.max(left.length, right.length); i++) if ((left[i] ?? 0) !== (right[i] ?? 0)) return (right[i] ?? 0) - (left[i] ?? 0);
  return 0;
}
/** The newest model on offer from the same family. */
export const newestOfFamily = (id: string, models: ModelOption[]) => models.filter(model => modelFamily(model.id) === modelFamily(id)).sort(newerFirst)[0];
