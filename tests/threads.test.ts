import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { createApp } from '../server/app.js';
import type { StateStore } from '../server/state.js';
import type { Embedder } from '../server/search-embedder.js';
import type { SearchService } from '../server/search-service.js';
import type { ThreadsService } from '../server/threads-service.js';
import type { PassageThread } from '../shared/canvas.js';
import type { IdeaSummary } from '../shared/learnings.js';
import type { SearchHit } from '../shared/search.js';
import { fixtureLearningProvider } from './fixtures/learning.js';
import { VoiceStore } from '../server/voice-store.js';

class WordEmbedder implements Embedder {
  readonly model = 'test-words';
  readonly dimensions = 256;
  embed(texts: string[]) {
    return Promise.resolve(texts.map(text => {
      const vector = new Float32Array(this.dimensions);
      for (const word of text.toLowerCase().match(/[a-z]+/g) ?? []) {
        let hash = 2166136261;
        for (const char of word) hash = Math.imul(hash ^ char.charCodeAt(0), 16777619);
        vector[(hash >>> 0) % this.dimensions] += 1;
      }
      const norm = Math.hypot(...vector) || 1;
      return vector.map(value => value / norm);
    }));
  }
  close() {}
}

async function fixture(learningProvider = fixtureLearningProvider()) {
  const dir = await mkdtemp(join(tmpdir(), 'imprint-threads-'));
  const app = createApp({ dbPath: join(dir, 'state.sqlite'), legacyStatePath: join(dir, 'none.json'), learningProvider, learningConfigured: true,
    aiConfigured: false, distPath: join(dir, 'no-dist'), embedder: new WordEmbedder() });
  const server = app.listen(0, '127.0.0.1');
  await new Promise<void>(resolve => server.once('listening', resolve));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const send = async <T>(route: string, method = 'GET', body?: unknown, type = 'application/json'): Promise<{ status: number; data: T }> => {
    const response = await fetch(url + route, { method, headers: body === undefined ? {} : { 'Content-Type': type }, body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body) });
    return { status: response.status, data: await response.json() as T };
  };
  const search = app.locals.search as SearchService;
  const settle = async () => {
    for (let round = 0; round < 3; round++) {
      await new Promise(setImmediate);
      await app.locals.library.settle(); await app.locals.learning.settle(); await (app.locals.threads as ThreadsService).settle(); await search.settle();
    }
  };
  const close = async () => {
    app.locals.learning.stop(); search.stop();
    await app.locals.learning.settle();
    await new Promise<void>(resolve => server.close(() => resolve()));
    (app.locals.store as StateStore).close();
    await rm(dir, { recursive: true, force: true });
  };
  return { send, settle, close, store: app.locals.store as StateStore };
}

test('an Ask about this exchange is a thread on its page: followed up, listed by page, indexed with its exchange, connectable, and removable without losing messages', async () => {
  const fx = await fixture();
  try {
    const areaId = randomUUID(), workspaceId = randomUUID(), documentId = randomUUID(), otherId = randomUUID();
    assert.equal((await fx.send('/api/library/courses', 'POST', { id: areaId, title: 'Science' })).status, 201);
    assert.equal((await fx.send('/api/library/workspaces', 'POST', { id: workspaceId, areaId, title: 'Geology' })).status, 201);
    for (const [id, title] of [[documentId, 'Volcanoes'], [otherId, 'Rivers']])
      assert.equal((await fx.send(`/api/library/workspaces/${workspaceId}/documents?id=${id}&title=${title}&filename=${title}.txt`, 'POST',
        `Magma rises through the crust and erupts as lava.\n\n${'Rivers carve valleys over time. '.repeat(40)}`, 'text/plain')).status, 202);
    await fx.settle();

    const threadId = randomUUID(), lower = randomUUID();
    const passage = { documentId, page: 1, text: 'Magma rises through the crust', threadId, revision: 0, rects: [[0.1, 0.4, 0.5, 0.02]] };
    const first = randomUUID(), second = randomUUID();
    assert.equal((await fx.send('/api/learning/chat', 'POST', { id: first, message: '', workspaceId, passage })).status, 202);
    await fx.settle();
    assert.equal((await fx.send('/api/learning/chat', 'POST', { id: second, message: 'Why does it rise?', workspaceId, passage })).status, 202);
    assert.equal((await fx.send('/api/learning/chat', 'POST', { id: second, message: 'Why does it rise?', workspaceId, passage })).status, 202);
    assert.equal((await fx.send('/api/learning/chat', 'POST', { id: randomUUID(), message: 'x', workspaceId, passage: { ...passage, documentId: otherId } })).status, 409);
    assert.equal((await fx.send('/api/learning/chat', 'POST', { id: randomUUID(), message: '', workspaceId, passage: { ...passage, rects: [[0, 0, 2, 0]] } })).status, 400);
    assert.equal((await fx.send('/api/learning/chat', 'POST', { id: randomUUID(), message: '', workspaceId,
      passage: { documentId, page: 1, text: 'erupts as lava', threadId: lower, rects: [[0.2, 0.1, 0.3, 0.02]] } })).status, 202);
    await fx.settle();

    const listed = await fx.send<PassageThread[]>(`/api/library/documents/${documentId}/threads`);
    assert.deepEqual(listed.data.map(t => [t.id, t.page, t.messageCount, t.revision]), [[lower, 1, 1, 0], [threadId, 1, 2, 0]]);
    assert.deepEqual(listed.data[1].rects, passage.rects);
    assert.equal(listed.data[1].quote, passage.text);
    const one = await fx.send<PassageThread & { messageIds: string[] }>(`/api/library/threads/${threadId}`);
    assert.deepEqual(one.data.messageIds, [first, second]);
    const { messages } = await fx.store.readLearning();
    assert.deepEqual(messages.filter(m => m.passage?.threadId === threadId).map(m => m.id), [first, second]);
    assert.equal((await fx.send(`/api/library/threads/${randomUUID()}`)).status, 404);
    assert.equal((await fx.send('/api/library/threads/not-an-id')).status, 400);
    assert.equal((await fx.send(`/api/library/documents/${randomUUID()}/threads`)).status, 404);

    const hits = await fx.send<{ hits: SearchHit[] }>('/api/search?q=why%20does%20magma%20rise&kinds=thread');
    assert.equal(hits.data.hits[0].threadId, threadId);
    assert.equal(hits.data.hits[0].fromPage, 1);
    assert.match(hits.data.hits[0].text, /^Your question on p\. 1\n“Magma rises through the crust”\nQ: Explain this passage\.\nImprint: Let’s explore that\.\nQ: Why does it rise\?\nImprint: Let’s explore that\./);

    const ideas = await fx.send<IdeaSummary[]>('/api/connections/ideas?q=magma');
    const idea = ideas.data.find(i => i.ref.kind === 'thread');
    assert.deepEqual(idea?.ref, { kind: 'thread', documentId, id: threadId });
    const link = await fx.send<{ id: string }>('/api/connections', 'POST', { id: randomUUID(), a: { kind: 'thread', documentId, id: threadId }, b: { kind: 'thread', documentId, id: lower } });
    assert.equal(link.status, 201);
    assert.equal((await fx.send<unknown[]>(`/api/connections?ideaKind=thread&ideaId=${threadId}`)).data.length, 1);

    assert.deepEqual((await fx.send(`/api/library/threads/${threadId}`, 'DELETE')).data, { ok: true });
    await fx.settle();
    assert.deepEqual((await fx.send<PassageThread[]>(`/api/library/documents/${documentId}/threads`)).data.map(t => t.id), [lower]);
    assert.ok((await fx.send<{ hits: SearchHit[] }>('/api/search?q=magma&kinds=thread')).data.hits.every(hit => hit.threadId !== threadId));
    assert.equal((await fx.send<unknown[]>(`/api/connections?ideaKind=thread&ideaId=${threadId}`)).data.length, 0);
    assert.equal((await fx.store.readLearning()).messages.filter(m => m.passage?.threadId === threadId).length, 2);
  } finally { await fx.close(); }
});

