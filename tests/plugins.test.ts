import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cp, mkdtemp, rm } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { deflateRawSync } from 'node:zlib';
import type { AddressInfo } from 'node:net';
import { createApp } from '../server/app.js';
import { PluginsService, type PluginSources } from '../server/plugins-service.js';
import { PluginsStore } from '../server/plugins-store.js';
import type { Learning } from '../shared/learnings.js';
import type { PluginInfo } from '../shared/plugins.js';

const examples = new URL('../packages/plugin-sdk/examples/', import.meta.url);

/** A minimal .zip writer: deflated entries, no zip64. */
function zip(files: Record<string, string>) {
  const locals: Buffer[] = [], centrals: Buffer[] = [];
  let offset = 0;
  for (const [name, text] of Object.entries(files)) {
    const data = Buffer.from(text), packed = deflateRawSync(data), nameBytes = Buffer.from(name);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(8, 8); local.writeUInt32LE(packed.length, 18); local.writeUInt32LE(data.length, 22); local.writeUInt16LE(nameBytes.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0); central.writeUInt16LE(8, 10); central.writeUInt32LE(packed.length, 20); central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(nameBytes.length, 28); central.writeUInt32LE(offset, 42);
    locals.push(local, nameBytes, packed); centrals.push(central, nameBytes);
    offset += 30 + nameBytes.length + packed.length;
  }
  const directory = Buffer.concat(centrals), end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(Object.keys(files).length, 8); end.writeUInt16LE(Object.keys(files).length, 10);
  end.writeUInt32LE(directory.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, directory, end]);
}

const manifest = (id: string, permissions: string[]) => JSON.stringify({ id, name: id, version: '1.0.0', minAppVersion: '0.1.0', permissions });
const learning = (id: string, workspaceId: string): Learning => ({ id, markId: 'm', documentId: 'd', courseId: 'a', workspaceId, number: 1, title: 'Consensus', summary: 'Nodes agree.',
  points: [{ id: 'p', text: 'Quorums overlap.', quote: 'q', page: 3 }], fromPage: 1, toPage: 3, day: '2026-12-01', status: 'ready', revision: 1, createdAt: '', updatedAt: '', tags: ['systems'] });

async function service(sources: Partial<PluginSources> = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'imprint-plugins-'));
  const folder = join(dir, 'plugins');
  await cp(new URL('word-count', examples), join(folder, 'word-count'), { recursive: true });
  await cp(new URL('hostile', examples), join(folder, 'hostile'), { recursive: true });
  const asked: string[] = [];
  const plugins = new PluginsService(new PluginsStore(new DatabaseSync(':memory:'), 'learner'), folder, {
    learnings: () => [learning('l1', 'w1'), { ...learning('l2', 'w1'), status: 'extracting' }],
    library: () => ({ courses: [{ id: 'a', title: 'Computing', paused: false, createdAt: '' }], workspaces: [{ id: 'w1', areaId: 'a', title: 'Systems', order: 0, createdAt: '' }],
      documents: [{ id: 'd', courseId: 'a', workspaceId: 'w1', title: 'DDIA', filename: 'ddia.pdf', format: 'pdf', fileSha256: 'x', pageCount: 600, status: 'ready', extractedPages: 600, createdAt: '' }] }),
    map: async () => ({ ideas: [
      { id: 'c1', courseId: 'a', workspaceId: 'w1', title: 'Two-phase commit', state: 'remembered', createdDay: '' },
      { id: 'c2', courseId: 'a', workspaceId: 'w1', state: 'due', createdDay: '' },
      { id: 'c3', courseId: 'a', title: 'Raft', state: 'learned', createdDay: '' }],
      links: [{ id: 'k1', a: 'c1', b: 'c2', status: 'confirmed' }, { id: 'k2', a: 'c1', b: 'c3', status: 'suggested' }] }),
    ask: async prompt => { asked.push(prompt); return 'An answer.'; },
    ...sources,
  }, '0.1.0');
  return { plugins, folder, asked, cleanup: () => rm(dir, { recursive: true, force: true }) };
}

test('plugins start off; turning one on grants only what its manifest asks for', async () => {
  const { plugins, cleanup } = await service();
  try {
    assert.deepEqual(plugins.list().map(p => [p.id, p.enabled]), [['hostile', false], ['word-count', false]]);
    assert.throws(() => plugins.frame('word-count'), { status: 404 });
    await assert.rejects(plugins.rpc('word-count', { method: 'library.list' }), { status: 404 });
    assert.throws(() => plugins.patch('hostile', { enabled: true, granted: ['read:learnings'] }), { status: 400 });
    const on = plugins.patch('hostile', { enabled: true, granted: ['read:map', 'views'] });
    assert.deepEqual([on.enabled, on.granted], [true, ['read:map', 'views']]);
    assert.match(plugins.frame('hostile'), /^<!doctype html>/);
  } finally { await cleanup(); }
});

