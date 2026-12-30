import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import express from 'express';
import type { AddressInfo } from 'node:net';
import { defaultPreferences } from '../shared/preferences.js';
import type { Learning } from '../shared/learnings.js';
import type { AttemptView, PracticeConcept, PracticeItem } from '../shared/practice.js';
import { fromAttempt } from '../server/away-grader.js';
import { practiceRoutes, type PracticeApi } from '../server/practice-routes.js';
import { placedErrors } from '../server/library-ai.js';
import { groundSketch, type AnswersAI, type SketchReading } from '../server/answers-ai.js';
import { answersRoutes } from '../server/answers-watch.js';
import { chaptersFrom, finishedChapter } from '../server/mindmap-chapters.js';
import { MindMapService, MindMapStore } from '../server/mindmap-service.js';
import type { LibraryStore } from '../server/library-contracts.js';
import { joinWords, sentences, silent, splitAtPauses } from '../server/voice-engine.js';
import type { Transcriber } from '../server/voice-transcriber.js';
import { readWav } from '../server/voice-wav.js';
import { createVoiceService, voiceRoutes } from '../server/voice-routes.js';
import { VoiceStore } from '../server/voice-store.js';
import { Stillness, problemOf, type Gray } from '../src/features/capture/frames.js';

const photo = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aC1sAAAAASUVORK5CYII=';

function wav(samples: number[], rate = 16_000, channels = 1) {
  const data = Buffer.alloc(samples.length * 2);
  samples.forEach((value, i) => data.writeInt16LE(Math.round(value * 32767), i * 2));
  const header = Buffer.alloc(44);
  header.write('RIFF', 0); header.writeUInt32LE(36 + data.length, 4); header.write('WAVE', 8); header.write('fmt ', 12);
  header.writeUInt32LE(16, 16); header.writeUInt16LE(1, 20); header.writeUInt16LE(channels, 22); header.writeUInt32LE(rate, 24);
  header.writeUInt32LE(rate * 2 * channels, 28); header.writeUInt16LE(2 * channels, 32); header.writeUInt16LE(16, 34); header.write('data', 36); header.writeUInt32LE(data.length, 40);
  return Buffer.concat([header, data]);
}

test('recordings: only 16 kHz mono WAV is read; silence never becomes words', () => {
  const tone = Array.from({ length: 16_000 }, (_, i) => Math.sin(i / 5) * .5);
  const read = readWav(wav(tone));
  assert.equal(read.durationMs, 1000);
  assert.ok(Math.abs(read.samples[5] - Math.sin(1) * .5) < .001);
  assert.throws(() => readWav(wav(tone, 44_100)), /16 kHz mono/);
  assert.throws(() => readWav(wav(tone, 16_000, 2)), /16 kHz mono/);
  assert.throws(() => readWav(Buffer.from('not audio')), /16 kHz mono/);
  assert.equal(silent(new Float32Array(16_000)), true);
  assert.equal(silent(read.samples), false);
});

test('recordings: cuts fall inside long pauses and keep every sample; words become one timed segment per sentence', () => {
  const tone = (seconds: number) => Array.from({ length: seconds * 16_000 }, (_, i) => Math.sin(i / 5) * .5), quiet = (seconds: number) => Array<number>(seconds * 16_000).fill(0);
  const samples = Float32Array.from([...tone(1), ...quiet(.3), ...tone(1), ...quiet(1), ...tone(1)]);
  const pieces = splitAtPauses(samples);
  assert.equal(pieces.length, 2);
  assert.ok(pieces[1].start > 2.3 * 16_000 && pieces[1].start < 3.3 * 16_000);
  assert.equal(pieces[0].samples.length + pieces[1].samples.length, samples.length);
  const words = [{ text: 'Mr.', start: .1, end: .2 }, { text: 'Lock', start: .2, end: .4 }, { text: 'blocks.', start: .5, end: 1 }, { text: 'Wait', start: 2, end: 9 }, { text: '…', start: 9, end: 9, join: true }];
  assert.equal(joinWords(words), 'Mr. Lock blocks. Wait…');
  assert.deepEqual(sentences(words, 4.5), [{ start: .1, end: 1, text: 'Mr. Lock blocks.' }, { start: 2, end: 4.5, text: 'Wait…' }]);
});

