import { createHash, randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { PassageThread } from '../shared/canvas.js';
import type { Connection, ConnectionPrompt, ConnectionView, IdeaRef, IdeaSummary, IdeaView, Learning } from '../shared/learnings.js';
import { localDay } from '../shared/spacing.js';
import type { MapIdea, MapLink, PracticeMap } from '../shared/practice.js';
import type { SearchHit } from '../shared/search.js';
import type { LibraryStore } from './library-contracts.js';
import type { ConnectionsAI, LinkCandidate } from './connections-ai.js';
import type { ConnectionsStore } from './connections-store.js';

export class ConnectionsError extends Error { constructor(public status: number, message: string) { super(message); } }

export interface LearningsReader { readLearnings(): Learning[] }
type IdeaLibrary = Pick<LibraryStore, 'readLibrary' | 'readAnnotations' | 'readConcepts' | 'update'>;
type Search = { search(raw: unknown): Promise<{ hits: SearchHit[] }> };
export type PublicPrompt = ConnectionPrompt & { connection: Connection };

export interface ConnectionsOptions {
  search?: Search;
  ai?: ConnectionsAI | null;
  /** Posts a suggested link's prompt in the home conversation. */
  announce?: (prompt: ConnectionPrompt) => unknown;
  /** Runs once a link is confirmed with the learner's explanation, or accepted. */
  onConfirmed?: (connection: Connection) => unknown;
  /** Learnings whose words may be shown: asked about and not due. A suggestion names both ends, so it waits until both are. */
  nameable?: (learningIds: string[]) => Set<string>;
  /** Minimum search score for a suggestion candidate. */
  threshold?: number;
  /** Passage threads on documents that still exist. */
  threads?: () => PassageThread[];
}

/** Measured with bge-small query-to-passage scores: related ideas from different books scored 0.60 to 0.66, unrelated ones up to 0.54. */
export const SUGGESTION_THRESHOLD = 0.63;
/** Ideas sharing a topic tag across workspaces or areas need only decent similarity, and are asked about first. */
export const TAGGED_THRESHOLD = 0.57;
const MAX_CANDIDATES = 2;
const QUESTION_LABEL = 90;

const id = z.string().trim().min(1).max(120);
export const ideaRefSchema: z.ZodType<IdeaRef> = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('learning'), id }).strict(),
  z.object({ kind: z.literal('point'), learningId: id, id }).strict(),
  z.object({ kind: z.literal('annotation'), documentId: id, id }).strict(),
  z.object({ kind: z.literal('concept'), id }).strict(),
  z.object({ kind: z.literal('passage'), documentId: id, page: z.number().int().min(1), quote: z.string().trim().min(1).max(2000) }).strict(),
  z.object({ kind: z.literal('thread'), documentId: id, id }).strict(),
]);
const createSchema = z.object({ id: z.uuid(), a: ideaRefSchema, b: ideaRefSchema }).strict();
const noteSchema = z.object({ note: z.string().trim().max(1000) }).strict();
const image = z.string().regex(/^data:image\/(jpeg|png|webp);base64,/).max(7_000_000);
const answerSchema = z.object({ answerText: z.string().trim().max(4000).optional(), images: z.array(image).min(1).max(4).optional() }).strict()
  .refine(a => a.answerText || a.images, 'Answer in your own words.');
const validZone = (zone: string) => { try { new Intl.DateTimeFormat('en', { timeZone: zone }); return true; } catch { return false; } };
const listSchema = z.object({ ideaKind: z.enum(['learning', 'point', 'annotation', 'concept', 'passage', 'thread']).optional(), ideaId: id.optional(),
  timeZone: z.string().min(1).max(100).refine(validZone).optional() }).strict()
  .refine(q => !q.ideaKind === !q.ideaId, 'Give both ideaKind and ideaId.');
const ideasSchema = z.object({ q: z.string().trim().max(200).default(''), limit: z.coerce.number().int().min(1).max(50).default(12) }).strict();
const side = z.union([z.object({ ref: ideaRefSchema }).strict(), z.object({ query: z.string().trim().min(1).max(200) }).strict()]);
export const connectIdeasSchema = z.object({
  a: side.describe('The first idea: { ref } from an earlier connect_ideas result, or { query } to look it up.'),
  b: side.describe('The second idea, in the same form.'),
}).strict();

