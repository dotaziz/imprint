import { join, resolve } from 'node:path';
import type { StateStore } from './state.js';
import { defaultModelSelection, defaultProviderModels, newestOfFamily, modelProviderNames, modelProviders, type ModelOption, type ModelProvider, type ModelSelection, type ModelSettingsView } from '../shared/model-settings.js';
import { modelSelectionSchema } from './model-settings-schema.js';
import { createCodexLearningProvider } from './codex-learning-provider.js';
import { createClaudeLearningProvider } from './claude-learning-provider.js';
import { createLearningProvider, LearningProviderError, type LearningAgentProvider } from './learning-provider.js';
import { learningTools } from './learning-service.js';
import { workspaceTools } from './personalization-tools.js';
import { aiSchemas, type AIAsk } from './ai.js';
import { lessonFicheTool } from './lesson-fiche.js';
import { PreferencesStore } from './preferences-store.js';

export function switchingProvider(selection: () => ModelSelection,
  factory: (selection: ModelSelection) => LearningAgentProvider): LearningAgentProvider {
  type Entry = { key: string; provider: LearningAgentProvider; active: number };
  let current: Entry | undefined;
  const entries = new Set<Entry>();
  const release = (entry: Entry) => {
    if (entry !== current && entry.active === 0) { entry.provider.close?.(); entries.delete(entry); }
  };
  const resolveProvider = () => {
    const selected = selection(), key = JSON.stringify(selected);
    if (current?.key !== key) {
      const previous = current;
      current = { key, provider: factory(selected), active: 0 }; entries.add(current);
      if (previous) release(previous);
    }
    return current;
  };
  const use = async <T>(work: (provider: LearningAgentProvider) => Promise<T>) => {
    const entry = resolveProvider(); entry.active++;
    try { return await work(entry.provider); }
    finally { entry.active--; release(entry); }
  };
  return {
    get model() { return resolveProvider().provider.model; },
    get managesCompaction() { return resolveProvider().provider.managesCompaction; },
    contextTokens: context => resolveProvider().provider.contextTokens?.(context),
    listModels: () => use(p => p.listModels?.() ?? Promise.resolve([])),
    run: request => use(p => p.run(request)),
    compact: (input, instructions) => use(p => p.compact(input, instructions)),
    generate: <T>(instructions: string, payload: unknown, schema: Record<string, unknown>) => use(p => p.generate<T>(instructions, payload, schema)),
    close() { for (const entry of entries) entry.provider.close?.(); entries.clear(); current = undefined; },
  };
}

const key = (selection: Required<ModelSelection>) => `${selection.provider}/${selection.model}/${selection.reasoningEffort}`;
type Catalog = (provider: ModelProvider) => Promise<ModelOption[]>;
export class ModelSettingsService {
  constructor(private store: StateStore, private defaults: Required<ModelSelection>, private catalog: Catalog) {}
  /** A selection saved before providers were selectable named a Codex model, so it gives way to the configured default. */
  selection = (): Required<ModelSelection> => {
    const chosen = this.chosen();
    return this.successor?.of === key(chosen) ? { ...this.successor.selection } : chosen;
  };
  private successor?: { of: string; selection: Required<ModelSelection> };
  private chosen(): Required<ModelSelection> {
    const saved = this.store.readModelSelection();
    return saved?.provider ? { ...this.defaults, ...saved, provider: saved.provider } : { ...this.defaults };
  }
  /** When the provider no longer offers the chosen model, its newest relative stands in. The learner's own choice stays saved. */
  private succeed(models: ModelOption[]) {
    const chosen = this.chosen(), offered = models.filter(model => model.provider === chosen.provider);
    if (!offered.length) return;
    const next = offered.some(model => model.id === chosen.model) ? undefined : newestOfFamily(chosen.model, offered);
    this.successor = next && { of: key(chosen), selection: { provider: chosen.provider, model: next.id,
      reasoningEffort: next.efforts.includes(chosen.reasoningEffort) ? chosen.reasoningEffort : next.defaultEffort } };
  }
  /** Checks the chosen model is still offered. */
  async refresh() { this.succeed(await this.catalog(this.chosen().provider)); }
  async view(): Promise<ModelSettingsView> {
    const loaded = await Promise.all(modelProviders.map(async id => {
      try { return { status: { id, name: modelProviderNames[id] }, models: await this.catalog(id) }; }
      catch (error) {
        const message = error instanceof LearningProviderError ? error.message : `Could not load models from ${modelProviderNames[id]}.`;
        return { status: { id, name: modelProviderNames[id], error: message }, models: [] };
      }
    }));
    this.succeed(loaded.flatMap(entry => entry.models));
    return { selection: this.selection(), models: loaded.flatMap(entry => entry.models), providers: loaded.map(entry => entry.status) };
  }
  async save(raw: unknown): Promise<ModelSettingsView> {
    const parsed = modelSelectionSchema.parse(raw);
    const selection = { ...parsed, provider: parsed.provider ?? this.selection().provider };
    const model = (await this.catalog(selection.provider)).find(option => option.id === selection.model);
    if (!model || !model.efforts.includes(selection.reasoningEffort))
      throw new LearningProviderError('MODEL_SELECTION', 'Choose an available model and one of its supported reasoning efforts.');
    this.store.saveModelSelection(selection);
    return this.view();
  }
}

