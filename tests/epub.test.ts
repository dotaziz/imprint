import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { createApp } from '../server/app.js';
import { bodyText, epubText } from '../server/epub-extract.js';
import { chunkPages } from '../server/search-chunker.js';
import type { LibraryService } from '../server/library-service.js';
import type { LearningInput } from '../server/library-contracts.js';
import type { SearchService } from '../server/search-service.js';
import type { StateStore } from '../server/state.js';
import type { ThreadsService } from '../server/threads-service.js';
import type { Embedder } from '../server/search-embedder.js';
import { visibleLength, type EpubLayout } from '../shared/epub.js';
import type { DocumentAnnotation, LibraryDocument, LibraryMark } from '../shared/library.js';
import type { PassageThread } from '../shared/canvas.js';
import type { DocumentChunk, SearchHit } from '../shared/search.js';
import { syntheticEpub } from './fixtures/epub.js';
import { fixtureLearningProvider } from './fixtures/learning.js';
import { nearestAt } from '../src/features/library/text-ranges.js';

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

const sentence = (n: number) => `<p>Sentence ${n} explains how glaciers carve valleys and leave moraines behind.</p>`;
const book = () => syntheticEpub([
  { title: 'Ice', body: `<p>Glaciers are rivers of ice.<a id="note1"/> They move slowly downhill.</p><script>var hidden = 1;</script>` },
  { title: 'Valleys', body: Array.from({ length: 120 }, (_, i) => sentence(i + 1)).join('') },
  { title: 'Volcanoes', body: '<p>Magma rises through the crust and erupts as lava.</p>' },
]);

test('EPUB text follows the spine, takes titles from the contents, keeps self-closed tags closed and skips hidden text', () => {
  const { sections } = epubText(book());
  assert.deepEqual(sections.map(s => s.title), [undefined, 'Ice', 'Valleys', 'Volcanoes']);
  assert.equal(sections[0].text, '');
  assert.equal(sections[1].text, 'Ice\n\nGlaciers are rivers of ice. They move slowly downhill.');
  assert.match(sections[2].text, /^Valleys\n\nSentence 1 explains/);
  assert.equal(bodyText('<html><body><p>One<span/>two</p><title/><p>three</p></body></html>'), 'Onetwo\n\nthree');
  assert.throws(() => epubText(Buffer.from('PK\u0003\u0004 not a zip')), /not a valid EPUB/);
});

test('search chunks never run across an EPUB section', () => {
  const pages = [{ page: 1, text: 'alpha '.repeat(10) }, { page: 2, text: 'beta '.repeat(10) }, { page: 3, text: 'gamma '.repeat(10) }];
  assert.equal(chunkPages(pages).length, 1);
  assert.deepEqual(chunkPages(pages, undefined, undefined, [1, 3]).map(c => [c.fromPage, c.toPage]), [[1, 2], [3, 3]]);
});

async function fixture() {
  const dir = await mkdtemp(join(tmpdir(), 'imprint-epub-'));
  const app = createApp({ dbPath: join(dir, 'state.sqlite'), legacyStatePath: join(dir, 'none.json'), learningProvider: fixtureLearningProvider(), learningConfigured: true,
    aiConfigured: false, distPath: join(dir, 'no-dist'), embedder: new WordEmbedder() });
  const server = app.listen(0, '127.0.0.1');
  await new Promise<void>(resolve => server.once('listening', resolve));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const send = async <T>(route: string, method = 'GET', body?: unknown, type = 'application/json'): Promise<{ status: number; data: T }> => {
    const response = await fetch(url + route, { method, headers: body === undefined ? {} : { 'Content-Type': type },
      body: body === undefined ? undefined : Buffer.isBuffer(body) ? new Uint8Array(body) : typeof body === 'string' ? body : JSON.stringify(body) });
    return { status: response.status, data: await response.json() as T };
  };
  const library = app.locals.library as LibraryService, search = app.locals.search as SearchService;
  const settle = async () => {
    for (let round = 0; round < 3; round++) {
      await new Promise(setImmediate);
      await library.settle(); await app.locals.learning.settle(); await (app.locals.threads as ThreadsService).settle(); await search.settle();
    }
  };
  const close = async () => {
    app.locals.learning.stop(); search.stop();
    await app.locals.learning.settle();
    await new Promise<void>(resolve => server.close(() => resolve()));
    (app.locals.store as StateStore).close();
    await rm(dir, { recursive: true, force: true });
  };
  return { send, settle, close, library };
}

