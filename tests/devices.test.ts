import assert from 'node:assert/strict';
import { test } from 'node:test';
import { execFileSync } from 'node:child_process';
import { request } from 'node:http';
import { mkdir, mkdtemp, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { createApp } from '../server/app.js';
import { DevicesService } from '../server/devices-service.js';
import { DevicesStore } from '../server/devices-store.js';
import { videoToAnswer } from '../server/devices-video.js';
import type { PageReading } from '../server/notes-folder-ai.js';
import type { StateStore } from '../server/state.js';
import type { DevicesStatus } from '../shared/devices.js';

const photo = 'data:image/png;base64,' + Buffer.from('89504e470d0a1a0a0000000d4948445200000001000000010806000000' + '1f15c4890000000d49444154789c636000010000050001' + '0d0a2db40000000049454e44ae426082', 'hex').toString('base64');

/** A minimal PDF whose pages carry the given drawing operators. */
function pdf(pages: string[]) {
  const objects: string[] = [];
  objects[1] = '<< /Type /Catalog /Pages 2 0 R >>';
  const kids: string[] = [];
  let next = 3;
  for (const content of pages) {
    const page = next++, stream = next++;
    kids.push(`${page} 0 R`);
    objects[page] = `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 400] /Contents ${stream} 0 R >>`;
    objects[stream] = `<< /Length ${content.length} >>\nstream\n${content}\nendstream`;
  }
  objects[2] = `<< /Type /Pages /Kids [${kids.join(' ')}] /Count ${pages.length} >>`;
  let out = '%PDF-1.4\n';
  const offsets: number[] = [];
  for (let i = 1; i < objects.length; i++) { offsets[i] = out.length; out += `${i} 0 obj\n${objects[i]}\nendobj\n`; }
  const xref = out.length;
  out += `xref\n0 ${objects.length}\n0000000000 65535 f \n` + offsets.slice(1).map(o => String(o).padStart(10, '0') + ' 00000 n \n').join('')
    + `trailer\n<< /Size ${objects.length} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`;
  return Buffer.from(out, 'latin1');
}

async function fixture() {
  const dir = await mkdtemp(join(tmpdir(), 'imprint-devices-'));
  const dist = join(dir, '.worktree', 'dist');
  const phone = join(dist, 'phone');
  await mkdir(join(phone, 'fonts'), { recursive: true });
  await mkdir(join(dist, 'fonts'));
  await writeFile(join(dist, 'index.html'), '<!doctype html><title>Imprint</title>');
  await writeFile(join(dist, 'main-1.js'), '');
  await writeFile(join(dist, 'fonts', 'other.woff2'), 'font');
  await writeFile(join(phone, 'phone.html'), '<!doctype html><title>Imprint</title>');
  await writeFile(join(phone, 'styles-1.css'), '@font-face { src: url(/fonts/sans.woff2) }');
  await writeFile(join(phone, 'fonts', 'sans.woff2'), 'font');
  await writeFile(join(phone, 'main-2.js'), 'import "./chunk-1.js";');
  await writeFile(join(phone, 'chunk-1.js'), '');
  const app = createApp({ dbPath: join(dir, 'state.sqlite'), legacyStatePath: join(dir, 'none.json'), learningConfigured: false, aiConfigured: false, distPath: dist,
    phone: { port: 0, address: () => '127.0.0.1' } });
  const devices = app.locals.devices as DevicesService;
  const server = app.listen(0, '127.0.0.1');
  await new Promise<void>(resolve => server.once('listening', resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const desktop = async <T>(path: string, init?: RequestInit) => {
    const response = await fetch(base + path, { ...init, headers: { 'Content-Type': 'application/json', ...init?.headers } });
    return { status: response.status, body: await response.json().catch(() => null) as T };
  };
  return { dir, base, app, devices, desktop, close: async () => {
    await devices.stop();
    server.close(); (app.locals.store as StateStore).close();
    await rm(dir, { recursive: true, force: true });
  } };
}

function phoneClient(url: string) {
  const origin = new URL(url).origin;
  let cookie = '';
  return {
    origin,
    async call<T>(path: string, init: RequestInit = {}) {
      const response = await fetch(origin + path, { ...init, headers: { Origin: origin, ...(cookie ? { Cookie: cookie } : {}), ...init.headers } });
      const set = response.headers.get('set-cookie');
      if (set) cookie = set.split(';')[0];
      const text = await response.text();
      let body: T | string = text;
      try { body = JSON.parse(text) as T; } catch { /* Pages and scripts are not JSON. */ }
      return { status: response.status, body: body as T };
    },
  };
}

test('a phone pairs once by its code, reaches only the phone routes, and loses access when revoked', async () => {
  const f = await fixture();
  try {
    assert.equal((await f.desktop<DevicesStatus>('/api/devices')).body.phones.length, 0);
    const offer = (await f.desktop<{ url: string }>('/api/devices/pairing', { method: 'POST', body: '{}' })).body;
    const token = new URL(offer.url).hash.replace('#pair=', '');
    assert.ok(token.length > 20);
    const phone = phoneClient(offer.url);
    assert.notEqual(new URL(offer.url).port, new URL(f.base).port);

    assert.deepEqual((await phone.call('/api/state')).body, { paired: false, waiting: false });
    assert.equal((await phone.call('/api/pair', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token: 'x'.repeat(30), name: 'Mallory' }) })).status, 403);
    assert.equal((await phone.call('/api/pair', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token, name: 'iPhone' }) })).status, 200);
    assert.deepEqual((await phone.call('/api/state')).body, { paired: true, waiting: false });
    const again = phoneClient(offer.url);
    assert.equal((await again.call('/api/pair', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token, name: 'Second' }) })).status, 403, 'the code works once');

    for (const path of ['/api/devices', '/api/learning', '/api/practice', '/api/devices/inbox?key=a', '/api/health', '/index.html', '/main-1.js', '/phone/main-2.js', '/fonts/other.woff2', '/phone.html', '/%2e%2e/main-1.js'])
      assert.equal((await phone.call(path)).status, 404, path);
    assert.equal((await phone.call('/main-2.js')).status, 200);
    assert.equal((await phone.call('/chunk-1.js')).status, 200);
    assert.equal((await phone.call('/styles-1.css')).status, 200);
    assert.equal((await phone.call('/fonts/sans.woff2')).status, 200);
    assert.equal((await phone.call('/')).status, 200);
    const foreign = await new Promise<number>((resolve, reject) => request(phone.origin + '/api/state', { headers: { Host: 'evil.example' } }, response => { response.resume(); resolve(response.statusCode!); }).on('error', reject).end());
    assert.equal(foreign, 403, 'other host names are refused');
    const crossSite = await phone.call('/api/photos', { method: 'POST', headers: { Origin: 'http://evil.example', 'Content-Type': 'application/json' }, body: JSON.stringify({ images: [photo] }) });
    assert.equal(crossSite.status, 403);

    const status = (await f.desktop<DevicesStatus>('/api/devices')).body;
    assert.equal(status.phones.length, 1);
    assert.equal(status.phones[0].name, 'iPhone');
    assert.equal(status.pairing, null);
    assert.ok(!JSON.stringify(status).includes(token));

    assert.equal((await f.desktop('/api/devices/phones/' + status.phones[0].id, { method: 'DELETE' })).status, 200);
    await assert.rejects(fetch(phone.origin + '/api/state'), 'the home-network listener closes when nothing is paired');
  } finally { await f.close(); }
});

