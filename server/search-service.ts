import { z } from 'zod';
import type { DocumentAnnotation, LibraryDocument, LibraryMark } from '../shared/library.js';
import { normalizeTags, type Learning } from '../shared/learnings.js';
import type { ChunkKind, DocumentChunk, DocumentIndexState, IndexStatus, SearchHit } from '../shared/search.js';
import { localDay } from '../shared/spacing.js';
import type { LibraryStore } from './library-contracts.js';
import { CHUNKING_VERSION, chunkPages } from './search-chunker.js';
import { embedText, type Embedder, type Retry } from './search-embedder.js';
import type { ChunkQuery, LearningSpan, MarkSpan, NewChunk, ScoredChunk, SearchStore, SectionSpan } from './search-store.js';
import { RetrievalError, type Retrieval, type RetrievalHit } from './retrieval-service.js';

type Find = (where: ChunkQuery, limit: number) => ScoredChunk[];

export class SearchError extends Error { constructor(public status: number, message: string) { super(message); } }

type LibraryReader = Pick<LibraryStore, 'readLibrary' | 'readMarks' | 'readPages' | 'readLearnings'>;

/** One passage per model call: same speed as larger batches on CPU, a third of the peak memory. */
const EMBED_BATCH = 1;
const id = z.string().trim().min(1).max(120);
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const validZone = (zone: string) => { try { new Intl.DateTimeFormat('en', { timeZone: zone }); return true; } catch { return false; } };
const kinds = z.array(z.enum(['page', 'annotation', 'learning', 'point', 'thread'])).max(5);
const mode = z.enum(['hybrid', 'text', 'vector']);
type Mode = z.infer<typeof mode>;
/** Open Notebook's minimum_score for vector search. */
export const MIN_SIMILARITY = 0.2;
/** Words as the full-text tokenizer sees them. */
const wordsOf = (q: string) => q.match(/[\p{L}\p{N}]+/gu) ?? [];
const filterSchema = z.object({
  courseId: id.optional(), workspaceId: id.optional(), documentId: id.optional(), markId: id.optional(), learningId: id.optional(), tag: z.string().trim().min(1).max(40).optional(),
  fromDay: day.optional(), toDay: day.optional(), timeZone: z.string().min(1).max(100).refine(validZone).optional(),
});
const searchSchema = filterSchema.extend({
  q: z.string().trim().min(1).max(2000), kinds: kinds.optional(), limit: z.coerce.number().int().min(1).max(50).default(10), mode: mode.default('hybrid'),
  links: z.union([z.boolean(), z.stringbool()]).optional(),
}).strict();
/** Following the learner's links: at most this many linked learnings, one passage each, after the direct hits. */
const LINKED_LEARNINGS = 3;

export interface SearchOptions {
  /** For EPUBs: the pages that open each section, so chunks follow the book's sections. */
  sectionStarts?: (documentId: string) => number[] | undefined;
  /** Learnings one confirmed link away from these, with the learning each was reached from and the learner's note. */
  links?: (learningIds: string[]) => { learningId: string; from: string; note?: string }[];
  retry?: Retry;
  /** The Python retrieval service: searched first when ready, mirrored from the library; the in-process index is the fallback. */
  retrieval?: Retrieval;
}

export const searchMaterialsSchema = z.object({
  query: z.string().trim().min(1).max(2000).describe('One idea as a short plain phrase or question, or the exact words to find. Search separately for separate ideas.'),
  courseId: id.optional(), workspaceId: id.optional(), documentId: id.optional(),
  markId: id.optional().describe('A reading mark id: only that reading section ("Section N" of the resource, the pages up to that "I got here").'),
  learningId: id.optional().describe('A learning id: only its own summary and points and the passages it covers.'),
  tag: z.string().trim().min(1).max(40).optional().describe('A topic tag: only learnings carrying it, across every area, and the passages they cover.'),
  fromDay: day.optional().describe('Local day, YYYY-MM-DD: passages read from this day on.'),
  toDay: day.optional().describe('Local day, YYYY-MM-DD: passages read up to this day.'),
  limit: z.number().int().min(1).max(20).optional(),
  mode: mode.optional().describe('hybrid (default): meaning and keywords together. vector: by meaning only. text: by keywords (stemmed), best for exact names, terms, symbols and phrases the learner remembers; matched words come in backticks.'),
}).strict();

