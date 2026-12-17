import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { createApp } from '../server/app.js';
import type { StateStore } from '../server/state.js';
import { ConnectionsService } from '../server/connections-service.js';
import { ConnectionsStore } from '../server/connections-store.js';
import { ConnectionsAIError, type ConnectionsAI, type LinkCandidate } from '../server/connections-ai.js';
import { initialSchedule, localDay, addDays } from '../shared/spacing.js';
import type { ConnectionPrompt, ConnectionView, Connection, IdeaSummary, Learning } from '../shared/learnings.js';
import type { PracticeConcept, PracticeMap } from '../shared/practice.js';
import type { SearchHit } from '../shared/search.js';

const zone = 'UTC';
const today = localDay(new Date().toISOString(), zone);
const pixel = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMB/6Xq0WQAAAAASUVORK5CYII=';

class FakeAI implements ConnectionsAI {
  checked: LinkCandidate[][] = [];
  real = true;
  reading: string | null = 'Both store what changes slowly.';
  checkLinks(candidates: LinkCandidate[]) {
    this.checked.push(candidates);
    return Promise.resolve(candidates.map(c => ({ key: c.key, real: this.real, suggestion: this.real ? `Imprint: ${c.idea} meets ${c.other}.` : '' })));
  }
  readAnswer() {
    if (this.reading === null) return Promise.reject(new ConnectionsAIError(422, 'Imprint could not read an answer in that photo.'));
    return Promise.resolve(this.reading);
  }
}

const learning = (documentId: string, number: number, title: string, points: string[], tags: string[] = []): Learning => ({
  id: randomUUID(), markId: randomUUID(), documentId, courseId: 'unused', number, title, summary: `${title} summary`,
  points: points.map((text, i) => ({ id: `p${i}`, text, quote: text, page: 1 })), fromPage: 1, toPage: 1, day: today,
  status: 'ready', revision: 1, tags, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
});

async function fixture() {
  const dir = await mkdtemp(join(tmpdir(), 'imprint-connections-'));
  const learnings: Learning[] = [];
  const ai = new FakeAI();
  const app = createApp({ dbPath: join(dir, 'state.sqlite'), legacyStatePath: join(dir, 'legacy.json'), learningConfigured: false, aiConfigured: false, model: 'test',
    distPath: join(dir, 'no-dist'), learnings: { readLearnings: () => learnings }, connectionsAI: ai });
  const server = app.listen(0, '127.0.0.1');
  await new Promise<void>(resolve => server.once('listening', resolve));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const send = async <T>(route: string, method = 'GET', body?: unknown, type = 'application/json'): Promise<{ status: number; data: T }> => {
    const response = await fetch(url + route, { method, headers: body === undefined ? {} : { 'Content-Type': type }, body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body) });
    return { status: response.status, data: await response.json() as T };
  };
  const store = app.locals.store as StateStore;
  const areaId = randomUUID(), workspaceId = randomUUID();
  await send('/api/library/courses', 'POST', { id: areaId, title: 'Thinking' });
  await send('/api/library/workspaces', 'POST', { id: workspaceId, areaId, title: 'Memory' });
  const addWorkspace = async () => {
    const area = randomUUID(), workspace = randomUUID();
    await send('/api/library/courses', 'POST', { id: area, title: 'Elsewhere' });
    await send('/api/library/workspaces', 'POST', { id: workspace, areaId: area, title: 'Other' });
    return workspace;
  };
  const addDocument = async (title: string, workspace = workspaceId) => {
    const id = randomUUID();
    assert.equal((await send(`/api/library/workspaces/${workspace}/documents?id=${id}&title=${encodeURIComponent(title)}&filename=notes.txt`, 'POST', `${title} text`, 'text/plain')).status, 202);
    await (app.locals.library as { settle(): Promise<void> }).settle();
    return id;
  };
  const addConcept = (documentId: string, title: string, dueDay: string) => {
    const concept: PracticeConcept = { id: randomUUID(), courseId: areaId, title, sourceKind: 'mark', sourceId: randomUUID(), documentId, importance: 2, association: false, grasped: false,
      status: 'active', schedule: { ...initialSchedule(today), dueDay }, createdAt: new Date().toISOString() };
    store.library.update(tx => tx.putConcept(concept));
    return concept;
  };
  const close = async () => {
    await new Promise<void>(resolve => server.close(() => resolve()));
    store.close();
    await rm(dir, { recursive: true, force: true });
  };
  return { app, send, store, ai, learnings, addWorkspace, addDocument, addConcept, close };
}

