import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { StateStore } from '../server/state.js';
import { createApp } from '../server/app.js';
import { createModelRuntime, ModelSettingsService, switchingProvider } from '../server/model-runtime.js';
import { defaultModelSelection, type ModelOption, type ModelSelection } from '../shared/model-settings.js';
import { fixtureLearningProvider } from './fixtures/learning.js';
import type { LearningAgentRequest } from '../server/learning-provider.js';
import type { AddressInfo } from 'node:net';

const codexDefault: Required<ModelSelection> = { provider: 'codex', model: 'gpt-6-astra', reasoningEffort: 'high' };
const models: ModelOption[] = [
  { provider: 'codex', id: 'gpt-6-astra', name: 'Astra', efforts: ['low', 'high'], defaultEffort: 'high' },
  { provider: 'codex', id: 'gpt-6-luna', name: 'Luna', efforts: ['low', 'medium'], defaultEffort: 'medium' },
];
test('model selection validates current capabilities and persists without changing learner data', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'imprint-models-'));
  let store = new StateStore(join(dir, 'state.sqlite'));
  let online = true;
  const catalog = async (provider: string) => { if (!online) throw new Error('offline'); return models.filter(m => m.provider === provider); };
  try {
    const before = await store.read(), learning = await store.readLearning();
    const settings = new ModelSettingsService(store, codexDefault, catalog);
    assert.deepEqual((await settings.view()).selection, codexDefault);
    await assert.rejects(settings.save({ model: 'unlisted-model', reasoningEffort: 'high' }), { code: 'MODEL_SELECTION' });
    await assert.rejects(settings.save({ model: 'gpt-6-luna', reasoningEffort: 'ultra' }), { code: 'MODEL_SELECTION' });
    assert.equal(store.readModelSelection(), undefined);
    await assert.rejects(settings.save({ provider: 'claude', model: 'gpt-6-luna', reasoningEffort: 'low' }), { code: 'MODEL_SELECTION' });
    const chosen: ModelSelection = { provider: 'codex', model: 'gpt-6-luna', reasoningEffort: 'low' };
    await settings.save({ model: 'gpt-6-luna', reasoningEffort: 'low' });
    online = false;
    await assert.rejects(settings.save(codexDefault), /offline/);
    assert.deepEqual(store.readModelSelection(), chosen);
    assert.deepEqual(await store.read(), before); assert.deepEqual(await store.readLearning(), learning);
    store.close(); store = new StateStore(join(dir, 'state.sqlite'));
    assert.deepEqual(new ModelSettingsService(store, codexDefault, catalog).selection(), chosen);
  } finally { store.close(); await rm(dir, { recursive: true, force: true }); }
});

test('changing model applies to new calls while a running reply retains its provider and context', async () => {
  let selection: ModelSelection = { ...codexDefault };
  const calls: string[] = [], closed: string[] = [];
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const provider = switchingProvider(() => selection, selected => ({ ...fixtureLearningProvider(),
    model: `${selected.model}/${selected.reasoningEffort}`, managesCompaction: true,
    close: () => { closed.push(selected.model); },
    run: async request => {
      calls.push(`${selected.model}/${selected.reasoningEffort}`);
      if (selected.model === 'gpt-6-astra') await gate;
      await request.onCompaction?.({ status: 'started' });
      await request.onCompaction?.({ status: 'completed' });
      return { text: selected.model, output: [], context: request.input, inputTokens: 12 };
    },
  }));
  const context = [{ type: 'opaque-history', id: 'saved' }];
  const request: LearningAgentRequest = { instructions: '', input: context, tools: [], executeTool: async () => null };
  const first = provider.run(request);
  selection = { model: 'gpt-6-luna', reasoningEffort: 'low' };
  const states: string[] = [];
  const second = await provider.run({ ...request, onCompaction: event => { states.push(event.status); } });
  assert.deepEqual(closed, []);
  assert.deepEqual(second.context, context);
  assert.deepEqual(states, ['started', 'completed']);
  release(); assert.equal((await first).text, 'gpt-6-astra');
  assert.deepEqual(calls, ['gpt-6-astra/high', 'gpt-6-luna/low']);
  assert.deepEqual(closed, ['gpt-6-astra']);
  provider.close?.(); assert.deepEqual(closed, ['gpt-6-astra', 'gpt-6-luna']);
});