/** The resource's reading sections: one per mark that took the learner further (a reread adds none), numbered in reading order.
 * Each runs from the previous section's end, or the start, to its mark. */
export function readingSections(marks: LibraryMark[]): SectionSpan[] {
  const ends = marks.filter(m => m.kind !== 'reread')
    .sort((a, b) => a.section.toPage - b.section.toPage || a.section.offset - b.section.offset || a.createdAt.localeCompare(b.createdAt));
  return ends.map((mark, i) => {
    const previous = ends[i - 1];
    return { id: mark.id, documentId: mark.documentId, ordinal: i + 1, fromPage: mark.section.fromPage, toPage: mark.section.toPage,
      fromOffset: previous?.section.toPage === mark.section.fromPage ? previous.section.offset : 0, toOffset: mark.section.offset };
  });
}

const sameSpan = (a: Omit<SectionSpan, 'id' | 'ordinal'>, b: Omit<SectionSpan, 'id' | 'ordinal'>) =>
  a.documentId === b.documentId && a.fromPage === b.fromPage && a.toPage === b.toPage && a.fromOffset === b.fromOffset && a.toOffset === b.toOffset;

/** A page chunk lies in its own section; any other chunk in the section its pages overlap most, the earlier one on a tie. */
export function sectionOf(chunk: { documentId: string; fromPage: number; toPage: number; sectionId?: string }, sections: SectionSpan[]): SectionSpan | undefined {
  if (chunk.sectionId) return sections.find(s => s.id === chunk.sectionId);
  let best: SectionSpan | undefined, most = 0;
  for (const section of sections) {
    if (section.documentId !== chunk.documentId) continue;
    const overlap = Math.min(section.toPage, chunk.toPage) - Math.max(section.fromPage, chunk.fromPage) + 1;
    if (overlap > most || (overlap === most && best && section.ordinal < best.ordinal)) { best = section; most = overlap; }
  }
  return best;
}
const sectionLabel = (ordinal: number) => `Section ${ordinal}`;
const withSection = (section?: SectionSpan) => section ? { section: sectionLabel(section.ordinal) } : {};

export const queryStoreSchema = z.object({
  sql: z.string().trim().min(1).max(20_000).describe('One SELECT (or WITH … SELECT) over the store described by describe_store.'),
  params: z.union([z.array(z.union([z.string(), z.number(), z.null()])).max(50), z.record(z.string(), z.union([z.string(), z.number(), z.null()]))]).optional()
    .describe('Values for ? or :name placeholders.'),
  maxRows: z.number().int().min(1).max(200).optional(),
}).strict();

/** The index of what the learner has read: each "I got here" section of a ready resource is chunked and embedded locally when it is marked,
 * re-cut when it changes and dropped with its mark; annotations, threads and learnings are indexed as they appear. Tags and mark links follow the library. */
export class SearchService {
  private tail: Promise<void> = Promise.resolve();
  private readonly queued = new Map<string, boolean>();
  private syncing?: NodeJS.Immediate;
  private stopped = false;
  private mirroring?: Promise<void>;
  private mirrorAgain = false;
  private readonly repush = new Set<string>();

  constructor(private readonly store: SearchStore, private readonly library: LibraryReader, private readonly embedder: Embedder,
    private readonly options: SearchOptions = {}) {}

  /** Resumes interrupted indexes and retries failed ones once per start, then reconciles. */
  recover() {
    for (const state of this.store.indexStates()) if (state.status !== 'ready') this.queue(state.documentId, state.chunks === 0);
    this.sync();
  }
  stop() { this.stopped = true; clearImmediate(this.syncing); this.embedder.close(); }
  async settle() { while (true) { const tail = this.tail; await tail; if (tail === this.tail && !this.syncing) return; await new Promise(setImmediate); } }

  /** Call after any library change; coalesced. */
  changed() {
    if (this.stopped || this.syncing) return;
    this.syncing = setImmediate(() => { this.syncing = undefined; try { this.sync(); } catch { /* the next change retries */ } });
  }

