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
