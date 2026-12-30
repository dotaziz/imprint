import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { createApp } from '../server/app.js';
import { searchRoutes, type SearchApi } from '../server/search-routes.js';
import { findPastWork, workHistory } from '../server/past-work.js';
import type { LibraryStore } from '../server/library-contracts.js';
import type { PracticeAttempt, PracticeConcept, PracticeItem } from '../shared/practice.js';
import type { StateStore } from '../server/state.js';
import type { Embedder } from '../server/search-embedder.js';
import { readingSections, SearchService } from '../server/search-service.js';
import type { Retrieval, RetrievalSection, RetrievalState } from '../server/retrieval-service.js';
import { CHUNKING_VERSION, chunkPages, chunkText, estimateTokens, splitText } from '../server/search-chunker.js';
import { embedText, meanPool } from '../server/search-embedder.js';
import { SearchStore } from '../server/search-store.js';
import { AskService } from '../server/search-ask.js';
import { DatabaseSync } from 'node:sqlite';
import type { LibraryDocument, LibraryMark } from '../shared/library.js';
import type { Learning } from '../shared/learnings.js';
import type { DocumentChunk, DocumentIndexState, SearchHit } from '../shared/search.js';

/** Bag-of-words vectors: enough meaning for tests without downloading a model. */
class WordEmbedder implements Embedder {
  readonly model = 'test-words';
  readonly dimensions = 256;
  passages = 0;
  embed(texts: string[], kind: 'passage' | 'query') {
    if (kind === 'passage') this.passages += texts.length;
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

const filler = (topic: string, words: number) => Array.from({ length: words }, (_, i) => `${topic}${i % 7 ? '' : ' detail'}`).join(' ');
const book = [filler('gardening', 900), filler('volcano', 900), filler('violin', 900)].join('\n\n');

async function fixture() {
  const dir = await mkdtemp(join(tmpdir(), 'imprint-search-'));
  const embedder = new WordEmbedder();
  const app = createApp({ dbPath: join(dir, 'state.sqlite'), legacyStatePath: join(dir, 'legacy.json'), learningConfigured: false, aiConfigured: false, model: 'test', distPath: join(dir, 'no-dist'), embedder });
  const server = app.listen(0, '127.0.0.1');
  await new Promise<void>(resolve => server.once('listening', resolve));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const send = async <T>(route: string, method = 'GET', body?: unknown, type = 'application/json'): Promise<{ status: number; data: T }> => {
    const response = await fetch(url + route, { method, headers: body === undefined ? {} : { 'Content-Type': type }, body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body) });
    return { status: response.status, data: await response.json() as T };
  };
  const search = app.locals.search as SearchService;
  const settle = async () => { await (app.locals.library as { settle(): Promise<void> }).settle(); await search.settle(); };
  const close = async () => {
    search.stop();
    await new Promise<void>(resolve => server.close(() => resolve()));
    (app.locals.store as StateStore).close();
    await rm(dir, { recursive: true, force: true });
  };
  /** "I got here" at the end of a page of a text resource. */
  const mark = async (documentId: string, page: number, id = randomUUID()) => {
    assert.equal((await send(`/api/library/documents/${documentId}/marks`, 'POST', { id, anchor: { kind: 'text', page }, timeZone: 'UTC' })).status, 202);
    await settle();
    return id;
  };
  const lastPage = async (documentId: string) => (await send<LibraryDocument>(`/api/library/documents/${documentId}`)).data.pageCount;
  return { send, search, settle, embedder, close, mark, lastPage, store: app.locals.store as StateStore };
}

test('chunks follow Open Notebook: paragraph, line, then sentence breaks; overlap; pages kept; tiny pieces dropped', () => {
  const sentence = (topic: string, i: number) => `The ${topic} note number ${i} says something worth keeping.`;
  const pages = [1, 2, 3].map(page => ({ page, text: Array.from({ length: 12 }, (_, i) => sentence(`p${page}`, i)).join(' ') }));
  const chunks = chunkPages(pages, 120, 18);
  assert.ok(chunks.length > 3);
  assert.ok(chunks.every(c => estimateTokens(c.text) <= 120 && /keeping\.?$/.test(c.text) && /^(\. )?The /.test(c.text)));
  for (const chunk of chunks) {
    const first = Number(/The p(\d)/.exec(chunk.text)![1]), last = Number([...chunk.text.matchAll(/The p(\d)/g)].at(-1)![1]);
    assert.deepEqual([chunk.fromPage, chunk.toPage], [first, last]);
  }
  assert.ok(chunks.slice(1).every((chunk, i) => chunk.fromPage !== chunks[i].toPage || chunks[i].text.includes(chunk.text.replace(/^\. /, '').split('. ')[0])));
  assert.deepEqual(chunkPages([{ page: 1, text: '   ' }]), []);
  assert.deepEqual(chunkText('Short enough.'), ['Short enough.']);
  assert.ok(splitText('a\n\nb', { size: 1, overlap: 0, length: t => t.trim().length }).every(piece => piece.trim().length > 0));
  assert.deepEqual(chunkText('x'.repeat(1700) + '\n\n.').map(chunk => chunk.length), [400, 400, 400, 400, 340]);
});

test('long text is embedded chunk by chunk and mean-pooled; failed batches are retried', async () => {
  const embedder = new WordEmbedder();
  const pooled = meanPool([Float32Array.from([3, 0]), Float32Array.from([0, 1])]);
  assert.ok(Math.abs(pooled[0] - Math.SQRT1_2) < 1e-6 && Math.abs(pooled[1] - Math.SQRT1_2) < 1e-6);
  const long = Array.from({ length: 300 }, (_, i) => `Sentence ${i} is about rivers.`).join(' ');
  const vector = await embedText(embedder, long, 'passage');
  assert.ok(embedder.passages > 1);
  assert.ok(Math.abs(Math.hypot(...vector) - 1) < 1e-5);
  let calls = 0;
  const flaky: Embedder = { model: 'flaky', dimensions: 2, close() {}, embed: texts => ++calls < 3 ? Promise.reject(new Error('busy')) : Promise.resolve(texts.map(() => Float32Array.from([1, 0]))) };
  assert.deepEqual([...await embedText(flaky, 'hi', 'query', { attempts: 3, delayMs: 0 })], [1, 0]);
  calls = 0;
  await assert.rejects(embedText(flaky, 'hi', 'query', { attempts: 2, delayMs: 0 }), /busy/);
});

test('the keyword index follows every chunk change, is rebuilt when missing, and old chunking is found', () => {
  const db = new DatabaseSync(':memory:');
  const store = new SearchStore(db, 'me', false);
  const section = { id: 'm1', documentId: 'doc', ordinal: 1, fromPage: 1, toPage: 2, fromOffset: 0, toOffset: 18 };
  store.putSection(section, {}, [{ kind: 'page', ordinal: 0, fromPage: 1, toPage: 1, text: 'Volcanoes erupt basalt' }, { kind: 'page', ordinal: 1, fromPage: 2, toPage: 2, text: 'Violins need rosin' }]);
  const found = store.matching(['volcano'], {}, 10);
  assert.equal(found.length, 1);
  assert.equal(found[0].text, '`Volcanoes` erupt basalt');
  assert.equal(store.matching(['volcano', 'rosin'], {}, 10).length, 2);
  assert.equal(store.matching(['volcano', 'basalt', 'rosin'], {}, 10)[0].fromPage, 1);
  assert.equal(store.matching(['rosin'], { documentId: 'other' }, 10).length, 0);
  db.exec('DELETE FROM search_fts; UPDATE search_chunks SET fts_id = NULL');
  assert.equal(new SearchStore(db, 'me', false).matching(['rosin'], {}, 10).length, 1);
  store.putSection(section, {}, []);
  assert.equal(store.matching(['rosin'], {}, 10).length, 0);
  assert.equal((db.prepare('SELECT count(*) AS n FROM search_fts').get() as { n: number }).n, 0);
  store.setIndex('doc', 'ready', 'm', 2);
  assert.deepEqual(store.chunkedBefore(CHUNKING_VERSION), ['doc']);
  store.setChunking('doc', CHUNKING_VERSION);
  assert.deepEqual(store.chunkedBefore(CHUNKING_VERSION), []);
});

test('each reading section is its own unit: cut once, kept when unchanged, dropped with its mark; whole-resource chunks go on start', () => {
  const db = new DatabaseSync(':memory:');
  const store = new SearchStore(db, 'me', false);
  const page = (fromPage: number, text: string, ordinal = 0) => ({ kind: 'page' as const, ordinal, fromPage, toPage: fromPage, text });
  const one = { id: 'm1', documentId: 'doc', ordinal: 1, fromPage: 1, toPage: 1, fromOffset: 0, toOffset: 30 };
  const two = { id: 'm2', documentId: 'doc', ordinal: 2, fromPage: 1, toPage: 2, fromOffset: 30, toOffset: 20 };
  const twoChunks = [page(1, 'Volcanoes erupt'), page(2, 'Basalt cools', 1)];
  const pages = () => store.chunksOf('doc', 'page').map(c => `${c.sectionId}:${c.id}`).sort();
  assert.equal(store.putSection(one, {}, [page(1, 'Gardens need compost')]), true);
  assert.equal(store.putSection(two, {}, twoChunks), true);
  const before = pages();
  assert.deepEqual(before.map(p => p.split(':')[0]), ['m1', 'm2', 'm2']);
  assert.equal(store.putSection({ ...two, ordinal: 3 }, {}, twoChunks), false);
  assert.deepEqual(pages(), before, 'the same cut keeps its chunks and embeddings');
  assert.equal(store.sections().find(s => s.id === 'm2')?.ordinal, 3);

  store.linkMark({ id: 'm1', documentId: 'doc', createdAt: 'x', timeZone: 'UTC', fromPage: 1, toPage: 1 });
  assert.deepEqual(store.markChunks('m1').map(c => c.sectionId), ['m1'], 'not the next section\'s chunk on the shared page');
  store.linkMark({ id: 'reread', documentId: 'doc', createdAt: 'x', timeZone: 'UTC', fromPage: 1, toPage: 1 });
  assert.equal(store.markChunks('reread').length, 2, 'a reread has no section: it links every page chunk on its pages');

  const note = { kind: 'annotation' as const, ordinal: 0, fromPage: 1, toPage: 1, text: 'Ask about compost', annotationId: 'a' };
  store.replaceAnnotations('doc', [note], {});
  const [kept] = store.chunksOf('doc', 'annotation');
  store.setEmbeddings([{ id: kept.id, vector: Float32Array.from([1, 0]) }]);
  store.replaceAnnotations('doc', [{ ...note, annotationId: 'b', text: 'Lava is hot' }, { ...note, ordinal: 1 }], {});
  const notes = store.chunksOf('doc', 'annotation');
  assert.deepEqual(notes.map(n => n.annotationId), ['b', 'a']);
  assert.equal(notes[1].id, kept.id);
  assert.ok(!store.unembedded('doc', 50).some(c => c.id === kept.id), 'an unchanged annotation keeps its embedding');

  store.deleteSection('m2');
  assert.deepEqual(pages().map(p => p.split(':')[0]), ['m1']);
  assert.equal(store.matching(['basalt'], {}, 10).length, 0);
  db.exec(`INSERT INTO search_chunks (learner_id, id, document_id, kind, ordinal, from_page, to_page, text, created_at) VALUES ('me', 'old', 'doc', 'page', 0, 3, 4, 'whole book text', 'x')`);
  const reopened = new SearchStore(db, 'me', false);
  assert.deepEqual(reopened.chunksOf('doc', 'page').map(c => c.sectionId), ['m1']);
  assert.equal(reopened.chunksOf('doc', 'annotation').length, 2);
  assert.equal(reopened.matching(['whole'], {}, 10).length, 0);
});

test('reading sections: one per mark that moved the learner on, numbered in reading order, cut where the previous one ended', () => {
  const mark = (id: string, fromPage: number, toPage: number, offset: number, kind: LibraryMark['kind'] = 'new'): LibraryMark => ({
    id, documentId: 'd', createdAt: `2026-12-0${id.length}T00:00:00.000Z`, timeZone: 'UTC', anchor: { kind: 'text', page: toPage }, section: { fromPage, toPage, offset }, kind, recall: 'none' });
  assert.deepEqual(readingSections([mark('second', 3, 5, 7), mark('first', 1, 3, 40), mark('reread', 1, 2, 9, 'reread')]), [
    { id: 'first', documentId: 'd', ordinal: 1, fromPage: 1, toPage: 3, fromOffset: 0, toOffset: 40 },
    { id: 'second', documentId: 'd', ordinal: 2, fromPage: 3, toPage: 5, fromOffset: 40, toOffset: 7 },
  ]);
  assert.deepEqual(readingSections([]), []);
});

test('the retrieval service is sent each section, cut at its marks, and only what changed', async () => {
  const pages = [{ page: 1, text: 'Alpha one. Alpha two.' }, { page: 2, text: 'Beta three. Beta four.' }, { page: 3, text: 'Gamma five.' }];
  const document = { id: 'd', title: 'Book', status: 'ready', pageCount: 3, createdAt: '2026-12-01T00:00:00.000Z' } as LibraryDocument;
  const at = (id: string, fromPage: number, toPage: number, offset: number, createdAt: string, kind: LibraryMark['kind'] = 'new'): LibraryMark =>
    ({ id, documentId: 'd', createdAt, timeZone: 'UTC', anchor: { kind: 'text', page: toPage }, section: { fromPage, toPage, offset }, kind, recall: 'none' });
  let marks = [at('m1', 1, 2, 11, '2026-12-01T01:00:00.000Z')];
  const library = {
    readLibrary: () => ({ documents: [document] }), readMarks: () => marks, readLearnings: () => [],
    readPages: (_id: string, from: number, to: number) => pages.filter(p => p.page >= from && p.page <= to),
  } as unknown as ConstructorParameters<typeof SearchService>[1];
  const held: RetrievalState = { documents: [], learnings: [], marks: [], threads: [], annotations: [], sections: [] };
  const sent: string[] = [];
  const retrieval = {
    embedder: 'test', ready: () => true, start: async () => {}, stop() {},
    state: async () => structuredClone(held),
    putDocument: async (id: string, body: { title: string; pages: unknown[] }) => {
      sent.push(`document ${id}`);
      held.documents = [{ id, title: body.title, courseId: null, workspaceId: null, pageCount: body.pages.length, status: 'ready' }];
      held.sections = held.sections.filter(s => s.documentId !== id);
    },
    putSection: async (id: string, { pages: cut, ...span }: Omit<RetrievalSection, 'id'> & { pages: { page: number; text: string }[] }) => {
      sent.push(`section ${id} ${span.ordinal}: ${cut.map(p => `${p.page}=${p.text}`).join(' | ')}`);
      held.sections = [...held.sections.filter(s => s.id !== id), { id, ...span }];
    },
    deleteSection: async (id: string) => { sent.push(`drop ${id}`); held.sections = held.sections.filter(s => s.id !== id); },
    putMark: async (id: string, body: { documentId: string; fromPage: number; toPage: number }) => { held.marks = [...held.marks.filter(m => m.id !== id), { id, ...body }]; },
    deleteMark: async (id: string) => { held.marks = held.marks.filter(m => m.id !== id); },
  } as unknown as Retrieval;
  const service = new SearchService(new SearchStore(new DatabaseSync(':memory:'), 'me', false), library, new WordEmbedder(), { retrieval });
  const round = async () => { service.sync(); await service.settleMirror(); await service.settle(); };
  try {
    await round();
    assert.deepEqual(sent.splice(0), ['document d', 'section m1 1: 1=Alpha one. Alpha two. | 2=Beta three.']);
    marks = [...marks, at('m2', 2, 3, 11, '2026-12-01T02:00:00.000Z'), at('r', 1, 1, 5, '2026-12-01T03:00:00.000Z', 'reread')];
    await round();
    assert.deepEqual(sent.splice(0), ['section m2 2: 2= Beta four. | 3=Gamma five.'], 'a reread adds no section; the first is not sent again');
    service.reindex('d');
    await service.settleMirror(); await service.settle();
    assert.deepEqual(sent.splice(0), ['document d', 'section m1 1: 1=Alpha one. Alpha two. | 2=Beta three.', 'section m2 2: 2= Beta four. | 3=Gamma five.']);
    marks = marks.filter(m => m.id !== 'm2');
    await round();
    assert.deepEqual(sent.splice(0), ['drop m2']);
    const chunks = service.markChunks('m1');
    assert.ok(chunks.length && chunks.every(c => c.sectionId === 'm1' && c.kind === 'page'));
    assert.match(chunks.map(c => c.text).join(' '), /^Alpha one\. Alpha two\.\s+Beta three\.$/);
  } finally { service.stop(); }
});

test('text mode finds exact words with stems and highlights; vector mode drops weak matches', async () => {
  const fx = await fixture();
  try {
    const workspaceId = randomUUID(), documentId = randomUUID(), areaId = randomUUID();
    await fx.send('/api/library/courses', 'POST', { id: areaId, title: 'Science' });
    await fx.send('/api/library/workspaces', 'POST', { id: workspaceId, areaId, title: 'Earth' });
    await fx.send(`/api/library/workspaces/${workspaceId}/documents?id=${documentId}&title=Field%20notes&filename=notes.txt`, 'POST', book + '\n\nThe Krakatoa eruptions were heard far away.', 'text/plain');
    await fx.settle();
    assert.equal((await fx.send<{ hits: SearchHit[] }>('/api/search?q=krakatoa%20eruption&mode=text')).data.hits.length, 0, 'unread pages are not indexed');
    await fx.mark(documentId, await fx.lastPage(documentId));
    const text = await fx.send<{ hits: SearchHit[] }>('/api/search?q=krakatoa%20eruption&mode=text');
    assert.equal(text.data.hits.length, 1);
    assert.match(text.data.hits[0].text, /`Krakatoa` `eruptions`/);
    assert.equal(text.data.hits[0].section, 'Section 1');
    assert.equal((await fx.send<{ hits: SearchHit[] }>('/api/search?q=zzzz&mode=text')).data.hits.length, 0);
    assert.equal((await fx.send<{ hits: SearchHit[] }>('/api/search?q=zzzz')).data.hits.length, 0);
    assert.equal((await fx.send('/api/search?q=x&mode=fuzzy')).status, 400);
    const tool = await fx.search.searchMaterials({ query: 'Krakatoa', mode: 'text' }, workspaceId) as { passages: { text: string }[] };
    assert.equal(tool.passages.length, 1);
  } finally { await fx.close(); }
});

test('a resource is indexed section by section as it is marked read, retagged when moved and linked to marks', async () => {
  const fx = await fixture();
  try {
    const areaId = randomUUID(), firstId = randomUUID(), secondId = randomUUID(), documentId = randomUUID();
    assert.equal((await fx.send('/api/library/courses', 'POST', { id: areaId, title: 'Hobbies' })).status, 201);
    for (const id of [firstId, secondId]) assert.equal((await fx.send('/api/library/workspaces', 'POST', { id, areaId, title: id === firstId ? 'Outside' : 'Music' })).status, 201);
    assert.equal((await fx.send(`/api/library/workspaces/${firstId}/documents?id=${documentId}&title=Field%20notes&filename=notes.txt`, 'POST', book, 'text/plain')).status, 202);
    await fx.settle();

    const unread = await fx.send<DocumentIndexState>(`/api/search/documents/${documentId}`);
    assert.deepEqual([unread.data.status, unread.data.chunks, fx.embedder.passages], ['ready', 0, 0], 'nothing is embedded before the learner marks a section');
    const listed = await fx.send<{ documents: LibraryDocument[] }>('/api/library');
    assert.equal(listed.data.documents[0].indexStatus, 'ready');
    assert.equal((await fx.send<{ hits: SearchHit[] }>(`/api/search?q=volcano&workspaceId=${firstId}`)).data.hits.length, 0);

    const markId = await fx.mark(documentId, 1);
    const first = (await fx.send<DocumentIndexState>(`/api/search/documents/${documentId}`)).data;
    assert.ok(first.chunks > 0 && first.embedded === first.chunks && fx.embedder.passages === first.chunks);
    const nextId = await fx.mark(documentId, await fx.lastPage(documentId));
    const state = (await fx.send<DocumentIndexState>(`/api/search/documents/${documentId}`)).data;
    assert.equal(state.status, 'ready');
    assert.ok(state.chunks >= 6 && state.embedded === state.chunks);
    assert.equal(fx.embedder.passages, state.chunks, 'the first section is not embedded again');

    const volcano = await fx.send<{ hits: SearchHit[] }>(`/api/search?q=volcano&workspaceId=${firstId}&limit=2`);
    assert.equal(volcano.status, 200);
    assert.equal(volcano.data.hits.length, 2);
    assert.ok(volcano.data.hits.every(hit => hit.text.includes('volcano') && hit.documentTitle === 'Field notes' && hit.fromPage >= 2 && hit.section === 'Section 2'));
    assert.equal((await fx.send('/api/search?q=')).status, 400);
    assert.equal((await fx.send('/api/search?q=x&limit=51')).status, 400);

    const embedded = fx.embedder.passages;
    assert.equal((await fx.send(`/api/library/documents/${documentId}/place`, 'PATCH', { courseId: areaId, workspaceId: secondId })).status, 200);
    await fx.settle();
    assert.equal((await fx.send<{ hits: SearchHit[] }>(`/api/search?q=volcano&workspaceId=${firstId}`)).data.hits.length, 0);
    const moved = await fx.send<{ hits: SearchHit[] }>(`/api/search?q=volcano&workspaceId=${secondId}&courseId=${areaId}`);
    assert.ok(moved.data.hits.length > 0 && moved.data.hits.every(hit => hit.workspaceId === secondId));
    assert.equal(fx.embedder.passages, embedded);

    const linked = await fx.send<DocumentChunk[]>(`/api/search/marks/${markId}/chunks`);
    assert.ok(linked.data.length > 0 && linked.data.every(chunk => chunk.fromPage <= 1 && chunk.sectionId === markId));
    const marked = await fx.send<{ hits: SearchHit[] }>(`/api/search?q=gardening&markId=${markId}`);
    assert.ok(marked.data.hits.length > 0 && marked.data.hits.every(hit => hit.markIds.includes(markId) && hit.fromPage === 1));
    const today = new Date().toISOString().slice(0, 10);
    assert.ok((await fx.send<{ hits: SearchHit[] }>(`/api/search?q=gardening&fromDay=2000-01-01&toDay=2999-01-01&timeZone=UTC`)).data.hits.length > 0);
    assert.equal((await fx.send<{ hits: SearchHit[] }>(`/api/search?q=gardening&fromDay=2999-01-01&timeZone=UTC`)).data.hits.length, 0);

    const annotations = [
      { id: randomUUID(), documentId, revision: 1, page: 3, kind: 'comment' as const, text: 'Ask my teacher about violin bowing', createdAt: today, updatedAt: today },
      { id: randomUUID(), documentId, revision: 1, page: 2, kind: 'ink' as const, createdAt: today, updatedAt: today },
    ];
    fx.search.indexAnnotations(documentId, annotations);
    await fx.settle();
    const notes = await fx.send<{ hits: SearchHit[] }>('/api/search?q=teacher%20bowing&kinds=annotation');
    assert.equal(notes.data.hits.length, 1);
    assert.equal(notes.data.hits[0].fromPage, 3);
    assert.equal(notes.data.hits[0].section, 'Section 2');
    const noted = fx.embedder.passages;
    fx.search.indexAnnotations(documentId, annotations);
    await fx.settle();
    assert.equal(fx.embedder.passages, noted, 'an unchanged annotation is not embedded again');

    const tool = await fx.search.searchMaterials({ query: 'volcano', limit: 1 }, firstId) as { passages: unknown[] };
    assert.equal(tool.passages.length, 0);
    const scoped = await fx.search.searchMaterials({ query: 'volcano', limit: 1 }, secondId) as { passages: { documentTitle: string; pages: string; section?: string }[] };
    assert.match(scoped.passages[0].pages, /^pp?\. \d/);
    assert.equal(scoped.passages[0].section, 'Section 2');

    assert.equal((await fx.send(`/api/library/marks/${nextId}`, 'DELETE')).status, 200);
    await fx.settle();
    assert.equal((await fx.send(`/api/search/marks/${nextId}/chunks`)).status, 404);
    assert.equal((await fx.send<{ hits: SearchHit[] }>('/api/search?q=volcano&kinds=page')).data.hits.length, 0, 'undoing a mark drops its section');
    assert.equal((await fx.send<DocumentIndexState>(`/api/search/documents/${documentId}`)).data.chunks, first.chunks);
    assert.equal((await fx.send(`/api/library/marks/${markId}`, 'DELETE')).status, 200);
    await fx.settle();
    assert.equal((await fx.send(`/api/search/marks/${markId}/chunks`)).status, 404);
    assert.equal((await fx.send(`/api/library/documents/${documentId}`, 'DELETE')).status, 200);
    await fx.settle();
    assert.equal((await fx.send<{ hits: SearchHit[] }>('/api/search?q=volcano')).data.hits.length, 0);
    assert.equal((await fx.send(`/api/search/documents/${documentId}`)).status, 404);
  } finally { await fx.close(); }
});

test('a learning is indexed as its own chunks, linked to its pages, searchable by learning and by tag, and edited through the API', async () => {
  const fx = await fixture();
  try {
    const areaId = randomUUID(), workspaceId = randomUUID(), documentId = randomUUID(), markId = randomUUID();
    await fx.send('/api/library/courses', 'POST', { id: areaId, title: 'Hobbies' });
    await fx.send('/api/library/workspaces', 'POST', { id: workspaceId, areaId, title: 'Outside' });
    await fx.send(`/api/library/workspaces/${workspaceId}/documents?id=${documentId}&title=Field%20notes&filename=notes.txt`, 'POST', book, 'text/plain');
    await fx.settle();
    assert.equal((await fx.send<LibraryMark>(`/api/library/documents/${documentId}/marks`, 'POST', { id: markId, anchor: { kind: 'text', page: 1 }, timeZone: 'UTC' })).status, 202);
    await fx.settle();
    const [failed] = (await fx.send<Learning[]>(`/api/learnings?workspaceId=${workspaceId}`)).data;
    assert.deepEqual([failed.number, failed.status, failed.markId], [1, 'failed', markId]);

    const ready: Learning = { ...failed, status: 'ready', title: 'Garden soil', summary: 'Compost feeds the garden.', tags: ['gardening'],
      points: [{ id: randomUUID(), text: 'Compost matters.', quote: 'gardening detail gardening', page: 1 }] };
    delete ready.error;
    fx.store.library.update(tx => tx.putLearning(ready));
    fx.search.sync();
    await fx.settle();
    const detail = await fx.send<Learning & { chunkIds: string[] }>(`/api/learnings/${ready.id}`);
    assert.ok(detail.data.chunkIds.length >= 3);
    const own = await fx.send<{ hits: SearchHit[] }>(`/api/search?q=compost%20gardening&learningId=${ready.id}&limit=50`);
    assert.ok(own.data.hits.length > 0 && own.data.hits.every(hit => detail.data.chunkIds.includes(hit.chunkId)));
    assert.ok(['learning', 'point', 'page'].every(kind => own.data.hits.some(hit => hit.kind === kind)));
    assert.equal(own.data.hits[0].learningId, ready.id);
    assert.ok((await fx.send<{ hits: SearchHit[] }>(`/api/search?q=compost&tag=Gardening`)).data.hits.some(hit => hit.learningId === ready.id));
    assert.equal((await fx.send<{ hits: SearchHit[] }>(`/api/search?q=compost&tag=volcanoes`)).data.hits.length, 0);
    const tool = await fx.search.searchMaterials({ query: 'compost', learningId: ready.id }) as { passages: { learningId?: string }[] };
    assert.equal(tool.passages[0].learningId, ready.id);

    assert.deepEqual((await fx.send('/api/learnings/tags')).data, [{ tag: 'gardening', count: 1 }]);
    const patched = await fx.send<Learning>(`/api/learnings/${ready.id}`, 'PATCH', { tags: ['Soil', 'soil '] });
    assert.deepEqual([patched.data.tags, patched.data.revision], [['soil'], 1]);
    assert.equal((await fx.send<Learning[]>('/api/learnings?tag=soil')).data.length, 1);
    assert.equal((await fx.send(`/api/learnings/${ready.id}`, 'PATCH', { tags: 'soil' })).status, 400);
    assert.equal((await fx.send('/api/learnings/not-an-id')).status, 400);

    assert.equal((await fx.send(`/api/library/marks/${markId}`, 'DELETE')).status, 200);
    await fx.settle();
    assert.equal((await fx.send(`/api/learnings/${ready.id}`)).status, 404);
    assert.equal((await fx.send<{ hits: SearchHit[] }>(`/api/search?q=compost&kinds=learning,point`)).data.hits.length, 0);
  } finally {
    await fx.close();
  }
});

test('over HTTP, learnings and key points not yet asked or due again come without their words; pages and threads keep theirs', async () => {
  const hit = (kind: SearchHit['kind'], learningId?: string): SearchHit => ({ chunkId: randomUUID(), documentId: 'd', documentTitle: 'Rivers', kind, fromPage: 1, toPage: 1, text: kind + ' words', score: 1, markIds: [], ...(learningId ? { learningId } : {}) });
  const hits = [hit('learning', 'due'), hit('point', 'due'), hit('learning', 'shown'), hit('page', 'due'), hit('thread')];
  const asked: [string[], string | undefined][] = [];
  const service = { search: () => ({ hits }) } as unknown as SearchApi;
  const server = express().use('/api/search', searchRoutes(service, { withheld: (ids, timeZone) => { asked.push([ids, timeZone]); return new Set(['due']); } })).listen(0);
  try {
    const response = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/search?q=river&timeZone=Europe%2FParis`);
    const { hits: shown } = await response.json() as { hits: SearchHit[] };
    assert.deepEqual(shown.map(h => [h.kind, h.text, h.withheld ?? false]), [
      ['learning', '', true], ['point', '', true], ['learning', 'learning words', false], ['page', 'page words', false], ['thread', 'thread words', false]]);
    assert.equal(asked[0][1], 'Europe/Paris');
  } finally { server.close(); }
});

test('past work: graded answers matching every word, newest first; a due idea is marked due', () => {
  const schedule = (dueDay: string) => ({ box: 1 as const, dueDay, lastDay: null, rightInBox3: 0, partials: 0, lapses: 0, reviews: 0, missStreak: 0, schedulerVersion: 1 });
  const concept = (id: string, title: string, dueDay: string): PracticeConcept => ({ id, courseId: 'area', title, sourceKind: 'mark', sourceId: 'm', documentId: 'doc', markId: 'm', importance: 2, association: false, grasped: false, status: 'active', schedule: schedule(dueDay), createdAt: '2026-12-01T00:00:00.000Z' });
  const item = (id: string, conceptId: string, prompt: string): PracticeItem => ({ id, conceptId, form: 'explain', phrasings: [prompt], reference: 'secret', sourceQuote: 'q', citation: { label: 'p. 1', source: 'book' }, revision: 1 });
  const attempt = (id: string, itemId: string, conceptId: string, createdAt: string, status: PracticeAttempt['status'], answerText = ''): PracticeAttempt => ({ id, itemId, conceptId, createdAt, day: createdAt.slice(0, 10), timeZone: 'UTC', kind: 'scheduled', confidence: 'sure', answerText, snapshotIds: [], hintUsed: false, durationMs: 1, requestHash: 'h', status, grade: 'partial' });
  const store = {
    readLibrary: () => ({ courses: [], documents: [{ id: 'doc', title: 'Hydrology notes' }] }),
    readConcepts: () => [concept('c1', 'Meanders', '2026-12-30'), concept('c2', 'Oxbow lakes', '2026-12-01')],
    readItems: () => [item('i1', 'c1', 'Why do meanders migrate?'), item('i2', 'c2', 'How does an oxbow lake form?')],
    readAttempts: () => [
      attempt('a1', 'i1', 'c1', '2026-12-02T10:00:00.000Z', 'complete', 'The outer bank erodes'),
      attempt('a2', 'i2', 'c2', '2026-12-03T10:00:00.000Z', 'complete'),
      attempt('a3', 'i1', 'c1', '2026-12-04T10:00:00.000Z', 'pending', 'outer bank'),
    ],
  } as unknown as Pick<LibraryStore, 'readLibrary' | 'readConcepts' | 'readItems' | 'readAttempts'>;
  assert.deepEqual(findPastWork(store, 'outer bank', '2026-12-07').map(h => [h.attemptId, h.due]), [['a1', false]]);
  assert.deepEqual(findPastWork(store, 'hydrology', '2026-12-07').map(h => [h.attemptId, h.due, h.grade]), [['a2', true, 'partial'], ['a1', false, 'partial']]);
  assert.deepEqual(findPastWork(store, 'oxbo', '2026-12-07').map(h => h.prompt), ['How does an oxbow lake form?']);
  assert.deepEqual(findPastWork(store, 'secret', '2026-12-07'), []);
});

test('history: every answer in an area or a workspace, newest first, paged, with totals for the whole scope', () => {
  const schedule = (dueDay: string) => ({ box: 1 as const, dueDay, lastDay: null, rightInBox3: 0, partials: 0, lapses: 0, reviews: 0, missStreak: 0, schedulerVersion: 1 });
  const concept = (id: string, courseId: string, documentId: string, dueDay: string): PracticeConcept => ({ id, courseId, title: id, sourceKind: 'mark', sourceId: 'm', documentId, markId: 'm', importance: 2, association: false, grasped: false, status: 'active', schedule: schedule(dueDay), createdAt: '2026-12-01T00:00:00.000Z' });
  const item = (id: string, conceptId: string, page: number): PracticeItem => ({ id, conceptId, form: 'explain', phrasings: ['Question ' + id], reference: 'r', sourceQuote: 'q', citation: { label: 'p. ' + page, page, source: 'book' }, revision: 1 });
  const attempt = (id: string, itemId: string, conceptId: string, createdAt: string, extra: Partial<PracticeAttempt> = {}): PracticeAttempt => ({ id, itemId, conceptId, createdAt, day: createdAt.slice(0, 10), timeZone: 'UTC', kind: 'scheduled', confidence: 'sure', snapshotIds: [], hintUsed: false, durationMs: 1, requestHash: 'h', status: 'complete', grade: 'right', sessionId: 's1', ...extra });
  const store = {
    readLibrary: () => ({ courses: [], documents: [{ id: 'd1', title: 'Rivers', workspaceId: 'w1' }, { id: 'd2', title: 'Deltas', workspaceId: 'w2' }, { id: 'd3', title: 'Stars', workspaceId: 'w3' }] }),
    readConcepts: () => [concept('c1', 'geo', 'd1', '2026-12-30'), concept('c2', 'geo', 'd2', '2026-12-01'), concept('c3', 'space', 'd3', '2026-12-30')],
    readItems: (ids: string[]) => [item('i1', 'c1', 12), item('i2', 'c2', 4), item('i3', 'c3', 9)].filter(i => ids.includes(i.conceptId)),
    readAttempts: () => [
      attempt('a1', 'i1', 'c1', '2026-12-02T10:00:00.000Z'),
      attempt('a2', 'i2', 'c2', '2026-12-03T10:00:00.000Z', { grade: 'partial', asked: { prompt: 'As asked', revision: 1, form: 'explain', reference: 'r', sourceQuote: 'q', citation: { label: 'p. 5', page: 5, source: 'book' } } }),
      attempt('a3', 'i1', 'c1', '2026-12-04T10:00:00.000Z', { grade: 'wrong', override: { grade: 'right', reason: 'x', at: '2026-12-04T11:00:00.000Z' } }),
      attempt('a4', 'i1', 'c1', '2026-12-05T10:00:00.000Z', { status: 'pending', grade: undefined }),
      attempt('a5', 'i3', 'c3', '2026-12-05T11:00:00.000Z'),
    ],
  } as unknown as Pick<LibraryStore, 'readLibrary' | 'readConcepts' | 'readItems' | 'readAttempts'>;
  const area = workHistory(store, { courseId: 'geo' }, '2026-12-07');
  assert.deepEqual(area.entries.map(e => e.attemptId), ['a4', 'a3', 'a2', 'a1']);
  assert.deepEqual(area.totals, { answered: 4, right: 2, partial: 1, wrong: 0 });
  assert.equal(area.next, undefined);
  const a2 = area.entries.find(e => e.attemptId === 'a2')!;
  assert.deepEqual([a2.prompt, a2.source, a2.due, a2.workspaceId], ['As asked', 'Deltas · p. 5', true, 'w2']);
  assert.deepEqual([area.entries[1].grade, area.entries[0].grade, area.entries[0].status], ['right', undefined, 'pending']);
  assert.deepEqual(workHistory(store, { workspaceId: 'w1' }, '2026-12-07').entries.map(e => e.attemptId), ['a4', 'a3', 'a1']);
  assert.deepEqual(workHistory(store, { courseId: 'geo' }, '2026-12-07', { grade: 'partial' }).entries.map(e => e.attemptId), ['a2']);
  const first = workHistory(store, { courseId: 'geo' }, '2026-12-07', { limit: 3 });
  assert.deepEqual(first.entries.map(e => e.attemptId), ['a4', 'a3', 'a2']);
  assert.deepEqual(workHistory(store, { courseId: 'geo' }, '2026-12-07', { limit: 3, before: first.next }).entries.map(e => e.attemptId), ['a1']);
});

test('the tutor\'s search follows the learner\'s confirmed links one step, after the direct hits', async () => {
  const fx = await fixture();
  try {
    const ready = async (title: string, text: string, summary: string) => {
      const areaId = randomUUID(), workspaceId = randomUUID(), documentId = randomUUID(), markId = randomUUID();
      await fx.send('/api/library/courses', 'POST', { id: areaId, title });
      await fx.send('/api/library/workspaces', 'POST', { id: workspaceId, areaId, title });
      await fx.send(`/api/library/workspaces/${workspaceId}/documents?id=${documentId}&title=${title}&filename=notes.txt`, 'POST', text, 'text/plain');
      await fx.settle();
      await fx.send(`/api/library/documents/${documentId}/marks`, 'POST', { id: markId, anchor: { kind: 'text', page: 1 }, timeZone: 'UTC' });
      await fx.settle();
      const [failed] = (await fx.send<Learning[]>(`/api/learnings?workspaceId=${workspaceId}`)).data;
      const learning: Learning = { ...failed, status: 'ready', title, summary, tags: [], points: [] };
      delete learning.error;
      fx.store.library.update(tx => tx.putLearning(learning));
      return { workspaceId, documentId, learning };
    };
    const garden = await ready('Garden', filler('gardening', 900), 'Compost feeds the garden.');
    const volcano = await ready('Volcano', filler('volcano', 900), 'Magma cools into rock.');
    fx.search.sync();
    await fx.settle();
    const linked = <T extends { linkedFrom?: string }>(passages: T[]) => passages.filter(p => p.linkedFrom);
    const before = await fx.search.searchMaterials({ query: 'compost gardening' }, garden.workspaceId) as { passages: { documentId: string; linkedFrom?: string; linkNote?: string }[] };
    assert.deepEqual(linked(before.passages), []);

    assert.equal((await fx.send('/api/connections', 'POST', { id: randomUUID(), a: { kind: 'learning', id: garden.learning.id }, b: { kind: 'learning', id: volcano.learning.id } })).status, 201);
    const after = await fx.search.searchMaterials({ query: 'compost gardening' }, garden.workspaceId) as typeof before;
    const [far] = linked(after.passages);
    assert.equal(far.documentId, volcano.documentId);
    assert.equal(far.linkedFrom, garden.learning.id);
    assert.equal(after.passages.at(-1), far, 'ranked after every direct hit');
    assert.ok(after.passages.slice(0, -1).every(p => p.documentId === garden.documentId));

    const plain = await fx.send<{ hits: SearchHit[] }>(`/api/search?q=compost&workspaceId=${garden.workspaceId}`);
    assert.ok(plain.data.hits.every(hit => !hit.via));
    const following = await fx.send<{ hits: SearchHit[] }>(`/api/search?q=compost&workspaceId=${garden.workspaceId}&links=true`);
    assert.equal(following.data.hits.at(-1)?.via?.learningId, garden.learning.id);
    const words = await fx.search.searchMaterials({ query: 'compost', mode: 'text' }, garden.workspaceId) as typeof before;
    assert.equal(linked(words.passages)[0]?.documentId, volcano.documentId);
  } finally {
    await fx.close();
  }
});

test('Ask plans searches, answers each from its passages, combines them and keeps only citations to passages it found', async () => {
  const hit = (chunkId: string, text: string): SearchHit => ({ chunkId, documentId: 'd', documentTitle: 'Rocks', kind: 'page', fromPage: 3, toPage: 3, text, score: 1, markIds: [] });
  const calls: { instructions: string; payload: Record<string, unknown> }[] = [];
  const replies: unknown[] = [
    { reasoning: 'Two ideas.', searches: [{ term: 'magma', instructions: 'What is it?' }, { term: ' ', instructions: 'blank' }, { term: 'basalt', instructions: 'How does it form?' }] },
    { answer: 'Molten rock [passage:a] [passage:zzz].' },
    { answer: 'Cooled lava [passage:b].' },
    { answer: 'Magma is molten rock [passage:a] that cools into basalt [passage:b] [passage:invented]. It is hot [passage:invented].' },
  ];
  const provider = { model: 'fake', generate: async (instructions: string, payload: Record<string, unknown>) => { calls.push({ instructions, payload }); return replies.shift(); } };
  const sources = { passages: async (term: string) => term === 'magma' ? [hit('a', 'magma is molten')] : [hit('b', 'basalt is cooled lava')] };
  const result = await new AskService(sources, () => provider as never).ask({ question: 'What happens to magma?' });
  assert.equal(calls.length, 4);
  assert.deepEqual((calls[1].payload as { ids: string[] }).ids, ['passage:a']);
  assert.deepEqual(result.answers, ['Molten rock [passage:a].', 'Cooled lava [passage:b].']);
  assert.equal(result.answer, 'Magma is molten rock [passage:a] that cools into basalt [passage:b].');
  assert.deepEqual((calls[3].payload as { passages: { id: string }[] }).passages.map(p => p.id), ['passage:a', 'passage:b']);
  assert.deepEqual(result.citations.map(c => [c.chunkId, c.pages]), [['a', 'p. 3'], ['b', 'p. 3']]);
  await assert.rejects(new AskService(sources, () => null).ask({ question: 'x' }), /main tutor/);
  replies.push({ reasoning: '', searches: [{ term: '', instructions: '' }] });
  await assert.rejects(new AskService(sources, () => provider as never).ask({ question: 'x' }), /No searches/);
  const hidden = new AskService(sources, () => provider as never);
  replies.push({ reasoning: '', searches: [{ term: 'magma', instructions: '' }] });
  assert.deepEqual((await hidden.ask({ question: 'x' }, () => [])).answer, '');
});