  sync() {
    const { documents } = this.library.readLibrary();
    const byId = new Map(documents.map(d => [d.id, d]));
    for (const documentId of this.store.indexedDocuments()) if (!byId.has(documentId)) this.store.deleteDocument(documentId);
    for (const placement of this.store.placements()) {
      const document = byId.get(placement.documentId);
      if (document && (document.courseId !== placement.courseId || document.workspaceId !== placement.workspaceId)) this.store.retag(document.id, document);
    }
    const states = new Map(this.store.indexStates().map(s => [s.documentId, s]));
    for (const document of documents) {
      if (document.status !== 'ready') continue;
      const state = states.get(document.id);
      if (!state) { this.setStatus(document.id, 'pending'); this.store.setChunking(document.id, CHUNKING_VERSION); this.queue(document.id, false); }
      else if (state.model !== this.embedder.model) { this.store.clearEmbeddings(document.id); this.setStatus(document.id, 'pending'); this.queue(document.id, false); }
    }
    for (const documentId of this.store.chunkedBefore(CHUNKING_VERSION)) if (byId.get(documentId)?.status === 'ready') this.queue(documentId, true);
    this.syncSections(documents);
    const known = new Map(this.store.marks().map(m => [m.id, m]));
    const live = new Set<string>();
    for (const document of documents) for (const mark of this.library.readMarks(document.id)) {
      live.add(mark.id);
      const span: MarkSpan = { id: mark.id, documentId: mark.documentId, createdAt: mark.createdAt, timeZone: mark.timeZone, fromPage: mark.section.fromPage, toPage: mark.section.toPage };
      const previous = known.get(mark.id);
      if (!previous || previous.fromPage !== span.fromPage || previous.toPage !== span.toPage || previous.documentId !== span.documentId) this.store.linkMark(span);
    }
    for (const mark of known.keys()) if (!live.has(mark)) this.store.unlinkMark(mark);
    const indexed = new Map(this.store.learnings().map(l => [l.id, l]));
    const learnings = documents.flatMap(document => this.library.readLearnings({ documentId: document.id }));
    for (const learning of learnings) if (learning.status === 'ready' && indexed.get(learning.id)?.revision !== learning.revision) this.indexLearning(learning);
    const current = new Set(learnings.map(l => l.id));
    for (const id of indexed.keys()) if (!current.has(id)) this.store.unlinkLearning(id);
    this.mirror();
  }

  /** Each new or changed section is cut into page chunks and queued for embedding; a section whose mark is gone loses its chunks. */
  private syncSections(documents: LibraryDocument[]) {
    const held = new Map(this.store.sections().map(s => [s.id, s]));
    const live = new Set<string>();
    for (const document of documents) {
      let changed = false;
      for (const section of readingSections(this.library.readMarks(document.id))) {
        live.add(section.id);
        const have = held.get(section.id);
        if (have && sameSpan(have, section)) { if (have.ordinal !== section.ordinal) this.store.putSection(section, document); continue; }
        if (document.status !== 'ready') continue;
        changed = this.store.putSection(section, document, this.cut(section)) || changed;
      }
      if (changed) { this.relinkMarks(document.id); this.queue(document.id, false); }
    }
    for (const id of held.keys()) if (!live.has(id)) this.store.deleteSection(id);
  }

  /** The section's text, page by page, cut at the marks on its first and last page. */
  private sectionPages(section: SectionSpan): { page: number; text: string }[] {
    return this.library.readPages(section.documentId, section.fromPage, section.toPage).map(p => ({
      page: p.page, text: p.text.slice(p.page === section.fromPage ? section.fromOffset : 0, p.page === section.toPage ? section.toOffset : undefined) }));
  }

  private cut(section: SectionSpan): NewChunk[] {
    return chunkPages(this.sectionPages(section), undefined, undefined, this.options.sectionStarts?.(section.documentId)).map(chunk => ({ ...chunk, kind: 'page' as const }));
  }

  /** Call when the retrieval service becomes ready, so it catches up with the library. */
  retrievalReady() { this.mirror(); }

  /** Brings the retrieval service in line with the library: one reconcile at a time, rerun once if changes arrived meanwhile. */
  private mirror() {
    const retrieval = this.options.retrieval;
    if (this.stopped || !retrieval?.ready()) return;
    if (this.mirroring) { this.mirrorAgain = true; return; }
    this.mirroring = this.reconcile(retrieval).catch(() => undefined).finally(() => {
      this.mirroring = undefined;
      if (this.mirrorAgain) { this.mirrorAgain = false; this.mirror(); }
    });
  }

  async settleMirror() { while (this.mirroring) await this.mirroring; }

