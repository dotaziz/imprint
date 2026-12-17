import assert from 'node:assert/strict';
import { test } from 'node:test';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { DatabaseSync } from 'node:sqlite';
import { createApp } from '../server/app.js';
import { PreferencesStore } from '../server/preferences-store.js';
import type { StateStore } from '../server/state.js';
import type { Embedder } from '../server/search-embedder.js';
import { defaultPreferences, learningModeFor, scheduleSettingsFor, type Preferences } from '../shared/preferences.js';
import type { AwaySettings } from '../shared/away.js';
import type { AboutInfo, StorageUsage } from '../shared/data.js';

const embedder: Embedder = { model: 'synthetic', dimensions: 2, embed: texts => Promise.resolve(texts.map(() => new Float32Array([1, 0]))), close() {} };

async function fixture(withSearch = false) {
  const dir = await mkdtemp(join(tmpdir(), 'imprint-settings-'));
  const options = { dbPath: join(dir, 'state.sqlite'), legacyStatePath: join(dir, 'legacy.json'), aiConfigured: false, learningConfigured: false, model: 'test', ...(withSearch ? { embedder } : {}) };
  let app = createApp(options);
  let server = app.listen(0, '127.0.0.1');
  await new Promise<void>(resolve => server.once('listening', resolve));
  const url = () => `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const stop = async () => {
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    app.locals.search?.stop();
    (app.locals.store as StateStore).close();
  };
  const request = async <T>(route: string, method = 'GET', data?: unknown) => {
    const response = await fetch(url() + route, { method, headers: data === undefined ? {} : { 'Content-Type': 'application/json' }, body: data === undefined ? undefined : JSON.stringify(data) });
    return { status: response.status, body: await response.json() as T & { error?: string } };
  };
  return {
    dir, request, app: () => app,
    restart: async () => { await stop(); app = createApp(options); server = app.listen(0, '127.0.0.1'); await new Promise<void>(resolve => server.once('listening', resolve)); },
    close: async () => { await stop(); await rm(dir, { recursive: true, force: true }); },
  };
}

test('preferences start at the defaults, save partial changes, survive a restart, reach the server getter, and drop quiet hours and the daily cap', async () => {
  const f = await fixture();
  try {
    const first = await f.request<Preferences>('/api/preferences');
    const { scheduler, scheduleHistory, ...rest } = first.body;
    assert.deepEqual(rest, defaultPreferences);
    assert.equal(scheduler, 'adaptive', 'a new learner starts on Adaptive');
    assert.equal(scheduleHistory?.length, 1, 'the first choice is recorded');
    const evenings = [{ time: '18:30', days: [5, 1, 1] }];
    const patched = await f.request<Preferences>('/api/preferences', 'PATCH', { usualTimes: evenings, workspaces: { a: { times: [{ time: '07:00', days: [0] }] }, b: { send: 'inApp' } }, typingAnswers: true });
    assert.equal(patched.status, 200);
    assert.deepEqual(patched.body.usualTimes, [{ time: '18:30', days: [1, 5] }]);
    assert.equal(patched.body.notifications, true);
    assert.ok(patched.body.updatedAt);
    await f.restart();
    assert.deepEqual((await f.request<Preferences>('/api/preferences', 'PATCH', { workspaces: { a: null } })).body.workspaces, { b: { send: 'inApp' } });
    assert.equal((f.app().locals.preferences as () => Preferences)().typingAnswers, true);
    for (const bad of [{ dailyCap: 8 }, { quietHours: null }, { usualTimes: [{ time: '25:00', days: [1] }] }, { usualTimes: [{ time: '08:00', days: [] }] }, { unknown: true }, { notifications: 'yes' }]) {
      assert.equal((await f.request('/api/preferences', 'PATCH', bad)).status, 400, JSON.stringify(bad));
    }

    const db = new DatabaseSync(':memory:');
    const legacy = new PreferencesStore(db, 'learner');
    db.prepare('INSERT INTO preferences (learner_id, payload) VALUES (?, ?)').run('learner', JSON.stringify({ notifications: false, quietHours: { from: '22:00', to: '08:00' }, dailyCap: 20, usualTimes: 'bad', typingAnswers: true }));
    assert.deepEqual(legacy.read(), { ...defaultPreferences, notifications: false, typingAnswers: true });
    const existing = new PreferencesStore(db, 'learner', () => true);
    assert.equal(existing.read().scheduler, 'book', 'a learner with schedules keeps The book, recorded on first run');
    assert.equal(new PreferencesStore(db, 'learner', () => false).read().scheduler, 'book');
    const changed = existing.update({ scheduler: 'adaptive', longestGap: 60, workspaces: { a: { longestGap: 30 } } });
    assert.deepEqual(changed.scheduleHistory?.map(c => [c.workspaceId, c.record.scheduler, c.record.longestGap]), [[undefined, 'book', null], [undefined, 'adaptive', 60], ['a', 'adaptive', 30]]);
    assert.equal(new PreferencesStore(new DatabaseSync(':memory:'), 'learner', () => false).read().scheduler, 'adaptive');
    db.close();
  } finally { await f.close(); }
});

test('spacing: a workspace\'s own schedule and longest gap override the general ones, "Same as general" clears them, and each change is recorded', () => {
  const db = new DatabaseSync(':memory:');
  try {
    const store = new PreferencesStore(db, 'learner', () => true);
    store.update({ longestGap: 90, workspaces: { w: { times: [{ time: '07:00', days: [1] }] } } });
    const own = store.update({ workspaces: { w: { scheduler: 'adaptive', longestGap: 30 } } });
    assert.deepEqual(scheduleSettingsFor(own, 'w'), { scheduler: 'adaptive', longestGap: 30 });
    assert.deepEqual(scheduleSettingsFor(own, 'other'), { scheduler: 'book', longestGap: 90 });
    assert.deepEqual(own.scheduleHistory?.at(-1)?.workspaceId, 'w');
    const general = store.update({ workspaces: { w: { scheduler: null, longestGap: null } } });
    assert.deepEqual(general.workspaces.w, { times: [{ time: '07:00', days: [1] }] }, 'only the cleared choices go');
    assert.deepEqual(scheduleSettingsFor(general, 'w'), { scheduler: 'book', longestGap: 90 });
    assert.deepEqual(general.scheduleHistory?.map(c => [c.workspaceId, c.record.scheduler, c.record.longestGap]),
      [[undefined, 'book', null], [undefined, 'book', 90], ['w', 'adaptive', 30], ['w', 'book', 90]]);
  } finally { db.close(); }
});

test('learning mode: remember more details by default, a workspace can choose its own, "Same as general" clears it, and the schedule history is untouched', () => {
  const db = new DatabaseSync(':memory:');
  try {
    const store = new PreferencesStore(db, 'learner', () => true);
    const start = store.read();
    assert.equal(learningModeFor(start), 'memorise');
    assert.equal(learningModeFor(start, 'w'), 'memorise');
    const own = store.update({ workspaces: { w: { learningMode: 'understand', times: [{ time: '07:00', days: [1] }] } } });
    assert.equal(learningModeFor(own, 'w'), 'understand');
    assert.equal(learningModeFor(own, 'other'), 'memorise');
    const general = store.update({ learningMode: 'understand', workspaces: { w: { learningMode: 'memorise' } } });
    assert.equal(learningModeFor(general), 'understand');
    assert.equal(learningModeFor(general, 'other'), 'understand');
    assert.equal(learningModeFor(general, 'w'), 'memorise');
    const cleared = store.update({ workspaces: { w: { learningMode: null } } });
    assert.deepEqual(cleared.workspaces.w, { times: [{ time: '07:00', days: [1] }] });
    assert.equal(learningModeFor(cleared, 'w'), 'understand');
    assert.equal(cleared.scheduleHistory?.length, start.scheduleHistory?.length, 'a mode change never touches the schedule');
    assert.throws(() => store.update({ learningMode: 'balanced' }));
    assert.throws(() => store.update({ learningMode: null }));
  } finally { db.close(); }
});

test('away settings keep secrets on the server, keep or clear them on request, and a test needs a complete channel', async () => {
  const f = await fixture();
  try {
    const initial = await f.request<AwaySettings>('/api/away');
    assert.equal(initial.body.email.enabled, false);
    assert.equal(initial.body.email.hasPassword, false);
    const refused = await f.request('/api/away/email', 'PATCH', { enabled: true, address: 'learner@example.com' });
    assert.equal(refused.status, 400);
    const secret = 'synthetic-app-password-1234';
    const saved = await f.request<AwaySettings>('/api/away/email', 'PATCH', {
      enabled: true, address: 'learner@example.com', user: 'learner@example.com', smtpHost: 'smtp.example.com', smtpPort: 465, imapHost: 'imap.example.com', imapPort: 993, password: secret,
    });
    assert.equal(saved.status, 200);
    assert.equal(saved.body.email.hasPassword, true);
    assert.ok(!JSON.stringify(saved.body).includes(secret));
    const kept = await f.request<AwaySettings>('/api/away/email', 'PATCH', { smtpPort: 587 });
    assert.equal(kept.body.email.hasPassword, true);
    assert.equal(kept.body.email.smtpPort, 587);
    assert.ok(!JSON.stringify((await f.request('/api/away')).body).includes(secret));
    assert.equal((await f.request('/api/away/email', 'PATCH', { password: null })).status, 400, 'an enabled channel keeps its password');
    const off = await f.request<AwaySettings>('/api/away/email', 'PATCH', { enabled: false, password: null });
    assert.equal(off.body.email.hasPassword, false);
    const badHost = await f.request('/api/away/email', 'PATCH', { smtpHost: 'not a host' });
    assert.deepEqual([badHost.status, badHost.body.error], [400, 'Check the SMTP server.']);

    const token = 'synthetic-whatsapp-token';
    const appSecret = 'synthetic-app-secret';
    const chat = await f.request<AwaySettings>('/api/away/whatsapp', 'PATCH', { enabled: true, number: '+1 555 010 0999', phoneNumberId: '123456789', accessToken: token, appSecret });
    assert.equal(chat.status, 200);
    assert.equal(chat.body.whatsapp.number, '+15550100999');
    assert.equal(chat.body.whatsapp.hasToken, true);
    assert.equal(chat.body.whatsapp.hasAppSecret, true);
    assert.match(chat.body.whatsapp.verifyToken ?? '', /^[\w-]{20,}$/);
    assert.ok(!JSON.stringify(chat.body).includes(token) && !JSON.stringify(chat.body).includes(appSecret));
    assert.equal((await f.request('/api/away/whatsapp', 'PATCH', { number: '5550100' })).status, 400);

    await f.request('/api/away/whatsapp', 'PATCH', { enabled: false, accessToken: null });
    for (const channel of ['email', 'whatsapp']) assert.equal((await f.request(`/api/away/${channel}/test`, 'POST', {})).status, 400);
  } finally { await f.close(); }
});

test('your data reports storage, version and licences, backs up through the backup script and rebuilds the index', async () => {
  const f = await fixture(true);
  try {
    const storage = await f.request<StorageUsage>('/api/data/storage');
    assert.equal(storage.status, 200);
    assert.deepEqual(Object.keys(storage.body).sort(), ['books', 'models', 'search', 'total', 'work']);
    assert.ok(storage.body.total > 0);
    const about = await f.request<AboutInfo>('/api/data/about');
    const manifest = JSON.parse(await readFile('package.json', 'utf8')) as { version: string };
    assert.equal(about.body.version, manifest.version);
    assert.equal(about.body.licence, 'Apache-2.0');
    assert.ok(about.body.dependencies.some(dependency => dependency.name === 'react' && dependency.licence === 'MIT'));
    const reindexed = await f.request('/api/data/reindex', 'POST', {});
    assert.deepEqual(reindexed.body, { documents: 0, learnings: 0 });
    const backup = await f.request<{ name: string }>('/api/data/backup', 'POST', {});
    assert.equal(backup.status, 201, backup.body.error);
    assert.match(backup.body.name, /^imprint-.*\.sqlite$/);
    assert.ok(existsSync(join(f.dir, 'backups', backup.body.name)));
    assert.ok((await readdir(join(f.dir, 'backups'))).every(name => !name.endsWith('.partial')));
  } finally { await f.close(); }
});

test('rebuilding the index without local search says so', async () => {
  const f = await fixture();
  try {
    const response = await f.request('/api/data/reindex', 'POST', {});
    assert.equal(response.status, 503);
  } finally { await f.close(); }
});