test('live words: samples go to one session in order, and nothing starts before the model is downloaded', async () => {
  let state = 'absent';
  const calls: unknown[] = [], id = crypto.randomUUID();
  const transcriber: Transcriber = { status: () => ({ model: 'm', state: state as 'ready' }), download: () => undefined, close: () => undefined, transcribe: async () => ({ text: '', segments: [] }),
    startLive: async language => { calls.push(language); return id; },
    pushLive: async (session, samples) => { if (session !== id) throw new Error('ended'); calls.push([...samples]); return { settled: 'It', pending: 'blocks' }; },
    endLive: async session => { calls.push('end ' + session); } };
  const app = express();
  const store = new VoiceStore(new DatabaseSync(':memory:'), 'local');
  app.use('/api/voice', voiceRoutes(createVoiceService(store, transcriber, async () => 'fr'), store, transcriber, async () => 'fr'));
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/voice/live`;
  const push = (session: string) => fetch(`${base}/${session}`, { method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: new Int16Array([16384, -32768]) });
  try {
    assert.equal((await fetch(base, { method: 'POST' })).status, 409);
    state = 'ready';
    assert.deepEqual(await (await fetch(base, { method: 'POST' })).json(), { id });
    assert.deepEqual(await (await push(id)).json(), { settled: 'It', pending: 'blocks' });
    assert.equal((await push(crypto.randomUUID())).status, 503);
    assert.equal((await fetch(`${base}/${id}`, { method: 'DELETE' })).status, 200);
    assert.deepEqual(calls, ['fr', [.5, -1], 'end ' + id]);
  } finally { server.close(); }
});

test('recordings: one with no words is refused and never stored', async () => {
  const db = new DatabaseSync(':memory:');
  const store = new VoiceStore(db, 'local');
  let heard = '';
  const service = createVoiceService(store, { status: () => ({ state: 'ready' }) as never, download: () => undefined, close: () => undefined,
    transcribe: async () => ({ text: heard, segments: [] }) } as Partial<Transcriber> as Transcriber, async () => 'en');
  const tone = wav(Array.from({ length: 16_000 }, (_, i) => Math.sin(i / 5) * .5));
  await assert.rejects(service.record(tone), /Couldn't hear that/);
  assert.equal((db.prepare('SELECT COUNT(*) AS n FROM voice_recordings').get() as { n: number }).n, 0);
  heard = 'It blocks.';
  const saved = await service.record(tone);
  assert.equal(store.get(saved.id)?.transcript, 'It blocks.');
});

test('error marks keep only places the answer has, clipped to the photo', () => {
  const errors = [
    { line: 'Wrong sign', photo: 1, box: { x: .9, y: .2, width: .3, height: .1 }, recording: null, seconds: null },
    { line: 'On a photo that does not exist', photo: 3, box: { x: .1, y: .1, width: .1, height: .1 }, recording: null, seconds: null },
    { line: 'Said the wrong term', photo: null, box: null, recording: 1, seconds: 99 },
    { line: 'Missing step', photo: null, box: null, recording: null, seconds: null },
  ];
  const marks = placedErrors(errors, { images: [photo, photo], spoken: [{ durationSeconds: 12, segments: [] }] });
  assert.equal(marks[0].region!.photo, 0);
  assert.ok(Math.abs(marks[0].region!.width - .1) < 1e-9);
  assert.deepEqual(marks.slice(1), [{ line: 'On a photo that does not exist' }, { line: 'Said the wrong term', at: { recording: 0, seconds: 12 } }, { line: 'Missing step' }]);
});

test('a sketch reading keeps only outline ids, lines between listed branches, and parts that are really missing', () => {
  const outline = [{ learningId: 'l1', title: 'Commit', points: [{ pointId: 'p1', text: 'Blocking' }, { pointId: 'p2', text: 'Timeouts' }] }, { learningId: 'l2', title: 'Consensus', points: [{ pointId: 'q1', text: 'Quorum' }] }];
  const reading = groundSketch({ evidence: 'readable',
    branches: [{ number: 1, text: 'blocks', learningId: 'l1', pointId: 'p1' }, { number: 2, text: 'quorum', learningId: 'l2', pointId: 'q1' }, { number: 3, text: 'made up', learningId: 'nope', pointId: null }],
    lines: [{ from: 1, to: 2, label: 'fixes' }, { from: 1, to: 9, label: '' }, { from: 2, to: 2, label: '' }],
    missing: [{ learningId: 'l1', pointId: 'p2', line: 'Timeouts', photo: 1, box: { x: .5, y: .5, width: .2, height: .1 } }, { learningId: 'l2', pointId: 'q1', line: 'Drawn already', photo: null, box: null }, { learningId: 'x', pointId: null, line: 'Unknown', photo: null, box: null }],
  }, outline, 1);
  assert.deepEqual(reading.branches, [{ text: 'blocks', learningId: 'l1', pointId: 'p1' }, { text: 'quorum', learningId: 'l2', pointId: 'q1' }, { text: 'made up' }]);
  assert.deepEqual(reading.lines, [{ from: 0, to: 1, label: 'fixes' }]);
  assert.deepEqual(reading.missing, [{ learningId: 'l1', pointId: 'p2', line: 'Timeouts', region: { photo: 0, x: .5, y: .5, width: .2, height: .1 } }]);
  assert.deepEqual(groundSketch({ evidence: 'irrelevant', branches: [{ number: 1, text: 'x', learningId: null, pointId: null }], lines: [], missing: [] }, outline, 1),
    { evidence: 'irrelevant', branches: [], lines: [], missing: [] });
});

test('chapters come from the outline, and a mark finishes the chapter whose last page it covers', () => {
  const chapters = chaptersFrom([{ title: 'Two', page: 10 }, { title: 'One', page: 1 }, { title: '', page: 4 }, { title: 'Three', page: 20 }], 30);
  assert.deepEqual(chapters, [{ title: 'One', fromPage: 1, toPage: 9 }, { title: 'Two', fromPage: 10, toPage: 19 }, { title: 'Three', fromPage: 20, toPage: 30 }]);
  assert.equal(finishedChapter(chapters, { fromPage: 3, toPage: 8 }), null);
  assert.equal(finishedChapter(chapters, { fromPage: 5, toPage: 10 })?.title, 'One');
  assert.equal(finishedChapter(chapters, { fromPage: 1, toPage: 30 })?.title, 'Three');
});

function sketchFixture(reading: SketchReading) {
  const learning = (id: string, fromPage: number, points: string[]): Learning => ({ id, markId: 'm-' + id, documentId: 'doc', courseId: 'course', number: 1, title: id, summary: '', fromPage, toPage: fromPage + 1,
    points: points.map((point, index) => ({ id: point, text: point, quote: `Quote ${point}.`, page: fromPage + index })), day: '2026-12-01', status: 'ready', revision: 1, createdAt: '', updatedAt: '', tags: [] });
  const learnings = [learning('l1', 1, ['p1', 'p2']), learning('l2', 4, ['q1'])];
  const concept = (id: string, learningId: string, dueDay: string) => ({ id, courseId: 'course', title: id, sourceKind: 'mark', sourceId: 'm', importance: 2, association: false, grasped: true, status: 'active', learningId,
    schedule: { box: 2, dueDay, lastDay: '2026-11-30', rightInBox3: 0, partials: 0, lapses: 0, reviews: 2, missStreak: 0, schedulerVersion: 1 }, createdAt: '' }) as PracticeConcept;
  const concepts = [concept('c1', 'l1', '2026-12-09'), concept('c2', 'l1', '2026-12-09'), concept('c3', 'l2', '2026-12-09')];
  const items = [{ id: 'i1', conceptId: 'c1', sourceQuote: 'Quote p1.', page: 1 }, { id: 'i2', conceptId: 'c2', sourceQuote: 'Quote p2.', page: 2 }, { id: 'i3', conceptId: 'c3', sourceQuote: 'Quote q1.', page: 4 }]
    .map(i => ({ id: i.id, conceptId: i.conceptId, form: 'recall', phrasings: ['?'], reference: 'r', sourceQuote: i.sourceQuote, citation: { label: 'p', page: i.page, source: 'book' }, revision: 1 }) as PracticeItem);
  const snapshots = new Map<string, string>();
  const library = {
    readLibrary: () => ({ courses: [], documents: [{ id: 'doc', courseId: 'course', title: 'Systems', filename: 'a.pdf', format: 'pdf', fileSha256: 'x', pageCount: 6, status: 'ready', extractedPages: 6, createdAt: '' }] }),
    readMarks: () => [{ id: '11111111-1111-4111-8111-111111111111', documentId: 'doc', createdAt: '', timeZone: 'UTC', anchor: { kind: 'pdf', page: 6 }, section: { fromPage: 4, toPage: 6, offset: 0 }, kind: 'new', recall: 'ready' }],
    readLearnings: (filter: { id?: string } = {}) => learnings.filter(l => !filter.id || l.id === filter.id),
    readConcepts: () => concepts, readItems: (ids: string[]) => items.filter(i => ids.includes(i.conceptId)),
    readSnapshot: (id: string) => snapshots.has(id) ? { data: Buffer.from('x'), mimeType: 'image/png' } : null,
    update: <T,>(work: (tx: { saveSnapshot: (image: string) => string }) => T) => work({ saveSnapshot: image => { const id = 'snap-' + snapshots.size; snapshots.set(id, image); return id; } }),
  } as unknown as LibraryStore;
  const created: unknown[] = [], answered: unknown[] = [], brought: string[][] = [];
  const ai: AnswersAI = { watchHint: async () => null, readSketch: async input => { assert.deepEqual(input.outline.map(l => l.learningId), ['l1', 'l2']); return reading; } };
  const service = new MindMapService({
    store: new MindMapStore(new DatabaseSync(':memory:'), 'local'), library, ai,
    chapters: async () => [{ title: 'Commit', fromPage: 1, toPage: 6 }],
    connections: { create: raw => { created.push(raw); return { connection: { id: 'conn-' + created.length, prompt: { id: 'prompt-' + created.length } } }; }, answer: async (id, raw) => { answered.push([id, raw]); } },
    practice: { bringBack: (ids, timeZone) => { assert.equal(timeZone, 'UTC'); brought.push(ids); return ids.length; } },
  });
  return { service, created, answered, brought };
}

test('a sketch from memory: lines across learnings become links, missing parts bring their questions back, unreadable changes nothing', async () => {
  const markId = '11111111-1111-4111-8111-111111111111';
  const { service, created, answered, brought } = sketchFixture({ evidence: 'readable',
    branches: [{ text: 'blocking', learningId: 'l1', pointId: 'p1' }, { text: 'quorum', learningId: 'l2', pointId: 'q1' }, { text: 'commit', learningId: 'l1' }],
    lines: [{ from: 0, to: 1, label: 'quorum avoids blocking' }, { from: 2, to: 0, label: '' }],
    missing: [{ learningId: 'l1', pointId: 'p2', line: 'Timeouts', region: { photo: 0, x: .1, y: .1, width: .1, height: .1 } }] });
  assert.equal((await service.forMark(markId)).chapter?.title, 'Commit');
  await assert.rejects(service.create({ id: crypto.randomUUID(), markId, images: [], timeZone: 'UTC' }));
  const map = await service.create({ id: crypto.randomUUID(), markId, images: [photo], timeZone: 'UTC' });
  assert.equal(map.status, 'pending');
  assert.deepEqual(service.open().map(m => m.id), [map.id], 'a sketch being read waits on Home');
  await service.settle();
  const done = service.get(map.id);
  assert.deepEqual(service.open().map(m => m.status), ['complete'], 'and stays until its result is seen');
  assert.ok(service.seen(map.id).seenAt);
  assert.deepEqual(service.open(), []);
  assert.deepEqual([done.status, done.evidence, done.connectionIds, done.broughtBack], ['complete', 'readable', ['conn-1'], 1]);
  assert.deepEqual(created.map(raw => (raw as { a: unknown; b: unknown })), [{ id: (created[0] as { id: string }).id, a: { kind: 'point', learningId: 'l1', id: 'p1' }, b: { kind: 'point', learningId: 'l2', id: 'q1' } }]);
  assert.deepEqual(answered, [['prompt-1', { answerText: 'quorum avoids blocking' }]]);
  assert.deepEqual(brought, [['c2']]);
  assert.equal((await service.forMark(markId)).mindMap?.id, map.id);

  const unreadable = sketchFixture({ evidence: 'unreadable', branches: [], lines: [], missing: [] });
  const blurred = await unreadable.service.create({ id: crypto.randomUUID(), markId, images: [photo], timeZone: 'UTC' });
  await unreadable.service.settle();
  assert.deepEqual([unreadable.service.get(blurred.id).evidence, unreadable.created.length, unreadable.brought.length], ['unreadable', 0, 0]);
});

test('watch while I work: refused when off, one hint at most every 15 s, never for unknown questions', async () => {
  let preferences = { ...defaultPreferences };
  let now = 100_000;
  const calls: unknown[] = [];
  const library = { readConcepts: () => [{ id: 'c1', schedule: { reviews: 1 } }], readItems: () => [{ id: 'i1', conceptId: 'c1', phrasings: ['Why?', 'How come?'], reference: 'Because.', sourceQuote: 'Because.' }] } as unknown as LibraryStore;
  const ai = { watchHint: async (input: unknown) => { calls.push(input); return 'Look again at the second line.'; }, readSketch: async () => { throw new Error('unused'); } };
  const app = express().use(express.json({ limit: '8mb' })).use('/api/answers', answersRoutes({ library, ai, preferences: () => preferences, clock: () => now }));
  const server = app.listen(0);
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/answers/watch`;
  const post = (body: unknown) => fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  try {
    assert.equal((await post({ itemId: 'i1', image: photo })).status, 403);
    preferences = { ...preferences, watchWhileWorking: true };
    assert.deepEqual(await (await post({ itemId: 'i1', image: photo })).json(), { hint: 'Look again at the second line.' });
    now += 5_000;
    assert.deepEqual(await (await post({ itemId: 'i1', image: photo })).json(), { hint: null });
    now += 20_000;
    assert.equal((await post({ itemId: 'nope', image: photo })).status, 404);
    assert.equal((await post({ itemId: 'i1', image: 'data:text/plain;base64,aGk=' })).status, 400);
    assert.equal(calls.length, 1);
    assert.deepEqual(Object.keys(calls[0] as object).sort(), ['image', 'prompt', 'reference', 'sourceQuote']);
    assert.equal((calls[0] as { prompt: string }).prompt, 'How come?');
  } finally { server.close(); }
});