test('every call is re-checked on the server: ungranted, unknown and client-only calls are refused', async () => {
  const { plugins, asked, cleanup } = await service();
  try {
    plugins.patch('hostile', { enabled: true, granted: ['read:map', 'commands', 'views', 'blocks'] });
    for (const method of ['learnings.list', 'library.list', 'search', 'ask', 'notes.create'])
      await assert.rejects(plugins.rpc('hostile', { method, params: {} }), { status: 403 }, method);
    await assert.rejects(plugins.rpc('hostile', { method: 'db.query', params: {} }), { status: 400 });
    await assert.rejects(plugins.rpc('hostile', { method: '__proto__', params: {} }), { status: 400 });
    await assert.rejects(plugins.rpc('hostile', { method: 'views.open', params: { id: 'report' } }), { status: 400 });
    await assert.rejects(plugins.rpc('hostile', { method: 'map.get', params: { all: true } }), { name: 'ZodError' });
    assert.deepEqual(asked, []);
    plugins.patch('hostile', { granted: ['commands'] });
    await assert.rejects(plugins.rpc('hostile', { method: 'map.get', params: {} }), { status: 403 });
  } finally { await cleanup(); }
});

test('the map leaves out anything still due, and links to it', async () => {
  const { plugins, cleanup } = await service();
  try {
    plugins.patch('hostile', { enabled: true, granted: ['read:map'] });
    const { value } = await plugins.rpc('hostile', { method: 'map.get', params: {}, timeZone: 'UTC' });
    assert.deepEqual(value, { ideas: [{ id: 'c1', areaId: 'a', workspaceId: 'w1', title: 'Two-phase commit' }, { id: 'c3', areaId: 'a', title: 'Raft' }],
      links: [{ a: 'c1', b: 'c3', status: 'suggested' }] });
    assert.doesNotMatch(JSON.stringify(value), /due|state|c2/);
  } finally { await cleanup(); }
});

test('reads return only plain fields: learnings without quotes, resources without files', async () => {
  const { plugins, cleanup } = await service();
  try {
    plugins.patch('word-count', { enabled: true, granted: ['read:learnings', 'read:library'] });
    const learnings = (await plugins.rpc('word-count', { method: 'learnings.list', params: { tag: 'Systems' } })).value as unknown[];
    assert.deepEqual(learnings, [{ id: 'l1', workspaceId: 'w1', documentId: 'd', number: 1, title: 'Consensus', summary: 'Nodes agree.', points: [{ text: 'Quorums overlap.', page: 3 }],
      tags: ['systems'], day: '2026-12-01', fromPage: 1, toPage: 3 }]);
    const library = (await plugins.rpc('word-count', { method: 'library.list', params: {} })).value;
    assert.deepEqual(library, { areas: [{ id: 'a', title: 'Computing' }], workspaces: [{ id: 'w1', areaId: 'a', title: 'Systems' }], resources: [{ id: 'd', workspaceId: 'w1', title: 'DDIA', pageCount: 600 }] });
  } finally { await cleanup(); }
});

test('asks are capped per day across plugins, and notes can be undone', async () => {
  const { plugins, asked, cleanup } = await service();
  try {
    plugins.updateSettings({ askCap: 1 });
    plugins.install(zip({ 'asker/manifest.json': manifest('asker', ['ask:imprint', 'write:notes']), 'asker/main.js': 'module.exports = { activate() {} };' }));
    plugins.patch('asker', { enabled: true, granted: ['ask:imprint', 'write:notes'] });
    assert.deepEqual(await plugins.rpc('asker', { method: 'ask', params: { prompt: 'Explain quorums.' } }), { value: 'An answer.' });
    await assert.rejects(plugins.rpc('asker', { method: 'ask', params: { prompt: 'Again.' } }), { status: 429 });
    assert.deepEqual(asked, ['Explain quorums.']);

    await assert.rejects(plugins.rpc('asker', { method: 'notes.create', params: { workspaceId: 'nope', title: 'x', body: 'y' } }), { status: 404 });
    const note = (await plugins.rpc('asker', { method: 'notes.create', params: { workspaceId: 'w1', title: 'Quorums', body: 'They overlap.' } })).value as { id: string };
    assert.deepEqual(plugins.notes('w1').map(n => [n.title, n.pluginName]), [['Quorums', 'asker']]);
    plugins.undoNote(note.id);
    assert.deepEqual(plugins.notes('w1'), []);
    assert.throws(() => plugins.undoNote(note.id), { status: 404 });
  } finally { await cleanup(); }
});

