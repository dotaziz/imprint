import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { query as sdkQuery } from '@anthropic-ai/claude-agent-sdk';
import { claudeEnvironment, createClaudeLearningProvider, type ClaudeLearningContext } from '../server/claude-learning-provider.js';
import type { LearningAgentRequest } from '../server/learning-provider.js';

type Obj = Record<string, any>;
type Script = (prompt: Obj, options: Obj) => Obj[];
const png = 'data:image/png;base64,iVBORw0KGgo=';
const assistant = (content: Obj[], extra: Obj = {}) => ({ type: 'assistant', parent_tool_use_id: null,
  message: { model: 'claude-opus-5-5', content, usage: { input_tokens: 10, cache_read_input_tokens: 90, output_tokens: 5 } }, ...extra });
const success = (extra: Obj = {}) => ({ type: 'result', subtype: 'success', is_error: false, session_id: 'native-session', ...extra });
const delta = (text: string) => ({ type: 'stream_event', parent_tool_use_id: null, event: { type: 'content_block_delta', delta: { type: 'text_delta', text } } });

function fakeSdk(script: Script, init: Obj = {}) {
  const calls: { prompt: Obj; options: Obj }[] = [];
  const query = (({ prompt, options }: { prompt: AsyncIterable<Obj>; options: Obj }) => {
    let closed = false;
    async function* messages() {
      const iterator = prompt[Symbol.asyncIterator]();
      const first = await iterator.next();
      calls.push({ prompt: first.value, options });
      for (const message of script(first.value, options)) { if (closed) return; yield message; }
    }
    return Object.assign(messages(), {
      close() { closed = true; },
      initializationResult: async () => ({ account: { apiProvider: 'firstParty', subscriptionType: 'Pro' }, models: [], ...init }),
    });
  }) as unknown as typeof sdkQuery;
  return { calls, query };
}
const request = (input: unknown[], extra: Partial<LearningAgentRequest> = {}): LearningAgentRequest =>
  ({ instructions: 'Teach.', input, tools: [], executeTool: async () => null, ...extra });

test('Claude Code runs locked down on the user login, streams text and checkpoints a native session', async () => {
  const cwd = await mkdtemp(join(tmpdir(), 'imprint-claude-'));
  try {
    const sdk = fakeSdk(() => [delta('Hello'), assistant([{ type: 'text', text: 'Hello' }]), delta(' again'),
      { type: 'stream_event', parent_tool_use_id: null, event: { type: 'content_block_start', content_block: { type: 'text' } } },
      delta('Done'), assistant([{ type: 'text', text: 'Done' }]), success()]);
    const provider = createClaudeLearningProvider({ cwd, executable: '/usr/bin/claude', query: sdk.query });
    const streamed: string[] = []; const checkpoints: unknown[][] = [];
    const result = await provider.run(request([{ role: 'user', content: [{ type: 'input_text', text: '/help me' }, { type: 'input_image', image_url: png }] }],
      { runKey: 'run-1', onText: text => { streamed.push(text); }, onCheckpoint: context => { checkpoints.push(context); } }));
    const { options, prompt } = sdk.calls[0];
    assert.deepEqual([options.tools, options.settingSources, options.skills, options.plugins, options.permissionMode, options.permissionPrompts, options.strictMcpConfig],
      [[], [], [], [], 'dontAsk', 'none', true]);
    assert.equal(options.pathToClaudeCodeExecutable, '/usr/bin/claude');
    assert.equal(options.cwd, cwd);
    assert.equal(options.model, 'claude-opus-5-5'); assert.equal(options.effort, 'high');
    assert.equal(options.persistSession, true); assert.equal(options.resume, undefined);
    assert.equal(prompt.client_composed, true);
    assert.deepEqual(prompt.message.content, [{ type: 'text', text: '/help me' },
      { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'iVBORw0KGgo=' } }]);
    assert.equal(streamed.join(''), 'Hello again\n\nDone');
    assert.equal(result.text, 'Hello\n\nDone');
    const marker = result.context![0] as ClaudeLearningContext;
    assert.deepEqual(marker, { type: 'imprint_claude_context', version: 1, sessionId: 'native-session', inputTokens: 105, runKey: 'run-1', text: 'Hello\n\nDone' });
    assert.deepEqual(checkpoints, [[marker]]);
    assert.equal(provider.contextTokens?.(result.context!), 105);

    const replayed = await provider.run(request([marker], { runKey: 'run-1' }));
    assert.equal(replayed.text, 'Hello\n\nDone'); assert.equal(sdk.calls.length, 1);

    await provider.run(request([marker, { role: 'assistant', content: 'A proactive note.' }, { role: 'user', content: 'Next' }], { runKey: 'run-2' }));
    assert.equal(sdk.calls[1].options.resume, 'native-session'); assert.equal(sdk.calls[1].options.forkSession, true);
    assert.match(sdk.calls[1].prompt.message.content[0].text, /since your last reply[\s\S]*Imprint: A proactive note\./);
    assert.deepEqual(sdk.calls[1].prompt.message.content[1], { type: 'text', text: 'Next' });
  } finally { await rm(cwd, { recursive: true, force: true }); }
});