const hash = (value: string) => createHash('sha256').update(value).digest('hex').slice(0, 24);
export const refKey = (ref: IdeaRef) => {
  switch (ref.kind) {
    case 'point': return `point:${ref.learningId}:${ref.id}`;
    case 'annotation': return `annotation:${ref.documentId}:${ref.id}`;
    case 'thread': return `thread:${ref.documentId}:${ref.id}`;
    case 'passage': return `passage:${ref.documentId}:${ref.page}:${hash(ref.quote)}`;
    default: return `${ref.kind}:${ref.id}`;
  }
};
const pairKey = (a: IdeaRef, b: IdeaRef) => [refKey(a), refKey(b)].sort().join('|');
const now = () => new Date().toISOString();
const words = (text: string) => text.toLowerCase().normalize('NFKD').replace(/\p{M}/gu, '').match(/[\p{L}\p{N}]+/gu) ?? [];
const clip = (text: string, max: number) => text.length > max ? text.slice(0, max - 1).trimEnd() + '…' : text;

type Idea = IdeaSummary & { text: string; at: string };

/** Links between the learner's ideas: made by the learner, or suggested after a new learning and confirmed only once the learner works out the link. */
export class ConnectionsService {
  private tail: Promise<void> = Promise.resolve();
  private stopped = false;
  private sweep?: ReturnType<typeof setInterval>;
  private readonly threshold: number;

  constructor(private readonly store: ConnectionsStore, private readonly library: IdeaLibrary, private readonly learnings: LearningsReader, private readonly options: ConnectionsOptions = {}) {
    this.threshold = options.threshold ?? SUGGESTION_THRESHOLD;
  }

  stop() { this.stopped = true; if (this.sweep) clearInterval(this.sweep); }
  /** Retries suggestions held back until their learnings could be named. */
  startSweep(everyMs = 3 * 60 * 60_000) {
    this.sweep ??= setInterval(() => this.recover(), everyMs);
    this.sweep.unref?.();
  }
  async settle() { let tail; do { tail = this.tail; await tail; } while (tail !== this.tail); }

  /** Checks ready learnings whose suggestion check never finished, e.g. after a restart. */
  recover() {
    for (const learning of this.learnings.readLearnings()) if (learning.status === 'ready' && !this.store.checked(learning.id)) this.onLearningReady(learning);
  }

  /** Called by the learnings pipeline whenever a learning becomes ready. */
  onLearningReady(learning: Learning) {
    if (this.stopped) return;
    this.tail = this.tail.then(() => this.suggest(learning.id)).catch(() => undefined);
  }

  /** Each with the summaries of a and b; a concept that is due carries no title, so nothing gives its answer away. */
  list(raw: unknown): ConnectionView[] {
    const query = listSchema.parse(raw);
    const ideas = this.catalog();
    const today = localDay(new Date().toISOString(), query.timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone);
    const due = new Set(this.library.readConcepts({ status: 'active', dueOnOrBefore: today }).map(c => c.id));
    const view = (ref: IdeaRef): IdeaView => {
      const { text: _text, at: _at, title, ...summary } = ideas.get(refKey(ref))!;
      return ref.kind === 'concept' && due.has(ref.id) ? summary : { ...summary, title };
    };
    return this.store.connections().filter(c => c.status !== 'dismissed' && ideas.has(refKey(c.a)) && ideas.has(refKey(c.b)))
      .filter(c => !query.ideaKind || [c.a, c.b].some(ref => this.touches(ref, query.ideaKind!, query.ideaId!)))
      .map(c => ({ ...this.publicConnection(c), ideas: [view(c.a), view(c.b)] }));
  }