test('runtime defaults to Claude Code and keeps the chosen billing connections explicit', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'imprint-model-runtime-'));
  const db = join(dir, 'state.sqlite'), store = new StateStore(db);
  const runtime = createModelRuntime(store, db, {});
  try {
    assert.deepEqual(runtime.settings.selection(), defaultModelSelection);
    assert.equal(runtime.learningProvider?.model, 'claude-opus-5-5 · high · Claude Code');
    assert.equal(runtime.personalizationProvider?.model, 'claude-opus-5-5 · high · Claude Code');
    const api = createModelRuntime(store, db, { IMPRINT_MAIN_PROVIDER: 'openai', IMPRINT_AI_PROVIDER: 'openai' });
    await assert.rejects(api.learningProvider!.listModels!(), { code: 'API_AUTH' }); api.close();
    const codex = createModelRuntime(store, db, { IMPRINT_MAIN_PROVIDER: 'codex' });
    assert.deepEqual(codex.settings.selection(), codexDefault);
    assert.equal(codex.learningProvider?.model, 'gpt-6-astra · high · Codex');
    assert.equal(codex.personalizationProvider?.model, 'gpt-6-astra · high · Codex'); codex.close();
    store.saveModelSelection({ model: 'gpt-6-luna', reasoningEffort: 'low' });
    assert.deepEqual(runtime.settings.selection(), defaultModelSelection);
    store.saveModelSelection({ provider: 'claude', model: 'claude-sonnet-5-5', reasoningEffort: 'low' });
    assert.equal(runtime.learningProvider?.model, 'claude-sonnet-5-5 · low · Claude Code');
    assert.equal(runtime.personalizationProvider?.model, 'claude-sonnet-5-5 · low · Claude Code');
    assert.throws(() => createModelRuntime(store, db, { IMPRINT_MAIN_PROVIDER: 'other' }));
  } finally { runtime.close(); store.close(); await rm(dir, { recursive: true, force: true }); }
});

test('settings routes save validated choices, update health and reject unsupported efforts', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'imprint-model-route-'));
  const app = createApp({ dbPath: join(dir, 'state.sqlite'), legacyStatePath: join(dir, 'none.json'), learningConfigured: false,
    runtimeFactory: store => {
      const settings = new ModelSettingsService(store, codexDefault, async provider => models.filter(m => m.provider === provider));
      const provider = switchingProvider(settings.selection, selection => ({ ...fixtureLearningProvider(), model: `${selection.model}/${selection.reasoningEffort}` }));
      return { settings, learningProvider: provider, personalizationProvider: provider, close: () => provider.close?.() };
    } });
  const server = app.listen(0, '127.0.0.1'); await new Promise<void>(resolve => server.once('listening', resolve));
  const request = (path: string, body?: unknown) => fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}${path}`, body ? { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {});
  try {
    assert.deepEqual((await (await request('/api/model-settings')).json()).selection, codexDefault);
    assert.equal((await request('/api/model-settings', { model: 'gpt-6-luna', reasoningEffort: 'ultra' })).status, 400);
    assert.equal((await request('/api/model-settings', { model: 'gpt-6-luna', reasoningEffort: 'low' })).status, 200);
    assert.equal((await (await request('/api/health')).json()).model, 'gpt-6-luna/low');
    assert.deepEqual((await (await request('/api/export')).json()).modelSelection, { provider: 'codex', model: 'gpt-6-luna', reasoningEffort: 'low' });
  } finally {
    app.locals.learning.stop(); app.locals.assessments.stop(); await app.locals.assessments.settle();
    app.locals.modelRuntime.close(); await new Promise<void>(resolve => server.close(() => resolve())); app.locals.store.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test('a retired model gives way to the newest of its family, and the saved choice is kept', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'imprint-retired-')), store = new StateStore(join(dir, 'state.sqlite'));
  const claude = (id: string, efforts: ModelOption['efforts'] = ['low', 'high']): ModelOption => ({ provider: 'claude', id, name: id, efforts, defaultEffort: 'low' });
  let offered = [claude('claude-haiku-5-5'), claude('claude-opus-5-6'), claude('claude-opus-5-10', ['low']), claude('claude-opus-4-1-20250805')];
  try {
    const settings = new ModelSettingsService(store, defaultModelSelection, async provider => offered.filter(model => model.provider === provider));
    assert.equal(settings.selection().model, defaultModelSelection.model);
    await settings.refresh();
    assert.deepEqual(settings.selection(), { provider: 'claude', model: 'claude-opus-5-10', reasoningEffort: 'low' });
    assert.equal((await settings.view()).selection.model, 'claude-opus-5-10');
    assert.equal(store.readModelSelection(), undefined);
    await settings.save({ provider: 'claude', model: 'claude-haiku-5-5', reasoningEffort: 'high' });
    assert.equal(settings.selection().model, 'claude-haiku-5-5');
    offered = [claude('claude-opus-5-6')];
    await settings.refresh();
    assert.equal(settings.selection().model, 'claude-haiku-5-5');
  } finally { store.close(); await rm(dir, { recursive: true, force: true }); }
});