test('a spoken question and a remark from watching the page stay in the passage thread', async () => {
  const base = fixtureLearningProvider();
  const fx = await fixture({ ...base, run: async request => request.outputSchema
    ? { output: [], text: JSON.stringify({ readable: true, worthSaying: true, comment: 'Your arrow points the wrong way for rising magma.' }), inputTokens: 10 }
    : base.run(request) });
  try {
    const areaId = randomUUID(), workspaceId = randomUUID(), documentId = randomUUID();
    assert.equal((await fx.send('/api/library/courses', 'POST', { id: areaId, title: 'Science' })).status, 201);
    assert.equal((await fx.send('/api/library/workspaces', 'POST', { id: workspaceId, areaId, title: 'Geology' })).status, 201);
    assert.equal((await fx.send(`/api/library/workspaces/${workspaceId}/documents?id=${documentId}&title=Volcanoes&filename=Volcanoes.txt`, 'POST',
      'Magma rises through the crust and erupts as lava.', 'text/plain')).status, 202);
    await fx.settle();
    const recordingId = randomUUID();
    new VoiceStore(fx.store.db, fx.store.learnerId).put({ id: recordingId, createdAt: new Date().toISOString(), durationMs: 1500, language: 'en',
      transcript: 'Why is magma lighter than rock?', segments: [] }, Buffer.from('RIFF'), 'audio/wav');
    const threadId = randomUUID(), asked = randomUUID();
    const passage = { documentId, page: 1, text: 'Magma rises through the crust', threadId };
    assert.equal((await fx.send('/api/learning/chat', 'POST', { id: asked, message: '', workspaceId, passage, recordingIds: [recordingId] })).status, 202);
    await fx.settle();
    assert.equal((await fx.send('/api/preferences', 'PATCH', { watchWhileWorking: true })).status, 200);
    const watched = await fx.send<{ comment: string | null }>('/api/learning/watch', 'POST', { image: 'data:image/png;base64,iVBORw0KGgo=', workspaceId, passage });
    assert.equal(watched.data.comment, 'Your arrow points the wrong way for rising magma.');
    await fx.settle();
    const thread = await fx.send<PassageThread & { messageIds: string[] }>(`/api/library/threads/${threadId}`);
    const { messages } = await fx.store.readLearning();
    const remark = messages.find(m => m.watched)!;
    assert.deepEqual(thread.data.messageIds, [asked, remark.id]);
    assert.deepEqual(messages.find(m => m.id === asked)?.recordingIds, [recordingId]);
    const hits = await fx.send<{ hits: SearchHit[] }>('/api/search?q=why%20is%20magma%20lighter&kinds=thread');
    assert.match(hits.data.hits[0].text, /Q: Why is magma lighter than rock\?\nImprint: Let’s explore that\.\nImprint: Your arrow points the wrong way/);
  } finally { await fx.close(); }
});