test('plugin data is its own, size-limited, and calls are rate-limited', async () => {
  const { plugins, cleanup } = await service();
  try {
    plugins.patch('hostile', { enabled: true, granted: [] });
    assert.deepEqual(await plugins.rpc('hostile', { method: 'data.load', params: {} }), { value: null });
    await plugins.rpc('hostile', { method: 'data.save', params: { value: { rows: 1 } } });
    assert.deepEqual(await plugins.rpc('hostile', { method: 'data.load', params: {} }), { value: { rows: 1 } });
    await assert.rejects(plugins.rpc('hostile', { method: 'data.save', params: { value: 'x'.repeat(300_000) } }), { status: 413 });
    let refused = 0;
    for (let i = 0; i < 130; i++) await plugins.rpc('hostile', { method: 'data.load', params: {} }).catch(() => { refused++; });
    assert.ok(refused >= 10, `refused ${refused}`);
  } finally { await cleanup(); }
});

test('installing from a .zip takes only the plugin files, starts off, and an update asking for more turns it off', async () => {
  const { plugins, folder, cleanup } = await service();
  try {
    const installed = plugins.install(zip({ 'flash/manifest.json': manifest('flash', ['views']), 'flash/main.js': 'module.exports = { activate() {} };',
      'flash/../../escape.js': 'bad', 'flash/README.md': 'ignored', '/etc/passwd': 'bad' }));
    assert.deepEqual([installed.id, installed.enabled], ['flash', false]);
    assert.ok(!existsSync(join(folder, '..', 'escape.js')) && !existsSync(join(folder, 'flash', 'README.md')));
    plugins.patch('flash', { enabled: true, granted: ['views'] });
    assert.equal(plugins.install(zip({ 'manifest.json': manifest('flash', ['views']), 'main.js': '' })).enabled, true);
    assert.equal(plugins.install(zip({ 'manifest.json': manifest('flash', ['views', 'ask:imprint']), 'main.js': '' })).enabled, false);
    assert.throws(() => plugins.install(zip({ 'manifest.json': manifest('Bad Id', []), 'main.js': '' })), { status: 400 });
    assert.throws(() => plugins.install(zip({ 'main.js': '' })), { status: 400 });
    assert.throws(() => plugins.install(Buffer.from('not a zip')), { status: 400 });
    plugins.install(zip({ 'manifest.json': manifest('newer', []).replace('"0.1.0"', '"9.0.0"'), 'main.js': '' }));
    assert.equal(plugins.list().find(p => p.id === 'newer')?.error, 'Needs Imprint 9.0.0 or later.');
    assert.throws(() => plugins.patch('newer', { enabled: true }), { status: 409 });
    plugins.remove('flash');
    assert.ok(!existsSync(join(folder, 'flash')));
  } finally { await cleanup(); }
});

test('routes: the frame is served with its own sandboxing policy, and plugins are found in the local data folder', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'imprint-plugin-routes-'));
  await cp(new URL('word-count', examples), join(dir, 'plugins', 'word-count'), { recursive: true });
  const app = createApp({ dbPath: join(dir, 'state.sqlite'), legacyStatePath: join(dir, 'legacy.json'), learningConfigured: false, aiConfigured: false, model: 'test', distPath: join(dir, 'no-dist') });
  const server = app.listen(0, '127.0.0.1');
  await new Promise<void>(resolve => server.once('listening', resolve));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/plugins`;
  try {
    assert.deepEqual(((await (await fetch(url)).json()) as PluginInfo[]).map(p => p.id), ['word-count']);
    assert.equal((await fetch(url + '/word-count/frame')).status, 404);
    const patched = await fetch(url + '/word-count', { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ enabled: true, granted: ['blocks'] }) });
    assert.equal(patched.status, 200);
    const frame = await fetch(url + '/word-count/frame');
    const policy = frame.headers.get('content-security-policy') ?? '';
    assert.match(policy, /default-src 'none'/);
    assert.match(policy, /sandbox allow-scripts/);
    assert.doesNotMatch(policy, /connect-src|allow-same-origin/);
    const denied = await fetch(url + '/word-count/rpc', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ method: 'learnings.list', params: {} }) });
    assert.equal(denied.status, 403);
    const fromFrame = await fetch(url + '/word-count/rpc', { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: 'null' }, body: JSON.stringify({ method: 'data.load', params: {} }) });
    assert.equal(fromFrame.status, 403);
    const upload = await fetch(url + '/install', { method: 'POST', headers: { 'Content-Type': 'application/zip' }, body: zip({ 'manifest.json': manifest('tiny', []), 'main.js': '' }) });
    assert.equal(upload.status, 201);
  } finally {
    await new Promise(resolve => server.close(resolve));
    await rm(dir, { recursive: true, force: true });
  }
});