test('a learner-made link opens its question, is answered in the learner\'s words and appears on the map', async () => {
  const fx = await fixture();
  try {
    const book = await fx.addDocument('Make It Stick');
    const later = fx.addConcept(book, 'Spaced retrieval', addDays(today, 3));
    const due = fx.addConcept(book, 'Interleaved practice', today);
    const id = randomUUID();
    const body = { id, a: { kind: 'concept', id: later.id }, b: { kind: 'concept', id: due.id } };
    const created = await fx.send<Connection & { prompt: ConnectionPrompt }>('/api/connections', 'POST', body);
    assert.equal(created.status, 201);
    assert.equal(created.data.status, 'confirmed');
    assert.equal(created.data.source, 'learner');
    assert.equal(created.data.prompt.status, 'open');
    assert.equal(created.data.prompt.question, 'How does “Spaced retrieval” relate to “Interleaved practice”?');
    const repeated = await fx.send<Connection & { prompt: ConnectionPrompt }>('/api/connections', 'POST', body);
    assert.equal(repeated.status, 200);
    assert.equal(repeated.data.prompt.id, created.data.prompt.id);
    assert.equal((await fx.send('/api/connections', 'POST', { ...body, b: { kind: 'concept', id: later.id } })).status, 400);
    assert.equal((await fx.send('/api/connections', 'POST', { ...body, id: randomUUID(), b: { kind: 'concept', id: randomUUID() } })).status, 404);

    const listed = await fx.send<ConnectionView[]>(`/api/connections?ideaKind=concept&ideaId=${later.id}&timeZone=${zone}`);
    assert.equal(listed.data.length, 1);
    assert.equal(listed.data[0].ideas[0].title, 'Spaced retrieval');
    assert.equal(listed.data[0].ideas[1].title, undefined, 'a due idea gives nothing away');
    assert.deepEqual(listed.data[0].ideas[1].ref, { kind: 'concept', id: due.id });
    assert.equal(listed.data[0].ideas[1].documentId, book);

    const map = await fx.send<PracticeMap>(`/api/practice/map?timeZone=${zone}`);
    assert.deepEqual(map.data.links, [{ id, a: later.id, b: due.id, status: 'confirmed' }]);

    assert.equal((await fx.send(`/api/connections/prompts/${created.data.prompt.id}/reveal`, 'POST', {})).status, 409);
    fx.ai.reading = null;
    const unreadable = await fx.send(`/api/connections/prompts/${created.data.prompt.id}/answer`, 'POST', { images: [pixel] });
    assert.equal(unreadable.status, 422);
    assert.equal((await fx.send<ConnectionPrompt>(`/api/connections/prompts/${created.data.prompt.id}`)).data.status, 'open');
    fx.ai.reading = 'Both store what changes slowly.';
    const fromPhoto = await fx.send<ConnectionPrompt & { connection: Connection }>(`/api/connections/prompts/${created.data.prompt.id}/answer`, 'POST', { images: [pixel] });
    assert.equal(fromPhoto.status, 200);
    assert.equal(fromPhoto.data.status, 'answered');
    assert.equal(fromPhoto.data.connection.note, 'Both store what changes slowly.');
    assert.equal(fromPhoto.data.snapshotIds?.length, 1);
    const typed = await fx.send<ConnectionPrompt & { connection: Connection }>(`/api/connections/prompts/${created.data.prompt.id}/answer`, 'POST', { answerText: 'Mixing them makes recall effortful.' });
    assert.equal(typed.data.connection.note, 'Mixing them makes recall effortful.');
    assert.equal((await fx.send<Connection>(`/api/connections/${id}`, 'PATCH', { note: '' })).data.note, undefined);

    assert.deepEqual((await fx.send(`/api/connections/${id}`, 'DELETE')).data, { ok: true });
    assert.equal((await fx.send(`/api/connections/prompts/${created.data.prompt.id}`)).status, 404);
    assert.deepEqual((await fx.send<PracticeMap>(`/api/practice/map?timeZone=${zone}`)).data.links, []);
  } finally { await fx.close(); }
});