test('Claude Code carries over readable history, structured answers and clean failures', async () => {
  const cwd = await mkdtemp(join(tmpdir(), 'imprint-claude-'));
  try {
    let script: Script = () => [assistant([]), success({ structured_output: { answer: 'ok' } })];
    const sdk = fakeSdk((prompt, options) => script(prompt, options));
    const provider = createClaudeLearningProvider({ cwd, executable: '/usr/bin/claude', query: sdk.query, model: 'claude-opus-5-5', reasoningEffort: 'max' });
    const schema = { $schema: 'https://json-schema.org/draft/2020-12/schema', type: 'object', properties: { answer: { type: 'string' } } };
    assert.deepEqual(await provider.generate({ answer: 'x' } as never, {}, schema), { answer: 'ok' });
    assert.deepEqual(sdk.calls[0].options.outputFormat, { type: 'json_schema', schema: { type: 'object', properties: { answer: { type: 'string' } } } });
    assert.equal(sdk.calls[0].options.persistSession, false); assert.equal(sdk.calls[0].options.effort, 'max');

    const codexMarker = { type: 'imprint_codex_context', version: 1, threadId: 't' };
    await assert.rejects(provider.run(request([codexMarker, { role: 'user', content: 'Hi' }])), { code: 'CLAUDE_CONTEXT_UNSUPPORTED' });
    script = () => [assistant([{ type: 'text', text: 'Welcome back' }]), success()];
    await provider.run(request([codexMarker, { role: 'user', content: 'Hi' }], { history: [{ role: 'user', content: 'Earlier question' }, { role: 'assistant', content: 'Earlier answer' }] }));
    assert.match(sdk.calls.at(-1)!.prompt.message.content[0].text, /Learner: Earlier question\n\nImprint: Earlier answer/);

    script = () => [assistant([{ type: 'text', text: 'Not logged in · Please run /login' }], { error: 'authentication_failed', message: { model: '<synthetic>', content: [] } }),
      success({ is_error: true, api_error: 'no_credential', result: 'Not logged in · Please run /login' })];
    await assert.rejects(provider.run(request([{ role: 'user', content: 'Hi' }])), (error: Obj) => error.code === 'CLAUDE_AUTH' && /run `claude`/i.test(error.message));
    script = () => [{ ...assistant([{ type: 'text', text: 'x' }]), message: { model: 'claude-sonnet-5-5', content: [] } }, success()];
    await assert.rejects(provider.run(request([{ role: 'user', content: 'Hi' }])), { code: 'CLAUDE_MODEL' });
    script = () => [success({ is_error: true, result: "You've hit your limit · resets 3pm" })];
    await assert.rejects(provider.run(request([{ role: 'user', content: 'Hi' }])), { code: 'CLAUDE_LIMIT' });
    // The rejected rate-limit event carries the exact reset; out-of-credit messages are billing, not a limit that resets.
    script = () => [{ type: 'rate_limit_event', rate_limit_info: { status: 'rejected', resetsAt: 1797699600, rateLimitType: 'five_hour' } }, success({ is_error: true, result: "You've hit your limit · resets 3pm" })];
    await assert.rejects(provider.run(request([{ role: 'user', content: 'Hi' }])), (error: Obj) => error.code === 'CLAUDE_LIMIT' && /Resets at 2026-12-19T17:00:00.000Z/.test(String(error.detail)));
    script = () => [success({ is_error: true, result: "You're out of usage credits" })];
    await assert.rejects(provider.run(request([{ role: 'user', content: 'Hi' }])), { code: 'CLAUDE_BILLING' });
    script = () => [assistant([{ type: 'text', text: 'Credit balance is too low' }], { error: 'billing_error', message: { model: '<synthetic>', content: [] } }), success({ is_error: true, result: 'Credit balance is too low' })];
    await assert.rejects(provider.run(request([{ role: 'user', content: 'Hi' }])), (error: Obj) => error.code === 'CLAUDE_BILLING' && /no active plan or credit/.test(error.message));
    await assert.rejects(provider.run(request([{ role: 'user', content: [{ type: 'input_image', image_url: 'data:image/heic;base64,AAAA' }] }])), { code: 'CLAUDE_INPUT' });

    const missing = createClaudeLearningProvider({ cwd, executable: undefined, query: sdk.query });
    const previousPath = process.env.PATH; const previousBin = process.env.CLAUDE_CODE_BIN; const previousHome = process.env.HOME;
    process.env.PATH = cwd; process.env.HOME = cwd; delete process.env.CLAUDE_CODE_BIN;
    try { await assert.rejects(missing.generate('x', {}, schema), (error: Obj) => error.code === 'CLAUDE_UNAVAILABLE' && /run `claude`/i.test(error.message)); }
    finally { process.env.PATH = previousPath; process.env.HOME = previousHome; if (previousBin) process.env.CLAUDE_CODE_BIN = previousBin; }
  } finally { await rm(cwd, { recursive: true, force: true }); }
});

