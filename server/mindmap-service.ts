import { createHash } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import type { Chapter, MindMap } from '../shared/mindmaps.js';
import type { IdeaRef, Learning } from '../shared/learnings.js';
import type { AnswersAI, SketchOutline } from './answers-ai.js';
import type { LibraryStore } from './library-contracts.js';
import { finishedChapter } from './mindmap-chapters.js';
import { quoteInText } from './quote.js';

export class MindMapError extends Error { constructor(public status: number, message: string) { super(message); } }

/** Sketches from memory, one per chapter break. */
export class MindMapStore {
  constructor(private readonly db: DatabaseSync, private readonly learnerId: string) {
    db.exec(`CREATE TABLE IF NOT EXISTS mind_maps (learner_id TEXT NOT NULL, id TEXT NOT NULL, mark_id TEXT NOT NULL, created_at TEXT NOT NULL, payload TEXT NOT NULL,
      PRIMARY KEY (learner_id, id));
      CREATE INDEX IF NOT EXISTS mind_maps_mark ON mind_maps (learner_id, mark_id);`);
  }
  get(id: string): MindMap | undefined {
    const row = this.db.prepare('SELECT payload FROM mind_maps WHERE learner_id = ? AND id = ?').get(this.learnerId, id) as { payload: string } | undefined;
    return row && JSON.parse(row.payload);
  }
  forMark(markId: string): MindMap | undefined {
    const row = this.db.prepare('SELECT payload FROM mind_maps WHERE learner_id = ? AND mark_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 1').get(this.learnerId, markId) as { payload: string } | undefined;
    return row && JSON.parse(row.payload);
  }
  all(): MindMap[] {
    return (this.db.prepare('SELECT payload FROM mind_maps WHERE learner_id = ? ORDER BY created_at DESC, rowid DESC').all(this.learnerId) as { payload: string }[]).map(row => JSON.parse(row.payload) as MindMap);
  }
  pending(): MindMap[] { return this.all().filter(map => map.status === 'pending'); }
  put(map: MindMap) {
    this.db.prepare(`INSERT INTO mind_maps (learner_id, id, mark_id, created_at, payload) VALUES (?, ?, ?, ?, ?)
      ON CONFLICT (learner_id, id) DO UPDATE SET payload = excluded.payload`).run(this.learnerId, map.id, map.markId, map.createdAt, JSON.stringify(map));
  }
}

export interface MindMapOptions {
  store: MindMapStore; library: LibraryStore; ai: AnswersAI | null;
  /** The chapters of a document, from its outline; empty when it has none. */
  chapters: (documentId: string) => Promise<Chapter[]>;
  connections: {
    create(raw: unknown): { connection: { id: string; prompt: { id: string } } };
    answer(promptId: string, raw: unknown): Promise<unknown>;
  };
  practice: { bringBack(conceptIds: string[], timeZone: string): number };
  clock?: () => Date;
}