test('the idea picker finds learnings, points, concepts and annotations; the tutor tool links what the learner names', async () => {
  const fx = await fixture();
  try {
    const book = await fx.addDocument('Make It Stick');
    const other = await fx.addDocument('Thinking in Systems');
    fx.learnings.push(learning(book, 1, 'Retrieval strengthens memory', ['Quizzing beats rereading']), learning(other, 1, 'Stocks and flows', ['A stock changes only through its flows']));
    fx.addConcept(other, 'Feedback loops', addDays(today, 2));
    const at = new Date().toISOString();
    fx.store.library.update(tx => tx.putAnnotations(book, [{ id: randomUUID(), documentId: book, revision: 1, page: 2, kind: 'comment', text: 'Like a feedback loop for memory', createdAt: at, updatedAt: at }]));

    const found = (await fx.send<IdeaSummary[]>('/api/connections/ideas?q=feedback')).data;
    assert.deepEqual(found.map(i => i.ref.kind).sort(), ['annotation', 'concept']);
    const learnings = (await fx.send<IdeaSummary[]>('/api/connections/ideas?q=retrieval')).data;
    assert.equal(learnings[0].title, 'Learning 1 · Retrieval strengthens memory');
    assert.equal(learnings[0].documentId, book);
    const point = (await fx.send<IdeaSummary[]>('/api/connections/ideas?q=stock%20flows')).data.find(i => i.ref.kind === 'point')!;
    assert.deepEqual(point.ref, { kind: 'point', learningId: fx.learnings[1].id, id: 'p0' });

    const connections = fx.app.locals.connections as ConnectionsService;
    const lookup = connections.connectIdeas({ a: { query: 'quizzing' }, b: { query: 'stocks' } });
    assert.equal(lookup.promptId, undefined);
    const { a, b } = lookup.result as { a: IdeaSummary[]; b: IdeaSummary[] };
    const made = connections.connectIdeas({ a: { ref: a[0].ref }, b: { ref: b[0].ref } });
    assert.ok(made.promptId);
    const listed = (await fx.send<ConnectionView[]>(`/api/connections?ideaKind=learning&ideaId=${fx.learnings[0].id}`)).data;
    assert.equal(listed.length, 1, 'a learning lists links made to its points');
    assert.equal(listed[0].status, 'confirmed');
  } finally { await fx.close(); }
});

test('a ready learning suggests one link to another resource and asks before confirming it', async () => {
  const fx = await fixture();
  try {
    const book = await fx.addDocument('Make It Stick');
    const other = await fx.addDocument('Peak');
    const third = await fx.addDocument('Range');
    const older = learning(other, 1, 'Deliberate practice', ['Practice at the edge of ability']);
    const sameBook = learning(book, 1, 'Testing effect', ['Recall beats review']);
    const weaker = learning(third, 1, 'Sampling period', ['Try many things first']);
    const fresh = learning(book, 2, 'Desirable difficulties', ['Effortful recall builds memory']);
    fx.learnings.push(older, sameBook, weaker, fresh);
    const searches: unknown[] = [];
    const hit = (l: Learning, kind: 'learning' | 'point', score: number): SearchHit => ({ chunkId: randomUUID(), documentId: l.documentId, documentTitle: '', kind, fromPage: 1, toPage: 1,
      text: kind === 'point' ? l.points[0].text : l.summary, score, markIds: [], learningId: l.id });
    const search = { search: (raw: unknown) => { searches.push(raw); return Promise.resolve({ hits: [hit(fresh, 'learning', 0.99), hit(sameBook, 'point', 0.95), hit(older, 'point', 0.9), hit(weaker, 'learning', 0.8), hit(weaker, 'point', 0.5)] }); } };
    const announced: ConnectionPrompt[] = [];
    const service = new ConnectionsService(new ConnectionsStore(fx.store.db, fx.store.learnerId), fx.store.library, { readLearnings: () => fx.learnings },
      { search, ai: fx.ai, announce: prompt => { announced.push(prompt); } });

    service.onLearningReady(fresh);
    service.onLearningReady(fresh);
    await service.settle();
    assert.equal(searches.length, 2, 'the summary and each point are searched once');
    assert.deepEqual(searches[0], { q: 'Desirable difficulties. Desirable difficulties summary', kinds: ['learning', 'point'], limit: 8 });
    assert.equal(fx.ai.checked.length, 1, 'one AI check for every candidate');
    assert.deepEqual(fx.ai.checked[0].map(c => c.other), ['Practice at the edge of ability\nDeliberate practice', 'Sampling period\nSampling period summary']);
    assert.equal(announced.length, 1, 'at most one prompt per learning');
    const prompt = announced[0];
    assert.equal(prompt.question, 'How does “Desirable difficulties” relate to “Practice at the edge of ability” from Peak?');

    const hidden = (await fx.send<ConnectionPrompt & { connection: Connection }>(`/api/connections/prompts/${prompt.id}`)).data;
    assert.equal(hidden.connection.status, 'suggested');
    assert.equal(hidden.connection.suggestion, undefined);
    assert.deepEqual(hidden.connection.b, { kind: 'point', learningId: older.id, id: 'p0' });
    assert.equal((await fx.send<ConnectionView[]>(`/api/connections?ideaKind=learning&ideaId=${fresh.id}`)).data[0].suggestion, undefined);

    const revealed = (await fx.send<ConnectionPrompt & { connection: Connection }>(`/api/connections/prompts/${prompt.id}/reveal`, 'POST', {})).data;
    assert.equal(revealed.status, 'revealed');
    assert.match(revealed.connection.suggestion!, /^Imprint: /);
    assert.equal((await fx.send<ConnectionPrompt & { connection: Connection }>(`/api/connections/prompts/${prompt.id}`)).data.connection.suggestion, revealed.connection.suggestion, 'a reload still shows it');
    const accepted = (await fx.send<Connection>(`/api/connections/${hidden.connection.id}/accept`, 'POST', {})).data;
    assert.equal(accepted.status, 'confirmed');
    assert.ok(accepted.decidedAt);

    service.onLearningReady(fresh);
    await service.settle();
    assert.equal(announced.length, 1);
  } finally { await fx.close(); }
});