  private async reconcile(retrieval: Retrieval) {
    const state = await retrieval.state();
    const ready = this.library.readLibrary().documents.filter(d => d.status === 'ready');
    const byId = new Map(ready.map(d => [d.id, d]));
    const held = new Map(state.documents.map(d => [d.id, d]));
    for (const id of held.keys()) if (!byId.has(id)) await retrieval.deleteDocument(id);
    const pushed = new Set<string>();
    for (const document of ready) {
      const have = held.get(document.id);
      const placement = { title: document.title, ...(document.courseId ? { courseId: document.courseId } : {}), ...(document.workspaceId ? { workspaceId: document.workspaceId } : {}) };
      if (!have || this.repush.delete(document.id)) {
        pushed.add(document.id);
        await retrieval.putDocument(document.id, { ...placement, pages: this.library.readPages(document.id, 1, document.pageCount), sectionStarts: this.options.sectionStarts?.(document.id) ?? [] });
      } else if (have.title !== document.title || (have.courseId ?? undefined) !== document.courseId || (have.workspaceId ?? undefined) !== document.workspaceId) {
        await retrieval.placeDocument(document.id, placement);
      }
    }
    const sections = new Map(state.sections.map(s => [s.id, s]));
    const liveSections = new Set<string>();
    for (const document of ready) for (const section of readingSections(this.library.readMarks(document.id))) {
      liveSections.add(section.id);
      const have = sections.get(section.id);
      if (!pushed.has(document.id) && have && sameSpan(have, section) && have.ordinal === section.ordinal) continue;
      const { id: _id, ...span } = section;
      await retrieval.putSection(section.id, { ...span, pages: this.sectionPages(section) });
    }
    for (const id of sections.keys()) if (!liveSections.has(id)) await retrieval.deleteSection(id);
    const annotations = new Map(state.annotations.map(a => [a.documentId, a.texts]));
    const threads = new Map(state.threads.map(t => [t.id, t.text]));
    const liveThreads = new Set<string>();
    for (const document of ready) {
      const notes = this.store.chunksOf(document.id, 'annotation');
      if ((annotations.get(document.id) ?? '') !== notes.map(c => c.text).join('\u001f'))
        await retrieval.putAnnotations(document.id, notes.map(c => ({ id: c.annotationId ?? c.id, page: c.fromPage, text: c.text })));
      for (const thread of this.store.chunksOf(document.id, 'thread')) {
        if (!thread.threadId) continue;
        liveThreads.add(thread.threadId);
        if (threads.get(thread.threadId) !== thread.text) await retrieval.putThread(thread.threadId, { documentId: document.id, page: thread.fromPage, text: thread.text });
      }
    }
    for (const id of threads.keys()) if (!liveThreads.has(id)) await retrieval.deleteThread(id);
    const marks = new Map(state.marks.map(m => [m.id, m]));
    const liveMarks = new Set<string>();
    for (const document of ready) for (const mark of this.library.readMarks(document.id)) {
      liveMarks.add(mark.id);
      const have = marks.get(mark.id);
      if (!have || have.documentId !== mark.documentId || have.fromPage !== mark.section.fromPage || have.toPage !== mark.section.toPage)
        await retrieval.putMark(mark.id, { documentId: mark.documentId, fromPage: mark.section.fromPage, toPage: mark.section.toPage, createdAt: mark.createdAt, timeZone: mark.timeZone });
    }
    for (const id of marks.keys()) if (!liveMarks.has(id)) await retrieval.deleteMark(id);
    const revisions = new Map(state.learnings.map(l => [l.id, l.revision]));
    const liveLearnings = new Set<string>();
    for (const document of ready) for (const learning of this.library.readLearnings({ documentId: document.id })) {
      if (learning.status !== 'ready') continue;
      liveLearnings.add(learning.id);
      if (revisions.get(learning.id) !== learning.revision) await retrieval.putLearning(learning.id, {
        documentId: learning.documentId, fromPage: learning.fromPage, toPage: learning.toPage, title: learning.title, summary: learning.summary,
        points: learning.points.map(p => ({ text: p.text, quote: p.quote, page: p.page })), tags: learning.tags, revision: learning.revision,
      });
    }
    for (const id of revisions.keys()) if (!liveLearnings.has(id)) await retrieval.deleteLearning(id);
  }

