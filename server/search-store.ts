import { createRequire } from 'node:module';
import type { DatabaseSync, SQLInputValue } from 'node:sqlite';
import type { ChunkKind, DocumentChunk, DocumentIndexState, IndexStatus } from '../shared/search.js';

export interface MarkSpan { id: string; documentId: string; createdAt: string; timeZone: string; fromPage: number; toPage: number }
/** What one "I got here" mark says was read: from the previous mark's place (or the start) up to this mark. Keyed by the mark's id;
 * ordinal counts the document's sections in reading order. Offsets cut the first and last page. */
export interface SectionSpan { id: string; documentId: string; ordinal: number; fromPage: number; toPage: number; fromOffset: number; toOffset: number }
export interface LearningSpan { id: string; documentId: string; fromPage: number; toPage: number; revision: number }
export interface Placement { courseId?: string; workspaceId?: string }
export interface NewChunk { kind: ChunkKind; ordinal: number; fromPage: number; toPage: number; text: string; annotationId?: string; learningId?: string; threadId?: string }
export interface ChunkQuery {
  courseId?: string; workspaceId?: string; documentId?: string; kinds?: ChunkKind[];
  /** Only these learnings' own chunks and the chunks linked to them; an empty list matches nothing. */
  learningIds?: string[];
  /** Only chunks linked to these marks; an empty list matches nothing. */
  markIds?: string[];
}
export type ScoredChunk = DocumentChunk & { score: number };
type IndexRow = { document_id: string; status: IndexStatus; model: string; dimensions: number; error: string | null; updated_at: string; chunks: number; embedded: number };
type ChunkRow = { id: string; document_id: string; course_id: string | null; workspace_id: string | null; kind: ChunkKind; ordinal: number; from_page: number; to_page: number; text: string; annotation_id: string | null; learning_id: string | null; thread_id: string | null; section_id: string | null; created_at: string };
type SectionRow = { mark_id: string; document_id: string; ordinal: number; from_page: number; to_page: number; from_offset: number; to_offset: number };

const CHUNK_COLUMNS = 'id, document_id, course_id, workspace_id, kind, ordinal, from_page, to_page, text, annotation_id, learning_id, thread_id, section_id, created_at';
const columnsOf = (alias: string) => CHUNK_COLUMNS.split(', ').map(column => `${alias}.${column}`).join(', ');
const INSERT_CHUNK = `INSERT INTO search_chunks (learner_id, ${CHUNK_COLUMNS}) VALUES (?, ${CHUNK_COLUMNS.split(', ').map(() => '?').join(', ')})`;
const now = () => new Date().toISOString();
const blob = (vector: Float32Array) => new Uint8Array(vector.buffer, vector.byteOffset, vector.byteLength);

/** Loads sqlite-vec into the handle when it can; false means search falls back to exact cosine in JavaScript. */
export function loadVectorExtension(db: DatabaseSync): boolean {
  try {
    db.loadExtension(createRequire(import.meta.url)('sqlite-vec').getLoadablePath());
    return true;
  } catch {
    return false;
  } finally {
    try { db.enableLoadExtension(false); } catch { /* opened without extension support */ }
  }
}