  create(raw: unknown): { created: boolean; connection: Connection & { prompt: ConnectionPrompt } } {
    const request = createSchema.parse(raw);
    const ideas = this.catalog();
    const [a, b] = [request.a, request.b].map(ref => ideas.get(refKey(ref)) ?? this.passageIdea(ref));
    if (!a || !b) throw new ConnectionsError(404, 'One of these ideas no longer exists.');
    if (refKey(a.ref) === refKey(b.ref)) throw new ConnectionsError(400, 'Choose two different ideas.');
    const question = `How does “${this.label(a)}” relate to “${this.label(b)}”?`;
    return this.store.transaction(() => {
      const same = this.store.connection(request.id);
      if (same) {
        if (pairKey(same.a, same.b) !== pairKey(a.ref, b.ref)) throw new ConnectionsError(409, 'This connection ID belongs to other ideas.');
        return { created: false, connection: { ...this.publicConnection(same), prompt: this.promptFor(same, question) } };
      }
      const existing = this.store.connections().find(c => c.status !== 'dismissed' && pairKey(c.a, c.b) === pairKey(a.ref, b.ref));
      const connection: Connection = existing
        ? { ...existing, status: 'confirmed', decidedAt: existing.decidedAt ?? now() }
        : { id: request.id, a: a.ref, b: b.ref, source: 'learner', status: 'confirmed', createdAt: now() };
      this.store.putConnection(connection);
      return { created: !existing, connection: { ...this.publicConnection(connection), prompt: this.promptFor(connection, question) } };
    });
  }

  patch(connectionId: string, raw: unknown): Connection {
    const { note } = noteSchema.parse(raw);
    const connection = this.find(connectionId);
    const { note: _old, ...rest } = connection;
    const updated: Connection = note ? { ...rest, note } : rest;
    this.store.putConnection(updated);
    return this.publicConnection(updated);
  }

  remove(connectionId: string) {
    this.find(connectionId);
    this.store.deleteConnection(connectionId);
    return { ok: true as const };
  }

  accept(connectionId: string): Connection {
    const connection = this.find(connectionId);
    const accepted: Connection = { ...connection, status: 'confirmed', decidedAt: connection.status === 'confirmed' ? connection.decidedAt ?? now() : now() };
    this.store.putConnection(accepted);
    this.options.onConfirmed?.(accepted);
    return this.publicConnection(accepted);
  }

  dismiss(connectionId: string): Connection {
    return this.store.transaction(() => {
      const connection = this.find(connectionId);
      const dismissed: Connection = { ...connection, status: 'dismissed', decidedAt: now() };
      this.store.putConnection(dismissed);
      for (const prompt of this.store.promptsFor(connectionId)) if (prompt.status === 'open' || prompt.status === 'revealed') this.store.putPrompt({ ...prompt, status: 'dismissed' });
      return this.publicConnection(dismissed);
    });
  }

  prompt(promptId: string): PublicPrompt {
    const prompt = this.findPrompt(promptId);
    return { ...prompt, connection: this.publicConnection(this.find(prompt.connectionId)) };
  }

  async answer(promptId: string, raw: unknown): Promise<PublicPrompt> {
    const request = answerSchema.parse(raw);
    const prompt = this.findPrompt(promptId);
    this.assertAnswerable(prompt);
    let note = request.answerText;
    if (!note) {
      if (!this.options.ai) throw new ConnectionsError(503, 'Imprint cannot read photos right now. Try again when the tutor is connected.');
      note = await this.options.ai.readAnswer({ question: prompt.question, images: request.images! });
    }
    const answerText = clip(note, 1000);
    const result = this.library.update(tx => {
      const snapshotIds = (request.images ?? []).map(image => tx.saveSnapshot(image));
      return this.store.transaction(() => {
        const current = this.findPrompt(promptId);
        this.assertAnswerable(current);
        const connection: Connection = { ...this.find(current.connectionId), note: answerText, status: 'confirmed', decidedAt: now() };
        const answered: ConnectionPrompt = { ...current, status: 'answered', answerText, ...(snapshotIds.length ? { snapshotIds } : {}) };
        this.store.putConnection(connection);
        this.store.putPrompt(answered);
        return { answered, connection };
      });
    });
    this.options.onConfirmed?.(result.connection);
    return { ...result.answered, connection: this.publicConnection(result.connection) };
  }

  reveal(promptId: string): PublicPrompt {
    return this.store.transaction(() => {
      const prompt = this.findPrompt(promptId);
      const connection = this.find(prompt.connectionId);
      if (!connection.suggestion) throw new ConnectionsError(409, 'Imprint has no suggestion for this link.');
      if (prompt.status === 'dismissed') throw new ConnectionsError(409, 'This question was dismissed.');
      const revealed: ConnectionPrompt = prompt.status === 'open' ? { ...prompt, status: 'revealed' } : prompt;
      this.store.putPrompt(revealed);
      return { ...revealed, connection: this.publicConnection(connection) };
    });
  }