  indexStatuses(): Map<string, IndexStatus> { return this.store.statuses(); }

  indexState(documentId: string): DocumentIndexState {
    const document = this.findDocument(documentId);
    return this.store.indexState(documentId) ?? { documentId, status: 'pending', chunks: 0, embedded: 0, model: this.embedder.model, dimensions: this.embedder.dimensions, updatedAt: document.createdAt };
  }

  reindex(documentId: string): DocumentIndexState {
    const document = this.findDocument(documentId);
    if (document.status !== 'ready') throw new SearchError(409, 'Wait for this document to finish extracting.');
    this.setStatus(documentId, 'pending');
    this.queue(documentId, true);
    this.repush.add(documentId);
    this.mirror();
    return this.indexState(documentId);
  }

  markChunks(markId: string): DocumentChunk[] {
    if (!this.store.marks().some(m => m.id === markId)) {
      this.sync();
      if (!this.store.marks().some(m => m.id === markId)) throw new SearchError(404, 'Mark not found.');
    }
    return this.store.markChunks(markId);
  }

  learningChunks(learningId: string): DocumentChunk[] { return this.store.learningChunks(learningId); }
  chunks(ids: string[]): DocumentChunk[] { return this.store.chunks(ids); }

  /** The summary becomes one learning chunk and each key point a point chunk, linked to the learning with the pages it covers. */
  indexLearning(learning: Learning) {
    const document = this.library.readLibrary().documents.find(d => d.id === learning.documentId);
    if (!document || learning.status !== 'ready') return;
    const chunks: NewChunk[] = [
      { kind: 'learning', ordinal: 0, fromPage: learning.fromPage, toPage: learning.toPage, text: `${learning.title}\n\n${learning.summary}` },
      ...learning.points.map((point, ordinal) => ({ kind: 'point' as const, ordinal, fromPage: point.page, toPage: point.page, text: `${point.text}\n“${point.quote}”` })),
    ];
    const span: LearningSpan = { id: learning.id, documentId: learning.documentId, fromPage: learning.fromPage, toPage: learning.toPage, revision: learning.revision };
    this.store.replaceLearning(span, chunks, document);
    this.queue(document.id, false);
    this.mirror();
  }

  /** Replaces the document's annotation chunks: one per annotation that carries words. */
  indexAnnotations(documentId: string, annotations: DocumentAnnotation[]) {
    const document = this.library.readLibrary().documents.find(d => d.id === documentId);
    if (!document) return;
    const chunks: NewChunk[] = annotations.flatMap(annotation => {
      const words = [annotation.quote?.trim() && `“${annotation.quote.trim()}”`, annotation.text?.trim()].filter(Boolean).join('\n');
      return words ? [{ kind: 'annotation' as const, ordinal: 0, fromPage: annotation.page, toPage: annotation.page, text: words, annotationId: annotation.id }] : [];
    }).map((chunk, ordinal) => ({ ...chunk, ordinal }));
    this.store.replaceAnnotations(documentId, chunks, document);
    this.relinkMarks(documentId);
    if (chunks.length) this.queue(documentId, false);
    this.mirror();
  }

  /** A passage thread as one chunk on its page: its quote and exchange, already clipped by the caller. */
  indexThread(thread: { id: string; documentId: string; page: number }, text: string) {
    const document = this.library.readLibrary().documents.find(d => d.id === thread.documentId);
    if (!document) return;
    this.store.replaceThread(document.id, { kind: 'thread', ordinal: 0, fromPage: thread.page, toPage: thread.page, text, threadId: thread.id }, document);
    if (document.status === 'ready') this.queue(document.id, false);
    this.mirror();
  }
  removeThread(threadId: string) { this.store.deleteThread(threadId); this.mirror(); }
  indexedThreads(): string[] { return this.store.threadIds(); }

  async search(raw: unknown): Promise<{ hits: SearchHit[] }> {
    const request = searchSchema.parse(raw);
    return { hits: await this.query(request.q, request, request.limit, request.kinds, request.links, request.mode) };
  }

  /** One planned Ask search: meaning search over pages, notes and questions, scoped like the question. */
  passages(term: string, scope: { courseId?: string; workspaceId?: string; documentId?: string }, limit: number): Promise<SearchHit[]> {
    return this.query(term, scope, limit);
  }