test('Claude Code lists explicit signed-in models and never inherits API billing variables', async () => {
  const models = [
    { value: 'default', resolvedModel: 'claude-opus-5-5', displayName: 'Default', supportedEffortLevels: ['low', 'high'] },
    { value: 'opus', resolvedModel: 'claude-opus-5-5', displayName: 'Opus 5.5', supportedEffortLevels: ['low', 'medium', 'high', 'xhigh', 'max'] },
    { value: 'claude-opus-4-6', resolvedModel: 'claude-opus-4-6', displayName: 'Opus 4.6', overflow: true, supportedEffortLevels: ['low'] },
    { value: 'claude-haiku-4-5', displayName: 'Haiku 4.5' },
  ];
  const signedIn = fakeSdk(() => [], { models });
  assert.deepEqual(await createClaudeLearningProvider({ executable: '/usr/bin/claude', query: signedIn.query, cwd: join(tmpdir(), 'imprint-claude-list') }).listModels!(),
    [{ provider: 'claude', id: 'claude-opus-5-5', name: 'Opus 5.5', efforts: ['low', 'medium', 'high', 'xhigh', 'max'], defaultEffort: 'high' }]);
  const signedOut = fakeSdk(() => [], { models, account: { apiProvider: 'firstParty', tokenSource: 'none' } });
  await assert.rejects(createClaudeLearningProvider({ executable: '/usr/bin/claude', query: signedOut.query, cwd: join(tmpdir(), 'imprint-claude-list') }).listModels!(), { code: 'CLAUDE_AUTH' });
  const env = claudeEnvironment({ PATH: '/bin', HOME: '/home/learner', ANTHROPIC_API_KEY: 'secret', ANTHROPIC_BASE_URL: 'https://proxy', CLAUDE_CODE_USE_BEDROCK: '1' });
  assert.deepEqual(Object.keys(env).filter(key => /ANTHROPIC|BEDROCK/.test(key)), ['ANTHROPIC_API_KEY']);
  assert.equal(env.HOME, '/home/learner');
});

test('Claude Code gets web search only for chat runs while the setting is on', async () => {
  const cwd = await mkdtemp(join(tmpdir(), 'imprint-claude-'));
  try {
    const sdk = fakeSdk((_prompt, options) => [assistant([{ type: 'text', text: '{"answer":"ok"}' }]),
      success(options.outputFormat ? { structured_output: { answer: 'ok' } } : {})]);
    let webSearch = false;
    const provider = createClaudeLearningProvider({ cwd, executable: '/usr/bin/claude', query: sdk.query, webSearch: () => webSearch });
    const schema = { type: 'object', properties: { answer: { type: 'string' } }, required: ['answer'], additionalProperties: false };
    const runAll = async () => {
      await provider.run(request([{ role: 'user', content: 'Hi' }]));
      await provider.run(request([{ role: 'user', content: 'Hi' }], { ephemeral: true, outputSchema: schema }));
      await provider.generate('Prepare.', {}, schema);
    };
    const searches = () => sdk.calls.splice(0).map(({ options }) =>
      [options.tools.includes('WebSearch') || options.allowedTools.includes('WebSearch'), /Web searches/.test(options.systemPrompt.prompt)]);
    await runAll();
    assert.deepEqual(searches(), [[false, false], [false, false], [false, false]]);
    webSearch = true;
    await runAll();
    assert.deepEqual(searches(), [[true, true], [false, false], [false, false]]);
  } finally { await rm(cwd, { recursive: true, force: true }); }
});
