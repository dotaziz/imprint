import type { ChunkKind } from '../shared/search.js';
import { createHash } from 'node:crypto';
import { z } from 'zod';
import type { AskedItem, AttemptRevision, AttemptView, Citation, SayBack, FreeRecall, Grade, IdeaState, PracticeAttempt, PracticeConcept, PracticeItem, PracticeMap, PracticeOverview, PublicItem, ReviewIdea, ReviewIdeas, SessionPlan, SessionView, WeeklyEntry,
  Dispute, DisputeTurn, Solution, UndecidedCard, WorkingCheck } from '../shared/practice.js';
import { UNSORTED_AREA_ID, type LibraryMark } from '../shared/library.js';
import * as spacing from '../shared/spacing.js';
import * as builder from '../shared/session-builder.js';
import type { GeneratedItem, GradeResult, LibraryAI, LibraryStore } from './library-contracts.js';
import { safeLearningFailure } from './learning-service.js';
import { LibraryAIError, maxConceptsPerMark } from './library-ai.js';
import type { ItemGrounding, LibraryPractice, PracticeSource } from './library-service.js';
import { normalizeTags, type Connection, type IdeaRef } from '../shared/learnings.js';
import { locateQuote, quoteInText } from './quote.js';
import { answersOnItsOwn, blockResultSchema, publicBlock, resultFits, type BlockSpec } from '../shared/blocks.js';
import type { Recording } from '../shared/answers.js';
import { MAX_CHAT_PHOTOS, photoLimitError } from '../shared/photos.js';
import { learningModeFor, type LearningMode, type Preferences } from '../shared/preferences.js';
import { safeClue, type CluesAI } from './clues-ai.js';
import type { SayBackAI } from './say-back-ai.js';
import type { Exercise, Verdict, VerifyAI } from './verify-ai.js';

export class PracticeError extends Error { constructor(public status: number, message: string) { super(message); } }

export type PracticeEngine = Pick<typeof spacing, 'localDay' | 'addDays' | 'initialSchedule' | 'foldAttempts' | 'isDue'> & Pick<typeof builder, 'buildSession' | 'chooseItem'>;
export interface PracticeOptions {
  engine?: PracticeEngine; clock?: () => Date;
  /** The indexed chunks linked to a learning. */
  learningChunkIds?: (learningId: string) => string[];
  /** Adds the links between the map's ideas. */
  withLinks?: (map: PracticeMap) => PracticeMap;
  /** A passage thread's anchor, for links that name one. */
  thread?: (id: string) => { documentId: string; page: number; quote: string } | undefined;
  /** A saved spoken answer, for its transcript. */
  recording?: (id: string) => Recording | undefined;
  /** Passages from the learner's own materials to grade an answer against: the item's chunks plus a search on the answer. */
  sources?: (item: PracticeItem, prompt: string, answerText?: string) => Promise<GradingSource[]>;
  /** A review session has every question answered and graded: one line for the conversation, in the workspace for a mark's first questions. */
  finished?: (receipt: { sessionId: string; text: string; workspaceId?: string }) => void;
  /** Concepts the learner linked to any of these, across workspaces and areas. */
  linked?: (conceptIds: string[]) => Set<string>;
  /** The schedule choice and longest gaps, general and per workspace; without a recorded choice, existing learners keep The book. */
  preferences?: () => Preferences | undefined;
  /** The learner's usual sitting, in minutes (003). */
  usualMinutes?: () => number | undefined;
  clues?: CluesAI | null;
  sayBack?: SayBackAI | null;
  /** Independent solvers and a judge that check Imprint's own working (item.unverified). */
  verify?: VerifyAI | null;
}
export interface GradingSource { text: string; fromPage: number; toPage: number; id?: string; documentTitle?: string; kind?: ChunkKind }
/** A pretest asks about the section ahead; at most three questions, one per idea, so the same question comes back after the mark. */
export interface PretestInput { id: string; sessionId: string; courseId: string; documentId: string; timeZone: string; items: GeneratedItem[]; citations: Citation[] }
type ResolvedIdea = { title: string; sourceText: string; conceptId?: string; chunkIds: string[]; citation?: Citation };