  ideas(raw: unknown): IdeaSummary[] {
    const { q, limit } = ideasSchema.parse(raw);
    const terms = words(q);
    const all = [...this.catalog().values()];
    const order: Record<IdeaRef['kind'], number> = { learning: 0, point: 1, concept: 2, annotation: 3, thread: 4, passage: 5 };
    return all.map(idea => {
      const title = words(idea.title), body = words(idea.text);
      const inTitle = terms.filter(t => title.some(w => w.startsWith(t))).length;
      const matched = terms.every(t => title.some(w => w.startsWith(t)) || body.some(w => w.startsWith(t)));
      return { idea, matched, inTitle };
    }).filter(r => r.matched && r.idea.ref.kind !== 'passage')
      .sort((x, y) => y.inTitle - x.inTitle || order[x.idea.ref.kind] - order[y.idea.ref.kind] || y.idea.at.localeCompare(x.idea.at))
      .slice(0, limit).map(({ idea: { text: _text, at: _at, ...summary } }) => summary);
  }

  /** The tutor's connect_ideas tool. Queries return candidates to choose from; two refs make the link and open its question. */
  connectIdeas(raw: unknown): { result: unknown; promptId?: string } {
    const args = connectIdeasSchema.parse(raw);
    if ('query' in args.a || 'query' in args.b) {
      const candidates = (s: z.infer<typeof side>) => 'query' in s ? this.ideas({ q: s.query, limit: 6 }) : s.ref;
      return { result: { choose: 'Call connect_ideas again with the ref of each idea the learner means. Ask if it is unclear.', a: candidates(args.a), b: candidates(args.b) } };
    }
    const { connection } = this.create({ id: randomUUID(), a: args.a.ref, b: args.b.ref });
    return { promptId: connection.prompt.id, result: { connectionId: connection.id, question: connection.prompt.question,
      note: 'The link is saved and its question is shown to the learner as a card. Do not answer it for them; they explain the link in their own words.' } };
  }

  /** For the canvas: summaries of these ideas, keyed by refKey (gone ones omitted), and every undismissed link between two of them. */
  among(refs: IdeaRef[]): { ideas: Map<string, IdeaSummary>; connections: Connection[] } {
    const catalog = this.catalog();
    const ideas = new Map<string, IdeaSummary>();
    for (const ref of refs) {
      const found = catalog.get(refKey(ref)) ?? this.passageIdea(ref);
      if (!found) continue;
      const { text: _text, at: _at, ...summary } = found;
      ideas.set(refKey(ref), summary);
    }
    const connections = this.store.connections().filter(c => c.status !== 'dismissed' && ideas.has(refKey(c.a)) && ideas.has(refKey(c.b)));
    return { ideas, connections };
  }

  /** Edges between map ideas (concepts): a learning or point is drawn at its learning's first concept on the map. */
  withLinks(map: PracticeMap): PracticeMap {
    const learningOf = new Map(this.library.readConcepts().flatMap(c => c.learningId ? [[c.id, c.learningId] as const] : []));
    const ideas: MapIdea[] = map.ideas.map(idea => idea.learningId || !learningOf.has(idea.id) ? idea : { ...idea, learningId: learningOf.get(idea.id) });
    const ids = new Set(ideas.map(i => i.id));
    const dotOf = (ref: IdeaRef) => {
      if (ref.kind === 'concept') return ids.has(ref.id) ? ref.id : undefined;
      const learningId = ref.kind === 'learning' ? ref.id : ref.kind === 'point' ? ref.learningId : undefined;
      return learningId ? ideas.find(i => i.learningId === learningId)?.id : undefined;
    };
    const seen = new Set<string>();
    const links: MapLink[] = [];
    for (const c of this.store.connections()) {
      if (c.status === 'dismissed') continue;
      const a = dotOf(c.a), b = dotOf(c.b);
      const key = a && b && [a, b].sort().join('|');
      if (!key || a === b || seen.has(key)) continue;
      seen.add(key);
      links.push({ id: c.id, a: a!, b: b!, status: c.status === 'confirmed' ? 'confirmed' : 'suggested' });
    }
    return { ...map, ideas, links };
  }