export class SearchStore {
  constructor(private readonly db: DatabaseSync, private readonly learnerId: string, readonly vectors = loadVectorExtension(db)) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS search_chunks (learner_id TEXT NOT NULL, id TEXT NOT NULL, document_id TEXT NOT NULL, course_id TEXT, workspace_id TEXT,
        kind TEXT NOT NULL, ordinal INTEGER NOT NULL, from_page INTEGER NOT NULL, to_page INTEGER NOT NULL, text TEXT NOT NULL,
        annotation_id TEXT, learning_id TEXT, created_at TEXT NOT NULL, embedding BLOB, PRIMARY KEY (learner_id, id));
      CREATE INDEX IF NOT EXISTS search_chunks_document ON search_chunks (learner_id, document_id, kind, ordinal);
      CREATE INDEX IF NOT EXISTS search_chunks_workspace ON search_chunks (learner_id, workspace_id);
      CREATE INDEX IF NOT EXISTS search_chunks_course ON search_chunks (learner_id, course_id);
      CREATE TABLE IF NOT EXISTS search_index (learner_id TEXT NOT NULL, document_id TEXT NOT NULL, status TEXT NOT NULL, model TEXT NOT NULL,
        dimensions INTEGER NOT NULL, error TEXT, updated_at TEXT NOT NULL, PRIMARY KEY (learner_id, document_id));
      CREATE TABLE IF NOT EXISTS search_marks (learner_id TEXT NOT NULL, mark_id TEXT NOT NULL, document_id TEXT NOT NULL, created_at TEXT NOT NULL,
        time_zone TEXT NOT NULL, from_page INTEGER NOT NULL, to_page INTEGER NOT NULL, PRIMARY KEY (learner_id, mark_id));
      CREATE TABLE IF NOT EXISTS search_links (learner_id TEXT NOT NULL, owner_kind TEXT NOT NULL, owner_id TEXT NOT NULL, chunk_id TEXT NOT NULL,
        PRIMARY KEY (learner_id, owner_kind, owner_id, chunk_id));
      CREATE INDEX IF NOT EXISTS search_links_chunk ON search_links (learner_id, chunk_id);
      CREATE TABLE IF NOT EXISTS search_learnings (learner_id TEXT NOT NULL, learning_id TEXT NOT NULL, document_id TEXT NOT NULL,
        from_page INTEGER NOT NULL, to_page INTEGER NOT NULL, revision INTEGER NOT NULL, PRIMARY KEY (learner_id, learning_id));
    `);
    const columns = (table: string) => new Set((db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).map(column => column.name));
    if (!columns('search_chunks').has('thread_id')) db.exec('ALTER TABLE search_chunks ADD COLUMN thread_id TEXT');
    if (!columns('search_index').has('chunking')) db.exec('ALTER TABLE search_index ADD COLUMN chunking INTEGER NOT NULL DEFAULT 1');
    if (!columns('search_chunks').has('fts_id')) db.exec('ALTER TABLE search_chunks ADD COLUMN fts_id INTEGER');
    if (!columns('search_chunks').has('section_id')) db.exec('ALTER TABLE search_chunks ADD COLUMN section_id TEXT');
    db.exec(`
      CREATE INDEX IF NOT EXISTS search_chunks_section ON search_chunks (learner_id, section_id);
      CREATE TABLE IF NOT EXISTS search_sections (learner_id TEXT NOT NULL, mark_id TEXT NOT NULL, document_id TEXT NOT NULL, ordinal INTEGER NOT NULL,
        from_page INTEGER NOT NULL, to_page INTEGER NOT NULL, from_offset INTEGER NOT NULL, to_offset INTEGER NOT NULL, PRIMARY KEY (learner_id, mark_id));
    `);
    // Open Notebook's analyzer (blank,class,camel,punct + snowball(english), lowercase) as FTS5 sees it: Unicode words, Porter stems.
    db.exec(`
      CREATE VIRTUAL TABLE IF NOT EXISTS search_fts USING fts5(text, tokenize = 'porter unicode61 remove_diacritics 2');
      CREATE INDEX IF NOT EXISTS search_chunks_fts ON search_chunks (fts_id);
      CREATE TRIGGER IF NOT EXISTS search_chunks_fts_insert AFTER INSERT ON search_chunks BEGIN
        INSERT INTO search_fts (text) VALUES (new.text);
        UPDATE search_chunks SET fts_id = last_insert_rowid() WHERE learner_id = new.learner_id AND id = new.id;
      END;
      CREATE TRIGGER IF NOT EXISTS search_chunks_fts_delete AFTER DELETE ON search_chunks BEGIN
        DELETE FROM search_fts WHERE rowid = old.fts_id;
      END;
      CREATE TRIGGER IF NOT EXISTS search_chunks_fts_update AFTER UPDATE OF text ON search_chunks BEGIN
        UPDATE search_fts SET text = new.text WHERE rowid = old.fts_id;
      END;
    `);
    // Only marked sections are indexed: page chunks cut from a whole resource go.
    db.exec(`DELETE FROM search_links WHERE chunk_id IN (SELECT id FROM search_chunks WHERE kind = 'page' AND section_id IS NULL);
      DELETE FROM search_chunks WHERE kind = 'page' AND section_id IS NULL;`);
    const unindexed = db.prepare('SELECT learner_id, id, text FROM search_chunks WHERE fts_id IS NULL').all() as { learner_id: string; id: string; text: string }[];
    if (unindexed.length) this.transaction(() => {
      const add = db.prepare('INSERT INTO search_fts (text) VALUES (?)');
      const link = db.prepare('UPDATE search_chunks SET fts_id = ? WHERE learner_id = ? AND id = ?');
      for (const row of unindexed) link.run(add.run(row.text).lastInsertRowid, row.learner_id, row.id);
    });
  }

  transaction<T>(work: () => T): T {
    if (this.db.isTransaction) return work();
    this.db.exec('BEGIN IMMEDIATE');
    try { const result = work(); this.db.exec('COMMIT'); return result; }
    catch (error) { this.db.exec('ROLLBACK'); throw error; }
  }

  indexStates(): DocumentIndexState[] {
    return (this.db.prepare(`SELECT i.document_id, i.status, i.model, i.dimensions, i.error, i.updated_at,
      (SELECT count(*) FROM search_chunks c WHERE c.learner_id = i.learner_id AND c.document_id = i.document_id AND c.kind = 'page') AS chunks,
      (SELECT count(*) FROM search_chunks c WHERE c.learner_id = i.learner_id AND c.document_id = i.document_id AND c.kind = 'page' AND c.embedding IS NOT NULL) AS embedded
      FROM search_index i WHERE i.learner_id = ?`).all(this.learnerId) as unknown as IndexRow[]).map(row => ({
      documentId: row.document_id, status: row.status, chunks: row.chunks, embedded: row.embedded, model: row.model, dimensions: row.dimensions,
      ...(row.error ? { error: row.error } : {}), updatedAt: row.updated_at,
    }));
  }
  statuses(): Map<string, IndexStatus> {
    return new Map((this.db.prepare('SELECT document_id, status FROM search_index WHERE learner_id = ?').all(this.learnerId) as { document_id: string; status: IndexStatus }[])
      .map(row => [row.document_id, row.status]));
  }
  indexState(documentId: string): DocumentIndexState | undefined {
    return this.indexStates().find(state => state.documentId === documentId);
  }
  setIndex(documentId: string, status: IndexStatus, model: string, dimensions: number, error?: string) {
    this.db.prepare(`INSERT INTO search_index (learner_id, document_id, status, model, dimensions, error, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT (learner_id, document_id) DO UPDATE SET status = excluded.status, model = excluded.model, dimensions = excluded.dimensions, error = excluded.error, updated_at = excluded.updated_at`)
      .run(this.learnerId, documentId, status, model, dimensions, error ?? null, now());
  }
  /** Resources whose page chunks were cut by an older chunking. */
  chunkedBefore(version: number): string[] {
    return (this.db.prepare('SELECT document_id FROM search_index WHERE learner_id = ? AND chunking < ?').all(this.learnerId, version) as { document_id: string }[]).map(row => row.document_id);
  }
  setChunking(documentId: string, version: number) {
    this.db.prepare('UPDATE search_index SET chunking = ? WHERE learner_id = ? AND document_id = ?').run(version, this.learnerId, documentId);
  }

  private insert(documentId: string, chunk: NewChunk, placement: Placement, section: string | null = null): string {
    const id = crypto.randomUUID();
    this.db.prepare(INSERT_CHUNK).run(this.learnerId, id, documentId, placement.courseId ?? null, placement.workspaceId ?? null, chunk.kind, chunk.ordinal, chunk.fromPage, chunk.toPage,
      chunk.text, chunk.annotationId ?? null, chunk.learningId ?? null, chunk.threadId ?? null, section, now());
    return id;
  }
  private deleteChunks(where: string, ...params: SQLInputValue[]) {
    this.db.prepare(`DELETE FROM search_links WHERE learner_id = ? AND chunk_id IN (SELECT id FROM search_chunks WHERE learner_id = ? AND ${where})`).run(this.learnerId, this.learnerId, ...params);
    this.db.prepare(`DELETE FROM search_chunks WHERE learner_id = ? AND ${where}`).run(this.learnerId, ...params);
  }

  sections(): SectionSpan[] {
    return (this.db.prepare('SELECT mark_id, document_id, ordinal, from_page, to_page, from_offset, to_offset FROM search_sections WHERE learner_id = ? ORDER BY document_id, ordinal')
      .all(this.learnerId) as SectionRow[]).map(row => ({ id: row.mark_id, documentId: row.document_id, ordinal: row.ordinal, fromPage: row.from_page, toPage: row.to_page, fromOffset: row.from_offset, toOffset: row.to_offset }));
  }
  /** Saves the section; with chunks, they become its page chunks, unless they match the ones it has (which keep their ids and embeddings).
   * True when its chunks changed. */
  putSection(section: SectionSpan, placement: Placement, chunks?: NewChunk[]): boolean {
    return this.transaction(() => {
      this.db.prepare(`INSERT INTO search_sections (learner_id, mark_id, document_id, ordinal, from_page, to_page, from_offset, to_offset) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT (learner_id, mark_id) DO UPDATE SET document_id = excluded.document_id, ordinal = excluded.ordinal, from_page = excluded.from_page, to_page = excluded.to_page,
        from_offset = excluded.from_offset, to_offset = excluded.to_offset`)
        .run(this.learnerId, section.id, section.documentId, section.ordinal, section.fromPage, section.toPage, section.fromOffset, section.toOffset);
      if (!chunks) return false;
      const held = this.db.prepare(`SELECT document_id, from_page, to_page, text FROM search_chunks WHERE learner_id = ? AND section_id = ? ORDER BY ordinal`).all(this.learnerId, section.id) as
        { document_id: string; from_page: number; to_page: number; text: string }[];
      if (held.length === chunks.length && held.every((row, i) => row.document_id === section.documentId && row.from_page === chunks[i].fromPage && row.to_page === chunks[i].toPage && row.text === chunks[i].text)) return false;
      this.deleteChunks('section_id = ?', section.id);
      for (const chunk of chunks) this.insert(section.documentId, { ...chunk, kind: 'page' }, placement, section.id);
      return true;
    });
  }
  deleteSection(sectionId: string) {
    this.transaction(() => {
      this.deleteChunks('section_id = ?', sectionId);
      this.db.prepare('DELETE FROM search_sections WHERE learner_id = ? AND mark_id = ?').run(this.learnerId, sectionId);
    });
  }

  /** One chunk per annotation that carries words; an unchanged one keeps its embedding. */
  replaceAnnotations(documentId: string, chunks: NewChunk[], placement: Placement) {
    this.transaction(() => {
      const held = this.db.prepare(`SELECT id, annotation_id, from_page, text FROM search_chunks WHERE learner_id = ? AND document_id = ? AND kind = 'annotation'`)
        .all(this.learnerId, documentId) as { id: string; annotation_id: string | null; from_page: number; text: string }[];
      const keep = new Map<string, string>();
      for (const row of held) {
        const chunk = chunks.find(c => c.annotationId === row.annotation_id && c.fromPage === row.from_page && c.text === row.text);
        if (chunk && !keep.has(chunk.annotationId!)) keep.set(chunk.annotationId!, row.id);
        else this.deleteChunks('id = ?', row.id);
      }
      const order = this.db.prepare('UPDATE search_chunks SET ordinal = ? WHERE learner_id = ? AND id = ?');
      for (const chunk of chunks) {
        const kept = chunk.annotationId && keep.get(chunk.annotationId);
        if (kept) order.run(chunk.ordinal, this.learnerId, kept);
        else this.insert(documentId, { ...chunk, kind: 'annotation' }, placement);
      }
    });
  }
  unembedded(documentId: string, limit: number): { id: string; text: string }[] {
    return this.db.prepare('SELECT id, text FROM search_chunks WHERE learner_id = ? AND document_id = ? AND embedding IS NULL ORDER BY kind, ordinal LIMIT ?')
      .all(this.learnerId, documentId, limit) as { id: string; text: string }[];
  }
  setEmbeddings(rows: { id: string; vector: Float32Array }[]) {
    this.transaction(() => {
      const update = this.db.prepare('UPDATE search_chunks SET embedding = ? WHERE learner_id = ? AND id = ?');
      for (const { id, vector } of rows) update.run(blob(vector), this.learnerId, id);
    });
  }
  clearEmbeddings(documentId: string) {
    this.db.prepare('UPDATE search_chunks SET embedding = NULL WHERE learner_id = ? AND document_id = ?').run(this.learnerId, documentId);
  }

  placements(): (Placement & { documentId: string })[] {
    return (this.db.prepare('SELECT DISTINCT document_id, course_id, workspace_id FROM search_chunks WHERE learner_id = ?').all(this.learnerId) as { document_id: string; course_id: string | null; workspace_id: string | null }[])
      .map(row => ({ documentId: row.document_id, ...(row.course_id ? { courseId: row.course_id } : {}), ...(row.workspace_id ? { workspaceId: row.workspace_id } : {}) }));
  }
  retag(documentId: string, placement: Placement) {
    this.db.prepare('UPDATE search_chunks SET course_id = ?, workspace_id = ? WHERE learner_id = ? AND document_id = ?')
      .run(placement.courseId ?? null, placement.workspaceId ?? null, this.learnerId, documentId);
  }
  indexedDocuments(): string[] {
    return (this.db.prepare('SELECT document_id FROM search_index WHERE learner_id = ? UNION SELECT DISTINCT document_id FROM search_chunks WHERE learner_id = ?')
      .all(this.learnerId, this.learnerId) as { document_id: string }[]).map(row => row.document_id);
  }
  deleteDocument(documentId: string) {
    this.transaction(() => {
      this.db.prepare('DELETE FROM search_links WHERE learner_id = ? AND chunk_id IN (SELECT id FROM search_chunks WHERE learner_id = ? AND document_id = ?)').run(this.learnerId, this.learnerId, documentId);
      this.db.prepare(`DELETE FROM search_links WHERE learner_id = ? AND owner_kind = 'mark' AND owner_id IN (SELECT mark_id FROM search_marks WHERE learner_id = ? AND document_id = ?)`).run(this.learnerId, this.learnerId, documentId);
      this.db.prepare(`DELETE FROM search_links WHERE learner_id = ? AND owner_kind = 'learning' AND owner_id IN (SELECT learning_id FROM search_learnings WHERE learner_id = ? AND document_id = ?)`).run(this.learnerId, this.learnerId, documentId);
      for (const table of ['search_chunks', 'search_index', 'search_marks', 'search_learnings', 'search_sections']) this.db.prepare(`DELETE FROM ${table} WHERE learner_id = ? AND document_id = ?`).run(this.learnerId, documentId);
    });
  }

  marks(): MarkSpan[] {
    return (this.db.prepare('SELECT mark_id, document_id, created_at, time_zone, from_page, to_page FROM search_marks WHERE learner_id = ?').all(this.learnerId) as
      { mark_id: string; document_id: string; created_at: string; time_zone: string; from_page: number; to_page: number }[])
      .map(row => ({ id: row.mark_id, documentId: row.document_id, createdAt: row.created_at, timeZone: row.time_zone, fromPage: row.from_page, toPage: row.to_page }));
  }
  /** Idempotent. A mark with a section is linked to that section's page chunks; a reread mark (no section of its own) to the page chunks
   * its pages overlap. Either way, also to the annotation, thread, learning and point chunks on its pages. */
  linkMark(mark: MarkSpan) {
    this.transaction(() => {
      this.db.prepare(`INSERT INTO search_marks (learner_id, mark_id, document_id, created_at, time_zone, from_page, to_page) VALUES (?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT (learner_id, mark_id) DO UPDATE SET document_id = excluded.document_id, created_at = excluded.created_at, time_zone = excluded.time_zone, from_page = excluded.from_page, to_page = excluded.to_page`)
        .run(this.learnerId, mark.id, mark.documentId, mark.createdAt, mark.timeZone, mark.fromPage, mark.toPage);
      this.db.prepare(`DELETE FROM search_links WHERE learner_id = ? AND owner_kind = 'mark' AND owner_id = ?`).run(this.learnerId, mark.id);
      this.db.prepare(`INSERT INTO search_links (learner_id, owner_kind, owner_id, chunk_id)
        SELECT learner_id, 'mark', ?, id FROM search_chunks WHERE learner_id = ? AND document_id = ? AND from_page <= ? AND to_page >= ?
          AND (kind != 'page' OR section_id = ? OR NOT EXISTS (SELECT 1 FROM search_sections WHERE learner_id = ? AND mark_id = ?))`)
        .run(mark.id, this.learnerId, mark.documentId, mark.toPage, mark.fromPage, mark.id, this.learnerId, mark.id);
    });
  }
  unlinkMark(markId: string) {
    this.transaction(() => {
      this.db.prepare(`DELETE FROM search_links WHERE learner_id = ? AND owner_kind = 'mark' AND owner_id = ?`).run(this.learnerId, markId);
      this.db.prepare('DELETE FROM search_marks WHERE learner_id = ? AND mark_id = ?').run(this.learnerId, markId);
    });
  }
  markChunks(markId: string): DocumentChunk[] {
    return (this.db.prepare(`SELECT ${CHUNK_COLUMNS} FROM search_chunks WHERE learner_id = ? AND id IN
      (SELECT chunk_id FROM search_links WHERE learner_id = ? AND owner_kind = 'mark' AND owner_id = ?) ORDER BY from_page, kind, ordinal`)
      .all(this.learnerId, this.learnerId, markId) as unknown as ChunkRow[]).map(toChunk);
  }
  marksOf(chunkIds: string[]): Map<string, string[]> { return this.ownersOf('mark', chunkIds); }
  /** The learnings whose sections cover each chunk. */
  learningsOf(chunkIds: string[]): Map<string, string[]> { return this.ownersOf('learning', chunkIds); }
  private ownersOf(kind: 'mark' | 'learning', chunkIds: string[]): Map<string, string[]> {
    const result = new Map<string, string[]>();
    if (!chunkIds.length) return result;
    const rows = this.db.prepare(`SELECT chunk_id, owner_id FROM search_links WHERE learner_id = ? AND owner_kind = ? AND chunk_id IN (${chunkIds.map(() => '?').join(', ')})`)
      .all(this.learnerId, kind, ...chunkIds) as { chunk_id: string; owner_id: string }[];
    for (const row of rows) result.set(row.chunk_id, [...result.get(row.chunk_id) ?? [], row.owner_id]);
    return result;
  }

  learnings(): LearningSpan[] {
    return (this.db.prepare('SELECT learning_id, document_id, from_page, to_page, revision FROM search_learnings WHERE learner_id = ?').all(this.learnerId) as
      { learning_id: string; document_id: string; from_page: number; to_page: number; revision: number }[])
      .map(row => ({ id: row.learning_id, documentId: row.document_id, fromPage: row.from_page, toPage: row.to_page, revision: row.revision }));
  }
  /** Replaces the learning's own chunks, then links it to them and to the page and annotation chunks its pages cover. */
  replaceLearning(learning: LearningSpan, chunks: NewChunk[], placement: Placement) {
    this.transaction(() => {
      this.deleteLearningChunks(learning.id);
      for (const chunk of chunks) this.insert(learning.documentId, { ...chunk, annotationId: undefined, threadId: undefined, learningId: learning.id }, placement);
      this.db.prepare(`INSERT INTO search_learnings (learner_id, learning_id, document_id, from_page, to_page, revision) VALUES (?, ?, ?, ?, ?, ?)
        ON CONFLICT (learner_id, learning_id) DO UPDATE SET document_id = excluded.document_id, from_page = excluded.from_page, to_page = excluded.to_page, revision = excluded.revision`)
        .run(this.learnerId, learning.id, learning.documentId, learning.fromPage, learning.toPage, learning.revision);
      this.linkLearning(learning);
    });
  }
  linkLearning(learning: LearningSpan) {
    this.transaction(() => {
      this.db.prepare(`DELETE FROM search_links WHERE learner_id = ? AND owner_kind = 'learning' AND owner_id = ?`).run(this.learnerId, learning.id);
      this.db.prepare(`INSERT INTO search_links (learner_id, owner_kind, owner_id, chunk_id)
        SELECT learner_id, 'learning', ?, id FROM search_chunks WHERE learner_id = ? AND document_id = ?
          AND (learning_id = ? OR (kind IN ('page', 'annotation') AND from_page <= ? AND to_page >= ?))`)
        .run(learning.id, this.learnerId, learning.documentId, learning.id, learning.toPage, learning.fromPage);
    });
  }
  unlinkLearning(learningId: string) {
    this.transaction(() => {
      this.deleteLearningChunks(learningId);
      this.db.prepare('DELETE FROM search_learnings WHERE learner_id = ? AND learning_id = ?').run(this.learnerId, learningId);
    });
  }
  learningChunks(learningId: string): DocumentChunk[] {
    return (this.db.prepare(`SELECT ${CHUNK_COLUMNS} FROM search_chunks WHERE learner_id = ? AND id IN
      (SELECT chunk_id FROM search_links WHERE learner_id = ? AND owner_kind = 'learning' AND owner_id = ?) ORDER BY from_page, kind, ordinal`)
      .all(this.learnerId, this.learnerId, learningId) as unknown as ChunkRow[]).map(toChunk);
  }
  chunksOf(documentId: string, kind: ChunkKind): DocumentChunk[] {
    return (this.db.prepare(`SELECT ${CHUNK_COLUMNS} FROM search_chunks WHERE learner_id = ? AND document_id = ? AND kind = ? ORDER BY ordinal`)
      .all(this.learnerId, documentId, kind) as unknown as ChunkRow[]).map(toChunk);
  }
  chunks(ids: string[]): DocumentChunk[] {
    if (!ids.length) return [];
    return (this.db.prepare(`SELECT ${CHUNK_COLUMNS} FROM search_chunks WHERE learner_id = ? AND id IN (${ids.map(() => '?').join(', ')}) ORDER BY from_page, kind, ordinal`)
      .all(this.learnerId, ...ids) as unknown as ChunkRow[]).map(toChunk);
  }
  private deleteLearningChunks(learningId: string) {
    this.db.prepare(`DELETE FROM search_links WHERE learner_id = ? AND ((owner_kind = 'learning' AND owner_id = ?)
      OR chunk_id IN (SELECT id FROM search_chunks WHERE learner_id = ? AND learning_id = ?))`).run(this.learnerId, learningId, this.learnerId, learningId);
    this.db.prepare('DELETE FROM search_chunks WHERE learner_id = ? AND learning_id = ?').run(this.learnerId, learningId);
  }

  threadText(threadId: string): string | undefined {
    return (this.db.prepare(`SELECT text FROM search_chunks WHERE learner_id = ? AND kind = 'thread' AND thread_id = ?`).get(this.learnerId, threadId) as { text: string } | undefined)?.text;
  }
  /** One chunk per thread; unchanged text keeps its embedding. Marks whose section covers the page are linked to it. */
  replaceThread(documentId: string, chunk: NewChunk & { threadId: string }, placement: Placement) {
    this.transaction(() => {
      if (this.threadText(chunk.threadId) === chunk.text) return;
      this.deleteThread(chunk.threadId);
      const id = this.insert(documentId, { ...chunk, kind: 'thread', annotationId: undefined, learningId: undefined }, placement);
      this.db.prepare(`INSERT INTO search_links (learner_id, owner_kind, owner_id, chunk_id)
        SELECT learner_id, 'mark', mark_id, ? FROM search_marks WHERE learner_id = ? AND document_id = ? AND from_page <= ? AND to_page >= ?`)
        .run(id, this.learnerId, documentId, chunk.toPage, chunk.fromPage);
    });
  }
  deleteThread(threadId: string) {
    this.transaction(() => {
      this.db.prepare(`DELETE FROM search_links WHERE learner_id = ? AND chunk_id IN (SELECT id FROM search_chunks WHERE learner_id = ? AND kind = 'thread' AND thread_id = ?)`)
        .run(this.learnerId, this.learnerId, threadId);
      this.db.prepare(`DELETE FROM search_chunks WHERE learner_id = ? AND kind = 'thread' AND thread_id = ?`).run(this.learnerId, threadId);
    });
  }
  threadIds(): string[] {
    return (this.db.prepare(`SELECT thread_id FROM search_chunks WHERE learner_id = ? AND kind = 'thread'`).all(this.learnerId) as { thread_id: string }[]).map(row => row.thread_id);
  }

  /** Exact nearest neighbours by cosine similarity, after the filter has narrowed the rows in SQL. Like Open Notebook's
   * fn::vector_search: below minScore is dropped, then rows are ordered by score and id, then limited. */
  nearest(query: Float32Array, filter: ChunkQuery, limit: number, minScore = 0): ScoredChunk[] {
    const scope = this.scope(filter, 'c');
    if (!scope) return [];
    if (this.vectors) {
      const rows = this.db.prepare(`SELECT * FROM (SELECT ${columnsOf('c')}, 1 - vec_distance_cosine(c.embedding, ?) AS score FROM search_chunks c
        WHERE c.embedding IS NOT NULL AND ${scope.where}) WHERE score >= ? ORDER BY score DESC, id ASC LIMIT ?`)
        .all(blob(query), ...scope.params, minScore, limit) as unknown as (ChunkRow & { score: number })[];
      return rows.map(row => ({ ...toChunk(row), score: row.score }));
    }
    const rows = this.db.prepare(`SELECT ${columnsOf('c')}, c.embedding FROM search_chunks c WHERE c.embedding IS NOT NULL AND ${scope.where}`)
      .all(...scope.params) as unknown as (ChunkRow & { embedding: Uint8Array })[];
    return rows.map(row => ({ row, score: dot(query, new Float32Array(Uint8Array.from(row.embedding).buffer)) }))
      .filter(({ score }) => score >= minScore)
      .sort((a, b) => b.score - a.score || (a.row.id < b.row.id ? -1 : 1)).slice(0, limit).map(({ row, score }) => ({ ...toChunk(row), score }));
  }

  /** Keyword search, Open Notebook's fn::text_search: any word may match (stemmed) and BM25 ranks by how many and how rare,
   * since requiring every word of a question finds almost nothing; matched words in backticks.
   * With summaries, the learning summaries in scope instead, unranked. */
  matching(words: string[], filter: ChunkQuery, limit: number, summaries = false): ScoredChunk[] {
    const scope = this.scope(filter, 'c');
    if (!scope) return [];
    if (summaries) return (this.db.prepare(`SELECT ${columnsOf('c')} FROM search_chunks c WHERE c.kind = 'learning' AND ${scope.where} ORDER BY c.id LIMIT ?`)
      .all(...scope.params, limit) as unknown as ChunkRow[]).map(row => ({ ...toChunk(row), score: 0 }));
    if (!words.length) return [];
    const match = words.map(word => `"${word.replaceAll('"', '""')}"`).join(' OR ');
    const rows = this.db.prepare(`SELECT ${columnsOf('c')}, highlight(search_fts, 0, '\`', '\`') AS marked, -bm25(search_fts) AS score
      FROM search_fts JOIN search_chunks c ON c.fts_id = search_fts.rowid WHERE search_fts MATCH ? AND ${scope.where}
      ORDER BY score DESC, c.id ASC LIMIT ?`).all(match, ...scope.params, limit) as unknown as (ChunkRow & { marked: string; score: number })[];
    return rows.map(row => ({ ...toChunk(row), text: row.marked, score: row.score }));
  }

  /** The filter as SQL over chunk alias `a`; undefined when it can match nothing. */
  private scope(filter: ChunkQuery, a: string): { where: string; params: SQLInputValue[] } | undefined {
    if ((filter.markIds && !filter.markIds.length) || (filter.learningIds && !filter.learningIds.length)) return undefined;
    const where = [`${a}.learner_id = ?`];
    const params: SQLInputValue[] = [this.learnerId];
    for (const [column, value] of [['course_id', filter.courseId], ['workspace_id', filter.workspaceId], ['document_id', filter.documentId]] as const)
      if (value) { where.push(`${a}.${column} = ?`); params.push(value); }
    if (filter.kinds?.length) { where.push(`${a}.kind IN (${filter.kinds.map(() => '?').join(', ')})`); params.push(...filter.kinds); }
    if (filter.markIds) {
      where.push(`${a}.id IN (SELECT chunk_id FROM search_links WHERE learner_id = ? AND owner_kind = 'mark' AND owner_id IN (${filter.markIds.map(() => '?').join(', ')}))`);
      params.push(this.learnerId, ...filter.markIds);
    }
    if (filter.learningIds) {
      const list = `(${filter.learningIds.map(() => '?').join(', ')})`;
      where.push(`(${a}.learning_id IN ${list} OR ${a}.id IN (SELECT chunk_id FROM search_links WHERE learner_id = ? AND owner_kind = 'learning' AND owner_id IN ${list}))`);
      params.push(...filter.learningIds, this.learnerId, ...filter.learningIds);
    }
    return { where: where.join(' AND '), params };
  }
}

function dot(a: Float32Array, b: Float32Array) {
  let sum = 0;
  for (let i = 0; i < a.length; i++) sum += a[i] * b[i];
  return sum;
}

function toChunk(row: ChunkRow): DocumentChunk {
  return {
    id: row.id, documentId: row.document_id, ...(row.course_id ? { courseId: row.course_id } : {}), ...(row.workspace_id ? { workspaceId: row.workspace_id } : {}),
    kind: row.kind, ordinal: row.ordinal, fromPage: row.from_page, toPage: row.to_page, text: row.text,
    ...(row.annotation_id ? { annotationId: row.annotation_id } : {}), ...(row.learning_id ? { learningId: row.learning_id } : {}), ...(row.thread_id ? { threadId: row.thread_id } : {}),
    ...(row.section_id ? { sectionId: row.section_id } : {}), createdAt: row.created_at,
  };
}