  /** The tutor's search_materials tool. Chats inside a workspace search that workspace unless the tutor scopes the search itself.
   * Retrieval follows the learner's confirmed links one step, so a question pulls in what they connected from other fields. */
  async searchMaterials(raw: unknown, workspaceId?: string) {
    const args = searchMaterialsSchema.parse(raw);
    const scoped = args.courseId || args.workspaceId || args.documentId || args.markId || args.learningId || args.tag;
    const hits = await this.query(args.query, { ...args, ...(!scoped && workspaceId ? { workspaceId } : {}) }, args.limit ?? 6, undefined, true, args.mode ?? 'hybrid');
    return {
      passages: hits.map(hit => ({
        documentId: hit.documentId, documentTitle: hit.documentTitle, pages: hit.fromPage === hit.toPage ? `p. ${hit.fromPage}` : `pp. ${hit.fromPage}–${hit.toPage}`,
        ...(hit.section ? { section: hit.section } : {}),
        kind: hit.kind, text: hit.text, score: Math.round(hit.score * 1000) / 1000, ...(hit.markIds.length ? { markIds: hit.markIds } : {}), ...(hit.learningId ? { learningId: hit.learningId } : {}),
        ...(hit.threadId ? { threadId: hit.threadId } : {}), ...(hit.via ? { linkedFrom: hit.via.learningId, ...(hit.via.note ? { linkNote: hit.via.note } : {}) } : {}),
      })),
      ...(!hits.length ? { note: 'No indexed passages matched. Resources are searchable once they finish indexing.' } : {}),
    };
  }

  /** describe_store: the agents' map of the store they read directly. */
  async describeStore() {
    const retrieval = this.options.retrieval;
    if (!retrieval?.ready()) return { error: 'Direct store access is unavailable right now; use search_materials.' };
    return retrieval.schema();
  }

  /** query_store: the agents' own read-only SQL over the store, with embed(), embed_document() and rerank(). */
  async queryStore(raw: unknown) {
    const args = queryStoreSchema.parse(raw);
    const retrieval = this.options.retrieval;
    if (!retrieval?.ready()) return { error: 'Direct store access is unavailable right now; use search_materials.' };
    try { return await retrieval.query(args); }
    catch (error) {
      if (error instanceof RetrievalError && error.status < 500) return { error: error.message };
      throw new SearchError(503, 'The store could not run that query right now.');
    }
  }

  private async query(q: string, filter: z.infer<typeof filterSchema>, limit: number, kinds?: ChunkKind[], follow = false, mode: Mode = 'hybrid'): Promise<SearchHit[]> {
    const retrieval = this.options.retrieval;
    if (retrieval?.ready()) {
      try { return await this.serviceQuery(retrieval, q, filter, limit, kinds, follow, mode); }
      catch { /* the in-process index answers instead */ }
    }
    const by = mode === 'text' ? 'text' : 'vector';
    const find = await this.finder(q, by);
    const where: ChunkQuery = { courseId: filter.courseId, workspaceId: filter.workspaceId, documentId: filter.documentId, kinds, markIds: this.markFilter(filter), learningIds: this.learningFilter(filter) };
    const titles = new Map(this.library.readLibrary().documents.map(d => [d.id, d.title]));
    const hits = this.toHits(find.direct(where, limit).filter(row => titles.has(row.documentId)), titles);
    return follow ? [...hits, ...this.linkedHits(find.linked, hits, kinds, titles)] : hits;
  }

  /** Open Notebook's two searches over one filter: BM25 keyword matches, or cosine neighbours of the pooled query vector.
   * Linked learnings are found without the similarity floor (a link joins ideas that read differently), and in text mode
   * fall back to the learning's own summary when no word matches. */
  private async finder(q: string, by: 'text' | 'vector'): Promise<{ direct: Find; linked: Find }> {
    if (by === 'text') {
      const words = wordsOf(q);
      const direct: Find = (where, limit) => this.store.matching(words, where, limit);
      return { direct, linked: (where, limit) => [...direct(where, limit), ...this.store.matching([], where, limit, true)] };
    }
    const vector = await embedText(this.embedder, q, 'query', this.options.retry).catch(() => { throw new SearchError(503, 'Search is unavailable right now. Try again shortly.'); });
    return { direct: (where, limit) => this.store.nearest(vector, where, limit, MIN_SIMILARITY), linked: (where, limit) => this.store.nearest(vector, where, limit) };
  }