const hash = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const stableId = (...parts: string[]) => {
  const h = hash(parts);
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20, 32)}`;
};
export const variantId = (conceptId: string, key: string) => stableId('variant', conceptId, key);
const dayNumber = (day: string) => Date.UTC(+day.slice(0, 4), +day.slice(5, 7) - 1, +day.slice(8, 10)) / 86_400_000;
const normalise = (text: string) => text.replace(/\s+/g, ' ').trim().toLowerCase();
const effective = (a: PracticeAttempt): Grade | undefined => a.override?.grade ?? a.grade;
/** Again: a miss, "Don't know", a partial missing a core piece, or anything after a clue (001 R20). */
const again = (a: PracticeAttempt) => spacing.effectiveGrade(a) === 'wrong';
/** A pending re-grade still counts with the grade it had; the same-sitting retry never counts. */
const scoredLog = (log: PracticeAttempt[]) => log.flatMap(a => a.retryOf ? [] : a.status === 'complete' ? [a] : a.status === 'pending' && a.argument ? [{ ...a, status: 'complete' as const }] : []);
const blank = (a: Pick<PracticeAttempt, 'answerText' | 'snapshotIds' | 'blockResult' | 'recordingIds'>) => !a.answerText?.trim() && !a.snapshotIds.length && !a.recordingIds?.length && !answersOnItsOwn(a.blockResult);
const byCreated = <T extends { createdAt: string }>(a: T, b: T) => a.createdAt.localeCompare(b.createdAt);
const inLogOrder = (a: PracticeAttempt, b: PracticeAttempt) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id);
const MAX_SECTION = 60_000;
const VARIANT_REQUEST = 'The learner has met this question before and could answer from the wording alone. Ask about the same idea in a new way: another angle, example or situation; for a problem, a new problem of the same type. Keep the same form.';
/** Varied practice: the same idea comes back through another kind of block, or a plain question after one. */
const variantBlockRequest = (previous?: BlockSpec) => previous
  ? ` Last time it came with a ${previous.kind} block: pose it through another kind of block that fits the idea, or with none.`
  : ' If a block would show the idea from a new side, attach one.';
const TYPED_BATCH = 5;
/** Model calls grading at the same time. Typed and spoken answers share one call; each answer with photos gets its own. */
const MAX_GRADERS = 3;
const MAX_DISPUTE_TURNS = 3;
const MAX_CHECKS = 50;
const CHECK_FAILED = 'Imprint could not check its working. It will try again.';
const GRADE_FAILED = 'Grading failed. Your answer is saved; retry to grade it.';
const NOTHING_HEARD = 'Nothing was heard. Record again a little closer to the microphone.';
const retryRequest = (missing: string[]) => `The learner just missed this question${missing.length ? `, leaving out: ${missing.join('; ')}` : ''}. Ask one different question on the same idea, aimed at ${missing.length ? 'what was left out' : 'its core'}, in new wording. Keep the same form.`;

const timeZone = z.string().min(1).max(100).refine(tz => { try { new Intl.DateTimeFormat('en', { timeZone: tz }); return true; } catch { return false; } }, 'Unknown time zone.');
const image = z.string().regex(/^data:image\/(jpeg|png|webp);base64,/).max(7_000_000);
const images = z.array(image).max(MAX_CHAT_PHOTOS).optional();
const grade = z.enum(['right', 'partial', 'wrong']);
/** A learner-asked tag session tops up with ideas not yet due, answered as early reviews. */
const TAG_SESSION_SIZE = 10;
const tagSchema = z.string().trim().min(1).max(40);
const sessionSchema = z.object({ id: z.string().uuid(), courseId: z.string().min(1).optional(), tag: tagSchema.optional(), conceptIds: z.array(z.string().min(1).max(120)).min(1).max(50).optional(), minutes: z.number().int().min(5).max(180).optional(), timeZone, kind: z.enum(['practice', 'weekly', 'pretest']) }).strict();
const attemptSchema = z.object({
  id: z.string().uuid(), itemId: z.string().min(1), sessionId: z.string().min(1).optional(),
  kind: z.enum(['markRecall', 'scheduled', 'early', 'relearn', 'weekly', 'pretest']), confidence: z.enum(['sure', 'unsure', 'guess', 'dont_know']),
  prompt: z.string().max(4_000).optional(), retryOf: z.string().uuid().optional(),
  answerText: z.string().max(20_000).optional(), images, earlierPages: images, recordingIds: z.array(z.string().uuid()).max(4).optional(), hintUsed: z.boolean(), clueLevel: z.number().int().min(1).max(3).optional(), durationMs: z.number().int().min(0).max(86_400_000), timeZone,
  block: blockResultSchema.optional(),
}).strict();
const recordingIds = z.array(z.string().uuid()).max(4).optional();
const pagesSchema = z.object({ images, recordingIds }).strict().refine(p => p.images?.length || p.recordingIds?.length, 'Photograph or record your answer again.');
const sayBackSchema = z.object({ answerText: z.string().max(20_000).optional(), images, recordingIds }).strict()
  .refine(s => s.answerText?.trim() || s.images?.length || s.recordingIds?.length, 'Say it, write it or photograph it.');
const disputeSchema = z.object({ argument: z.string().trim().max(2_000).optional(), images, recordingIds }).strict();
const clueSchema = z.object({ level: z.number().int().min(1).max(3), sessionId: z.string().min(1).max(100).optional() }).strict();
const disagreeSchema = z.object({ argument: z.string().trim().min(1).max(1_000) }).strict();
const overrideSchema = z.object({ grade, reason: z.string().trim().max(1_000) }).strict();
const patchSchema = z.object({ prompt: z.string().trim().min(1).max(4_000).optional(), reference: z.string().trim().min(1).max(10_000).optional() }).strict()
  .refine(p => p.prompt !== undefined || p.reference !== undefined, 'Change the question or its answer.');
const regenerateSchema = z.object({ complaint: z.string().trim().min(1).max(1_000) }).strict();
const suspendSchema = z.object({ reason: z.enum(['not_important', 'bad_question', 'source_removed', 'course_paused']) }).strict();
const freeRecallSchema = z.object({ id: z.string().uuid(), markId: z.string().min(1).optional(), courseId: z.string().min(1), minimumMinutes: z.union([z.literal(0), z.literal(10)]), answerText: z.string().max(40_000).optional(), images }).strict();
const paragraphSchema = z.object({ answer: z.string().trim().max(10_000).optional(), images, timeZone: timeZone.optional() }).strict()
  .refine(p => p.answer || p.images?.length, 'Write, photograph or say your paragraph.');
const sheetSchema = z.object({ text: z.string().max(20_000).optional(), images, timeZone: timeZone.optional() }).strict()
  .refine(s => s.text?.trim() || s.images?.length, 'Add a photo or type your sheet.');

export class PracticeService implements LibraryPractice {
  private tail: Promise<void> = Promise.resolve();
  /** Grading runs beside the main queue, several answers at once, so a sitting's grades never wait for each other or for other AI work. */
  private gradeQueue = new Set<string>();
  private gradingScheduled = false;
  private gradeJobs = new Set<Promise<void>>();
  private gradersBusy = 0;
  private gradingTyped = false;
  private running = new Set<string>();
  private stopped = false;
  private readonly engine: PracticeEngine;
  private readonly clock: () => Date;
  private readonly learningChunkIds: (learningId: string) => string[];
  private readonly withLinks: (map: PracticeMap) => PracticeMap;
  private readonly thread: NonNullable<PracticeOptions['thread']>;
  private readonly recording: NonNullable<PracticeOptions['recording']>;
  private readonly sources: NonNullable<PracticeOptions['sources']>;
  private readonly linked: NonNullable<PracticeOptions['linked']>;
  private readonly finished: NonNullable<PracticeOptions['finished']>;
  private readonly preferences: NonNullable<PracticeOptions['preferences']>;
  private readonly usualMinutes: NonNullable<PracticeOptions['usualMinutes']>;
  private readonly cluesAI: CluesAI | null;
  private readonly sayBackAI: SayBackAI | null;
  private readonly verify: VerifyAI | null;
  /** Checks of Imprint's working run on their own queue, so grading never waits for them. */
  private checkTail: Promise<void> = Promise.resolve();
  /** The strongest clue shown per session and question, until the answer is committed. */
  private cluesShown = new Map<string, number>();
  private clueCalls = new Map<string, Promise<(string | null)[]>>();

  constructor(readonly store: LibraryStore, readonly ai: LibraryAI | null, options: PracticeOptions = {}) {
    this.engine = options.engine ?? { ...spacing, ...builder };
    this.clock = options.clock ?? (() => new Date());
    this.learningChunkIds = options.learningChunkIds ?? (() => []);
    this.withLinks = options.withLinks ?? (map => map);
    this.thread = options.thread ?? (() => undefined);
    this.recording = options.recording ?? (() => undefined);
    this.sources = options.sources ?? (async () => []);
    this.linked = options.linked ?? (() => new Set());
    this.finished = options.finished ?? (() => undefined);
    this.preferences = options.preferences ?? (() => undefined);
    this.usualMinutes = options.usualMinutes ?? (() => undefined);
    this.cluesAI = options.clues ?? null;
    this.sayBackAI = options.sayBack ?? null;
    this.verify = options.verify ?? null;
  }

  stop() { this.stopped = true; }
  async settle() {
    let tail, checks;
    do { tail = this.tail; checks = this.checkTail; await Promise.all([tail, checks, ...this.gradeJobs]); } while (tail !== this.tail || checks !== this.checkTail || this.gradeJobs.size);
  }

  async recover() {
    const interrupted = this.store.readAttempts({}).filter(a => a.status === 'pending');
    const recalls = this.store.readFreeRecalls({ status: 'pending' }).filter(r => !blank(r));
    this.store.update(tx => {
      for (const a of interrupted) tx.putAttempt({ ...a, status: 'failed', error: 'Grading was interrupted. Your answer is saved.' });
      for (const r of recalls) tx.putFreeRecall({ ...r, status: 'failed' });
    });
    for (const a of interrupted) await this.retryAttempt(a.id);
    for (const r of recalls) { this.store.update(tx => tx.putFreeRecall({ ...this.store.readFreeRecall(r.id)!, status: 'pending' })); this.enqueueFreeRecall(r.id); }
    for (const a of this.store.readAttempts({}).filter(a => a.sayBack?.status === 'pending')) this.enqueueSayBack(a.id);
    this.queueChecks(this.store.readItems(this.store.readConcepts().map(c => c.id)), true);
    for (const a of this.store.readAttempts({}).filter(a => a.dispute?.status === 'pending')) this.enqueueDispute(a.id);
  }

  // Sessions

  async overview(tz: string): Promise<PracticeOverview> {
    const today = this.today(timeZone.parse(tz));
    const concepts = this.store.readConcepts();
    const active = concepts.filter(c => c.status === 'active');
    const due = active.filter(c => this.engine.isDue(c.schedule, today));
    const upcoming = active.filter(c => !this.engine.isDue(c.schedule, today)).map(c => c.schedule.dueDay).sort();
    const courseOf = new Map(concepts.map(c => [c.id, c.courseId]));
    const delayed = this.store.readAttempts({ sinceDay: `${today.slice(0, 7)}-01` }).filter(a => a.status === 'complete' && effective(a) && (a.elapsedDays ?? 0) >= 1);
    const library = this.store.readLibrary();
    const weekOf = this.weekOf(today);
    const weekAttempts = this.store.readAttempts({ sinceDay: weekOf });
    const weekly = library.courses.flatMap(course => {
      const marked = library.documents.some(d => d.courseId === course.id && this.store.readMarks(d.id).some(m => this.engine.localDay(m.createdAt, m.timeZone) >= weekOf));
      if (!marked && !weekAttempts.some(a => courseOf.get(a.conceptId) === course.id)) return [];
      const entry = this.store.readWeekly(course.id, weekOf) ?? { id: stableId('weekly', course.id, weekOf), courseId: course.id, weekOf };
      return entry.paragraph?.comment && entry.summarySheet?.missingLinks && entry.quizSessionId ? [] : [entry];
    });
    return {
      due: due.length, nextDueDay: due.length ? today : upcoming[0] ?? null,
      courses: library.courses.map(course => {
        const attempts = delayed.filter(a => courseOf.get(a.conceptId) === course.id);
        const courseDue = due.filter(c => c.courseId === course.id).length;
        const courseNext = courseDue ? today : active.filter(c => c.courseId === course.id).map(c => c.schedule.dueDay).sort()[0] ?? null;
        return { courseId: course.id, title: course.title, due: courseDue, nextDueDay: courseNext, delayedRecall: { right: attempts.filter(a => effective(a) === 'right').length, total: attempts.length } };
      }),
      weekly,
    };
  }

  async map(tz: string, tag?: string): Promise<PracticeMap> {
    const today = this.today(timeZone.parse(tz));
    const tagged = tag === undefined ? undefined : this.taggedLearnings(tagSchema.parse(tag));
    const concepts = this.store.readConcepts({ status: 'active' }).filter(c => !tagged || (c.learningId !== undefined && tagged.has(c.learningId)));
    return this.withLinks({ ideas: this.mapIdeas(concepts, today) });
  }

  /** Every idea under review with where it came from and its next due day, due first. */
  async ideas(tz: string): Promise<ReviewIdeas> {
    const today = this.today(timeZone.parse(tz));
    const concepts = this.store.readConcepts({ status: 'active' });
    const byId = new Map(concepts.map(c => [c.id, c]));
    const sections = new Map<string, Map<string, LibraryMark>>();
    const markOf = (documentId: string, markId: string) => {
      if (!sections.has(documentId)) sections.set(documentId, new Map(this.store.readMarks(documentId).map(m => [m.id, m])));
      return sections.get(documentId)!.get(markId);
    };
    const citedPages = new Map<string, number[]>();
    for (const item of this.store.readItems(concepts.map(c => c.id))) if (item.citation.page !== undefined) citedPages.set(item.conceptId, [...citedPages.get(item.conceptId) ?? [], item.citation.page]);
    const ideas = this.mapIdeas(concepts, today).map((idea): ReviewIdea => {
      const concept = byId.get(idea.id)!;
      const mark = concept.documentId && concept.markId ? markOf(concept.documentId, concept.markId) : undefined;
      const cited = citedPages.get(concept.id);
      const pages = mark ? { from: mark.section.fromPage, to: mark.section.toPage } : cited ? { from: Math.min(...cited), to: Math.max(...cited) } : undefined;
      return { ...idea, dueDay: concept.schedule.dueDay, ...(pages ? { pages } : {}) };
    });
    return { today, ideas: ideas.sort((a, b) => Number(b.state === 'due') - Number(a.state === 'due') || a.dueDay.localeCompare(b.dueDay) || a.createdDay.localeCompare(b.createdDay)) };
  }

  private mapIdeas(concepts: PracticeConcept[], today: string): PracticeMap['ideas'] {
    const documents = new Map(this.store.readLibrary().documents.map(d => [d.id, d]));
    const logs = new Map<string, PracticeAttempt[]>();
    for (const a of this.store.readAttempts({}).sort(inLogOrder)) logs.set(a.conceptId, [...logs.get(a.conceptId) ?? [], a]);
    return concepts.map(concept => {
      const createdDay = this.createdDay(concept);
      const state: IdeaState = this.engine.isDue(concept.schedule, today) ? 'due' : rememberedLater(logs.get(concept.id) ?? [], createdDay) ? 'remembered' : 'learned';
      const workspaceId = concept.documentId ? documents.get(concept.documentId)?.workspaceId : undefined;
      return { id: concept.id, courseId: concept.courseId, ...(workspaceId ? { workspaceId } : {}), ...(concept.documentId ? { documentId: concept.documentId } : {}), ...(concept.learningId ? { learningId: concept.learningId } : {}),
        ...(state === 'due' ? {} : { title: concept.title }), state, createdDay };
    });
  }

  async createSession(raw: unknown): Promise<SessionView> {
    const request = sessionSchema.parse(raw);
    const existing = this.store.readSession(request.id);
    if (existing) {
      if (existing.kind !== request.kind || existing.courseId !== request.courseId) throw new PracticeError(409, 'This session ID belongs to a different request.');
      return this.sessionView(existing);
    }
    if (request.kind === 'pretest') throw new PracticeError(404, 'Session not found.');
    if (request.courseId && !this.store.readLibrary().courses.some(c => c.id === request.courseId)) throw new PracticeError(404, 'Course not found.');
    const today = this.today(request.timeZone);
    const plan: SessionPlan = request.kind === 'weekly'
      ? { id: request.id, createdAt: this.now(), day: today, ...(request.courseId ? { courseId: request.courseId } : {}), minutes: request.minutes ?? 15, kind: 'weekly', itemIds: this.weeklyQuiz(today, request.courseId), blockSize: 10 }
      : { id: request.id, createdAt: this.now(), day: today, ...(request.courseId ? { courseId: request.courseId } : {}), minutes: request.minutes ?? 25, kind: 'practice', itemIds: this.practiceItems(today, request.minutes ?? 25, request.courseId, request.tag, request.conceptIds), blockSize: 5 };
    this.store.update(tx => {
      tx.putSession(plan);
      if (plan.kind === 'weekly' && plan.courseId) {
        const weekOf = this.weekOf(today);
        tx.putWeekly({ ...(this.store.readWeekly(plan.courseId, weekOf) ?? { id: stableId('weekly', plan.courseId, weekOf), courseId: plan.courseId, weekOf }), quizSessionId: plan.id });
      }
    });
    return this.sessionView(plan);
  }

  async markSession(markId: string, tz: string): Promise<SessionView | null> {
    const today = this.today(timeZone.parse(tz));
    const { mark, courseId } = this.findMark(markId);
    if (mark.recall === 'pending' || mark.recall === 'generating') return null;
    if (mark.recall === 'failed') throw new PracticeError(409, mark.error ?? 'Question generation failed. Retry the mark.');
    const id = stableId('recall', markId);
    const section = { fromPage: mark.section.fromPage, toPage: mark.section.toPage };
    const existing = this.store.readSession(id);
    if (existing) return { ...this.sessionView(existing), section };
    const concepts = (mark.kind === 'reread' ? this.rereadConcepts(mark, courseId) : this.markConcepts(markId, courseId)).filter(c => c.status === 'active');
    const items = this.store.readItems(concepts.map(c => c.id));
    const extension = (c: PracticeConcept) => c.markId === markId ? undefined : items.find(i => i.conceptId === c.id && i.markId === markId)?.id;
    const itemIds = [...concepts].sort((a, b) => b.importance - a.importance || byCreated(a, b))
      .map(c => extension(c) ?? this.pretestedItem(c) ?? this.engine.chooseItem(c, items.filter(i => i.conceptId === c.id), this.store.readAttempts({ conceptId: c.id }), { mode: this.modeOf(c.documentId), today })?.id)
      .filter((itemId): itemId is string => Boolean(itemId));
    // The book's own exercises for this section come right after it, not one per idea over the following weeks.
    const chosen = new Set(itemIds);
    itemIds.push(...items.filter(i => i.bookExercise && i.markId === markId && !chosen.has(i.id)).sort((a, b) => (a.citation.page ?? 0) - (b.citation.page ?? 0)).map(i => i.id));
    const plan: SessionPlan = { id, createdAt: this.now(), day: today, courseId, minutes: 0, kind: 'recall', itemIds, blockSize: Math.max(itemIds.length, 1) };
    this.store.update(tx => tx.putSession(plan));
    return { ...this.sessionView(plan), section };
  }

  /** What a review started now would ask, across every area: the agent's next batch. */
  dueItems(tz: string, minutes = 25): { itemId: string; conceptId: string; courseId: string }[] {
    const itemIds = this.practiceItems(this.today(timeZone.parse(tz)), minutes);
    const concepts = new Map(this.store.readConcepts({ status: 'active' }).map(c => [c.id, c]));
    const items = new Map(this.store.readItems([...concepts.keys()]).map(i => [i.id, i]));
    return itemIds.flatMap(itemId => {
      const concept = concepts.get(items.get(itemId)?.conceptId ?? '');
      return concept ? [{ itemId, conceptId: concept.id, courseId: concept.courseId }] : [];
    });
  }

  /** A tag draws on every learning that carries it, across areas, alternating between sources so no book comes as a block.
   * A scoped session also mixes in due ideas the learner linked to it from other workspaces and areas.
   * Chosen ideas come as asked, with no links mixed in; those not yet due are answered as early reviews. */
  private practiceItems(today: string, minutes: number, courseId?: string, tag?: string, conceptIds?: string[]) {
    const tagged = tag === undefined ? undefined : this.taggedLearnings(tag);
    const chosenIdeas = conceptIds && new Set(conceptIds);
    const active = this.store.readConcepts({ status: 'active' });
    const concepts = active.filter(c => (!courseId || c.courseId === courseId) && (!tagged || (c.learningId !== undefined && tagged.has(c.learningId))) && (!chosenIdeas || chosenIdeas.has(c.id)));
    const scoped = !chosenIdeas && (courseId !== undefined || tagged !== undefined);
    const linked = scoped && concepts.length ? this.linked(concepts.map(c => c.id)) : new Set<string>();
    const pool = linked.size ? [...concepts, ...active.filter(c => linked.has(c.id) && !concepts.includes(c))] : concepts;
    const recentAttempts = this.store.readAttempts({ sinceDay: this.engine.addDays(today, -60) });
    const usualMinutes = this.usualMinutes();
    const itemIds = this.engine.buildSession({ concepts: pool, items: this.store.readItems(pool.map(c => c.id)), recentAttempts, today, minutes, learningMode: concept => this.modeOf(concept.documentId),
      ...(usualMinutes ? { usualMinutes } : {}), ...(courseId ? { courseId } : {}), ...(linked.size ? { linked } : {}) }).itemIds;
    if (!tagged && !chosenIdeas) return itemIds;
    const chosen = new Set(itemIds);
    const items = this.store.readItems(concepts.map(c => c.id));
    const conceptsInSession = new Set(items.filter(i => chosen.has(i.id)).map(i => i.conceptId));
    if (chosenIdeas) {
      for (const concept of [...concepts].sort((a, b) => a.schedule.dueDay.localeCompare(b.schedule.dueDay))) {
        if (conceptsInSession.has(concept.id)) continue;
        const item = this.engine.chooseItem(concept, items.filter(i => i.conceptId === concept.id), this.store.readAttempts({ conceptId: concept.id }), { mode: this.modeOf(concept.documentId), today });
        if (item) { itemIds.push(item.id); conceptsInSession.add(concept.id); }
      }
      return itemIds;
    }
    const seenToday = new Set(recentAttempts.filter(a => a.day === today).map(a => a.conceptId));
    const ahead = concepts.filter(c => !seenToday.has(c.id) && c.schedule.dueDay > today).sort((a, b) => a.schedule.dueDay.localeCompare(b.schedule.dueDay));
    for (const concept of ahead) {
      if (itemIds.length >= TAG_SESSION_SIZE) break;
      if (conceptsInSession.has(concept.id)) continue;
      const item = this.store.readItems([concept.id])[0];
      if (item) { itemIds.push(item.id); conceptsInSession.add(concept.id); }
    }
    return itemIds;
  }

  /** For "quiz me on <tag>": how many active ideas a tag review would draw on, or the tags in use when none carry it. */
  tagQuiz(tag: string): { tag: string; ideas: number } | { tags: string[] } {
    const wanted = normalizeTags([tagSchema.parse(tag)])[0];
    const tagged = this.taggedLearnings(wanted);
    const ideas = this.store.readConcepts({ status: 'active' }).filter(c => c.learningId !== undefined && tagged.has(c.learningId)).length;
    if (ideas) return { tag: wanted, ideas };
    const counts = new Map<string, number>();
    for (const learning of this.store.readLearnings()) for (const t of learning.tags) counts.set(t, (counts.get(t) ?? 0) + 1);
    return { tags: [...counts].sort((a, b) => b[1] - a[1]).slice(0, 20).map(([t]) => t) };
  }

  private taggedLearnings(tag: string) {
    const wanted = normalizeTags([tag])[0];
    return new Set(this.store.readLearnings().filter(l => l.tags.includes(wanted)).map(l => l.id));
  }

  private weeklyQuiz(today: string, courseId?: string) {
    const concepts = this.store.readConcepts({ ...(courseId ? { courseId } : {}), status: 'active' });
    const items = this.store.readItems(concepts.map(c => c.id));
    const since = this.engine.addDays(today, -6);
    const recent = concepts.filter(c => this.createdDay(c) >= since);
    const older = concepts.filter(c => !recent.includes(c));
    const pickedRecent = this.stratified(recent, 5, today);
    const pickedOlder = this.stratified(older, 10 - pickedRecent.length, today);
    const picked = [...pickedRecent, ...pickedOlder];
    if (picked.length < 10) picked.push(...this.stratified(recent.filter(c => !picked.includes(c)), 10 - picked.length, today));
    return picked.map(c => {
      const own = items.filter(i => i.conceptId === c.id);
      return (older.includes(c) && own.find(i => i.form === 'relate')) || this.engine.chooseItem(c, own, this.store.readAttempts({ conceptId: c.id }), { mode: this.modeOf(c.documentId), today });
    }).filter((i): i is PracticeItem => Boolean(i)).map(i => i.id);
  }

  private stratified(concepts: PracticeConcept[], count: number, today: string) {
    const weak = (c: PracticeConcept) => c.schedule.lapses * 2 + c.schedule.missStreak - c.schedule.box;
    const boxes = [0, 1, 2, 3, 4].map(box => concepts.filter(c => c.schedule.box === box)
      .sort((a, b) => weak(b) - weak(a) || hash([a.id, today]).localeCompare(hash([b.id, today]))));
    const picked: PracticeConcept[] = [];
    while (picked.length < count && boxes.some(b => b.length)) for (const box of boxes) if (box.length && picked.length < count) picked.push(box.shift()!);
    return picked;
  }

  /** The mark's own ideas, and earlier ideas this mark's generation extended. */
  private markConcepts(markId: string, courseId: string) {
    const course = this.store.readConcepts({ courseId });
    const extended = new Set(this.store.readItems(course.map(c => c.id)).filter(i => i.markId === markId).map(i => i.conceptId));
    return course.filter(c => c.markId === markId || extended.has(c.id));
  }

  private rereadConcepts(mark: LibraryMark, courseId: string) {
    const concepts = this.store.readConcepts({ courseId }).filter(c => c.documentId === mark.documentId);
    const items = this.store.readItems(concepts.map(c => c.id));
    const inRange = new Set(items.filter(i => i.citation.page !== undefined && i.citation.page >= mark.section.fromPage && i.citation.page <= mark.section.toPage).map(i => i.conceptId));
    return concepts.filter(c => inRange.has(c.id));
  }

  private sessionView(plan: SessionPlan): SessionView {
    const items = new Map(this.store.readItemsById(plan.itemIds).map(i => [i.id, i]));
    const concepts = new Map(this.store.readConcepts({ ids: [...new Set([...items.values()].map(i => i.conceptId))] }).map(c => [c.id, c]));
    const courses = new Map(this.store.readLibrary().courses.map(c => [c.id, c.title]));
    return { ...plan, items: plan.itemIds.flatMap(id => {
      const item = items.get(id); const concept = item && concepts.get(item.conceptId);
      return item && concept ? [publicItem(item, concept, courses.get(concept.courseId) ?? '')] : [];
    }) };
  }

  // Items from generation

  /** Idempotent per mark: a retried generation never adds a second set. */
  async addGeneratedItems(markId: string, courseId: string, documentId: string, generated: GeneratedItem[], citations: Citation[], grounding?: ItemGrounding) {
    this.adoptPretests(markId, documentId, grounding?.learningId);
    const existing = this.markConcepts(markId, courseId);
    const items = this.store.readItems(existing.map(c => c.id));
    if (existing.some(c => c.sourceKind === 'mark' && c.sourceId === markId) || items.some(i => i.markId === markId)) return { concepts: existing, items };
    return this.insertGenerated(markId, courseId, documentId, generated, citations, grounding);
  }

  /** Pretest questions wait, set aside, until their section is marked; this session asks them now. Idempotent per pretest. */
  addPretest(input: PretestInput): SessionPlan {
    const existing = this.store.readSession(input.sessionId);
    if (existing) return existing;
    const createdAt = this.now();
    const day = this.engine.localDay(createdAt, input.timeZone);
    const concepts = new Map<string, PracticeConcept>();
    const items: PracticeItem[] = [];
    input.items.forEach((g, index) => {
      const conceptId = stableId('pretest', input.id, normalise(g.conceptTitle));
      if (concepts.has(conceptId) || !input.citations[index]) return;
      concepts.set(conceptId, { id: conceptId, courseId: input.courseId, title: g.conceptTitle, ...(g.typeKey ? { typeKey: g.typeKey } : {}), ...(g.typeKey && g.typeName ? { typeName: g.typeName } : {}),
        sourceKind: 'pretest', sourceId: input.id, documentId: input.documentId, importance: g.importance, association: g.association, grasped: false,
        status: 'suspended', suspendReason: 'unread', schedule: this.engine.initialSchedule(day), createdAt, createdDay: day });
      items.push({ id: stableId('pretest-item', input.id, String(index)), conceptId, form: g.form, phrasings: g.phrasings, reference: g.reference, sourceQuote: g.sourceQuote,
        citation: input.citations[index], revision: 1, learningMode: this.modeOf(input.documentId), ...(g.form === 'problem' ? { unverified: true } : {}), ...(g.block ? { block: g.block } : {}) });
    });
    const plan: SessionPlan = { id: input.sessionId, createdAt, day, courseId: input.courseId, minutes: 0, kind: 'pretest', itemIds: items.map(i => i.id), blockSize: Math.max(items.length, 1) };
    this.store.update(tx => { for (const c of concepts.values()) tx.putConcept(c); for (const i of items) tx.putItem(i); tx.putSession(plan); });
    this.queueChecks(items);
    for (const mark of this.store.readMarks(input.documentId)) this.adoptPretests(mark.id, input.documentId, mark.learningId);
    return plan;
  }

  /** The question tried before reading comes back unchanged after it, so the learner sees what they now know. */
  private pretestedItem(concept: PracticeConcept) {
    if (concept.sourceKind !== 'pretest') return undefined;
    return this.store.readAttempts({ conceptId: concept.id }).filter(a => a.kind === 'pretest').sort(byCreated).at(-1)?.itemId;
  }

  /** Once the section is read and marked, its pretest questions join the mark's first recall and the schedule. */
  private adoptPretests(markId: string, documentId: string, learningId?: string) {
    const mark = this.store.readMarks(documentId).find(m => m.id === markId);
    if (!mark || mark.kind !== 'new') return;
    const waiting = this.store.readConcepts({ documentId, status: 'suspended' }).filter(c => c.sourceKind === 'pretest' && c.suspendReason === 'unread');
    if (!waiting.length) return;
    const items = this.store.readItems(waiting.map(c => c.id));
    const inSection = (item: PracticeItem) => item.citation.page !== undefined && item.citation.page >= mark.section.fromPage && item.citation.page <= mark.section.toPage;
    const adopted = waiting.filter(c => items.some(i => i.conceptId === c.id && inSection(i)));
    if (!adopted.length) return;
    const day = this.engine.localDay(mark.createdAt, mark.timeZone);
    const paused = this.store.readLibrary().courses.find(c => c.id === adopted[0].courseId)?.paused ?? false;
    this.store.update(tx => {
      for (const concept of adopted) {
        const next: PracticeConcept = { ...concept, status: paused ? 'suspended' : 'active', markId, createdAt: mark.createdAt, createdDay: day, schedule: this.engine.initialSchedule(day),
          ...(learningId ? { learningId } : {}), ...(paused ? { suspendReason: 'course_paused' as const } : {}) };
        if (!paused) delete next.suspendReason;
        tx.putConcept(next);
      }
      if (learningId) for (const item of items) if (adopted.some(c => c.id === item.conceptId)) tx.putItem({ ...item, learningId });
    });
  }

  /** A fresh wording for an idea the learner keeps missing or has met many times, grounded in its own passages and quote-checked. Idempotent per key. */
  async addVariant(conceptId: string, key: string, missing?: string[]): Promise<PracticeItem | null> {
    if (!this.ai) return null;
    const concept = this.concept(conceptId);
    const own = this.store.readItems([conceptId]);
    const id = variantId(conceptId, key);
    if (own.some(i => i.id === id)) return null;
    const lastAsked = this.store.readAttempts({ conceptId }).sort(byCreated).at(-1)?.itemId;
    const base = own.find(i => i.id === lastAsked) ?? own[0];
    if (!base) return null;
    const passages = await this.sources(base, base.phrasings[0] ?? '').catch(() => []);
    const sectionText = [base.sourceQuote, ...passages.map(p => p.text)].join('\n\n').slice(0, MAX_SECTION);
    const generated = await this.ai.generateItems({ ...this.goals(concept.courseId, concept.documentId), learningMode: this.modeOf(concept.documentId), sectionText, complaint: (missing ? retryRequest(missing) : VARIANT_REQUEST) + variantBlockRequest(base.block),
      previousPrompt: own.flatMap(i => i.phrasings).join('\n'), existingConcepts: [{ id: concept.id, title: concept.title }], typeRegistry: [], maxConcepts: 1 });
    const chosen = generated.find(g => g.form === base.form) ?? generated[0];
    if (!chosen || this.stopped || !quoteInText(chosen.sourceQuote, sectionText)) return null;
    const passage = quoteInText(chosen.sourceQuote, base.sourceQuote) ? undefined : passages.find(p => quoteInText(chosen.sourceQuote, p.text));
    const citation: Citation = passage ? { ...base.citation, page: passage.fromPage, label: base.citation.label.replace(/p\. \d+$/, `p. ${passage.fromPage}`) } : base.citation;
    const item: PracticeItem = { id, conceptId, form: chosen.form, phrasings: chosen.phrasings, reference: chosen.reference, sourceQuote: chosen.sourceQuote, citation, revision: 1, learningMode: this.modeOf(concept.documentId),
      ...(chosen.form === 'problem' ? { unverified: true } : {}), ...(base.learningId ? { learningId: base.learningId } : {}), ...(base.chunkIds ? { chunkIds: base.chunkIds } : {}),
      ...(chosen.block ? { block: chosen.block } : {}) };
    if (this.store.readItems([conceptId]).some(i => i.id === id)) return null;
    this.store.update(tx => tx.putItem(item));
    this.queueChecks([item]);
    return item;
  }

  /** origin: the free recall that seeded these, when they did not come from the mark's own generation. A mark never holds more than maxConceptsPerMark ideas. */
  private insertGenerated(markId: string, courseId: string, documentId: string, generated: GeneratedItem[], citations: Citation[], grounding?: ItemGrounding, origin?: string) {
    const mark = this.store.readMarks(documentId).find(m => m.id === markId);
    const createdAt = mark?.createdAt ?? this.now();
    const day = this.engine.localDay(createdAt, mark?.timeZone ?? 'UTC');
    const paused = this.store.readLibrary().courses.find(c => c.id === courseId)?.paused ?? false;
    const existing = new Map(this.store.readConcepts({ courseId }).map(c => [c.id, c]));
    const concepts = new Map<string, PracticeConcept>();
    const items: PracticeItem[] = [];
    let room = maxConceptsPerMark - [...existing.values()].filter(c => c.markId === markId).length;
    generated.forEach((g, index) => {
      const target = g.existingConceptId && existing.get(g.existingConceptId);
      const conceptId = target ? target.id : stableId('concept', markId, normalise(g.conceptTitle));
      if (!target && !concepts.has(conceptId) && !existing.has(conceptId)) {
        if (room-- <= 0) return;
        concepts.set(conceptId, {
          id: conceptId, courseId, title: g.conceptTitle, ...(g.typeKey ? { typeKey: g.typeKey } : {}), ...(g.typeKey && g.typeName ? { typeName: g.typeName } : {}), sourceKind: 'mark', sourceId: origin ?? markId, documentId, markId,
          importance: g.importance, association: g.association, grasped: false,
          status: paused ? 'suspended' : 'active', ...(paused ? { suspendReason: 'course_paused' as const } : {}),
          schedule: this.engine.initialSchedule(day), createdAt, createdDay: day, ...(grounding ? { learningId: grounding.learningId } : {}),
        });
      }
      const concept = concepts.get(conceptId);
      if (concept) { concept.importance = Math.max(concept.importance, g.importance) as 1 | 2 | 3; concept.association ||= g.association; }
      items.push({ id: stableId('item', markId, String(index), g.phrasings[0] ?? ''), conceptId, form: g.form, phrasings: g.phrasings, reference: g.reference, sourceQuote: g.sourceQuote,
        citation: citations[index] ?? { label: 'Book', courseId, documentId, source: 'book' }, revision: 1, learningMode: this.modeOf(documentId), ...(g.form === 'problem' ? { unverified: true } : {}),
        ...(grounding ? { learningId: grounding.learningId } : {}), ...(grounding?.chunkIds[index]?.length ? { chunkIds: grounding.chunkIds[index] } : {}), ...(g.block ? { block: g.block } : {}),
        ...(g.bookExercise ? { bookExercise: true } : {}), ...(origin ? {} : { markId }) });
    });
    const known = new Set(this.store.readItems([...concepts.keys(), ...existing.keys()]).map(i => i.id));
    const fresh = items.filter(i => !known.has(i.id));
    this.store.update(tx => { for (const c of concepts.values()) tx.putConcept(c); for (const i of fresh) tx.putItem(i); });
    this.queueChecks(fresh);
    return { concepts: [...concepts.values()], items: fresh };
  }

  /** A confirmed link becomes one relate or compare item on a concept from either side, grounded in both ideas. Idempotent per connection. */
  async addLinkItem(connection: Connection): Promise<PracticeItem | null> {
    if (connection.status !== 'confirmed') return null;
    const id = stableId('link', connection.id);
    const a = this.resolveIdea(connection.a), b = this.resolveIdea(connection.b);
    if (!a || !b) return null;
    const active = new Map(this.store.readConcepts({ status: 'active' }).map(c => [c.id, c]));
    const owner = [a, b].flatMap(idea => { const concept = idea.conceptId ? active.get(idea.conceptId) : undefined; return concept ? [concept] : []; })[0];
    if (!owner) return null;
    const existing = this.store.readItems([owner.id]).find(i => i.id === id);
    if (existing) return existing;
    if (!this.ai) throw new PracticeError(503, 'Connect a model in Settings to add questions.');
    const generated = await this.ai.generateLinkItem({ ...this.goals(owner.courseId, owner.documentId), ideas: [{ title: a.title, sourceText: a.sourceText }, { title: b.title, sourceText: b.sourceText }],
      ...(connection.note ? { note: connection.note } : {}) });
    if (!generated || this.stopped) return null;
    const quoted = generated.quotedIdea === 0 ? a : b;
    const chunkIds = [...new Set([...a.chunkIds, ...b.chunkIds])];
    const item: PracticeItem = { id, conceptId: owner.id, form: generated.item.form, phrasings: generated.item.phrasings, reference: generated.item.reference, sourceQuote: generated.item.sourceQuote,
      citation: quoted.citation ?? { label: quoted.title.slice(0, 200), courseId: owner.courseId, source: 'book' }, revision: 1, learningMode: this.modeOf(owner.documentId),
      ...(owner.learningId ? { learningId: owner.learningId } : {}), ...(chunkIds.length ? { chunkIds } : {}) };
    this.store.update(tx => tx.putItem(item));
    return item;
  }

  private resolveIdea(ref: IdeaRef): ResolvedIdea | null {
    const documents = new Map(this.store.readLibrary().documents.map(d => [d.id, d]));
    const cite = (documentId: string, page: number): Citation => {
      const document = documents.get(documentId);
      return { label: `${document?.title ?? 'Book'} · p. ${page}`, ...(document?.courseId ? { courseId: document.courseId } : {}), documentId, page, source: 'book' };
    };
    const learningConcept = (learningId: string, page?: number) => {
      const concepts = this.store.readConcepts({ status: 'active' }).filter(c => c.learningId === learningId);
      const onPage = new Set(page === undefined ? [] : this.store.readItems(concepts.map(c => c.id)).filter(i => i.citation.page === page).map(i => i.conceptId));
      return [...concepts].sort((x, y) => Number(onPage.has(y.id)) - Number(onPage.has(x.id)) || y.importance - x.importance)[0]?.id;
    };
    if (ref.kind === 'concept') {
      const concept = this.store.readConcepts().find(c => c.id === ref.id);
      if (!concept) return null;
      const items = this.store.readItems([concept.id]);
      return { title: concept.title, sourceText: items.map(i => i.sourceQuote).join('\n'), conceptId: concept.id, chunkIds: [...new Set(items.flatMap(i => i.chunkIds ?? []))], ...(items[0] ? { citation: items[0].citation } : {}) };
    }
    if (ref.kind === 'learning' || ref.kind === 'point') {
      const learning = this.store.readLearnings({ id: ref.kind === 'learning' ? ref.id : ref.learningId })[0];
      if (!learning) return null;
      const chunkIds = this.learningChunkIds(learning.id);
      if (ref.kind === 'learning') return { title: `${learning.title}: ${learning.summary}`, sourceText: learning.points.map(p => p.quote).join('\n'), conceptId: learningConcept(learning.id), chunkIds, citation: cite(learning.documentId, learning.fromPage) };
      const point = learning.points.find(p => p.id === ref.id);
      return point ? { title: point.text, sourceText: point.quote, conceptId: learningConcept(learning.id, point.page), chunkIds, citation: cite(learning.documentId, point.page) } : null;
    }
    if (ref.kind === 'annotation') {
      const annotation = this.store.readAnnotations(ref.documentId).find(x => x.id === ref.id);
      const words = annotation?.quote?.trim() || annotation?.text?.trim();
      return annotation && words ? { title: annotation.text?.trim() || words, sourceText: words, chunkIds: [], citation: cite(ref.documentId, annotation.page) } : null;
    }
    if (ref.kind === 'thread') {
      const thread = this.thread(ref.id);
      return thread && thread.documentId === ref.documentId ? { title: thread.quote, sourceText: thread.quote, chunkIds: [], citation: cite(ref.documentId, thread.page) } : null;
    }
    return { title: ref.quote, sourceText: ref.quote, chunkIds: [], citation: cite(ref.documentId, ref.page) };
  }

  // Attempts

  async submitAttempt(raw: unknown): Promise<AttemptView> {
    const request = attemptSchema.parse(raw);
    const requestHash = hash(request);
    const previous = this.store.readAttempts({ ids: [request.id] })[0];
    if (previous) { if (previous.requestHash !== requestHash) throw new PracticeError(409, 'This attempt ID belongs to a different answer.'); return this.withNextDue([previous])[0]; }
    const item = this.item(request.itemId);
    const concept = this.concept(item.conceptId);
    const session = request.sessionId ? this.store.readSession(request.sessionId) : null;
    if (request.sessionId && !session) throw new PracticeError(404, 'Session not found.');
    const pretest = session?.kind === 'pretest';
    if (concept.status !== 'active' && !(pretest && concept.suspendReason === 'unread')) throw new PracticeError(409, 'This question is suspended.');
    const retried = request.retryOf ? this.attempt(request.retryOf) : null;
    if (retried && (retried.conceptId !== concept.id || retried.sessionId !== request.sessionId || retried.retryOf || !again(retried)
      || this.store.readAttempts({ conceptId: concept.id }).some(a => a.retryOf && a.sessionId === request.sessionId))) throw new PracticeError(409, 'This idea was already tried again in this sitting.');
    if (session && !retried && !session.itemIds.includes(item.id)) throw new PracticeError(409, 'This question is not part of the session.');
    const photos = photoLimitError([...request.images ?? [], ...request.earlierPages ?? []]);
    if (photos) throw new PracticeError(400, photos);
    const typed = request.answerText?.trim();
    if (!resultFits(item.block, request.block)) throw new PracticeError(400, 'This answer is for a different question.');
    const recordingIds = request.confidence === 'dont_know' ? [] : request.recordingIds ?? [];
    if (recordingIds.some(id => !this.recording(id))) throw new PracticeError(404, 'A recording is missing. Record it again.');
    if (request.confidence !== 'dont_know' && !typed && !request.images?.length && !recordingIds.length && !answersOnItsOwn(request.block)) throw new PracticeError(400, 'Write, photograph or say an answer, or choose Don’t know.');
    const createdAt = this.now();
    const day = this.engine.localDay(createdAt, request.timeZone);
    const studied = concept.schedule.lastDay ?? this.engine.localDay(concept.createdAt, request.timeZone);
    const kind = retried ? 'relearn' : pretest ? 'pretest' : session?.kind === 'weekly' ? 'early' : session?.kind === 'recall' && request.kind !== 'relearn' ? 'markRecall'
      : request.kind === 'scheduled' && day < concept.schedule.dueDay ? 'early' : request.kind;
    const clued = clueKey(request.sessionId, item.id);
    const clueLevel = Math.max(request.clueLevel ?? 0, this.cluesShown.get(clued) ?? 0);
    const { reference, sourceQuote, citation, revision, form, unverified, block } = item;
    const asked: AskedItem = { prompt: request.prompt !== undefined && item.phrasings.includes(request.prompt) ? request.prompt : shownPrompt(item, concept),
      reference, sourceQuote, citation, revision, form, ...(unverified ? { unverified } : {}), ...(block ? { block } : {}) };
    const attempt = this.store.update(tx => {
      const answered = request.confidence !== 'dont_know';
      const snapshotIds = answered ? (request.images ?? []).map(i => tx.saveSnapshot(i)) : [];
      const earlierPageIds = answered ? (request.earlierPages ?? []).map(i => tx.saveSnapshot(i)) : [];
      const base: PracticeAttempt = {
        id: request.id, itemId: item.id, conceptId: concept.id, ...(request.sessionId ? { sessionId: request.sessionId } : {}), createdAt, day, timeZone: request.timeZone,
        kind, confidence: request.confidence, ...(typed && answered ? { answerText: request.answerText } : {}), snapshotIds, asked, learningMode: this.modeOf(concept.documentId),
        ...(retried ? { retryOf: retried.id } : {}), ...(earlierPageIds.length ? { earlierPageIds } : {}),
        ...(request.block && request.confidence !== 'dont_know' ? { blockResult: request.block } : {}),
        ...(recordingIds.length ? { recordingIds } : {}), ...(clueLevel ? { clueLevel } : {}), hintUsed: request.hintUsed || clueLevel > 0, durationMs: request.durationMs, requestHash, status: 'pending', elapsedDays: Math.max(0, dayNumber(day) - dayNumber(studied)),
      };
      const a: PracticeAttempt = request.confidence === 'dont_know' ? { ...base, status: 'complete', evidence: 'readable', grade: 'wrong', missing: [], oneFix: '' } : base;
      tx.putAttempt(a);
      return a;
    });
    this.cluesShown.delete(clued);
    if (attempt.status === 'complete') this.refold([attempt]);
    else this.enqueueGrading([attempt.id]);
    return (await this.getAttempts([attempt.id]))[0];
  }

  async getAttempts(ids: string[]): Promise<AttemptView[]> {
    if (!ids.length) return [];
    const attempts = this.store.readAttempts({ ids });
    const items = new Map(this.store.readItems([...new Set(attempts.map(a => a.conceptId))]).map(i => [i.id, i]));
    return this.withNextDue(attempts).map(a => {
      const item = items.get(a.itemId);
      const asked = a.asked ?? item;
      if (!asked) return a;
      const working = asked.unverified ? (item && checkOf(item, keyOf(a, asked).revision)?.status) ?? 'undecided' : undefined;
      return { ...a, reference: keyOf(a, asked).reference, sourceQuote: asked.sourceQuote, citation: asked.citation, ...(asked.block ? { block: asked.block } : {}),
        ...(asked.unverified ? { unverified: true } : {}), ...(working ? { working } : {}) };
    });
  }

  /** After Again, one different question on the idea for later in the same sitting: a new question aimed at what was missing, another of the idea's questions, or another wording. Once per idea per session. */
  async retryQuestion(attemptId: string): Promise<{ item: PublicItem | null }> {
    const missed = this.attempt(attemptId);
    const session = missed.sessionId ? this.store.readSession(missed.sessionId) : null;
    if (!session || session.kind === 'pretest' || missed.retryOf || missed.status !== 'complete' || !again(missed)) return { item: null };
    const attempts = this.store.readAttempts({ conceptId: missed.conceptId }).filter(a => a.sessionId === session.id);
    if (attempts.some(a => a.retryOf)) return { item: null };
    const concept = this.concept(missed.conceptId);
    const title = this.store.readLibrary().courses.find(c => c.id === concept.courseId)?.title ?? '';
    const key = `retry:${attemptId}`;
    await this.addVariant(concept.id, key, missed.missing ?? []).catch(() => null);
    const items = this.store.readItems([concept.id]);
    const asked = new Set(attempts.map(a => a.itemId));
    const other = items.find(i => i.id === variantId(concept.id, key)) ?? items.find(i => !asked.has(i.id));
    if (other) return { item: publicItem(other, concept, title) };
    const same = items.find(i => i.id === missed.itemId);
    const wording = same?.phrasings.find(p => p !== (missed.asked?.prompt ?? shownPrompt(same, concept)));
    return { item: same && wording ? { ...publicItem(same, concept, title), prompt: wording } : null };
  }

  /** Before the commit: the next clue at or above level, weakest first, skipping steps with no safe clue; null once none are left (001 R24-R26). */
  async clue(itemId: string, raw: unknown): Promise<{ clue: { level: number; text: string } | null }> {
    const { level, sessionId } = clueSchema.parse(raw);
    const steps = await this.clueSteps(this.item(itemId));
    const index = steps.findIndex((text, at) => at + 1 >= level && text);
    if (index < 0) return { clue: null };
    const key = clueKey(sessionId, itemId);
    this.cluesShown.set(key, Math.max(this.cluesShown.get(key) ?? 0, index + 1));
    return { clue: { level: index + 1, text: steps[index]! } };
  }

  /** Clues are made once per revision of the question and kept on it. */
  private clueSteps(item: PracticeItem): Promise<(string | null)[]> {
    if (item.clues?.revision === item.revision) return Promise.resolve(item.clues.steps);
    const key = `${item.id}:${item.revision}`;
    const running = this.clueCalls.get(key) ?? this.makeClues(item).finally(() => this.clueCalls.delete(key));
    this.clueCalls.set(key, running);
    return running;
  }

  private async makeClues(item: PracticeItem) {
    if (!this.cluesAI) throw new PracticeError(503, 'Connect a model in Settings to get clues.');
    const prompts = item.phrasings.length ? item.phrasings : [shownPrompt(item, this.concept(item.conceptId))];
    const sources = await this.sources(item, prompts[0]).catch(() => []);
    const made = await this.cluesAI.clues({ prompts, form: item.form, reference: item.reference, sourceQuote: item.sourceQuote, sources }).catch(error => {
      const status = (error as { status?: unknown }).status;
      throw new PracticeError(typeof status === 'number' ? status : 502, safeLearningFailure(error) || 'Imprint could not make a clue. Try again.');
    });
    const steps = [0, 1, 2].map(at => { const text = made[at]?.trim(); return text && safeClue(text, item.reference, prompts) ? text : null; });
    const current = this.item(item.id);
    if (current.revision === item.revision) this.store.update(tx => tx.putItem({ ...current, clues: { revision: item.revision, steps } }));
    return steps;
  }

  /** A clearer copy of work Imprint could not read, or that answered something else: the earlier pages stay with the attempt, and it is graded again as the same attempt (001 R32). */
  async sendPages(id: string, raw: unknown): Promise<AttemptView> {
    const request = pagesSchema.parse(raw);
    const attempt = this.attempt(id);
    if (attempt.status !== 'complete' || attempt.confidence === 'dont_know' || (attempt.evidence ?? 'readable') === 'readable') throw new PracticeError(409, 'Only work Imprint could not read can be sent again.');
    const photos = photoLimitError(request.images ?? []);
    if (photos) throw new PracticeError(400, photos);
    if (request.recordingIds?.some(r => !this.recording(r))) throw new PracticeError(404, 'A recording is missing. Record it again.');
    this.store.update(tx => {
      const earlierPageIds = [...attempt.earlierPageIds ?? [], ...attempt.snapshotIds];
      const earlierRecordingIds = [...attempt.earlierRecordingIds ?? [], ...attempt.recordingIds ?? []];
      const next: PracticeAttempt = { ...attempt, status: 'pending', snapshotIds: (request.images ?? []).map(i => tx.saveSnapshot(i)), revisions: [...attempt.revisions ?? [], this.revision(attempt)],
        ...(earlierPageIds.length ? { earlierPageIds } : {}), ...(earlierRecordingIds.length ? { earlierRecordingIds } : {}) };
      if (request.recordingIds?.length) next.recordingIds = request.recordingIds; else delete next.recordingIds;
      delete next.error;
      tx.putAttempt(next);
    });
    this.enqueueGrading([id]);
    return (await this.getAttempts([id]))[0];
  }

  /** After an error explanation or Don't know: the idea in the learner's own words, checked lightly and never scored. Once per idea per sitting (001 R37). */
  async sayBack(id: string, raw: unknown): Promise<AttemptView> {
    const request = sayBackSchema.parse(raw);
    const attempt = this.attempt(id);
    if (!sayBackInvited(attempt)) throw new PracticeError(409, 'Saying it back follows an answer that missed.');
    if (attempt.sayBack && attempt.sayBack.status !== 'failed') return (await this.getAttempts([id]))[0];
    if (attempt.sessionId && this.store.readAttempts({ conceptId: attempt.conceptId }).some(a => a.id !== id && a.sessionId === attempt.sessionId && a.sayBack))
      throw new PracticeError(409, 'You already said this idea back in this sitting.');
    const photos = photoLimitError(request.images ?? []);
    if (photos) throw new PracticeError(400, photos);
    if (request.recordingIds?.some(r => !this.recording(r))) throw new PracticeError(404, 'A recording is missing. Record it again.');
    const typed = request.answerText?.trim();
    this.store.update(tx => {
      const sayBack: SayBack = { at: this.now(), ...(typed ? { answerText: typed } : {}), snapshotIds: (request.images ?? []).map(i => tx.saveSnapshot(i)),
        ...(request.recordingIds?.length ? { recordingIds: request.recordingIds } : {}), status: 'pending' };
      tx.putAttempt({ ...attempt, sayBack });
    });
    this.enqueueSayBack(id);
    return (await this.getAttempts([id]))[0];
  }

  private enqueueSayBack(id: string) {
    this.enqueue(async () => {
      const attempt = this.attempt(id);
      const sayBack = attempt.sayBack;
      if (this.stopped || sayBack?.status !== 'pending') return;
      let checked: SayBack;
      try {
        if (!this.sayBackAI) throw new PracticeError(503, 'Connect a model in Settings to check what you said.');
        const item = this.item(attempt.itemId);
        const asked = { ...item, prompt: shownPrompt(item, this.concept(item.conceptId)), ...attempt.asked };
        const spoken = (sayBack.recordingIds ?? []).map(r => this.spoken(r));
        const heard = spoken.some(answer => answer.segments.some(segment => segment.text.trim()));
        const result = !sayBack.answerText && !sayBack.snapshotIds.length && !heard ? { evidence: 'unreadable' as const, feedback: NOTHING_HEARD }
          : await this.sayBackAI.check({ prompt: asked.prompt, reference: asked.reference, sourceQuote: asked.sourceQuote, ...(sayBack.answerText ? { answerText: sayBack.answerText } : {}),
            ...(sayBack.snapshotIds.length ? { images: sayBack.snapshotIds.map(s => this.snapshot(s)) } : {}), ...(spoken.length ? { spoken } : {}) });
        checked = { ...sayBack, status: 'complete', ...result };
      } catch (error) {
        checked = { ...sayBack, status: 'failed', error: error instanceof PracticeError ? error.message : safeLearningFailure(error) || 'Checking failed. Send it again.' };
      }
      if (!this.stopped) this.store.update(tx => tx.putAttempt({ ...this.attempt(id), sayBack: checked }));
    });
  }

  // Imprint's own working (001 R31)

  /** New revisions of Imprint's own working are checked in the background, once per revision. recovering: also retry checks that failed or never ran. */
  private queueChecks(items: PracticeItem[], recovering = false) {
    if (!this.verify) return;
    const at = this.now();
    const due = items.filter(item => {
      const check = checkOf(item, item.revision);
      return item.unverified && (!check || (recovering && (check.status === 'pending' || check.status === 'failed')));
    });
    if (!due.length) return;
    this.store.update(tx => {
      for (const item of due) {
        const running = checkOf(item, item.revision);
        tx.putItem(running ? replaceCheck(item, { ...running, status: 'pending', at }) : withCheck(item, pendingCheck(item, 'new', at)));
      }
    });
    for (const item of due) this.enqueueCheck(item.id);
  }

  private enqueueCheck(itemId: string) {
    const key = `check:${itemId}`;
    if (this.running.has(key)) return;
    this.running.add(key);
    this.checkTail = this.checkTail.then(() => this.runCheck(itemId)).catch(() => undefined).finally(() => {
      this.running.delete(key);
      const item = this.findItem(itemId);
      if (!this.stopped && item && checkOf(item, item.revision)?.status === 'pending') this.enqueueCheck(itemId);
    });
  }

  /** Two independent solutions, then a judge. Wrong working is corrected once as a new revision and checked again; every final result re-grades the answers it affects. */
  private async runCheck(itemId: string) {
    const item = this.findItem(itemId);
    const check = item && checkOf(item, item.revision);
    if (this.stopped || !item || check?.status !== 'pending') return;
    let settled: WorkingCheck;
    try {
      if (!this.verify) throw new PracticeError(503, 'Connect a model in Settings to check Imprint’s working.');
      const exercise = await this.exercise(item);
      const solutions = await this.verify.solve(exercise);
      const verdict = await this.verify.judge({ exercise, working: item.reference, solutions });
      settled = { ...check, at: this.now(), ...settleCheck(verdict, solutions, exercise) };
      if (settled.status === 'wrong' && check.reason === 'correction') settled.status = 'undecided';
    } catch (error) {
      settled = { ...check, at: this.now(), status: 'failed', error: error instanceof PracticeError ? error.message : safeLearningFailure(error) || CHECK_FAILED };
    }
    if (this.stopped) return;
    const current = this.findItem(itemId);
    if (!current) return;
    const recorded = settledItem(replaceCheck(current, settled), settled);
    const corrected = settled.status === 'wrong' && current.revision === check.revision && settled.judge?.corrected
      ? this.correction(recorded, settled.judge.corrected, 'correction') : null;
    this.store.update(tx => tx.putItem(corrected ?? recorded));
    if (!corrected && settled.status !== 'failed') this.regradeAffected(itemId);
  }

  /** The next revision with corrected working, waiting for its own check. The earlier working stays in the check that found it wrong and in every attempt that saw it. */
  private correction(item: PracticeItem, reference: string, reason: WorkingCheck['reason']): PracticeItem {
    const next: PracticeItem = { ...item, reference, revision: item.revision + 1 };
    return withCheck(next, pendingCheck(next, reason, this.now()));
  }

  /** The exercise as solvers see it: no reference, no learner answer. Only book pages count; Imprint's own learning notes and passages that only restate the exercise are left out, so they can never count as support. */
  private async exercise(item: PracticeItem): Promise<Exercise> {
    const prompt = item.phrasings[0] ?? '';
    const found = await this.sources(item, prompt).catch(() => []);
    const passages = found.filter(p => (p.kind ?? 'page') === 'page' && !restatesExercise(p.text, item)).map((p, index) => ({ id: p.id ?? `p${index + 1}`, text: p.text,
      pages: p.fromPage === p.toPage ? `p. ${p.fromPage}` : `pp. ${p.fromPage}–${p.toPage}`, ...(p.documentTitle ? { documentTitle: p.documentTitle } : {}) }));
    return { prompt, form: item.form, exercise: item.sourceQuote, passages };
  }

  /** Answers graded against an earlier revision of the working, and answers held back while it was unchecked, are graded again against the current one. */
  private regradeAffected(itemId: string, argued?: { attemptId: string; argument?: string }) {
    const item = this.findItem(itemId);
    if (!item) return;
    const checked = checkOf(item, item.revision)?.status === 'checked';
    const affected = this.store.readAttempts({ itemId }).filter(a => a.status === 'complete' && a.confidence !== 'dont_know' && !blank(a)
      && (a.evidence ?? 'readable') === 'readable' && (a.asked ? a.asked.unverified : item.unverified)
      && (a.id === argued?.attemptId || keyOf(a, a.asked ?? item).revision < item.revision || (checked && a.unchecked && a.groundingStatus !== 'conflicting_sources')));
    if (!affected.length) return;
    this.store.update(tx => {
      for (const a of affected) {
        const next: PracticeAttempt = { ...a, status: 'pending', revisions: [...a.revisions ?? [], this.revision(a)] };
        if ((a.asked?.revision ?? item.revision) === item.revision) delete next.key; else next.key = { revision: item.revision, reference: item.reference };
        if (a.id === argued?.attemptId && argued.argument) next.argument = argued.argument;
        tx.putAttempt(next);
      }
    });
    this.enqueueGrading(affected.map(a => a.id));
  }

  /** A turn against Imprint's working: the learner's reasons, in words, on paper or aloud. Imprint answers after a fresh check that also weighs the learner's answer. */
  async dispute(id: string, raw: unknown): Promise<AttemptView> {
    const request = disputeSchema.parse(raw);
    const attempt = this.attempt(id);
    if (!attempt.asked?.unverified) throw new PracticeError(409, 'Only an answer to Imprint’s own working is argued here. Use Disagree.');
    if (attempt.status !== 'complete') throw new PracticeError(409, 'Wait for checking to finish.');
    const dispute: Dispute = attempt.dispute ?? { status: 'open', turns: [] };
    if (dispute.status === 'pending') return (await this.getAttempts([id]))[0];
    const text = request.argument?.trim();
    const recordingIds = request.recordingIds ?? [];
    if (!text && !request.images?.length && !recordingIds.length) {
      if (dispute.status !== 'failed') throw new PracticeError(400, 'Say, write or photograph why.');
      const retry: Dispute = { ...dispute, status: 'pending' }; delete retry.error;
      this.store.update(tx => tx.putAttempt({ ...attempt, dispute: retry }));
      this.enqueueDispute(id);
      return (await this.getAttempts([id]))[0];
    }
    if (dispute.status === 'settled' || dispute.status === 'ended' || learnerTurns(dispute) >= MAX_DISPUTE_TURNS) throw new PracticeError(409, 'This has been argued as far as it goes.');
    const photos = photoLimitError(request.images ?? []);
    if (photos) throw new PracticeError(400, photos);
    if (recordingIds.some(r => !this.recording(r))) throw new PracticeError(404, 'A recording is missing. Record it again.');
    this.store.update(tx => {
      const snapshotIds = (request.images ?? []).map(i => tx.saveSnapshot(i));
      const turn: DisputeTurn = { by: 'learner', at: this.now(), ...(text ? { text } : {}), ...(snapshotIds.length ? { snapshotIds } : {}), ...(recordingIds.length ? { recordingIds } : {}) };
      tx.putAttempt({ ...attempt, dispute: { status: 'pending', turns: [...dispute.turns, turn] } });
    });
    this.enqueueDispute(id);
    return (await this.getAttempts([id]))[0];
  }

  async endDispute(id: string): Promise<AttemptView> {
    const attempt = this.attempt(id);
    if (!attempt.dispute || attempt.dispute.status === 'pending') throw new PracticeError(409, 'Wait for Imprint’s answer.');
    if (attempt.dispute.status !== 'ended') this.store.update(tx => tx.putAttempt({ ...attempt, dispute: { ...attempt.dispute!, status: 'ended' } }));
    return (await this.getAttempts([id]))[0];
  }

  private enqueueDispute(id: string) {
    const key = `dispute:${id}`;
    if (this.running.has(key)) return;
    this.running.add(key);
    this.checkTail = this.checkTail.then(() => this.answerDispute(id)).catch(() => undefined).finally(() => this.running.delete(key));
  }

  /** Imprint's turn: new independent solutions (they never see the learner's answer or Imprint's working), then a judge that weighs both sides and replies with reasons. */
  private async answerDispute(id: string) {
    const attempt = this.attempt(id);
    const dispute = attempt.dispute;
    if (this.stopped || dispute?.status !== 'pending') return;
    let check: WorkingCheck, reply: string;
    try {
      if (!this.verify) throw new PracticeError(503, 'Connect a model in Settings to argue over Imprint’s working.');
      const item = this.item(attempt.itemId);
      const exercise = await this.exercise(item);
      const solutions = await this.verify.solve(exercise);
      const transcript = (ids: string[] = []) => ids.map(r => this.recording(r)?.transcript.trim() ?? '').filter(Boolean).join('\n');
      const answer = [attempt.answerText, transcript(attempt.recordingIds)].filter(Boolean).join('\n');
      const turns = dispute.turns.map(turn => ({ by: turn.by, text: [turn.text, transcript(turn.recordingIds), turn.snapshotIds?.length ? '(more on the photos)' : ''].filter(Boolean).join('\n') }));
      const images = [...attempt.snapshotIds, ...dispute.turns.flatMap(turn => turn.snapshotIds ?? [])].slice(-MAX_CHAT_PHOTOS * 2).map(s => this.snapshot(s));
      const verdict = await this.verify.judge({ exercise, working: item.reference, solutions, dispute: { answer, turns, ...(images.length ? { images } : {}) } });
      check = { id: stableId('check', item.id, String(item.revision), 'dispute', id, String(dispute.turns.length)), revision: item.revision, reference: item.reference, at: this.now(), reason: 'dispute', attemptId: id,
        ...settleCheck(verdict, solutions, exercise) };
      reply = verdict.reply.trim() || disputeReply[check.status === 'wrong' ? 'corrected' : check.status === 'checked' ? 'held' : 'undecided'];
    } catch (error) {
      if (this.stopped) return;
      const message = error instanceof PracticeError ? error.message : safeLearningFailure(error) || 'Imprint could not answer. Send it again.';
      this.store.update(tx => tx.putAttempt({ ...this.attempt(id), dispute: { ...dispute, status: 'failed', error: message } }));
      return;
    }
    if (this.stopped) return;
    const item = this.item(attempt.itemId);
    const outcome = check.status === 'wrong' ? 'corrected' : check.status === 'checked' ? 'held' : 'undecided';
    const recorded = settledItem(withCheck(item, check), check);
    const next = outcome === 'corrected' && check.judge?.corrected && item.revision === check.revision ? this.correction(recorded, check.judge.corrected, 'correction') : recorded;
    const turns = [...dispute.turns, { by: 'imprint' as const, at: this.now(), text: reply, checkId: check.id, outcome } satisfies DisputeTurn];
    const settledDispute: Dispute = { status: learnerTurns({ turns }) >= MAX_DISPUTE_TURNS ? 'settled' : 'open', turns };
    this.store.update(tx => { tx.putItem(next); tx.putAttempt({ ...this.attempt(id), dispute: settledDispute }); });
    if (next.revision !== item.revision) this.enqueueCheck(item.id);
    else if (outcome === 'held') this.regradeAffected(item.id, { attemptId: id, argument: dispute.turns.filter(t => t.by === 'learner').at(-1)?.text });
  }

  /** Answers held back because Imprint's working is not settled, latest per question, to come back to and argue. */
  async undecided(courseId?: string): Promise<UndecidedCard[]> {
    const concepts = new Map(this.store.readConcepts({ status: 'active', ...(courseId ? { courseId } : {}) }).map(c => [c.id, c]));
    const items = new Map(this.store.readItems([...concepts.keys()]).map(i => [i.id, i]));
    const latest = new Map<string, PracticeAttempt>();
    for (const a of this.store.readAttempts({}).filter(a => concepts.has(a.conceptId)).sort(inLogOrder)) if (!a.retryOf) latest.set(a.itemId, a);
    const held = [...latest.values()].filter(a => {
      const item = items.get(a.itemId);
      const status = item && checkOf(item, keyOf(a, a.asked ?? item).revision)?.status;
      return item && a.status === 'complete' && a.asked?.unverified && a.unchecked && status !== 'checked' && status !== 'pending';
    });
    const titles = new Map(this.store.readLibrary().courses.map(c => [c.id, c.title]));
    return (await this.getAttempts(held.map(a => a.id))).map(attempt => {
      const item = items.get(attempt.itemId)!, concept = concepts.get(item.conceptId)!;
      return { item: publicItem(item, concept, titles.get(concept.courseId) ?? ''), attempt };
    });
  }

  /** The end-of-sitting line about effort, only after a hard sitting (008 R13-R15). Pretests are for trying, so they never get one. */
  async sittingEffort(sessionId: string): Promise<{ line: string | null }> {
    const plan = this.store.readSession(sessionId);
    if (!plan) throw new PracticeError(404, 'Session not found.');
    if (plan.kind === 'pretest') return { line: null };
    const titles = new Map(this.store.readConcepts().map(c => [c.id, c.title]));
    const attempts = this.store.readAttempts({ sinceDay: plan.day }).filter(a => a.sessionId === sessionId && !a.retryOf);
    return { line: effortLine(attempts.map(a => ({ ...a, title: titles.get(a.conceptId) ?? '' }))) };
  }

  /** The block a question carries; the sealed sandbox route serves its page from here. */
  itemBlock(itemId: string): BlockSpec | undefined {
    try { return this.item(itemId).block; } catch { return undefined; }
  }

  async retryAttempt(id: string): Promise<AttemptView> {
    const attempt = this.attempt(id);
    if (attempt.status !== 'failed') return (await this.getAttempts([id]))[0];
    const pending: PracticeAttempt = { ...attempt, status: 'pending' }; delete pending.error;
    this.store.update(tx => tx.putAttempt(pending));
    this.enqueueGrading([id]);
    return (await this.getAttempts([id]))[0];
  }

  async disagree(id: string, raw: unknown): Promise<PracticeAttempt> {
    const { argument } = disagreeSchema.parse(raw);
    const attempt = this.attempt(id);
    if (attempt.asked?.unverified && attempt.status === 'complete') return this.dispute(id, { argument });
    if (attempt.status === 'pending') return attempt;
    if (attempt.status !== 'complete' || attempt.confidence === 'dont_know') throw new PracticeError(409, 'Only a graded answer can be re-graded.');
    if (blank(attempt)) throw new PracticeError(409, 'There is no answer to re-grade.');
    const pending: PracticeAttempt = { ...attempt, status: 'pending', argument, revisions: [...attempt.revisions ?? [], this.revision(attempt)] };
    this.store.update(tx => tx.putAttempt(pending));
    this.enqueueGrading([id]);
    return pending;
  }

  async override(id: string, raw: unknown): Promise<AttemptView> {
    const request = overrideSchema.parse(raw);
    const attempt = this.attempt(id);
    if (attempt.status !== 'complete') throw new PracticeError(409, 'Wait for grading to finish.');
    if ((attempt.evidence ?? 'readable') !== 'readable') throw new PracticeError(409, 'Only work Imprint could read can be given a grade. Hand in a clearer copy.');
    if (request.grade === 'right' && blank(attempt)) throw new PracticeError(400, 'A blank answer cannot be marked right.');
    const updated: PracticeAttempt = { ...attempt, override: { grade: request.grade, reason: request.reason, at: this.now() }, revisions: [...attempt.revisions ?? [], this.revision(attempt)] };
    this.refold([updated]);
    return (await this.getAttempts([id]))[0];
  }

  private revision(a: PracticeAttempt): AttemptRevision {
    const { evidence, grade, coreMissing, missing, oneFix, errors, override, unchecked } = a;
    const revision: AttemptRevision = { at: this.now(), evidence, grade, coreMissing, missing, oneFix, errors, override, unchecked };
    return JSON.parse(JSON.stringify(revision));
  }

  private enqueueGrading(ids: string[]) {
    for (const id of ids) this.gradeQueue.add(id);
    if (this.gradingScheduled) return;
    this.gradingScheduled = true;
    this.gradeJob(async () => { this.gradingScheduled = false; this.startGraders(); });
  }

  private gradeJob(work: () => Promise<void>) {
    const job: Promise<void> = Promise.resolve().then(work).catch(() => undefined).finally(() => { this.gradeJobs.delete(job); });
    this.gradeJobs.add(job);
  }

  /** Starts as many graders as there is room and work for; each one looks for more work when it finishes. */
  private startGraders() {
    if (this.stopped || !this.gradeQueue.size) return;
    const pending = this.store.readAttempts({ ids: [...this.gradeQueue] }).filter(a => a.status === 'pending');
    const silent = pending.filter(a => this.silent(a));
    const typed = pending.filter(a => !silent.includes(a) && !a.snapshotIds.length);
    const photographed = pending.filter(a => a.snapshotIds.length);
    this.gradeQueue = new Set([...typed, ...photographed].map(a => a.id));
    if (silent.length) this.refold(silent.map(a => ({ ...a, status: 'complete' as const, evidence: 'unreadable' as const, missing: [], oneFix: NOTHING_HEARD })));
    while (this.gradersBusy < MAX_GRADERS) {
      const typing = !this.gradingTyped && typed.length > 0;
      const batch = typing ? typed.splice(0, TYPED_BATCH) : photographed.splice(0, 1);
      if (!batch.length) break;
      for (const a of batch) this.gradeQueue.delete(a.id);
      this.gradersBusy++;
      if (typing) this.gradingTyped = true;
      this.gradeJob(async () => {
        try { await this.gradeBatch(batch); } finally {
          this.gradersBusy--;
          if (typing) this.gradingTyped = false;
          this.startGraders();
        }
      });
    }
  }

  private async gradeBatch(batch: PracticeAttempt[]) {
    if (this.stopped) return;
    let results: Record<string, GradeResult>;
    /** Answers to Imprint's own working: held back unless that working is checked. */
    const held = new Set<string>(), checked = new Set<string>();
    try {
      if (!this.ai) throw new PracticeError(503, 'Connect a model in Settings to grade answers.');
      const items = new Map(this.store.readItems([...new Set(batch.map(a => a.conceptId))]).map(i => [i.id, i]));
      const entries = await Promise.all(batch.map(async a => {
        const item = items.get(a.itemId);
        if (!item) throw new PracticeError(404, 'Question not found.');
        const asked = { ...item, prompt: shownPrompt(item, this.concept(item.conceptId)), ...a.asked };
        const key = keyOf(a, asked);
        const keyChecked = checkOf(item, key.revision)?.status === 'checked';
        if (asked.unverified) (keyChecked ? checked : held).add(a.id);
        const spoken = a.recordingIds?.length ? a.recordingIds.map(id => this.spoken(id)) : [];
        const said = spoken.flatMap(answer => answer.segments.map(segment => segment.text)).join(' ');
        const sources = await this.sources(asked, asked.prompt, [a.answerText, said].filter(Boolean).join('\n') || undefined).catch(() => []);
        return { attemptId: a.id, prompt: asked.prompt, reference: key.reference, sourceQuote: asked.sourceQuote, ...(sources.length ? { sources } : {}),
          ...(asked.unverified ? { tutorWorking: { checked: keyChecked } } : {}),
          ...(a.answerText ? { answerText: a.answerText } : {}), ...(a.snapshotIds.length ? { images: a.snapshotIds.map(id => this.snapshot(id)) } : {}),
          ...(spoken.length ? { spoken } : {}), ...(a.argument ? { argument: a.argument } : {}),
          ...(asked.block ? { block: { spec: asked.block, ...(a.blockResult ? { result: a.blockResult } : {}) } } : {}) };
      }));
      if (this.stopped) return;
      results = await this.ai.gradeBatch({ items: entries });
    } catch (error) {
      if (this.stopped) return;
      const message = error instanceof PracticeError || error instanceof LibraryAIError ? error.message : safeLearningFailure(error) || GRADE_FAILED;
      this.refold(batch.map(a => this.gradingFailed(this.attempt(a.id), message)));
      return;
    }
    if (this.stopped) return;
    const { model, effort } = this.ai as { model?: unknown; effort?: unknown };
    const graded = batch.map(a => {
      const r: GradeResult | undefined = results[a.id];
      const current = this.attempt(a.id);
      if (!r) return this.gradingFailed(current, GRADE_FAILED);
      const next: PracticeAttempt = { ...current, status: 'complete', evidence: r.evidence, missing: r.missing, oneFix: r.oneFix, bloomLevel: r.bloomLevel, nextLevel: r.nextLevel, restudyQuote: r.restudyQuote,
        ...(typeof model === 'string' ? { model } : {}), ...(typeof effort === 'string' ? { effort } : {}) };
      delete next.error; delete next.grade; delete next.argument; delete next.errors; delete next.coreMissing; delete next.unchecked; delete next.why; delete next.groundingStatus;
      // Checked working stands in for a source that does not settle the answer, never for one that contradicts it.
      if (r.groundingStatus && r.groundingStatus !== 'supported' && !(checked.has(a.id) && r.groundingStatus === 'insufficient_source')) next.groundingStatus = r.groundingStatus;
      if (r.evidence === 'readable' && r.grade && (held.has(a.id) || next.groundingStatus)) next.unchecked = true;
      else if (r.evidence === 'readable' && r.grade) next.grade = r.grade;
      if (next.grade === 'partial' && typeof r.coreMissing === 'boolean') next.coreMissing = r.coreMissing;
      if (next.grade === 'right') next.oneFix = '';
      if (next.grade === 'right' && r.why?.trim() && (next.confidence === 'unsure' || next.confidence === 'guess')) next.why = r.why.trim();
      if (r.errors?.length) next.errors = r.errors;
      return next;
    });
    this.refold(graded);
  }

  /** A failed re-grade keeps the grade the answer already had. */
  private gradingFailed(attempt: PracticeAttempt, error: string): PracticeAttempt {
    if (!attempt.argument) return { ...attempt, status: 'failed', error };
    const kept: PracticeAttempt = { ...attempt, status: 'complete', error };
    delete kept.argument;
    return kept;
  }

  /** Writes the given attempts and rebuilds each affected concept's schedule from its full log. */
  private refold(updated: PracticeAttempt[]) {
    const byId = new Map(updated.map(a => [a.id, a]));
    const settings = this.scheduleSettings();
    const concepts = [...new Set(updated.map(a => a.conceptId))].map(id => {
      const concept = this.concept(id);
      const log = this.store.readAttempts({ conceptId: id }).map(a => byId.get(a.id) ?? a);
      for (const a of updated) if (a.conceptId === id && !log.some(l => l.id === a.id)) log.push(a);
      const graded = scoredLog(log).sort(byCreated);
      return { ...concept, schedule: this.fold(concept, graded, settings(concept)), grasped: graded.some(a => a.kind !== 'pretest' && (effective(a) === 'right' || effective(a) === 'partial')) };
    });
    this.store.update(tx => { for (const a of updated) tx.putAttempt(a); for (const c of concepts) tx.putConcept(c); });
    for (const sessionId of new Set(updated.flatMap(a => a.status === 'complete' && a.sessionId ? [a.sessionId] : []))) this.receipt(sessionId);
  }

  /** Once every question in a review has a graded answer: the area, how many were answered, and when the soonest come back. Pretests are feedback only and leave none. */
  private receipt(sessionId: string) {
    const plan = this.store.readSession(sessionId);
    if (!plan || plan.kind === 'pretest' || !plan.itemIds.length) return;
    const attempts = this.store.readAttempts({ sinceDay: plan.day }).filter(a => a.sessionId === sessionId);
    if (attempts.some(a => a.status !== 'complete')) return;
    const answered = new Set(attempts.map(a => a.itemId));
    if (!plan.itemIds.every(id => answered.has(id))) return;
    const conceptIds = new Set(attempts.map(a => a.conceptId));
    const concepts = this.store.readConcepts({ ids: [...conceptIds] });
    const courses = new Map(this.store.readLibrary().courses.map(c => [c.id, c.title]));
    const areas = [...new Set(concepts.map(c => c.courseId === UNSORTED_AREA_ID ? 'Unsorted' : courses.get(c.courseId) ?? ''))].filter(Boolean);
    const last = attempts.reduce((a, b) => a.createdAt > b.createdAt ? a : b);
    const today = this.engine.localDay(last.createdAt, last.timeZone);
    const back = concepts.filter(c => c.status === 'active').map(c => Math.max(0, dayNumber(c.schedule.dueDay) - dayNumber(today)));
    const workspaceId = plan.kind === 'recall' ? this.store.readLibrary().documents.find(d => d.id === concepts[0]?.documentId)?.workspaceId : undefined;
    this.finished({ sessionId, text: reviewReceipt(areas, plan.itemIds.length, back), ...(workspaceId ? { workspaceId } : {}) });
  }

  /** Replays the log from the day the idea was made; a later bring-back holds until an answer after it. */
  private fold(concept: PracticeConcept, graded: PracticeAttempt[], settings: spacing.ScheduleSettings, withBringBack = true) {
    const schedule = this.engine.foldAttempts(graded, this.createdDay(concept), concept.id, settings);
    const back = withBringBack ? concept.bringBack : undefined;
    const answeredSince = back && graded.some(a => a.kind !== 'pretest' && a.createdAt > back.at && spacing.effectiveGrade(a));
    return spacing.beforeExam(back && !answeredSince && back.day < schedule.dueDay ? { ...schedule, dueDay: back.day } : schedule, settings.exam, concept.id);
  }

  /** An exam date was set, moved or cleared: only days the exam decides change, so everything else about a schedule stays as it was. */
  examChanged(workspaceId: string, was?: spacing.Exam, now?: spacing.Exam) {
    this.applyExam(this.store.readLibrary().documents.filter(d => d.workspaceId === workspaceId).map(d => d.id), was, now);
  }

  /** A resource moved between workspaces leaves one exam behind and takes on the other. */
  documentsMoved(moves: { documentId: string; from?: string; to?: string }[]) {
    const workspaces = this.preferences()?.workspaces ?? {};
    for (const { documentId, from, to } of moves) {
      const was = from ? workspaces[from]?.exam : undefined, now = to ? workspaces[to]?.exam : undefined;
      if (was?.date !== now?.date) this.applyExam([documentId], was, now);
    }
  }

  private applyExam(documentIds: string[], was?: spacing.Exam, now?: spacing.Exam) {
    const settings = this.scheduleSettings();
    const moved = documentIds.flatMap(documentId => this.store.readConcepts({ documentId })).flatMap(concept => {
      let { schedule } = concept;
      if (was) {
        const plain = this.fold(concept, scoredLog(this.store.readAttempts({ conceptId: concept.id })).sort(byCreated), { ...settings(concept), exam: undefined });
        if (plain.dueDay !== schedule.dueDay && spacing.beforeExam(plain, was, concept.id).dueDay === schedule.dueDay) schedule = { ...schedule, dueDay: plain.dueDay };
      }
      schedule = spacing.beforeExam(schedule, now, concept.id);
      return schedule.dueDay === concept.schedule.dueDay ? [] : [{ ...concept, schedule }];
    });
    if (moved.length) this.store.update(tx => { for (const concept of moved) tx.putConcept(concept); });
  }

  /** Each scored attempt's next due day, replaying its concept's log up to and including it. */
  private withNextDue<T extends PracticeAttempt>(attempts: T[]): (T & { nextDueDay?: string })[] {
    const logs = new Map<string, PracticeAttempt[]>();
    const logOf = (conceptId: string) => logs.get(conceptId) ?? logs.set(conceptId, scoredLog(this.store.readAttempts({ conceptId })).sort(byCreated)).get(conceptId)!;
    const concepts = new Map(this.store.readConcepts({ ids: [...new Set(attempts.map(a => a.conceptId))] }).map(c => [c.id, c]));
    const settings = this.scheduleSettings();
    return attempts.map(attempt => {
      const concept = concepts.get(attempt.conceptId);
      if (attempt.status !== 'complete' || attempt.kind === 'pretest' || attempt.retryOf || !spacing.effectiveGrade(attempt) || !concept) return attempt;
      const log = logOf(concept.id);
      const upTo = log.filter(a => a.id !== attempt.id && inLogOrder(a, attempt) < 0);
      return { ...attempt, nextDueDay: this.fold(concept, [...upTo, attempt], settings(concept), false).dueDay };
    });
  }

  // Items and concepts

  async patchItem(id: string, raw: unknown): Promise<PracticeItem | PublicItem> {
    const patch = patchSchema.parse(raw);
    const item = this.item(id);
    const next: PracticeItem = { ...item, ...(patch.prompt ? { phrasings: [patch.prompt] } : {}), ...(patch.reference ? { reference: patch.reference } : {}), revision: item.revision + 1 };
    this.store.update(tx => tx.putItem(next));
    this.queueChecks([next]);
    return this.revealed(next);
  }

  /** The answer stays hidden until the learner has committed an answer to this item. */
  private revealed(item: PracticeItem): PracticeItem | PublicItem {
    if (this.store.readAttempts({ itemId: item.id }).length) return item;
    const concept = this.concept(item.conceptId);
    return publicItem(item, concept, this.store.readLibrary().courses.find(c => c.id === concept.courseId)?.title ?? '');
  }

  async regenerateItem(id: string, raw: unknown): Promise<PracticeItem | PublicItem> {
    const { complaint } = regenerateSchema.parse(raw);
    const item = this.item(id);
    if (!this.ai) throw new PracticeError(503, 'Connect a model in Settings to regenerate questions.');
    const key = `regenerate:${id}`;
    if (this.running.has(key)) return this.revealed(item);
    this.running.add(key);
    this.enqueue(async () => {
      try {
        const concept = this.concept(item.conceptId);
        const pages = item.citation.documentId && item.citation.page !== undefined ? this.store.readPages(item.citation.documentId, item.citation.page, item.citation.page) : [];
        const source = pages.map(p => p.text).join('\n\n') || `${item.sourceQuote}\n\n${item.reference}`;
        const generated = await this.ai!.generateItems({
          ...this.goals(concept.courseId, concept.documentId), learningMode: this.modeOf(concept.documentId), sectionText: source, complaint, previousPrompt: item.phrasings[0] ?? '',
          existingConcepts: [{ id: concept.id, title: concept.title }], typeRegistry: [], maxConcepts: 1,
        });
        if (this.stopped) return;
        const replacement = generated.find(g => g.phrasings.length && quoteInText(g.sourceQuote, source));
        if (!replacement) return;
        const current = this.item(id);
        const { block: _previous, ...rest } = current;
        const next: PracticeItem = { ...rest, form: replacement.form, phrasings: replacement.phrasings, reference: replacement.reference, sourceQuote: replacement.sourceQuote, revision: current.revision + 1,
          ...(replacement.block ? { block: replacement.block } : {}) };
        this.store.update(tx => tx.putItem(next));
        this.queueChecks([next]);
      } catch { /* the learner keeps the current revision and can ask again */ } finally { this.running.delete(key); }
    });
    return this.revealed(item);
  }

  async suspend(conceptId: string, raw: unknown): Promise<PracticeConcept> {
    const { reason } = suspendSchema.parse(raw);
    const next: PracticeConcept = { ...this.concept(conceptId), status: 'suspended', suspendReason: reason };
    this.store.update(tx => tx.putConcept(next));
    return next;
  }

  async resume(conceptId: string): Promise<PracticeConcept> {
    const next: PracticeConcept = { ...this.concept(conceptId), status: 'active' }; delete next.suspendReason;
    this.store.update(tx => tx.putConcept(next));
    return next;
  }

  suspendSource(source: PracticeSource, reason: 'course_paused' | 'source_removed') {
    const concepts = this.sourceConcepts(source, 'active');
    this.store.update(tx => { for (const c of concepts) tx.putConcept({ ...c, status: 'suspended', suspendReason: reason }); });
    return concepts.length;
  }

  resumeSource(source: PracticeSource, reason: 'course_paused') {
    const concepts = this.sourceConcepts(source, 'suspended').filter(c => c.suspendReason === reason);
    this.store.update(tx => { for (const c of concepts) { const next = { ...c, status: 'active' as const }; delete next.suspendReason; tx.putConcept(next); } });
    return concepts.length;
  }

  /** "Later": the mark's unreviewed concepts become due on the learner's next local day. */
  deferMark(markId: string, tz: string) {
    const tomorrow = this.engine.addDays(this.today(timeZone.parse(tz)), 1);
    const concepts = this.store.readConcepts({ markId }).filter(c => !c.schedule.reviews && c.schedule.dueDay < tomorrow);
    this.store.update(tx => { for (const c of concepts) tx.putConcept({ ...c, schedule: { ...c.schedule, dueDay: tomorrow } }); });
    return concepts.length;
  }

  /** Brings these ideas back today: used when a sketch from memory left their part out. Kept on the idea, so a replay honours it. Returns how many moved. */
  bringBack(conceptIds: string[], tz: string) {
    const today = this.today(timeZone.parse(tz));
    const wanted = new Set(conceptIds);
    const concepts = this.store.readConcepts({ status: 'active' }).filter(c => wanted.has(c.id) && c.schedule.dueDay > today);
    const bringBack = { day: today, at: this.now() };
    this.store.update(tx => { for (const c of concepts) tx.putConcept({ ...c, bringBack, schedule: { ...c.schedule, dueDay: today } }); });
    return concepts.length;
  }

  private sourceConcepts(source: PracticeSource, status: PracticeConcept['status']) {
    if ('courseId' in source) return this.store.readConcepts({ courseId: source.courseId, status });
    if ('markId' in source) return this.store.readConcepts({ markId: source.markId, status });
    return this.store.readConcepts({ status }).filter(c => c.documentId === source.documentId);
  }

  // Free recall

  async freeRecall(raw: unknown): Promise<FreeRecall> {
    const request = freeRecallSchema.parse(raw);
    if (!this.store.readLibrary().courses.some(c => c.id === request.courseId)) throw new PracticeError(404, 'Course not found.');
    if (request.markId) this.findMark(request.markId);
    const answered = Boolean(request.answerText?.trim() || request.images?.length);
    const previous = this.store.readFreeRecall(request.id);
    if (previous && (previous.courseId !== request.courseId || previous.markId !== request.markId || previous.minimumMinutes !== request.minimumMinutes)) throw new PracticeError(409, 'This recall ID belongs to a different sitting.');
    const recall: FreeRecall = previous ?? { id: request.id, ...(request.markId ? { markId: request.markId } : {}), courseId: request.courseId, createdAt: this.now(), minimumMinutes: request.minimumMinutes, snapshotIds: [], status: 'pending' };
    if (!answered) { if (!previous) this.store.update(tx => tx.putFreeRecall(recall)); return recall; }
    if (this.clock().getTime() - Date.parse(recall.createdAt) < recall.minimumMinutes * 60_000) {
      if (!previous) this.store.update(tx => tx.putFreeRecall(recall));
      throw new PracticeError(409, 'Keep going until the ten minutes are up.');
    }
    const next = this.store.update(tx => {
      const snapshotIds = (request.images ?? []).map(i => tx.saveSnapshot(i));
      if (previous && !blank(previous)) {
        if (previous.answerText !== request.answerText || previous.snapshotIds.join() !== snapshotIds.join()) throw new PracticeError(409, 'This recall was already submitted.');
        if (previous.status !== 'failed') return previous;
      }
      const r: FreeRecall = { ...recall, ...(request.answerText?.trim() ? { answerText: request.answerText } : {}), snapshotIds, status: 'pending' };
      tx.putFreeRecall(r);
      return r;
    });
    if (next.status === 'pending') this.enqueueFreeRecall(next.id);
    return next;
  }

  async getFreeRecall(id: string): Promise<FreeRecall> {
    const recall = this.store.readFreeRecall(id);
    if (!recall) throw new PracticeError(404, 'Free recall not found.');
    return recall;
  }

  private enqueueFreeRecall(id: string) {
    const key = `recall:${id}`;
    if (this.running.has(key)) return;
    this.running.add(key);
    this.enqueue(async () => {
      try {
        if (this.stopped) return;
        const recall = this.store.readFreeRecall(id)!;
        if (!this.ai) throw new PracticeError(503, 'Connect a model in Settings to compare your recall.');
        const sections = this.recallSections(recall);
        const sectionText = sections.map(s => this.storedIdeas(s.mark) || s.pages.map(p => p.text).join('\n\n')).join('\n\n').slice(0, MAX_SECTION);
        const { remembered, forgotten } = await this.ai.compareFreeRecall({ sectionText, ...(recall.answerText ? { answerText: recall.answerText } : {}), ...(recall.snapshotIds.length ? { images: recall.snapshotIds.map(s => this.snapshot(s)) } : {}) });
        if (this.stopped) return;
        this.store.update(tx => tx.putFreeRecall({ ...this.store.readFreeRecall(id)!, status: 'complete', remembered, forgotten }));
        if (forgotten.length) await this.seedForgotten(recall, forgotten, sections);
      } catch {
        if (!this.stopped) this.store.update(tx => tx.putFreeRecall({ ...this.store.readFreeRecall(id)!, status: 'failed' }));
      } finally { this.running.delete(key); }
    });
  }

  private recallSections(recall: FreeRecall) {
    const since = this.store.readFreeRecalls({ courseId: recall.courseId, status: 'complete' })
      .filter(r => !r.markId && r.id !== recall.id && r.createdAt < recall.createdAt).map(r => r.createdAt).sort().at(-1);
    const marks = recall.markId ? [this.findMark(recall.markId).mark]
      : this.store.readLibrary().documents.filter(d => d.courseId === recall.courseId).flatMap(d => this.store.readMarks(d.id))
        .filter(m => m.kind === 'new' && (since ? m.createdAt > since : dayNumber(this.engine.localDay(m.createdAt, m.timeZone)) >= dayNumber(this.engine.localDay(recall.createdAt, m.timeZone)) - 7));
    return marks.map(mark => ({ mark, pages: this.store.readPages(mark.documentId, mark.section.fromPage, mark.section.toPage) }));
  }

  /** A free recall is compared with the ideas Imprint already keeps for the mark, so what is forgotten matches what will be asked. */
  private storedIdeas(mark: LibraryMark) {
    const concepts = this.markConcepts(mark.id, this.findMark(mark.id).courseId);
    const items = this.store.readItems(concepts.map(c => c.id));
    return concepts.map(c => `${c.title}: ${(items.find(i => i.conceptId === c.id && i.markId === mark.id) ?? items.find(i => i.conceptId === c.id))?.reference ?? ''}`).join('\n');
  }

  private async seedForgotten(recall: FreeRecall, forgotten: string[], sections: { mark: LibraryMark; pages: { page: number; text: string }[] }[]) {
    if (!this.ai || !sections.length) return;
    try {
      const existingConcepts = this.store.readConcepts({ courseId: recall.courseId }).map(c => ({ id: c.id, title: c.title }));
      for (const { mark, pages } of sections) {
        const sectionText = pages.map(p => p.text).join('\n\n').slice(0, MAX_SECTION);
        const generated = await this.ai.generateItems({ ...this.goals(recall.courseId, mark.documentId), learningMode: this.modeOf(mark.documentId),
          sectionText: `${sectionText}\n\nPoints the learner forgot in free recall:\n${forgotten.map(f => `- ${f}`).join('\n')}`,
          existingConcepts, typeRegistry: [], maxConcepts: Math.min(forgotten.length, 8) });
        if (this.stopped) return;
        const document = this.store.readLibrary().documents.find(d => d.id === mark.documentId);
        const grounded = generated.flatMap(g => {
          const page = locateQuote(g.sourceQuote, pages);
          return page === null ? [] : [{ g, citation: { label: document ? `${document.title} · p. ${page}` : `p. ${page}`, courseId: recall.courseId, documentId: mark.documentId, page, source: 'book' as const } }];
        });
        if (grounded.length) this.insertGenerated(mark.id, recall.courseId, mark.documentId, grounded.map(x => x.g), grounded.map(x => x.citation), undefined, recall.id);
      }
    } catch { /* forgotten points stay stored on the recall */ }
  }

  // Weekly

  async weekly(courseId: string, tz: string): Promise<WeeklyEntry> {
    const today = this.today(timeZone.parse(tz));
    const weekOf = this.weekOf(today);
    this.course(courseId);
    let entry = this.store.readWeekly(courseId, weekOf);
    if (!entry) { const created: WeeklyEntry = { id: stableId('weekly', courseId, weekOf), courseId, weekOf }; this.store.update(tx => tx.putWeekly(created)); entry = created; }
    if (!entry.paragraph) {
      if (entry.error) { const cleared = this.clearWeeklyError(entry); this.store.update(tx => tx.putWeekly(cleared)); entry = cleared; }
      this.enqueueWeekly(courseId, weekOf, 'question');
    }
    return entry;
  }

  async submitParagraph(courseId: string, raw: unknown): Promise<WeeklyEntry> {
    const { answer, images: photos, timeZone: tz } = paragraphSchema.parse(raw);
    const entry = this.currentWeekly(courseId, tz);
    const question = entry.paragraph?.question;
    if (!question) throw new PracticeError(409, 'Wait for this week’s question.');
    const next = this.store.update(tx => {
      const snapshotIds = (photos ?? []).map(i => tx.saveSnapshot(i));
      const previous = entry.paragraph!;
      if (previous.comment && previous.answer === answer && (previous.snapshotIds ?? []).join() === snapshotIds.join()) return entry;
      const e: WeeklyEntry = { ...this.clearWeeklyError(entry), paragraph: { question, ...(answer ? { answer } : {}), ...(snapshotIds.length ? { snapshotIds } : {}) } };
      tx.putWeekly(e);
      return e;
    });
    if (!next.paragraph?.comment) this.enqueueWeekly(courseId, entry.weekOf, 'comment');
    return next;
  }

  async submitSheet(courseId: string, raw: unknown): Promise<WeeklyEntry> {
    const { text, images: photos, timeZone: tz } = sheetSchema.parse(raw);
    const entry = this.currentWeekly(courseId, tz);
    const next = this.store.update(tx => {
      const snapshotIds = (photos ?? []).map(i => tx.saveSnapshot(i));
      const sheet = entry.summarySheet;
      if (sheet?.missingLinks && sheet.text === text && sheet.snapshotIds.join() === snapshotIds.join()) return entry;
      const e: WeeklyEntry = { ...this.clearWeeklyError(entry), summarySheet: { snapshotIds, ...(text?.trim() ? { text } : {}) } };
      tx.putWeekly(e);
      return e;
    });
    if (!next.summarySheet?.missingLinks) this.enqueueWeekly(courseId, entry.weekOf, 'sheet');
    return next;
  }

  private currentWeekly(courseId: string, tz?: string) {
    this.course(courseId);
    const weekOf = this.weekOf(this.today(tz ?? 'UTC'));
    return this.store.readWeekly(courseId, weekOf) ?? { id: stableId('weekly', courseId, weekOf), courseId, weekOf };
  }

  private enqueueWeekly(courseId: string, weekOf: string, step: 'question' | 'comment' | 'sheet') {
    const key = `weekly:${courseId}:${weekOf}:${step}`;
    if (!this.ai || this.running.has(key)) return;
    this.running.add(key);
    this.enqueue(async () => {
      try {
        if (this.stopped) return;
        const concepts = this.store.readConcepts({ courseId }).filter(c => this.createdDay(c) >= this.engine.addDays(weekOf, -21));
        const titles = concepts.map(c => c.title);
        const items = this.store.readItems(concepts.map(c => c.id));
        const ideas = concepts.flatMap(c => { const item = items.find(i => i.conceptId === c.id); return item ? [{ title: c.title, point: item.reference, quote: item.sourceQuote }] : []; });
        if (step === 'question') {
          if (!titles.length) return;
          const documents = [...new Set(concepts.map(c => c.documentId))];
          const question = await this.ai!.weeklyQuestion({ concepts: titles, ideas, ...this.goals(courseId, documents.length === 1 ? documents[0] : undefined) });
          if (!this.stopped) this.patchWeekly(courseId, weekOf, e => e.paragraph ? e : { ...e, paragraph: { question } });
        } else if (step === 'comment') {
          const paragraph = this.store.readWeekly(courseId, weekOf)?.paragraph;
          const snapshotIds = paragraph?.snapshotIds ?? [];
          if (!paragraph?.answer && !snapshotIds.length) return;
          const sourceText = items.map(i => `${i.sourceQuote}\n${i.reference}`).join('\n\n').slice(0, MAX_SECTION);
          const comment = await this.ai!.commentParagraph({ question: paragraph!.question, answer: paragraph!.answer ?? '', sourceText, ...(snapshotIds.length ? { images: snapshotIds.map(s => this.snapshot(s)) } : {}) });
          const same = (e: WeeklyEntry) => e.paragraph?.answer === paragraph!.answer && (e.paragraph?.snapshotIds ?? []).join() === snapshotIds.join();
          if (!this.stopped) this.patchWeekly(courseId, weekOf, e => same(e) ? { ...e, paragraph: { ...paragraph!, comment } } : e);
        } else {
          const sheet = this.store.readWeekly(courseId, weekOf)?.summarySheet;
          if (!sheet) return;
          const missingLinks = await this.ai!.reviewSummarySheet({ concepts: titles, ideas, ...(sheet.text ? { text: sheet.text } : {}), ...(sheet.snapshotIds.length ? { images: sheet.snapshotIds.map(s => this.snapshot(s)) } : {}) });
          if (!this.stopped) this.patchWeekly(courseId, weekOf, e => e.summarySheet?.snapshotIds.join() === sheet.snapshotIds.join() && e.summarySheet.text === sheet.text ? { ...e, summarySheet: { ...e.summarySheet, missingLinks } } : e);
        }
      } catch (error) {
        if (!this.stopped) this.patchWeekly(courseId, weekOf, e => ({ ...e, error: error instanceof LibraryAIError ? error.message : safeLearningFailure(error) }));
      } finally { this.running.delete(key); }
    });
  }

  private patchWeekly(courseId: string, weekOf: string, change: (entry: WeeklyEntry) => WeeklyEntry) {
    const entry = this.store.readWeekly(courseId, weekOf);
    if (entry) this.store.update(tx => tx.putWeekly(change(entry)));
  }

  private clearWeeklyError(entry: WeeklyEntry): WeeklyEntry { const { error: _error, ...rest } = entry; return rest; }

  // Helpers

  private enqueue(task: () => Promise<void>) { this.tail = this.tail.then(task).catch(() => undefined); }
  private now() { return this.clock().toISOString(); }
  /** The area's goal, and the workspace's when the document sits in one. */
  private goals(courseId: string, documentId?: string): { courseGoal?: string; workspaceGoal?: string } {
    const library = this.store.readLibrary();
    const courseGoal = library.courses.find(c => c.id === courseId)?.goal;
    const workspaceId = documentId ? library.documents.find(d => d.id === documentId)?.workspaceId : undefined;
    const workspaceGoal = workspaceId ? this.store.readWorkspaces().find(w => w.id === workspaceId)?.goal : undefined;
    return { ...(courseGoal ? { courseGoal } : {}), ...(workspaceGoal ? { workspaceGoal } : {}) };
  }
  /** Each idea's settings: its workspace's scheduler and longest gap over the general ones. */
  private scheduleSettings(): (concept: PracticeConcept) => spacing.ScheduleSettings {
    const preferences = this.preferences();
    const general = preferences?.scheduler ?? spacing.schedulerFor(undefined, this.store.readConcepts().length > 0);
    const workspaceOf = new Map(this.store.readLibrary().documents.map(d => [d.id, d.workspaceId]));
    return concept => {
      const workspaceId = concept.documentId ? workspaceOf.get(concept.documentId) : undefined;
      const own = workspaceId ? preferences?.workspaces[workspaceId] : undefined;
      const longestGap = own?.longestGap ?? preferences?.longestGap ?? undefined;
      return { scheduler: own?.scheduler ?? general, ...(longestGap ? { longestGap } : {}), ...(own?.exam ? { exam: own.exam } : {}) };
    };
  }
  /** The learning mode of the workspace a document sits in, else the general one (007). */
  private modeOf(documentId?: string): LearningMode {
    const workspaceId = documentId ? this.store.readLibrary().documents.find(d => d.id === documentId)?.workspaceId : undefined;
    return learningModeFor(this.preferences() ?? { workspaces: {} }, workspaceId);
  }
  private createdDay(concept: PracticeConcept) { return concept.createdDay ?? this.engine.localDay(concept.createdAt, 'UTC'); }
  private today(tz: string) { return this.engine.localDay(this.now(), tz); }
  private weekOf(day: string) { return this.engine.addDays(day, -((new Date(`${day}T00:00:00Z`).getUTCDay() + 6) % 7)); }
  private course(id: string) {
    const course = this.store.readLibrary().courses.find(c => c.id === id);
    if (!course) throw new PracticeError(404, 'Course not found.');
    return course;
  }
  private concept(id: string) {
    const concept = this.store.readConcepts({ ids: [id] })[0];
    if (!concept) throw new PracticeError(404, 'Concept not found.');
    return concept;
  }
  private item(id: string) {
    const item = this.findItem(id);
    if (!item) throw new PracticeError(404, 'Question not found.');
    return item;
  }
  private findItem(id: string): PracticeItem | undefined {
    return this.store.readItemsById([id])[0];
  }
  private attempt(id: string) {
    const attempt = this.store.readAttempts({ ids: [id] })[0];
    if (!attempt) throw new PracticeError(404, 'Attempt not found.');
    return attempt;
  }
  private findMark(markId: string) {
    for (const document of this.store.readLibrary().documents) {
      const mark = this.store.readMarks(document.id).find(m => m.id === markId);
      if (mark) return { mark, courseId: document.courseId ?? UNSORTED_AREA_ID };
    }
    throw new PracticeError(404, 'Mark not found.');
  }
  /** Spoken only, and nothing was heard: never graded as wrong. */
  private silent(attempt: PracticeAttempt) {
    if (attempt.answerText?.trim() || attempt.snapshotIds.length || !attempt.recordingIds?.length) return false;
    return attempt.recordingIds.every(id => !this.recording(id)?.transcript.trim());
  }
  private spoken(id: string) {
    const found = this.recording(id);
    if (!found) throw new PracticeError(410, 'A saved recording is missing.');
    return { durationSeconds: Math.round(found.durationMs / 100) / 10, segments: found.segments };
  }
  private snapshot(id: string) {
    const found = this.store.readSnapshot(id);
    if (!found) throw new PracticeError(410, 'A saved photo is missing.');
    return `data:${found.mimeType};base64,${found.data.toString('base64')}`;
  }
}

/** Right (overrides respected) on a day after the idea was last seen; same-day answers come from short-term memory. */
export function rememberedLater(log: PracticeAttempt[], createdDay: string): boolean {
  let lastSeen = createdDay;
  for (const attempt of log) {
    if (attempt.kind === 'pretest') continue;
    if (attempt.day > lastSeen && spacing.effectiveGrade(attempt) === 'right') return true;
    if (attempt.day > lastSeen) lastSeen = attempt.day;
  }
  return false;
}

/** "Biology · 5 answered · 3 back tomorrow": the area, the count, and how many come back soonest. */
export function reviewReceipt(areas: string[], answered: number, backInDays: number[]): string {
  const area = areas.length === 0 ? '' : areas.length === 1 ? areas[0] : areas.length === 2 ? `${areas[0]} and ${areas[1]}` : `${areas.length} areas`;
  const parts = [area, `${answered} answered`];
  if (backInDays.length) {
    const soonest = Math.min(...backInDays), count = backInDays.filter(days => days === soonest).length;
    parts.push(soonest === 0 ? `${count} again today` : soonest === 1 ? `${count} back tomorrow` : `${count} back in ${soonest} days`);
  }
  return parts.filter(Boolean).join(' · ');
}

const clueKey = (sessionId: string | undefined, itemId: string) => `${sessionId ?? ''}:${itemId}`;

/** Where a revision of Imprint's working stands: its latest check. */
export const checkOf = (item: Pick<PracticeItem, 'checks'>, revision: number) => item.checks?.filter(c => c.revision === revision).at(-1);
/** The working an answer is graded against: the one asked, or a later corrected revision. */
const keyOf = (a: PracticeAttempt, asked: Pick<PracticeItem, 'revision' | 'reference'>) => a.key ?? { revision: asked.revision, reference: asked.reference };
const withCheck = (item: PracticeItem, check: WorkingCheck): PracticeItem => ({ ...item, checks: [...item.checks ?? [], check].slice(-MAX_CHECKS) });
const replaceCheck = (item: PracticeItem, check: WorkingCheck): PracticeItem => ({ ...item, checks: (item.checks ?? []).map(c => c.id === check.id ? check : c) });
const pendingCheck = (item: PracticeItem, reason: WorkingCheck['reason'], at: string): WorkingCheck =>
  ({ id: stableId('check', item.id, String(item.revision), reason, at), revision: item.revision, reference: item.reference, at, reason, status: 'pending' });
/** Checked working that a passage also states or entails is no longer only Imprint's: it stops being marked unverified. */
const settledItem = (item: PracticeItem, check: WorkingCheck): PracticeItem => {
  if (check.status !== 'checked' || !check.judge?.supportIds.length || check.revision !== item.revision) return item;
  const { unverified: _unverified, ...rest } = item;
  return rest;
};
const learnerTurns = (dispute: Pick<Dispute, 'turns'>) => dispute.turns.filter(t => t.by === 'learner').length;
const disputeReply = {
  held: 'I checked my working again with two independent solutions, and it holds. Your answer is graded against it.',
  corrected: 'My working was wrong. I have corrected it, and your answer will be graded against the corrected working.',
  undecided: 'The independent solutions and your materials do not settle this, so your answer gets no grade.',
};

/** A passage that adds next to nothing beyond the exercise's own words cannot support an answer to it. */
export function restatesExercise(text: string, item: Pick<PracticeItem, 'sourceQuote' | 'phrasings'>): boolean {
  let rest = normalise(text);
  for (const own of [item.sourceQuote, ...item.phrasings].map(normalise).filter(Boolean)) rest = rest.split(own).join(' ');
  return (rest.match(/[\p{L}\p{N}]+/gu) ?? []).length < 8;
}

/** The judge's verdict, held to what the solutions and passages can carry: a passage counts as support only if it was supplied, and agreement needs two independent solutions. */
export function settleCheck(verdict: Verdict, solutions: Solution[], exercise: Pick<Exercise, 'passages'>): Pick<WorkingCheck, 'status' | 'solutions' | 'judge'> {
  const supplied = new Set(exercise.passages.map(p => p.id));
  const supportIds = [...new Set(verdict.supportIds.filter(id => supplied.has(id)))];
  const independent = solutions.length >= 2;
  const corrected = verdict.corrected.trim();
  const status = verdict.verdict === 'holds' && (supportIds.length > 0 || (independent && verdict.agreeing >= solutions.length)) ? 'checked'
    : verdict.verdict === 'wrong' && corrected && (supportIds.length > 0 || (independent && verdict.solversAgree && verdict.agreeing === 0)) ? 'wrong' : 'undecided';
  return { status, solutions, judge: { model: verdict.model, reason: verdict.reason, supportIds, ...(status === 'wrong' ? { corrected } : {}) } };
}

const missed = (a: PracticeAttempt) => (a.evidence ?? 'readable') === 'readable' && !a.unchecked && (effective(a) === 'partial' || effective(a) === 'wrong');
/** An error explanation, or the answer after Don't know. */
const sayBackInvited = (a: PracticeAttempt) => a.status === 'complete' && !a.retryOf && (a.confidence === 'dont_know' || missed(a));

export const EFFORT_LINE = 'Questions that take effort help most when you can work them out.';
const sentence = (text: string) => {
  const trimmed = text.trim();
  const lowered = /^\p{Lu}\p{Ll}/u.test(trimmed) ? trimmed[0].toLowerCase() + trimmed.slice(1) : trimmed;
  return /[.!?]$/.test(lowered) ? lowered : `${lowered}.`;
};
/** 008 R13-R15: one conditional line, only when at least two answers committed Sure or Unsure came out partly right or wrong,
 * naming the latest such idea and its fix as the next step. Never a count, never a claim that difficulty proves learning. */
export function effortLine(attempts: (PracticeAttempt & { title: string })[]): string | null {
  const misses = attempts.filter(a => a.status === 'complete' && (a.confidence === 'sure' || a.confidence === 'unsure') && missed(a)).sort(byCreated);
  if (misses.length < 2) return null;
  for (const miss of misses.reverse()) {
    const step = miss.oneFix?.trim() ? sentence(miss.oneFix) : miss.missing?.[0]?.trim() ? `start from ${sentence(miss.missing[0])}` : '';
    if (step && miss.title) return `${EFFORT_LINE} Next time on ${miss.title}, ${step}`;
  }
  return null;
}

/** Round-robin across groups, keeping each group's own order. */
export function alternate<T>(values: T[], group: (value: T) => string): T[] {
  const queues = new Map<string, T[]>();
  for (const value of values) queues.set(group(value), [...queues.get(group(value)) ?? [], value]);
  const result: T[] = [];
  while (result.length < values.length) for (const queue of queues.values()) { const next = queue.shift(); if (next !== undefined) result.push(next); }
  return result;
}

/** The wording a session shows: the phrasings take turns across reviews. */
export const shownPrompt = (item: PracticeItem, concept: PracticeConcept) => item.phrasings.length ? item.phrasings[concept.schedule.reviews % item.phrasings.length] : '';

export function publicItem(item: PracticeItem, concept: PracticeConcept, courseTitle: string): PublicItem {
  const { reference: _reference, sourceQuote: _quote, citation: _citation, clues: _clues, block, ...rest } = item;
  return { ...rest, courseTitle, prompt: shownPrompt(item, concept), cue: spacing.cueFor(concept.schedule), ...(block ? { block: publicBlock(block) } : {}) };
}
