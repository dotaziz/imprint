import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { compareVersions, h, isBlockType, parseManifest } from '../src/index';
import { parseFrameMessage } from '../src/protocol';
import { FRAME_CSP, frameDocument, workerSource } from '../src/frame';

const example = (name: string, file: string) => readFileSync(new URL(`../examples/${name}/${file}`, import.meta.url), 'utf8');

/** Runs the worker runtime and a plugin in a bare VM context standing in for the Worker. */
function worker(code: string) {
  const posted: any[] = [];
  const listeners: ((event: { data: unknown }) => void)[] = [];
  const scope: any = {
    postMessage: (message: unknown) => posted.push(structuredClone(message)),
    addEventListener: (type: string, listener: (event: { data: unknown }) => void) => { if (type === 'message') listeners.push(listener); },
    removeEventListener: () => undefined, setTimeout, Promise, JSON, Error, String, Array, Object, Map,
  };
  scope.self = scope;
  runInNewContext(workerSource(code), scope);
  const send = async (data: unknown) => { for (const listener of listeners) listener({ data }); void scope.onmessage({ data }); await new Promise(resolve => setTimeout(resolve, 5)); };
  return { posted, send };
}

test('manifests are checked against the fixed permission list', () => {
  const good = JSON.parse(example('word-count', 'manifest.json'));
  assert.deepEqual(parseManifest(good), { manifest: good });
  assert.ok('error' in parseManifest({ ...good, permissions: ['read:learnings', 'network'] }));
  assert.ok('error' in parseManifest({ ...good, id: '../escape' }));
  assert.ok('error' in parseManifest({ ...good, version: 'latest' }));
  assert.ok('error' in parseManifest(null));
  assert.equal(compareVersions('0.1.0', '0.2.0'), -1);
  assert.equal(compareVersions('1.0.0-beta', '1.0.0'), 0);
  assert.equal(isBlockType('python'), false);
  assert.equal(isBlockType('chess'), true);
});

test('frame messages are schema-checked; anything unexpected is refused', () => {
  const ready = { v: 1, type: 'ready', registrations: { commands: [{ id: 'open', name: 'Open' }], views: [], blocks: ['chess', 'python', 'plot'] } };
  assert.deepEqual(parseFrameMessage(ready), { ...ready, registrations: { ...ready.registrations, blocks: ['chess'] } });
  assert.ok(parseFrameMessage({ v: 1, type: 'call', id: 1, method: 'map.get', params: {} }));
  assert.equal(parseFrameMessage({ v: 2, type: 'call', id: 1, method: 'map.get', params: {} }), null);
  assert.equal(parseFrameMessage({ v: 1, type: 'call', id: 1, method: 'map.get', params: {}, extra: true }), null);
  assert.equal(parseFrameMessage({ v: 1, type: 'call', id: -1, method: 'map.get', params: {} }), null);
  assert.equal(parseFrameMessage({ v: 1, type: 'call', id: 1, method: 'map.get', params: 'x'.repeat(70_000) }), null);
  assert.equal(parseFrameMessage({ v: 1, type: 'ready', registrations: 'everything' }), null);
  assert.equal(parseFrameMessage({ v: 1, type: 'ready', registrations: { commands: Array.from({ length: 21 }, (_, i) => ({ id: `c${i}`, name: 'x' })), views: [], blocks: [] } }), null);
  assert.equal(parseFrameMessage({ v: 1, type: 'navigate', url: 'https://example.com' }), null);
  assert.equal(parseFrameMessage('ready'), null);
});

test('the frame document carries the strict policy and keeps plugin code out of the markup', () => {
  const html = frameDocument({ code: 'const x = "</script><script>parent.alert(1)</script><!--";', styles: '</style><script>alert(2)</script>' });
  assert.ok(html.includes(`content="${FRAME_CSP}"`));
  assert.match(FRAME_CSP, /default-src 'none'/);
  assert.equal(html.match(/<script/g)?.length, 1);
  assert.equal(html.match(/<\/script/g)?.length, 1);
  assert.equal(html.match(/<\/style/g)?.length, 1);
  assert.ok(!html.includes('<!--'));
});

test('the sample plugin registers, draws a block and renders its view from granted calls', async () => {
  const plugin = worker(example('word-count', 'main.js'));
  await plugin.send({ type: 'init', mode: 'main', granted: ['read:learnings', 'read:library', 'commands', 'views', 'blocks'] });
  const ready = plugin.posted.find(m => m.type === 'ready');
  assert.deepEqual(parseFrameMessage(ready)?.type, 'ready');
  assert.deepEqual(ready.registrations, { commands: [{ id: 'save', name: 'Save word counts as notes' }], views: [{ id: 'counts', title: 'Word count' }], blocks: ['wordcount'] });

  const block = worker(example('word-count', 'main.js'));
  await block.send({ type: 'init', mode: 'block', target: 'wordcount', source: 'one two three', granted: ['blocks'] });
  assert.deepEqual(block.posted.find(m => m.type === 'show').tree, h('p', { class: 'word-count-block' }, '3 words'));
  await block.send({ type: 'source', source: 'one two' });
  assert.equal(block.posted.filter(m => m.type === 'show').at(-1).tree.children[0], '2 words');

  const view = worker(example('word-count', 'main.js'));
  await view.send({ type: 'init', mode: 'view', target: 'counts', granted: ['read:learnings', 'read:library', 'views'] });
  const calls = view.posted.filter(m => m.type === 'call');
  assert.deepEqual(calls.map(c => c.method).sort(), ['learnings.list', 'library.list']);
  for (const call of calls) await view.send({ v: 1, type: 'result', id: call.id, ok: true, value: call.method === 'library.list'
    ? { areas: [], workspaces: [{ id: 'w', areaId: 'a', title: 'Algorithms' }], resources: [] }
    : [{ id: 'l', workspaceId: 'w', summary: 'a b c', points: [{ text: 'd e', page: 1 }] }] });
  const table = JSON.stringify(view.posted.filter(m => m.type === 'show').at(-1).tree);
  assert.match(table, /Algorithms/);
  assert.match(table, /"children":\[5\]/);
  assert.doesNotMatch(table, /Save as note/);
});

test('event handlers stay in the worker; only handler ids cross to the frame', async () => {
  const plugin = worker(`const { h } = require('imprint-plugin');
    module.exports = { activate(imprint) { imprint.blocks.add('clicker', (source, block) => { let n = 0; const draw = () => block.show(h('button', { onClick: () => { n++; draw(); } }, String(n))); draw(); }); } };`);
  await plugin.send({ type: 'init', mode: 'block', target: 'clicker', source: '', granted: ['blocks'] });
  const first = plugin.posted.filter(m => m.type === 'show').at(-1).tree;
  assert.deepEqual(first.props, { onClick: { handler: 1 } });
  await plugin.send({ type: 'event', handler: 1, value: null });
  assert.equal(plugin.posted.filter(m => m.type === 'show').at(-1).tree.children[0], '1');
});

test('a plugin that throws while starting reports a crash', async () => {
  const plugin = worker(`module.exports = { activate() { throw new Error('boom'); } };`);
  await plugin.send({ type: 'init', mode: 'main', granted: [] });
  assert.deepEqual(plugin.posted.at(-1), { v: 1, type: 'crash', message: 'boom' });
  const bad = worker(`require('fs');`);
  assert.match(bad.posted[0].message, /only require "imprint-plugin"/);
});