test('dismissing a suggested link dismisses its question; weak or rejected candidates ask nothing', async () => {
  const fx = await fixture();
  try {
    const book = await fx.addDocument('Make It Stick');
    const other = await fx.addDocument('Peak');
    const older = learning(other, 1, 'Deliberate practice', ['Practice at the edge of ability']);
    fx.learnings.push(older);
    let score = 0.9;
    const search = { search: () => Promise.resolve({ hits: [{ chunkId: randomUUID(), documentId: other, documentTitle: 'Peak', kind: 'learning' as const, fromPage: 1, toPage: 1, text: '', score, markIds: [], learningId: older.id }] }) };
    const announced: ConnectionPrompt[] = [];
    const store = new ConnectionsStore(fx.store.db, fx.store.learnerId);
    const service = new ConnectionsService(store, fx.store.library, { readLearnings: () => fx.learnings }, { search, ai: fx.ai, announce: prompt => { announced.push(prompt); } });

    const first = learning(book, 1, 'Desirable difficulties', []);
    fx.learnings.push(first);
    service.onLearningReady(first);
    await service.settle();
    const prompt = announced[0];
    const dismissed = (await fx.send<Connection>(`/api/connections/${prompt.connectionId}/dismiss`, 'POST', {})).data;
    assert.equal(dismissed.status, 'dismissed');
    assert.equal((await fx.send<ConnectionPrompt>(`/api/connections/prompts/${prompt.id}`)).data.status, 'dismissed');
    assert.equal((await fx.send(`/api/connections/prompts/${prompt.id}/answer`, 'POST', { answerText: 'too late' })).status, 409);
    assert.deepEqual((await fx.send<ConnectionView[]>('/api/connections')).data, []);

    const weak = learning(book, 2, 'Generation', []);
    fx.learnings.push(weak);
    score = 0.5;
    service.onLearningReady(weak);
    await service.settle();
    assert.equal(fx.ai.checked.length, 1, 'no AI call without a strong candidate');
    assert.ok(store.checked(weak.id));

    const rejected = learning(book, 3, 'Calibration', []);
    fx.learnings.push(rejected);
    score = 0.9;
    fx.ai.real = false;
    service.onLearningReady(rejected);
    await service.settle();
    assert.equal(fx.ai.checked.length, 2);
    assert.equal(announced.length, 1);
    assert.ok(store.checked(rejected.id));
  } finally { await fx.close(); }
});