test('an EPUB is paged by section; marks, highlights, notes, bookmarks and passage threads land on its pages and in search', async () => {
  const fx = await fixture();
  try {
    const inputs: LearningInput[] = [];
    fx.library.ai!.extractLearning = async input => {
      inputs.push(input);
      return { learning: { title: 'Glaciers', summary: 'How glaciers shape valleys.', points: [], tags: [] }, items: [] };
    };
    const areaId = randomUUID(), workspaceId = randomUUID(), documentId = randomUUID();
    assert.equal((await fx.send('/api/library/courses', 'POST', { id: areaId, title: 'Science' })).status, 201);
    assert.equal((await fx.send('/api/library/workspaces', 'POST', { id: workspaceId, areaId, title: 'Geology' })).status, 201);
    assert.equal((await fx.send(`/api/library/workspaces/${workspaceId}/documents?id=${documentId}&title=Ice&filename=ice.epub`, 'POST', book(), 'application/epub+zip')).status, 202);
    await fx.settle();

    const document = (await fx.send<LibraryDocument>(`/api/library/documents/${documentId}`)).data;
    assert.equal(document.status, 'ready');
    const { data: layout } = await fx.send<EpubLayout>(`/api/library/documents/${documentId}/epub`);
    assert.equal(layout.sections.length, 4);
    const [cover, ice, valleys, volcanoes] = layout.sections;
    assert.ok(cover.toPage < cover.fromPage, 'a cover with no text has no pages');
    assert.deepEqual([ice.fromPage, ice.toPage], [1, 1]);
    assert.ok(valleys.toPage > valleys.fromPage, 'a long chapter spans pages');
    assert.equal(volcanoes.toPage, document.pageCount);
    assert.equal(layout.pageStarts[valleys.fromPage - 1], 0);

    const markId = randomUUID();
    const half = { kind: 'epub', cfi: 'epubcfi(/6/6!/4/2/120/1:10)', sectionIndex: 2, fraction: 0.5, quote: { exact: 'Sentence 60', prefix: '', suffix: '' } };
    const mark = await fx.send<LibraryMark>(`/api/library/documents/${documentId}/marks`, 'POST', { id: markId, anchor: half, timeZone: 'UTC' });
    assert.equal(mark.status, 202);
    assert.equal(mark.data.section.fromPage, 1);
    assert.ok(mark.data.section.toPage > valleys.fromPage && mark.data.section.toPage <= valleys.toPage);
    await fx.settle();
    const read = inputs[0].pages.map(p => p.text).join(' ');
    assert.match(read, /^Ice/);
    assert.match(read, /Sentence 59 explains/);
    assert.doesNotMatch(read, /Sentence 62 explains|Magma/, 'only the text up to the mark is read');
    assert.equal(visibleLength(read), Math.round(0.5 * valleys.chars) + ice.chars);
    const chunks = (await fx.send<DocumentChunk[]>(`/api/search/marks/${markId}/chunks`)).data;
    assert.ok(chunks.length && chunks.every(chunk => chunk.fromPage <= mark.data.section.toPage));
    assert.ok(chunks.every(chunk => chunk.toPage < valleys.fromPage || chunk.fromPage >= valleys.fromPage), 'no chunk runs across a chapter');
    assert.equal((await fx.send<{ hits: SearchHit[] }>(`/api/search?q=magma&documentId=${documentId}&kinds=page`)).data.hits.length, 0, 'the unread chapter is not indexed');
    assert.equal((await fx.send(`/api/library/documents/${documentId}/marks`, 'POST', { id: randomUUID(), anchor: { ...half, sectionIndex: 9 }, timeZone: 'UTC' })).status, 400);

    const highlight = randomUUID(), bookmark = randomUUID();
    const start = layout.pageStarts[valleys.toPage - 1] + 5;
    const saved = await fx.send<DocumentAnnotation>(`/api/library/documents/${documentId}/epub/annotations/${highlight}`, 'PUT',
      { kind: 'comment', cfi: 'epubcfi(/6/6!/4/2/200,/1:0,/1:20)', sectionIndex: 2, start, quote: 'moraines behind', text: 'Compare with drumlins' });
    assert.equal(saved.status, 200);
    assert.equal(saved.data.page, valleys.toPage);
    assert.equal((await fx.send(`/api/library/documents/${documentId}/epub/annotations/${bookmark}`, 'PUT', { kind: 'bookmark', cfi: 'epubcfi(/6/8!/4/2)', sectionIndex: 3, start: 0, text: 'Lava' })).status, 200);
    assert.equal((await fx.send(`/api/library/documents/${documentId}/epub/annotations/${bookmark}`, 'PUT', { kind: 'ink', cfi: 'epubcfi(/6/8)', sectionIndex: 3, start: 0 })).status, 400);
    const annotations = (await fx.send<DocumentAnnotation[]>(`/api/library/documents/${documentId}/annotations`)).data;
    assert.deepEqual(annotations.map(a => [a.kind, a.page, a.cfi]), [['comment', valleys.toPage, 'epubcfi(/6/6!/4/2/200,/1:0,/1:20)'], ['bookmark', volcanoes.fromPage, 'epubcfi(/6/8!/4/2)']]);
    await fx.settle();
    const found = await fx.send<{ hits: SearchHit[] }>(`/api/search?q=drumlins&documentId=${documentId}&kinds=annotation`);
    assert.equal(found.data.hits[0]?.fromPage, valleys.toPage);
    assert.equal((await fx.send(`/api/library/documents/${documentId}/epub/annotations/${highlight}`, 'DELETE')).status, 200);
    assert.deepEqual((await fx.send<DocumentAnnotation[]>(`/api/library/documents/${documentId}/annotations`)).data.map(a => a.id), [bookmark]);

    const threadId = randomUUID();
    const passage = { documentId, page: volcanoes.fromPage, text: 'Magma rises through the crust', threadId, cfi: 'epubcfi(/6/8!/4/2/4,/1:0,/1:29)' };
    assert.equal((await fx.send('/api/learning/chat', 'POST', { id: randomUUID(), message: '', workspaceId, passage })).status, 202);
    await fx.settle();
    const threads = (await fx.send<PassageThread[]>(`/api/library/documents/${documentId}/threads`)).data;
    assert.deepEqual(threads.map(t => [t.page, t.cfi, t.rects.length]), [[volcanoes.fromPage, passage.cfi, 0]]);
    assert.equal((await fx.send('/api/learning/chat', 'POST', { id: randomUUID(), message: '', workspaceId, passage: { ...passage, threadId: randomUUID(), cfi: 'not a cfi' } })).status, 400);
  } finally { await fx.close(); }
});