export interface ModelRuntime {
  settings: ModelSettingsService;
  learningProvider?: LearningAgentProvider;
  personalizationProvider?: LearningAgentProvider;
  ai?: AIAsk;
  close(): void;
}

function unavailableProvider(code: string, message: string): LearningAgentProvider {
  const fail = async (): Promise<never> => { throw new LearningProviderError(code, message); };
  return { model: 'unavailable', listModels: fail, run: fail, compact: fail, generate: fail };
}

const isProvider = (value: string): value is ModelProvider => (modelProviders as readonly string[]).includes(value);

export function createModelRuntime(store: StateStore, dbPath: string, env: NodeJS.ProcessEnv = process.env): ModelRuntime {
  const mainConnection = env.IMPRINT_MAIN_PROVIDER || 'claude', tutorConnection = env.IMPRINT_AI_PROVIDER || mainConnection;
  if (!isProvider(mainConnection) || !isProvider(tutorConnection)) throw new Error('Imprint providers must be codex, claude or openai.');
  const configuredModel = { codex: env.CODEX_MAIN_MODEL || env.CODEX_TUTOR_MODEL, openai: env.OPENAI_MAIN_MODEL || env.OPENAI_MODEL, claude: env.CLAUDE_MAIN_MODEL }[mainConnection];
  const defaults = { ...modelSelectionSchema.parse({
    model: configuredModel || defaultProviderModels[mainConnection],
    reasoningEffort: env.IMPRINT_REASONING_EFFORT || defaultModelSelection.reasoningEffort,
  }), provider: mainConnection };
  const preferences = new PreferencesStore(store.db, store.learnerId);
  const webSearch = () => preferences.read().webSearch;
  const codexRuntime = resolve(`${dbPath}.codex`), claudeRuntime = resolve(`${dbPath}.claude`);
  const create = (provider: ModelProvider, selected: ModelSelection, tools: typeof learningTools): LearningAgentProvider => {
    const options = { model: selected.model, reasoningEffort: selected.reasoningEffort, webSearch };
    if (provider === 'openai') return createLearningProvider(env.OPENAI_API_KEY, undefined, options)
      ?? unavailableProvider('API_AUTH', 'Set OPENAI_API_KEY on the server to use the OpenAI API.');
    if (provider === 'claude') return createClaudeLearningProvider({ ...options, cwd: join(claudeRuntime, 'workspace') });
    return createCodexLearningProvider({ ...options, cwd: join(codexRuntime, 'workspace'), stateDir: join(codexRuntime, 'state'), tools });
  };
  const chosenProvider = (connection: ModelProvider) => settings.selection().provider ?? connection;
  const make = (connection: ModelProvider, tools: typeof learningTools): LearningAgentProvider => switchingProvider(
    () => ({ ...settings.selection(), provider: chosenProvider(connection) }),
    selected => create(selected.provider ?? connection, selected, tools));
  const learningProvider = make(mainConnection, learningTools);
  const personalizationProvider = make(tutorConnection, [...workspaceTools, lessonFicheTool]);
  const settings: ModelSettingsService = new ModelSettingsService(store, defaults, async provider => {
    if (provider === chosenProvider(mainConnection)) return learningProvider.listModels!();
    const lister = create(provider, { model: defaultProviderModels[provider], reasoningEffort: defaultModelSelection.reasoningEffort }, learningTools);
    try { return await lister.listModels!(); } finally { lister.close?.(); }
  });
  let active = 0;
  const ai: AIAsk = async (task, instructions, payload, image) => {
    if (active >= 2) throw new Error('AI_BUSY');
    active++;
    try {
      const content: unknown[] = [{ type: 'input_text', text: JSON.stringify(payload) }];
      for (const url of typeof image === 'string' ? [image] : image ?? []) content.push({ type: 'input_image', image_url: url, detail: 'high' });
      const result = await personalizationProvider.run({ instructions, input: [{ role: 'user', content }], tools: [], ephemeral: true,
        outputSchema: aiSchemas[task], executeTool: async () => ({ error: 'Tools are unavailable for this request.' }) });
      return JSON.parse(result.text);
    } finally { active--; }
  };
  return { settings, learningProvider, personalizationProvider, ai,
    close() { learningProvider.close?.(); personalizationProvider.close?.(); } };
}