  /** The same search through the retrieval service. Linked learnings are found by meaning without the similarity floor. */
  private async serviceQuery(retrieval: Retrieval, q: string, filter: z.infer<typeof filterSchema>, limit: number, kinds: ChunkKind[] | undefined, follow: boolean, mode: Mode): Promise<SearchHit[]> {
    const titles = new Map(this.library.readLibrary().documents.map(d => [d.id, d.title]));
    const toHit = (hit: RetrievalHit): SearchHit => ({
      chunkId: `r${hit.id}`, documentId: hit.document_id, documentTitle: titles.get(hit.document_id)!, kind: hit.kind, fromPage: hit.from_page, toPage: hit.to_page,
      text: mode === 'text' && hit.matched ? hit.matched : hit.text, score: hit.score, ...(hit.course_id ? { courseId: hit.course_id } : {}), ...(hit.workspace_id ? { workspaceId: hit.workspace_id } : {}),
      markIds: hit.mark_ids, ...(hit.learning_id ? { learningId: hit.learning_id } : {}), ...(hit.thread_id ? { threadId: hit.thread_id } : {}),
      ...(hit.section_ordinal ? { section: sectionLabel(hit.section_ordinal) } : {}),
    });
    const rows = await retrieval.search({ query: q, mode, limit, courseId: filter.courseId, workspaceId: filter.workspaceId, documentId: filter.documentId, kinds,
      markIds: this.markFilter(filter), learningIds: this.learningFilter(filter) });
    const hits = rows.filter(row => titles.has(row.document_id)).map(toHit);
    if (!follow || !this.options.links || !hits.length) return hits;
    const learnings = this.library.readLearnings().filter(l => l.status === 'ready');
    const covering = (hit: SearchHit) => hit.learningId ? [hit.learningId]
      : learnings.filter(l => l.documentId === hit.documentId && l.fromPage <= hit.toPage && l.toPage >= hit.fromPage).map(l => l.id);
    const direct = new Set(hits.flatMap(covering));
    const links = this.options.links([...direct]).filter(link => !direct.has(link.learningId)).slice(0, LINKED_LEARNINGS);
    if (!links.length) return hits;
    const seen = new Set(hits.map(hit => hit.chunkId));
    const candidates = (await retrieval.search({ query: q, mode: 'vector', limit: links.length * 4, kinds, learningIds: links.map(link => link.learningId), minSimilarity: 0 }))
      .filter(row => titles.has(row.document_id)).map(toHit).filter(hit => !seen.has(hit.chunkId));
    const linked = links.flatMap(link => {
      const hit = candidates.find(hit => !seen.has(hit.chunkId) && covering(hit).includes(link.learningId));
      if (!hit) return [];
      seen.add(hit.chunkId);
      return [{ ...hit, via: { learningId: link.from, ...(link.note ? { note: link.note } : {}) } }];
    });
    return [...hits, ...linked];
  }

  /** One passage from each learning the learner linked to a direct hit, ranked after every direct hit. */
  private linkedHits(find: Find, hits: SearchHit[], kinds: ChunkKind[] | undefined, titles: Map<string, string>): SearchHit[] {
    if (!this.options.links || !hits.length) return [];
    const covering = this.store.learningsOf(hits.filter(hit => !hit.learningId).map(hit => hit.chunkId));
    const direct = new Set(hits.flatMap(hit => hit.learningId ? [hit.learningId] : covering.get(hit.chunkId) ?? []));
    const links = this.options.links([...direct]).filter(link => !direct.has(link.learningId)).slice(0, LINKED_LEARNINGS);
    if (!links.length) return [];
    const seen = new Set(hits.map(hit => hit.chunkId));
    const rows = find({ kinds, learningIds: links.map(link => link.learningId) }, links.length * 4).filter(row => titles.has(row.documentId) && !seen.has(row.id));
    const owners = this.store.learningsOf(rows.filter(row => !row.learningId).map(row => row.id));
    const picked = links.flatMap(link => {
      const row = rows.find(row => row.learningId === link.learningId || owners.get(row.id)?.includes(link.learningId));
      return row ? [{ row, link }] : [];
    });
    const via = new Map(picked.map(({ row, link }) => [row.id, link]));
    return this.toHits(picked.map(({ row }) => row), titles).map(hit => {
      const link = via.get(hit.chunkId)!;
      return { ...hit, via: { learningId: link.from, ...(link.note ? { note: link.note } : {}) } };
    });
  }