test('Markdown and text keep highlights, notes, bookmarks and passage threads on their pages, in search', async () => {
  const fx = await fixture();
  try {
    const areaId = randomUUID(), workspaceId = randomUUID(), documentId = randomUUID();
    await fx.send('/api/library/courses', 'POST', { id: areaId, title: 'Science' });
    await fx.send('/api/library/workspaces', 'POST', { id: workspaceId, areaId, title: 'Geology' });
    const notes = Buffer.from('# Rivers\n\nMeanders migrate as the outer bank erodes.\n\nOxbow lakes form when a meander is cut off.');
    assert.equal((await fx.send(`/api/library/workspaces/${workspaceId}/documents?id=${documentId}&title=Rivers&filename=rivers.md`, 'POST', notes, 'text/markdown')).status, 202);
    await fx.settle();
    const route = (id: string) => `/api/library/documents/${documentId}/text/annotations/${id}`;
    const note = randomUUID(), mark = randomUUID();
    const saved = await fx.send<DocumentAnnotation>(route(note), 'PUT', { kind: 'comment', page: 1, offset: 12, quote: 'outer bank erodes', text: 'Like a sandbar in reverse' });
    assert.equal(saved.status, 200);
    assert.deepEqual([saved.data.page, saved.data.offset, saved.data.revision], [1, 12, 0]);
    assert.equal((await fx.send(route(mark), 'PUT', { kind: 'bookmark', page: 1, offset: 0, text: 'Start' })).status, 200);
    assert.equal((await fx.send(route(randomUUID()), 'PUT', { kind: 'highlight', page: 9, offset: 0, quote: 'x' })).status, 400);
    assert.equal((await fx.send(route(randomUUID()), 'PUT', { kind: 'ink', page: 1, offset: 0 })).status, 400);
    await fx.settle();
    const found = await fx.send<{ hits: SearchHit[] }>(`/api/search?q=sandbar&documentId=${documentId}&kinds=annotation`);
    assert.equal(found.data.hits[0]?.fromPage, 1);
    assert.equal((await fx.send(route(note), 'DELETE')).status, 200);
    assert.deepEqual((await fx.send<DocumentAnnotation[]>(`/api/library/documents/${documentId}/annotations`)).data.map(a => a.id), [mark]);

    const passage = { documentId, page: 1, text: 'Oxbow lakes form', threadId: randomUUID() };
    assert.equal((await fx.send('/api/learning/chat', 'POST', { id: randomUUID(), message: '', workspaceId, passage })).status, 202);
    await fx.settle();
    const threads = (await fx.send<PassageThread[]>(`/api/library/documents/${documentId}/threads`)).data;
    assert.deepEqual(threads.map(t => [t.page, t.quote, t.cfi, t.rects.length]), [[1, 'Oxbow lakes form', undefined, 0]]);
  } finally { await fx.close(); }
});

test('a Markdown or text note is re-found by its quote, the repeat nearest its place winning', () => {
  const page = 'thecatsat.thecatran.thecatslept';
  assert.equal(nearestAt(page, 'thecat'), 0);
  assert.equal(nearestAt(page, 'thecat', 11), 10);
  assert.equal(nearestAt(page, 'thecat', 40), 20);
  assert.equal(nearestAt(page, 'dog'), -1);
  assert.equal(nearestAt(page, ''), -1);
});