const MAX_LINKS = 5;
const OPEN_FOR_MS = 7 * 86_400_000;
const timeZone = z.string().min(1).max(100).refine(tz => { try { new Intl.DateTimeFormat('en', { timeZone: tz }); return true; } catch { return false; } }, 'Unknown time zone.');
const createSchema = z.object({ id: z.uuid(), markId: z.string().min(1).max(200), images: z.array(z.string().regex(/^data:image\/(jpeg|png|webp);base64,/).max(7_000_000)).min(1).max(4), timeZone }).strict();
const stableUuid = (...parts: string[]) => {
  const h = createHash('sha256').update(JSON.stringify(parts)).digest('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`;
};
const overlaps = (learning: Learning, chapter: Chapter) => learning.fromPage <= chapter.toPage && learning.toPage >= chapter.fromPage;

export class MindMapService {
  private tail: Promise<void> = Promise.resolve();
  private stopped = false;
  private readonly clock: () => Date;

  constructor(private readonly options: MindMapOptions) { this.clock = options.clock ?? (() => new Date()); }

  stop() { this.stopped = true; }
  async settle() { let tail; do { tail = this.tail; await tail; } while (tail !== this.tail); }

  recover() {
    for (const map of this.options.store.pending()) this.options.store.put({ ...map, status: 'failed', error: 'Reading was interrupted. Retry to read your sketch.' });
  }

  /** The chapter this mark finished, when Imprint has learnings from it to compare a sketch with. */
  async chapterFor(markId: string): Promise<Chapter | null> {
    const { mark, document } = this.findMark(markId);
    if (mark.kind !== 'new') return null;
    const chapters = await this.options.chapters(document.id);
    const chapter = finishedChapter(chapters, mark.section)
      ?? (!chapters.length && mark.section.toPage >= document.pageCount ? { title: document.title, fromPage: 1, toPage: document.pageCount } : null);
    return chapter && this.outline(document.id, chapter).length ? chapter : null;
  }

  async forMark(markId: string) {
    return { chapter: await this.chapterFor(markId), mindMap: this.options.store.forMark(markId) ?? null };
  }

  get(id: string): MindMap {
    const map = this.options.store.get(id);
    if (!map) throw new MindMapError(404, 'Sketch not found.');
    return map;
  }

  /** Sketches that still need the learner: being read, or read and not yet looked at. */
  open(): MindMap[] {
    const since = this.clock().getTime() - OPEN_FOR_MS;
    return this.options.store.all().filter(map => map.status === 'pending' || (!map.seenAt && Date.parse(map.createdAt) >= since));
  }

  seen(id: string): MindMap {
    const map = this.get(id);
    if (map.status === 'pending' || map.seenAt) return map;
    const next: MindMap = { ...map, seenAt: this.clock().toISOString() };
    this.options.store.put(next);
    return next;
  }

  async create(raw: unknown): Promise<MindMap> {
    const request = createSchema.parse(raw);
    const existing = this.options.store.get(request.id);
    if (existing) { if (existing.markId !== request.markId) throw new MindMapError(409, 'This sketch ID belongs to another chapter.'); return existing; }
    const chapter = await this.chapterFor(request.markId);
    if (!chapter) throw new MindMapError(409, 'There is no finished chapter to sketch here.');
    const { document } = this.findMark(request.markId);
    const snapshotIds = this.options.library.update(tx => request.images.map(image => tx.saveSnapshot(image)));
    const map: MindMap = { id: request.id, documentId: document.id, markId: request.markId, chapter, createdAt: this.clock().toISOString(), timeZone: request.timeZone, snapshotIds, status: 'pending' };
    this.options.store.put(map);
    this.enqueue(map.id);
    return map;
  }

  retry(id: string): MindMap {
    const map = this.get(id);
    if (map.status !== 'failed') return map;
    const pending: MindMap = { ...map, status: 'pending' }; delete pending.error;
    this.options.store.put(pending);
    this.enqueue(id);
    return pending;
  }

  private outline(documentId: string, chapter: Chapter): SketchOutline[] {
    return this.options.library.readLearnings({ documentId }).filter(learning => learning.status === 'ready' && learning.points.length && overlaps(learning, chapter))
      .map(learning => ({ learningId: learning.id, title: learning.title, points: learning.points.map(point => ({ pointId: point.id, text: point.text })) }));
  }

  private enqueue(id: string) {
    this.tail = this.tail.then(() => this.read(id)).catch(() => undefined);
  }

  private async read(id: string) {
    if (this.stopped) return;
    const map = this.get(id);
    try {
      if (!this.options.ai) throw new MindMapError(503, 'The main tutor is not connected. Connect it and retry.');
      const outline = this.outline(map.documentId, map.chapter);
      const images = map.snapshotIds.map(snapshotId => {
        const found = this.options.library.readSnapshot(snapshotId);
        if (!found) throw new MindMapError(410, 'A saved photo is missing.');
        return `data:${found.mimeType};base64,${found.data.toString('base64')}`;
      });
      const reading = await this.options.ai.readSketch({ chapter: map.chapter.title, outline, images });
      if (this.stopped) return;
      if (reading.evidence !== 'readable') return this.options.store.put({ ...map, status: 'complete', evidence: reading.evidence, drawn: [], missing: [] });
      const connectionIds = await this.link(map, reading.branches, reading.lines);
      const broughtBack = this.options.practice.bringBack(this.missingConcepts(reading.missing), map.timeZone);
      this.options.store.put({ ...map, status: 'complete', evidence: 'readable', drawn: reading.branches, missing: reading.missing, connectionIds, broughtBack });
    } catch (error) {
      if (!this.stopped) this.options.store.put({ ...map, status: 'failed', error: error instanceof MindMapError ? error.message : 'Imprint could not read the sketch. Your photo is saved; retry to read it.' });
    }
  }

  /** Lines the learner drew between ideas from different learnings become confirmed connections, with the words on the line (or the two branches) as the note. */
  private async link(map: MindMap, branches: { text: string; learningId?: string; pointId?: string }[], lines: { from: number; to: number; label: string }[]) {
    const ref = (branch: { learningId?: string; pointId?: string }): IdeaRef => branch.pointId ? { kind: 'point', learningId: branch.learningId!, id: branch.pointId } : { kind: 'learning', id: branch.learningId! };
    const across = lines.filter(line => {
      const a = branches[line.from], b = branches[line.to];
      return a.learningId && b.learningId && a.learningId !== b.learningId;
    }).slice(0, MAX_LINKS);
    const ids: string[] = [];
    for (const [index, line] of across.entries()) {
      const a = branches[line.from], b = branches[line.to];
      try {
        const { connection } = this.options.connections.create({ id: stableUuid('mindmap', map.id, String(index)), a: ref(a), b: ref(b) });
        await this.options.connections.answer(connection.prompt.id, { answerText: line.label || `${a.text} — ${b.text}` }).catch(() => undefined);
        ids.push(connection.id);
      } catch { /* an idea that no longer exists is skipped */ }
    }
    return ids;
  }

  /** The questions on each missing part: concepts of that learning grounded in the point's quote or page, or the whole learning when none is. */
  private missingConcepts(missing: { learningId: string; pointId?: string }[]) {
    const library = this.options.library;
    return [...new Set(missing.flatMap(gap => {
      const concepts = library.readConcepts({ status: 'active' }).filter(concept => concept.learningId === gap.learningId);
      const point = gap.pointId ? library.readLearnings({ id: gap.learningId })[0]?.points.find(p => p.id === gap.pointId) : undefined;
      if (!point) return concepts.map(concept => concept.id);
      const items = library.readItems(concepts.map(concept => concept.id));
      const grounded = new Set(items.filter(item => quoteInText(item.sourceQuote, point.quote) || quoteInText(point.quote, item.sourceQuote) || item.citation.page === point.page).map(item => item.conceptId));
      return (grounded.size ? concepts.filter(concept => grounded.has(concept.id)) : concepts).map(concept => concept.id);
    }))];
  }

  private findMark(markId: string) {
    for (const document of this.options.library.readLibrary().documents) {
      const mark = this.options.library.readMarks(document.id).find(m => m.id === markId);
      if (mark) return { mark, document };
    }
    throw new MindMapError(404, 'Mark not found.');
  }
}