  private toHits(rows: ScoredChunk[], titles: Map<string, string>): SearchHit[] {
    const marks = this.store.marksOf(rows.map(row => row.id));
    const sections = this.store.sections();
    return rows.map(row => ({
      chunkId: row.id, documentId: row.documentId, documentTitle: titles.get(row.documentId)!, kind: row.kind, fromPage: row.fromPage, toPage: row.toPage,
      text: row.text, score: row.score, ...(row.courseId ? { courseId: row.courseId } : {}), ...(row.workspaceId ? { workspaceId: row.workspaceId } : {}),
      markIds: marks.get(row.id) ?? [], ...(row.learningId ? { learningId: row.learningId } : {}), ...(row.threadId ? { threadId: row.threadId } : {}),
      ...withSection(sectionOf(row, sections)),
    }));
  }

  private learningFilter(filter: z.infer<typeof filterSchema>): string[] | undefined {
    const tag = filter.tag && normalizeTags([filter.tag])[0];
    if (!tag) return filter.learningId ? [filter.learningId] : undefined;
    const tagged = this.library.readLearnings().filter(l => l.tags.includes(tag)).map(l => l.id);
    return filter.learningId ? tagged.filter(id => id === filter.learningId) : tagged;
  }

  private markFilter(filter: z.infer<typeof filterSchema>): string[] | undefined {
    if (!filter.markId && !filter.fromDay && !filter.toDay) return undefined;
    return this.store.marks().filter(mark => {
      if (filter.markId && mark.id !== filter.markId) return false;
      const day = localDay(mark.createdAt, filter.timeZone ?? mark.timeZone);
      return (!filter.fromDay || day >= filter.fromDay) && (!filter.toDay || day <= filter.toDay);
    }).map(mark => mark.id);
  }

  private relinkMarks(documentId: string) {
    for (const mark of this.store.marks()) if (mark.documentId === documentId) this.store.linkMark(mark);
    for (const learning of this.store.learnings()) if (learning.documentId === documentId) this.store.linkLearning(learning);
  }

  private setStatus(documentId: string, status: IndexStatus, error?: string) {
    this.store.setIndex(documentId, status, this.embedder.model, this.embedder.dimensions, error);
  }

  private findDocument(documentId: string): LibraryDocument {
    const document = this.library.readLibrary().documents.find(d => d.id === documentId);
    if (!document) throw new SearchError(404, 'Document not found.');
    return document;
  }

  private queue(documentId: string, rechunk: boolean) {
    if (this.stopped) return;
    if (this.queued.has(documentId)) { if (rechunk) this.queued.set(documentId, true); return; }
    this.queued.set(documentId, rechunk);
    this.tail = this.tail.then(async () => {
      const fresh = this.queued.get(documentId)!;
      this.queued.delete(documentId);
      if (this.stopped) return;
      try { await this.index(documentId, fresh); }
      catch (error) {
        if (this.library.readLibrary().documents.some(d => d.id === documentId)) this.setStatus(documentId, 'failed', error instanceof Error ? error.message.slice(0, 500) : 'Indexing failed.');
      }
    });
  }

  private async index(documentId: string, rechunk: boolean) {
    const document = this.library.readLibrary().documents.find(d => d.id === documentId);
    if (document?.status !== 'ready') return;
    const state = this.store.indexState(documentId);
    if (rechunk) {
      for (const section of readingSections(this.library.readMarks(documentId))) this.store.putSection(section, document, this.cut(section));
      this.store.setChunking(documentId, CHUNKING_VERSION);
      this.relinkMarks(documentId);
    }
    if (rechunk || state?.status !== 'ready') this.setStatus(documentId, 'indexing');
    while (!this.stopped) {
      const batch = this.store.unembedded(documentId, EMBED_BATCH);
      if (!batch.length) break;
      const vectors: Float32Array[] = [];
      for (const chunk of batch) vectors.push(await embedText(this.embedder, chunk.text, 'passage', this.options.retry));
      if (this.stopped || !this.store.indexState(documentId)) return;
      this.store.setEmbeddings(batch.map((chunk, i) => ({ id: chunk.id, vector: vectors[i] })));
    }
    if (!this.stopped) this.setStatus(documentId, 'ready');
  }
}