test('photos from the phone land in the answer waiting on the desktop, and only while one waits', async () => {
  const f = await fixture();
  try {
    const offer = (await f.desktop<{ url: string }>('/api/devices/pairing', { method: 'POST', body: '{}' })).body;
    const phone = phoneClient(offer.url);
    const json = { 'Content-Type': 'application/json' };
    await phone.call('/api/pair', { method: 'POST', headers: json, body: JSON.stringify({ token: new URL(offer.url).hash.slice(6), name: 'Android phone' }) });

    const unpaired = phoneClient(offer.url);
    assert.equal((await unpaired.call('/api/photos', { method: 'POST', headers: json, body: JSON.stringify({ images: [photo] }) })).status, 401);
    assert.equal((await phone.call('/api/photos', { method: 'POST', headers: json, body: JSON.stringify({ images: [photo] }) })).status, 409, 'nothing is waiting');

    assert.deepEqual((await f.desktop<{ deliveries: unknown[] }>('/api/devices/inbox?key=practice:practice:0&set=s1&number=1')).body.deliveries, []);
    assert.deepEqual((await phone.call('/api/state')).body, { paired: true, waiting: true });
    assert.equal((await phone.call('/api/photos', { method: 'POST', headers: json, body: JSON.stringify({ images: ['data:image/png;base64,AAAA'] }) })).status, 400);
    assert.equal((await phone.call('/api/photos', { method: 'POST', headers: json, body: JSON.stringify({ images: [photo] }) })).status, 200);
    const { deliveries } = (await f.desktop<{ deliveries: { source: string; images: string[] }[] }>('/api/devices/inbox?key=practice:practice:0&set=s1&number=1')).body;
    assert.equal(deliveries.length, 1);
    assert.equal(deliveries[0].source, 'phone');
    assert.deepEqual(deliveries[0].images, [photo]);
    assert.deepEqual((await f.desktop<{ deliveries: unknown[] }>('/api/devices/inbox?key=practice:practice:0')).body.deliveries, [], 'handed over once');

    assert.equal((await f.desktop('/api/devices/inbox?key=practice:practice:0', { method: 'DELETE' })).status, 204);
    assert.deepEqual((await phone.call('/api/state')).body, { paired: true, waiting: false });
    assert.equal((await phone.call('/api/video', { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: 'x' })).status, 415);
  } finally { await f.close(); }
});