  /** Concepts on the other end of a confirmed link from any of these concepts (one hop); the given ones are left out. */
  linkedConcepts(conceptIds: Iterable<string>): Set<string> {
    const wanted = new Set(conceptIds);
    const byLearning = new Map<string, string[]>();
    for (const concept of this.library.readConcepts({ status: 'active' })) if (concept.learningId) byLearning.set(concept.learningId, [...byLearning.get(concept.learningId) ?? [], concept.id]);
    const conceptsOf = (ref: IdeaRef) => ref.kind === 'concept' ? [ref.id] : ref.kind === 'learning' ? byLearning.get(ref.id) ?? [] : ref.kind === 'point' ? byLearning.get(ref.learningId) ?? [] : [];
    const linked = new Set<string>();
    for (const connection of this.store.connections()) {
      if (connection.status !== 'confirmed') continue;
      const [a, b] = [conceptsOf(connection.a), conceptsOf(connection.b)];
      if (a.some(id => wanted.has(id))) b.forEach(id => linked.add(id));
      if (b.some(id => wanted.has(id))) a.forEach(id => linked.add(id));
    }
    for (const id of wanted) linked.delete(id);
    return linked;
  }

  /** Learnings on the other end of a confirmed link from any of these learnings (one hop), each with the learning it was reached from and the learner's note. */
  linkedLearnings(learningIds: string[]): { learningId: string; from: string; note?: string }[] {
    const wanted = new Set(learningIds);
    const learningOfConcept = new Map(this.library.readConcepts().flatMap(c => c.learningId ? [[c.id, c.learningId] as const] : []));
    const learningOf = (ref: IdeaRef) => ref.kind === 'learning' ? ref.id : ref.kind === 'point' ? ref.learningId : ref.kind === 'concept' ? learningOfConcept.get(ref.id) : undefined;
    const found = new Map<string, { learningId: string; from: string; note?: string }>();
    for (const connection of this.store.connections()) {
      if (connection.status !== 'confirmed') continue;
      const [a, b] = [learningOf(connection.a), learningOf(connection.b)];
      for (const [from, to] of [[a, b], [b, a]]) {
        if (!from || !to || !wanted.has(from) || wanted.has(to) || found.has(to)) continue;
        found.set(to, { learningId: to, from, ...(connection.note ? { note: connection.note } : {}) });
      }
    }
    return [...found.values()];
  }