test('desk answers: typed text only when typed answers are on, words from a phone video always count, and error marks reach away pins', async () => {
  let typing = false;
  const submitted: Record<string, unknown>[] = [];
  const service = { submitAttempt: (body: Record<string, unknown>) => { submitted.push(body); return body; } } as unknown as PracticeApi;
  const app = express().use(express.json()).use('/api/practice', practiceRoutes(service, { typingAnswers: () => typing }));
  const server = app.listen(0);
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/practice/attempts`;
  const post = (body: unknown) => fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  try {
    assert.equal((await post({ confidence: 'sure', answerText: 'typed' })).status, 403);
    assert.equal((await post({ confidence: 'dont_know', answerText: 'typed' })).status, 202);
    assert.equal((await post({ confidence: 'sure', heard: 'It blocks until the coordinator recovers.' })).status, 202);
    typing = true;
    assert.equal((await post({ confidence: 'sure', answerText: 'typed', heard: 'said' })).status, 202);
    assert.deepEqual(submitted.map(body => [body.answerText, 'heard' in body]), [['typed', false], ['It blocks until the coordinator recovers.', false], ['typed\n\nsaid', false]]);
  } finally { server.close(); }
  const grade = fromAttempt({ id: 'a', status: 'complete', evidence: 'readable', grade: 'wrong', errors: [
    { line: 'Aborting alone is unsafe.', region: { photo: 1, x: 0.1, y: 0.4, width: 0.5, height: 0.2 } },
    { line: 'Not about this question.', at: { recording: 0, seconds: 5.5 } },
  ] } as unknown as AttemptView);
  assert.deepEqual(grade.errors, [
    { line: 'Aborting alone is unsafe.', image: 1, box: { x: 0.1, y: 0.4, w: 0.5, h: 0.2 } },
    { line: 'Not about this question.', atSeconds: 5.5 },
  ]);
});

test('free recall and the weekly paragraph and sheet keep the typed-answer rule, and take spoken words', async () => {
  let typing = false;
  const sent: Record<string, unknown>[] = [];
  const keep = (body: unknown) => { sent.push(body as Record<string, unknown>); return body; };
  const service = { freeRecall: keep, submitParagraph: (_id: string, body: unknown) => keep(body), submitSheet: (_id: string, body: unknown) => keep(body) } as unknown as PracticeApi;
  const server = express().use(express.json()).use('/api/practice', practiceRoutes(service, { typingAnswers: () => typing })).listen(0);
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/practice`;
  const course = '00000000-0000-4000-8000-000000000001';
  const post = (path: string, body: unknown) => fetch(base + path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }).then(response => response.status);
  try {
    assert.equal(await post('/free-recall', { courseId: course, answerText: 'typed' }), 403);
    assert.equal(await post(`/weekly/${course}/paragraph`, { answer: 'typed' }), 403);
    assert.equal(await post(`/weekly/${course}/sheet`, { text: 'typed' }), 403);
    assert.equal(await post('/free-recall', { courseId: course }), 202);
    assert.equal(await post('/free-recall', { courseId: course, heard: 'Cells make energy.' }), 202);
    assert.equal(await post(`/weekly/${course}/paragraph`, { heard: 'They cooperate.' }), 202);
    typing = true;
    assert.equal(await post(`/weekly/${course}/sheet`, { text: 'typed', heard: 'said' }), 202);
    assert.deepEqual(sent.map(body => [body.answerText ?? body.answer ?? body.text, 'heard' in body]),
      [[undefined, false], ['Cells make energy.', false], ['They cooperate.', false], ['typed\n\nsaid', false]]);
  } finally { server.close(); }
});

test('live paper: blank and blurred frames are refused, and the page is taken once it settles after writing', () => {
  const frame = (fill: (x: number, y: number) => number): Gray => {
    const width = 80, height = 60, data = new Uint8ClampedArray(width * height);
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) data[y * width + x] = fill(x, y);
    return { width, height, data };
  };
  const writing = (shift: number) => frame((x, y) => (y % 6 === 0 && x > 5 + shift && x < 70) ? 30 : 235);
  assert.equal(problemOf(frame(() => 200)), 'blank');
  assert.equal(problemOf(frame(x => 120 + x)), 'blurred');
  assert.equal(problemOf(writing(0)), null);
  const still = new Stillness(4, 3000);
  assert.equal(still.push(writing(0), 0), false);
  assert.equal(still.push(writing(0), 5000), false);
  assert.equal(still.push(frame(() => 40), 5500), false);
  assert.equal(still.push(writing(10), 6000), false);
  assert.equal(still.push(writing(10), 8000), false);
  assert.equal(still.push(writing(10), 9100), true);
  assert.equal(still.push(writing(10), 12_000), false);
});