test('learnings sharing a tag in another workspace are asked about first, with decent similarity', async () => {
  const fx = await fixture();
  try {
    const elsewhere = await fx.addWorkspace();
    const book = await fx.addDocument('Make It Stick');
    const sameWorkspace = await fx.addDocument('Notes');
    const sport = await fx.addDocument('Peak', elsewhere);
    const music = await fx.addDocument('Practice', elsewhere);
    const fresh = learning(book, 1, 'Effortful recall', [], ['memory']);
    const tagged = learning(sport, 1, 'Deliberate practice', [], ['memory', 'sport']);
    const plain = learning(sameWorkspace, 1, 'Reading notes', []);
    const near = learning(sameWorkspace, 2, 'Flashcards', [], ['memory']);
    const faint = learning(music, 1, 'Scales', [], ['memory']);
    fx.learnings.push(tagged, plain, near, faint, fresh);
    const hit = (l: Learning, score: number): SearchHit => ({ chunkId: randomUUID(), documentId: l.documentId, documentTitle: '', kind: 'learning', fromPage: 1, toPage: 1, text: '', score, markIds: [], learningId: l.id });
    const searches: Record<string, unknown>[] = [];
    const search = { search: (raw: unknown) => {
      searches.push(raw as Record<string, unknown>);
      return Promise.resolve({ hits: (raw as { tag?: string }).tag ? [hit(tagged, 0.65), hit(faint, 0.55)] : [hit(plain, 0.9), hit(near, 0.6), hit(faint, 0.5)] });
    } };
    const announced: ConnectionPrompt[] = [];
    const service = new ConnectionsService(new ConnectionsStore(fx.store.db, fx.store.learnerId), fx.store.library, { readLearnings: () => fx.learnings },
      { search, ai: fx.ai, announce: prompt => { announced.push(prompt); } });
    service.onLearningReady(fresh);
    await service.settle();
    assert.deepEqual(searches.map(s => s.tag), [undefined, 'memory']);
    assert.deepEqual(fx.ai.checked[0].map(c => c.other.split('\n')[0]), ['Deliberate practice', 'Reading notes'], 'tagged first; same-workspace and faint matches left out');
    assert.equal(announced.length, 1);
    assert.match(announced[0].question, /“Deliberate practice” from Peak/);
  } finally { await fx.close(); }
});

test('map links draw a learning at its first concept on the map', () => {
  const concepts = [{ id: 'c1', learningId: 'L1' }, { id: 'c2', learningId: 'L2' }, { id: 'c3' }] as PracticeConcept[];
  const connections: Connection[] = [
    { id: 'k1', a: { kind: 'point', learningId: 'L1', id: 'p0' }, b: { kind: 'learning', id: 'L2' }, source: 'suggested', status: 'suggested', createdAt: '' },
    { id: 'k2', a: { kind: 'learning', id: 'L1' }, b: { kind: 'learning', id: 'L2' }, source: 'learner', status: 'confirmed', createdAt: '' },
    { id: 'k3', a: { kind: 'concept', id: 'c3' }, b: { kind: 'learning', id: 'L9' }, source: 'learner', status: 'confirmed', createdAt: '' },
    { id: 'k4', a: { kind: 'concept', id: 'c3' }, b: { kind: 'concept', id: 'c1' }, source: 'learner', status: 'dismissed', createdAt: '' },
  ];
  const store = { connections: () => connections } as unknown as ConnectionsStore;
  const library = { readConcepts: () => concepts } as unknown as ConstructorParameters<typeof ConnectionsService>[1];
  const service = new ConnectionsService(store, library, { readLearnings: () => [] });
  const map = service.withLinks({ ideas: concepts.map(c => ({ id: c.id, courseId: 'a', state: 'learned' as const, createdDay: today })) });
  assert.deepEqual(map.ideas.map(i => i.learningId), ['L1', 'L2', undefined]);
  assert.deepEqual(map.links, [{ id: 'k1', a: 'c1', b: 'c2', status: 'suggested' }]);
});

test('a suggestion waits until both learnings can be named, then is retried', async () => {
  const fx = await fixture();
  try {
    const elsewhere = await fx.addWorkspace();
    const book = await fx.addDocument('Make It Stick');
    const sport = await fx.addDocument('Peak', elsewhere);
    const fresh = learning(book, 1, 'Effortful recall', [], ['memory']);
    const other = learning(sport, 1, 'Deliberate practice', [], ['memory']);
    fx.learnings.push(other, fresh);
    const hit: SearchHit = { chunkId: randomUUID(), documentId: other.documentId, documentTitle: '', kind: 'learning', fromPage: 1, toPage: 1, text: '', score: 0.9, markIds: [], learningId: other.id };
    const search = { search: () => Promise.resolve({ hits: [hit] }) };
    const named = new Set<string>([fresh.id]);
    const announced: ConnectionPrompt[] = [];
    const service = new ConnectionsService(new ConnectionsStore(fx.store.db, fx.store.learnerId), fx.store.library, { readLearnings: () => fx.learnings },
      { search, ai: fx.ai, announce: prompt => { announced.push(prompt); }, nameable: ids => new Set(ids.filter(id => named.has(id))) });
    service.onLearningReady(fresh);
    await service.settle();
    assert.equal(announced.length, 0, 'the other end is due or not yet asked about');
    named.add(other.id);
    service.recover();
    await service.settle();
    assert.equal(announced.length, 1);
  } finally { await fx.close(); }
});