  private async suggest(learningId: string) {
    if (this.stopped || this.store.checked(learningId)) return;
    const learning = this.learnings.readLearnings().find(l => l.id === learningId);
    if (learning?.status !== 'ready') return;
    if (!this.options.search || !this.options.ai) return;
    const nameable = this.options.nameable;
    if (nameable && !nameable([learning.id]).has(learning.id)) return;
    const ideas = this.catalog();
    const own = ideas.get(refKey({ kind: 'learning', id: learning.id }));
    if (!own) return;
    const taken = new Set(this.store.connections().map(c => pairKey(c.a, c.b)));
    const queries: { ref: IdeaRef; text: string }[] = [
      { ref: own.ref, text: `${learning.title}. ${learning.summary}` },
      ...learning.points.map(p => ({ ref: { kind: 'point', learningId: learning.id, id: p.id } as IdeaRef, text: p.text })),
    ];
    const tags = new Set(learning.tags ?? []);
    const others = new Map(this.learnings.readLearnings().map(l => [l.id, l]));
    const elsewhere = (other: Idea) => other.workspaceId !== own.workspaceId || other.courseId !== own.courseId;
    const searches = queries.map(query => ({ query, filter: {} as { tag?: string } }));
    for (const tag of tags) searches.push({ query: queries[0], filter: { tag } });
    const best = new Map<string, { from: Idea; to: Idea; score: number; tagged: boolean }>();
    let heldBack = false;
    for (const { query, filter } of searches) {
      const hits = await this.options.search.search({ q: query.text.slice(0, 2000), kinds: ['learning', 'point'], limit: 8, ...filter })
        .then(result => result.hits, error => { if (filter.tag) return []; throw error; });
      for (const hit of hits) {
        if (!hit.learningId || hit.learningId === learning.id || hit.documentId === learning.documentId) continue;
        if (nameable && !nameable([hit.learningId]).has(hit.learningId)) { heldBack = true; continue; }
        const to = this.ideaOfHit(hit, ideas);
        const from = ideas.get(refKey(query.ref));
        if (!to || !from || taken.has(pairKey(from.ref, to.ref))) continue;
        const tagged = elsewhere(to) && (others.get(hit.learningId)?.tags ?? []).some(tag => tags.has(tag));
        if (hit.score < (tagged ? TAGGED_THRESHOLD : this.threshold)) continue;
        const previous = best.get(hit.learningId);
        if (!previous || previous.score < hit.score) best.set(hit.learningId, { from, to, score: hit.score, tagged });
      }
    }
    const candidates = [...best.values()].sort((x, y) => Number(y.tagged) - Number(x.tagged) || y.score - x.score).slice(0, MAX_CANDIDATES);
    if (candidates.length) {
      const documents = new Map(this.library.readLibrary().documents.map(d => [d.id, d.title]));
      const asked: LinkCandidate[] = candidates.map((c, i) => ({ key: String(i), idea: c.from.text, other: c.to.text, otherSource: documents.get(c.to.documentId ?? '') ?? '' }));
      const verdicts = await this.options.ai.checkLinks(asked);
      const chosen = candidates.map((c, i) => ({ c, verdict: verdicts.find(v => v.key === String(i)) })).find(({ verdict }) => verdict?.real);
      if (chosen && !this.stopped) {
        const { c, verdict } = chosen;
        const source = documents.get(c.to.documentId ?? '');
        const question = `How does “${this.label(c.from)}” relate to “${this.label(c.to)}”${source ? ` from ${source}` : ''}?`;
        const prompt = this.store.transaction(() => {
          if (this.store.checked(learning.id)) return undefined;
          const connection: Connection = { id: randomUUID(), a: c.from.ref, b: c.to.ref, source: 'suggested', status: 'suggested', suggestion: clip(verdict!.suggestion, 400), createdAt: now() };
          const prompt: ConnectionPrompt = { id: randomUUID(), connectionId: connection.id, question, status: 'open', createdAt: now() };
          this.store.putConnection(connection);
          this.store.putPrompt(prompt);
          this.store.markChecked(learning.id);
          return prompt;
        });
        if (prompt) await this.options.announce?.(prompt);
        return;
      }
    }
    if (!heldBack) this.store.markChecked(learning.id);
  }

  private ideaOfHit(hit: SearchHit, ideas: Map<string, Idea>): Idea | undefined {
    if (hit.kind === 'point') {
      const learning = this.learnings.readLearnings().find(l => l.id === hit.learningId);
      const text = hit.text.trim();
      const point = learning?.points.find(p => text === p.text.trim() || text.startsWith(p.text.trim()));
      if (point) return ideas.get(refKey({ kind: 'point', learningId: hit.learningId!, id: point.id }));
    }
    return ideas.get(refKey({ kind: 'learning', id: hit.learningId! }));
  }

  private label(idea: Idea) {
    if (idea.ref.kind === 'point' && idea.title.length > QUESTION_LABEL) {
      const learning = this.learnings.readLearnings().find(l => l.id === (idea.ref as { learningId: string }).learningId);
      if (learning) return learning.title;
    }
    return clip(idea.ref.kind === 'learning' ? idea.text.split('\n')[0] : idea.title, QUESTION_LABEL);
  }

  private passageIdea(ref: IdeaRef): Idea | undefined {
    if (ref.kind !== 'passage') return undefined;
    const document = this.library.readLibrary().documents.find(d => d.id === ref.documentId);
    if (!document || ref.page > Math.max(document.pageCount, 1)) return undefined;
    return { ref, title: clip(ref.quote, 200), courseId: document.courseId, ...(document.workspaceId ? { workspaceId: document.workspaceId } : {}), documentId: document.id,
      page: ref.page, text: ref.quote, at: now() };
  }