test('a video becomes a few frames and a local transcript, and the upload is removed', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'imprint-video-'));
  try {
    const file = join(dir, 'clip.mp4');
    execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc=size=640x480:rate=10:duration=2', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=2',
      '-c:v', 'mpeg4', '-c:a', 'aac', '-shortest', file]);
    let heard = 0;
    const answer = await videoToAnswer(file, dir, async audio => { heard = audio.length; return ' I wrote the derivative. '; });
    assert.equal(answer.images.length, 3);
    assert.ok(answer.images.every(image => image.startsWith('data:image/jpeg;base64,')));
    assert.equal(answer.transcript, 'I wrote the derivative.');
    assert.ok(heard > 16_000 && heard < 40_000, 'about two seconds of 16 kHz audio');
    await assert.rejects(import('node:fs/promises').then(fs => fs.stat(dir)), 'the work folder is gone');

    await mkdir(dir);
    const silent = join(dir, 'silent.mp4');
    execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc=size=320x240:rate=10:duration=1', '-c:v', 'mpeg4', silent]);
    const quiet = await videoToAnswer(silent, dir, async () => { throw new Error('no audio to hear'); });
    assert.equal(quiet.images.length, 3);
    assert.equal(quiet.transcript, undefined);

    await mkdir(dir);
    await writeFile(join(dir, 'junk.mp4'), 'not a video');
    await assert.rejects(videoToAnswer(join(dir, 'junk.mp4'), dir), /could not be read/);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('the notes folder matches new pages to the open question set by date and written numbers', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'imprint-notes-'));
  const folder = join(dir, 'GoodNotes');
  await mkdir(folder);
  const notebook = join(folder, 'Physics.pdf');
  await writeFile(notebook, pdf(['10 10 m 200 300 l S']));
  const { DatabaseSync } = await import('node:sqlite');
  const db = new DatabaseSync(join(dir, 'devices.sqlite'));
  let now = new Date('2026-12-07T10:00:00');
  const readings: PageReading[] = [];
  const read: string[] = [];
  const devices = new DevicesService(new DevicesStore(db, 'local'), {
    listener: { open: async () => null, close: async () => undefined, address: () => null }, dataDir: dir, clock: () => now,
    readPage: async image => { read.push(image); return readings.shift() ?? { work: false, numbers: [] }; }, watcher: { pollMs: 60_000, settleMs: 60_000 },
  });
  try {
    await assert.rejects(devices.setNotesFolder('relative/path'), /full path/);
    await assert.rejects(devices.setNotesFolder(join(dir, 'missing')), /not found/);
    const status = await devices.setNotesFolder(folder);
    assert.equal(status.state, 'watching');
    assert.equal(read.length, 0, 'pages already there when the folder is chosen are not read');

    // The desktop opens a set and waits on question 1.
    assert.deepEqual(devices.collect({ key: 'q1', set: 'run-a', number: 1 }), []);
    now = new Date('2026-12-07T10:05:00');
    const touch = async (pages: string[]) => { await writeFile(notebook, pdf(pages)); await utimes(notebook, now, now); };

    readings.push({ work: true, numbers: [2, 3] });
    await touch(['10 10 m 200 300 l S', '5 w 50 50 m 250 50 l S']);
    await (devices as unknown as { watcher: { scan(): Promise<void> } }).watcher.scan();
    assert.equal(read.length, 1, 'only the new page is read');
    assert.ok(read[0].startsWith('data:image/png;base64,'));
    assert.deepEqual(devices.collect({ key: 'q1', set: 'run-a', number: 1 }), [], 'question 1 is not on the page');
    devices.release('q1');
    const two = devices.collect({ key: 'q2', set: 'run-a', number: 2 });
    assert.equal(two.length, 1);
    assert.equal(two[0].source, 'folder');
    assert.equal(devices.collect({ key: 'q3', set: 'run-a', number: 3 }).length, 1, 'one page can answer several questions');

    readings.push({ work: true, numbers: [] });
    now = new Date('2026-12-07T10:07:00');
    devices.collect({ key: 'q3', set: 'run-a', number: 3 });
    await touch(['10 10 m 200 300 l S', '5 w 50 50 m 250 50 l S', '2 w 20 20 m 280 380 l S']);
    await (devices as unknown as { watcher: { scan(): Promise<void> } }).watcher.scan();
    assert.equal(devices.collect({ key: 'q3', set: 'run-a', number: 3 }).length, 1, 'an unnumbered page goes to the answer on screen');

    readings.push({ work: false, numbers: [3] });
    now = new Date('2026-12-07T10:08:00');
    devices.collect({ key: 'q3', set: 'run-a', number: 3 });
    await touch(['10 10 m 200 300 l S', '5 w 50 50 m 250 50 l S', '2 w 20 20 m 280 380 l S', '1 w 0 0 m 1 1 l S']);
    await (devices as unknown as { watcher: { scan(): Promise<void> } }).watcher.scan();
    assert.deepEqual(devices.collect({ key: 'q3', set: 'run-a', number: 3 }), [], 'a blank or unreadable page is not delivered');

    devices.release('q3');
    now = new Date('2026-12-08T09:00:00');
    readings.push({ work: true, numbers: [1] });
    await touch(['10 10 m 200 300 l S', '5 w 50 50 m 250 50 l S', '2 w 20 20 m 280 380 l S', '1 w 0 0 m 1 1 l S', '3 w 9 9 m 99 99 l S']);
    const before = read.length;
    await (devices as unknown as { watcher: { scan(): Promise<void> } }).watcher.scan();
    assert.equal(read.length, before, 'a page from another day with nothing waiting is not read at all');

    assert.equal((await devices.setNotesFolder(null)).state, 'off');
  } finally { await devices.stop(); db.close(); await rm(dir, { recursive: true, force: true }); }
});