  private promptFor(connection: Connection, question: string): ConnectionPrompt {
    const open = this.store.promptsFor(connection.id).find(p => p.status === 'open' || p.status === 'revealed');
    if (open) return open;
    const prompt: ConnectionPrompt = { id: randomUUID(), connectionId: connection.id, question, status: 'open', createdAt: now() };
    this.store.putPrompt(prompt);
    return prompt;
  }

  private touches(ref: IdeaRef, kind: IdeaRef['kind'], ideaId: string) {
    if (ref.kind === 'point' && kind === 'learning') return ref.learningId === ideaId;
    if (ref.kind !== kind) return false;
    return ref.kind === 'passage' ? refKey(ref) === ideaId : ref.id === ideaId;
  }

  private publicConnection(connection: Connection): Connection {
    if (connection.status !== 'suggested' || !connection.suggestion) return connection;
    if (this.store.promptsFor(connection.id).some(p => p.status === 'revealed')) return connection;
    const { suggestion: _hidden, ...rest } = connection;
    return rest;
  }

  private assertAnswerable(prompt: ConnectionPrompt) {
    if (prompt.status === 'dismissed') throw new ConnectionsError(409, 'This question was dismissed.');
    if (this.find(prompt.connectionId).status === 'dismissed') throw new ConnectionsError(409, 'This link was dismissed.');
  }

  private find(connectionId: string): Connection {
    const connection = this.store.connection(connectionId);
    if (!connection) throw new ConnectionsError(404, 'Connection not found.');
    return connection;
  }

  private findPrompt(promptId: string): ConnectionPrompt {
    const prompt = this.store.prompt(promptId);
    if (!prompt) throw new ConnectionsError(404, 'Question not found.');
    return prompt;
  }

  /** Every idea that can be linked, keyed by refKey. Passages are included only when a connection names them. */
  private catalog(): Map<string, Idea> {
    const { courses: _courses, documents } = this.library.readLibrary();
    const byId = new Map(documents.map(d => [d.id, d]));
    const placement = (documentId?: string) => {
      const document = documentId ? byId.get(documentId) : undefined;
      return document ? { courseId: document.courseId, ...(document.workspaceId ? { workspaceId: document.workspaceId } : {}), documentId: document.id } : {};
    };
    const ideas = new Map<string, Idea>();
    const add = (idea: Idea) => ideas.set(refKey(idea.ref), idea);
    for (const learning of this.learnings.readLearnings()) {
      if (learning.status !== 'ready' || !byId.has(learning.documentId)) continue;
      add({ ref: { kind: 'learning', id: learning.id }, title: `Learning ${learning.number} · ${learning.title}`, ...placement(learning.documentId), page: learning.fromPage,
        text: `${learning.title}\n${learning.summary}`, at: learning.updatedAt });
      for (const point of learning.points) add({ ref: { kind: 'point', learningId: learning.id, id: point.id }, title: point.text, ...placement(learning.documentId), page: point.page,
        text: `${point.text}\n${learning.title}`, at: learning.updatedAt });
    }
    for (const concept of this.library.readConcepts({ status: 'active' }))
      add({ ref: { kind: 'concept', id: concept.id }, title: concept.title, ...placement(concept.documentId), courseId: concept.courseId, text: concept.title, at: concept.createdAt });
    for (const document of documents) for (const annotation of this.library.readAnnotations(document.id)) {
      const words = annotation.text?.trim() || annotation.quote?.trim();
      if (!words) continue;
      add({ ref: { kind: 'annotation', documentId: document.id, id: annotation.id }, title: clip(words, 200), ...placement(document.id), page: annotation.page,
        text: [annotation.text, annotation.quote].filter(Boolean).join('\n'), at: annotation.updatedAt });
    }
    for (const thread of this.options.threads?.() ?? []) if (byId.has(thread.documentId))
      add({ ref: { kind: 'thread', documentId: thread.documentId, id: thread.id }, title: clip(thread.quote, 200), ...placement(thread.documentId), page: thread.page,
        text: thread.quote, at: thread.updatedAt });
    for (const connection of this.store.connections()) for (const ref of [connection.a, connection.b]) {
      if (ref.kind !== 'passage' || !byId.has(ref.documentId)) continue;
      add({ ref, title: clip(ref.quote, 200), ...placement(ref.documentId), page: ref.page, text: ref.quote, at: connection.createdAt });
    }
    return ideas;
  }
}
