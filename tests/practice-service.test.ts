import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createHash, randomUUID } from 'node:crypto';
import { effectiveGrade } from '../shared/spacing.js';
import { PracticeError, PracticeService, restatesExercise, reviewReceipt, type PracticeEngine, type PracticeOptions } from '../server/practice-service.js';
import type { Exercise, JudgeInput, Verdict, VerifyAI } from '../server/verify-ai.js';
import type { GeneratedItem, GradeResult, LibraryAI, LibraryStore, LibraryTx } from '../server/library-contracts.js';
import type { LibraryCourse, LibraryDocument, LibraryMark } from '../shared/library.js';
import type { Connection, Learning } from '../shared/learnings.js';
import type { Citation, FreeRecall, PracticeAttempt, PracticeConcept, PracticeItem, ScheduleState, SessionPlan, WeeklyEntry } from '../shared/practice.js';

const photo = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aC1sAAAAASUVORK5CYII=';
const addDays = (day: string, n: number) => new Date(Date.parse(`${day}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const initialSchedule = (day: string): ScheduleState => ({ box: 0, dueDay: day, lastDay: null, rightInBox3: 0, partials: 0, lapses: 0, reviews: 0, missStreak: 0, schedulerVersion: 1 });
const engine: PracticeEngine = {
  localDay: iso => iso.slice(0, 10), addDays, initialSchedule,
  isDue: (s, today) => s.dueDay <= today,
  foldAttempts: (attempts, firstDay) => attempts.reduce((s, a) => {
    const g = a.override?.grade ?? a.grade;
    if (!g) return s;
    const box = (g === 'wrong' ? Math.max(s.box - 1, 0) : g === 'right' ? Math.min(s.box + 1, 4) : Math.max(s.box, 1)) as ScheduleState['box'];
    return { ...s, box, reviews: s.reviews + 1, lastDay: a.day, lapses: s.lapses + (g === 'wrong' ? 1 : 0), missStreak: g === 'wrong' ? s.missStreak + 1 : 0, dueDay: addDays(a.day, Math.max(box, 1)) };
  }, initialSchedule(firstDay)),
  buildSession: input => {
    const itemIds = input.concepts.filter(c => c.schedule.dueDay <= input.today).flatMap(c => input.items.find(i => i.conceptId === c.id)?.id ?? []);
    return { itemIds, dropped: 0, newIntroduced: 0 };
  },
  chooseItem: (concept, items) => items.find(i => i.conceptId === concept.id) ?? null,
};

const unused = () => { throw new Error('unused'); };

class FakeStore implements LibraryStore {
  courses = new Map<string, LibraryCourse>(); documents = new Map<string, LibraryDocument>(); marks = new Map<string, LibraryMark>();
  pages = new Map<string, { page: number; text: string }[]>(); concepts = new Map<string, PracticeConcept>(); items = new Map<string, PracticeItem>();
  attempts = new Map<string, PracticeAttempt>(); sessions = new Map<string, SessionPlan>(); recalls = new Map<string, FreeRecall>(); weekly = new Map<string, WeeklyEntry>();
  snapshots = new Map<string, string>(); learnings = new Map<string, Learning>();
  readLearnings(f: { id?: string } = {}) { return [...this.learnings.values()].filter(l => !f.id || l.id === f.id).map(l => structuredClone(l)); }
  readLibrary() { return { courses: [...this.courses.values()], documents: [...this.documents.values()] }; }
  readWorkspaces() { return []; }
  readProposals() { return []; }
  readMarks(documentId: string) { return [...this.marks.values()].filter(m => m.documentId === documentId).map(m => structuredClone(m)); }
  readPages(documentId: string, from: number, to: number) { return (this.pages.get(documentId) ?? []).filter(p => p.page >= from && p.page <= to); }
  readThinPages() { return []; }
  readScan() { return []; }
  readFile() { return null; }
  readRevisions() { return []; }
  readRevisionFile() { return null; }
  readAnnotations() { return []; }
  readConcepts(f: { ids?: string[]; courseId?: string; dueOnOrBefore?: string; status?: PracticeConcept['status']; markId?: string } = {}) {
    return [...this.concepts.values()].filter(c => (!f.ids || f.ids.includes(c.id)) && (!f.courseId || c.courseId === f.courseId) && (!f.status || c.status === f.status) && (!f.markId || c.markId === f.markId) && (!f.dueOnOrBefore || c.schedule.dueDay <= f.dueOnOrBefore)).map(c => structuredClone(c));
  }
  readItemsById(ids: string[]) { return [...this.items.values()].filter(i => ids.includes(i.id)).map(i => structuredClone(i)); }
  readItems(ids: string[]) { return [...this.items.values()].filter(i => ids.includes(i.conceptId)).map(i => structuredClone(i)); }
  readAttempts(f: { ids?: string[]; conceptId?: string; itemId?: string; sinceDay?: string }) {
    return [...this.attempts.values()].filter(a => (!f.ids || f.ids.includes(a.id)) && (!f.conceptId || a.conceptId === f.conceptId) && (!f.itemId || a.itemId === f.itemId) && (!f.sinceDay || a.day >= f.sinceDay)).map(a => structuredClone(a));
  }
  readSession(id: string) { return structuredClone(this.sessions.get(id) ?? null); }
  readFreeRecall(id: string) { return structuredClone(this.recalls.get(id) ?? null); }
  readFreeRecalls(f: { courseId?: string; status?: FreeRecall['status'] }) { return [...this.recalls.values()].filter(r => (!f.courseId || r.courseId === f.courseId) && (!f.status || r.status === f.status)).map(r => structuredClone(r)); }
  readWeekly(courseId: string, weekOf: string) { return structuredClone([...this.weekly.values()].find(w => w.courseId === courseId && w.weekOf === weekOf) ?? null); }
  readSnapshot(id: string) { const url = this.snapshots.get(id); return url ? { data: Buffer.from(url.split(',')[1], 'base64'), mimeType: 'image/png' } : null; }
  update<T>(work: (tx: LibraryTx) => T): T {
    const put = <V extends { id: string }>(map: Map<string, V>) => (v: V) => { map.set(v.id, structuredClone(v)); };
    return work({
      putCourse: put(this.courses), deleteCourse: id => { this.courses.delete(id); }, putDocument: put(this.documents), deleteDocument: id => { this.documents.delete(id); },
      putFile: () => '', putPages: (id, pages) => { this.pages.set(id, pages); }, putMark: put(this.marks), deleteMark: id => { this.marks.delete(id); },
      putConcept: put(this.concepts), putItem: put(this.items), putSession: put(this.sessions), putFreeRecall: put(this.recalls), putWeekly: put(this.weekly),
      putLearning: put(this.learnings), deleteLearning: id => { this.learnings.delete(id); }, nextLearningNumber: unused,
      putWorkspace: unused, deleteWorkspace: unused, putProposal: unused, putScan: unused, putRevision: unused, putAnnotations: unused,
      putAttempt: a => {
        const old = this.attempts.get(a.id);
        if (old && old.requestHash !== a.requestHash) throw new Error('requestHash mismatch');
        this.attempts.set(a.id, structuredClone(a));
      },
      saveSnapshot: url => { const id = createHash('sha256').update(url).digest('hex').slice(0, 16); this.snapshots.set(id, url); return id; },
    });
  }
}

class FakeAI implements LibraryAI {
  gradeCalls: Parameters<LibraryAI['gradeBatch']>[0][] = [];
  generateCalls: Parameters<LibraryAI['generateItems']>[0][] = [];
  gate?: Promise<void>; fail = false; generated: GeneratedItem[] = []; coreMissing?: boolean;
  extra: Partial<GradeResult> = {};
  model = 'fixture-model';
  async gradeBatch(input: Parameters<LibraryAI['gradeBatch']>[0]) {
    this.gradeCalls.push(input);
    if (this.gate) await this.gate;
    if (this.fail) throw new Error('private provider internals');
    return Object.fromEntries(input.items.map(i => [i.attemptId, {
      evidence: i.images?.length && !i.answerText ? 'unreadable' : 'readable',
      grade: i.argument ? 'right' : i.answerText?.includes('mitochondria') ? 'right' : i.answerText?.includes('cell') ? 'partial' : 'wrong',
      missing: [], oneFix: 'Name the organelle.', bloomLevel: 'remember', nextLevel: 'understand', restudyQuote: 'The mitochondria make ATP.',
      ...(this.coreMissing === undefined ? {} : { coreMissing: this.coreMissing }),
      ...this.extra,
    } satisfies GradeResult]));
  }
  async generateItems(input: Parameters<LibraryAI['generateItems']>[0]) { this.generateCalls.push(input); return this.generated; }
  linkCalls: Parameters<LibraryAI['generateLinkItem']>[0][] = [];
  async extractLearning() { return { learning: null, items: [] }; }
  async generateLinkItem(input: Parameters<LibraryAI['generateLinkItem']>[0]) {
    this.linkCalls.push(input);
    return { item: { conceptTitle: 'Link', importance: 2 as const, association: false, form: 'relate' as const, phrasings: ['How does ATP relate to ribosomes?', 'Why do ribosomes need ATP?'], reference: 'Ribosomes use ATP.', sourceQuote: input.ideas[1].sourceText, selfContained: true as const }, quotedIdea: 1 as const };
  }
  async compareFreeRecall() { return { remembered: ['ATP'], forgotten: ['Ribosomes build proteins'] }; }
  async weeklyQuestion() { return 'How do organelles cooperate?'; }
  async commentParagraph() { return 'You linked energy and protein synthesis well.'; }
  async reviewSummarySheet() { return ['Connect ribosomes to ATP use.']; }
  async organize() { return null; }
}

const generated = (title: string, extra: Partial<GeneratedItem> = {}): GeneratedItem => ({
  conceptTitle: title, importance: 2, association: false, form: 'recall', phrasings: [`What does ${title} do?`, `Explain ${title}.`],
  reference: `${title} makes ATP.`, sourceQuote: 'The mitochondria make ATP.', selfContained: true, ...extra,
});
const citation: Citation = { label: 'p. 2', documentId: 'doc', page: 2, source: 'book' };

function fixture(start = '2026-12-01T10:00:00.000Z') {
  const store = new FakeStore();
  const ai = new FakeAI();
  let clock = new Date(start);
  store.courses.set('course', { id: 'course', title: 'Biology', paused: false, createdAt: start });
  store.documents.set('doc', { id: 'doc', courseId: 'course', title: 'Cells', filename: 'cells.pdf', format: 'pdf', fileSha256: 'x', pageCount: 3, status: 'ready', extractedPages: 3, createdAt: start });
  store.pages.set('doc', [{ page: 1, text: 'Cells are units of life.' }, { page: 2, text: 'The mitochondria make ATP.' }, { page: 3, text: 'Ribosomes build proteins from amino acids.' }]);
  store.marks.set('mark', { id: 'mark', documentId: 'doc', createdAt: start, timeZone: 'UTC', anchor: { kind: 'pdf', page: 3 }, section: { fromPage: 1, toPage: 3, offset: 0 }, kind: 'new', recall: 'ready' });
  const service = new PracticeService(store, ai, { engine, clock: () => clock });
  const attempt = (itemId: string, extra: Record<string, unknown> = {}) => ({ id: randomUUID(), itemId, kind: 'scheduled', confidence: 'sure', answerText: 'mitochondria', hintUsed: false, durationMs: 1000, timeZone: 'UTC', ...extra });
  return { store, ai, service, attempt, setClock: (iso: string) => { clock = new Date(iso); } };
}

test('generated items create box-0 concepts due on the mark day, idempotently', async () => {
  const { store, service } = fixture();
  const first = await service.addGeneratedItems('mark', 'course', 'doc', [generated('Mitochondria'), generated('Mitochondria', { form: 'cloze', phrasings: ['The ___ make ATP.'] })], [citation, citation]);
  assert.equal(first.concepts.length, 1);
  assert.equal(first.items.length, 2);
  const [concept] = store.readConcepts();
  assert.deepEqual([concept.sourceKind, concept.markId, concept.schedule.box, concept.schedule.dueDay, concept.grasped], ['mark', 'mark', 0, '2026-12-01', false]);
  await service.addGeneratedItems('mark', 'course', 'doc', [generated('Mitochondria')], [citation]);
  assert.equal(store.items.size, 2);
  await service.addGeneratedItems('later-mark', 'course', 'doc', [generated('Other', { existingConceptId: concept.id, phrasings: ['Where is ATP made?'] })], [citation]);
  assert.equal(store.concepts.size, 1);
  assert.equal(store.items.size, 3);
});

test('mark sessions wait for generation and hide answers', async () => {
  const { store, service } = fixture();
  store.marks.get('mark')!.recall = 'generating';
  assert.equal(await service.markSession('mark', 'UTC'), null);
  store.marks.get('mark')!.recall = 'ready';
  await service.addGeneratedItems('mark', 'course', 'doc', [generated('Mitochondria')], [citation]);
  const session = (await service.markSession('mark', 'UTC'))!;
  assert.equal(session.kind, 'recall');
  assert.equal(session.items.length, 1);
  const item = session.items[0] as Record<string, unknown>;
  for (const hidden of ['reference', 'sourceQuote', 'citation']) assert.equal(hidden in item, false);
  assert.equal(item.prompt, 'What does Mitochondria do?');
  assert.equal(item.cue, 'free');
  assert.equal((await service.markSession('mark', 'UTC'))!.id, session.id);
  await assert.rejects(service.markSession('missing', 'UTC'), (e: unknown) => e instanceof PracticeError && e.status === 404);
});

test("the sitting after a mark asks every one of the book's own exercises, besides one item per idea", async () => {
  const { service } = fixture();
  const exercise = (n: number) => generated('Mitochondria', { form: 'problem', bookExercise: true, phrasings: [`Exercise ${n}: what do mitochondria make?`, `Exercise ${n}?`] });
  await service.addGeneratedItems('mark', 'course', 'doc', [generated('Mitochondria'), exercise(1), exercise(2), generated('Ribosomes')], [citation, citation, citation, citation]);
  const session = (await service.markSession('mark', 'UTC'))!;
  const prompts = session.items.map(i => (i as { prompt: string }).prompt);
  assert.deepEqual(prompts.slice(-2), ['Exercise 1: what do mitochondria make?', 'Exercise 2: what do mitochondria make?']);
  assert.equal(prompts.length, 4);
});

test('attempts are idempotent, require an answer, and batch typed grading', async () => {
  const { ai, store, service, attempt } = fixture();
  const { items } = await service.addGeneratedItems('mark', 'course', 'doc', ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H'].map(t => generated(t)), Array(8).fill(citation));
  let release!: () => void;
  ai.gate = new Promise(r => { release = r; });
  const first = attempt(items[0].id);
  const pending = await service.submitAttempt(first);
  assert.equal(pending.status, 'pending');
  assert.equal((await service.submitAttempt(first)).id, first.id);
  await assert.rejects(service.submitAttempt({ ...first, answerText: 'changed' }), (e: unknown) => e instanceof PracticeError && e.status === 409);
  await assert.rejects(service.submitAttempt(attempt(items[1].id, { answerText: '  ' })), (e: unknown) => e instanceof PracticeError && e.status === 400);
  for (const item of items.slice(1, 7)) await service.submitAttempt(attempt(item.id));
  await service.submitAttempt(attempt(items[7].id, { answerText: undefined, images: [photo] }));
  release();
  await service.settle();
  // The photo is graded beside the typed answers instead of after them.
  assert.deepEqual(ai.gradeCalls.map(c => c.items.length), [1, 1, 5, 1]);
  assert.equal(ai.gradeCalls[1].items[0].images?.[0], photo);
  const graded = store.readAttempts({});
  assert.equal(graded.filter(a => a.grade === 'right').length, 7);
  const unreadable = graded.find(a => a.snapshotIds.length)!;
  assert.deepEqual([unreadable.status, unreadable.evidence, unreadable.grade], ['complete', 'unreadable', undefined]);
  assert.equal(store.concepts.get(unreadable.conceptId)!.schedule.reviews, 0);
  assert.equal(graded[0].model, 'fixture-model');
});

test('grading refolds the schedule, sets grasped and reveals the reference only for attempts', async () => {
  const { store, service, attempt, ai } = fixture();
  const { items, concepts } = await service.addGeneratedItems('mark', 'course', 'doc', [generated('Mitochondria')], [citation]);
  const wrong = attempt(items[0].id, { confidence: 'dont_know', answerText: undefined });
  const missed = await service.submitAttempt(wrong);
  assert.deepEqual([missed.status, missed.grade], ['complete', 'wrong']);
  assert.equal(ai.gradeCalls.length, 0);
  assert.equal(store.concepts.get(concepts[0].id)!.grasped, false);
  const partial = attempt(items[0].id, { answerText: 'the cell powers itself' });
  await service.submitAttempt(partial);
  await service.settle();
  const concept = store.concepts.get(concepts[0].id)!;
  assert.equal(concept.grasped, true);
  assert.equal(concept.schedule.reviews, 2);
  const [view] = await service.getAttempts([partial.id]);
  assert.equal(view.grade, 'partial');
  assert.equal(view.reference, 'Mitochondria makes ATP.');
  assert.equal(view.citation?.page, 2);
  assert.deepEqual(await service.getAttempts([randomUUID()]), []);
});

test('disagree re-grades with the argument; overrides replay and never turn blank into right', async () => {
  const { store, service, attempt, ai } = fixture();
  const { items, concepts } = await service.addGeneratedItems('mark', 'course', 'doc', [generated('Mitochondria')], [citation]);
  const a = attempt(items[0].id, { answerText: 'something else' });
  await service.submitAttempt(a);
  await service.settle();
  assert.equal(store.attempts.get(a.id)!.grade, 'wrong');
  await service.disagree(a.id, { argument: 'The text supports my answer.' });
  await service.settle();
  assert.equal(ai.gradeCalls.at(-1)!.items[0].argument, 'The text supports my answer.');
  assert.equal(store.attempts.get(a.id)!.grade, 'right');
  const view = await service.override(a.id, { grade: 'wrong', reason: 'I guessed.' });
  assert.equal(view.override?.grade, 'wrong');
  assert.equal(store.concepts.get(concepts[0].id)!.schedule.box, 0);
  assert.equal(store.concepts.get(concepts[0].id)!.grasped, false);
  const blank = attempt(items[0].id, { confidence: 'dont_know', answerText: undefined });
  await service.submitAttempt(blank);
  await assert.rejects(service.override(blank.id, { grade: 'right', reason: '' }), (e: unknown) => e instanceof PracticeError && e.status === 400);
  await service.override(blank.id, { grade: 'partial', reason: 'I knew part of it.' });
});

test('photo answers are graded side by side, at most three at once, and a failed one does not hold up the rest', async () => {
  const { ai, store, service, attempt } = fixture();
  const { items } = await service.addGeneratedItems('mark', 'course', 'doc', ['A', 'B', 'C', 'D', 'E'].map(t => generated(t)), Array(5).fill(citation));
  let running = 0, most = 0;
  ai.gradeBatch = async input => {
    most = Math.max(most, ++running);
    await new Promise(resolve => setTimeout(resolve, 5));
    running--;
    if (input.items[0].prompt.includes('A do')) throw new Error('down');
    return Object.fromEntries(input.items.map(i => [i.attemptId, { evidence: 'readable' as const, grade: 'right' as const, missing: [], oneFix: '', bloomLevel: 'remember' as const, nextLevel: 'understand' as const, restudyQuote: '' }]));
  };
  for (const item of items) await service.submitAttempt(attempt(item.id, { answerText: undefined, images: [photo] }));
  await service.settle();
  assert.equal(most, 3);
  assert.deepEqual(store.readAttempts({}).map(a => a.status).sort(), ['complete', 'complete', 'complete', 'complete', 'failed']);
  assert.equal([...store.concepts.values()].filter(c => c.schedule.reviews === 1).length, 4);
});

test('failed grading keeps the answer and retries; recover resumes interrupted grading', async () => {
  const { store, service, attempt, ai } = fixture();
  const { items } = await service.addGeneratedItems('mark', 'course', 'doc', [generated('Mitochondria')], [citation]);
  ai.fail = true;
  const a = attempt(items[0].id);
  await service.submitAttempt(a);
  await service.settle();
  const failed = store.attempts.get(a.id)!;
  assert.equal(failed.status, 'failed');
  assert.equal(failed.answerText, 'mitochondria');
  assert.doesNotMatch(failed.error!, /private/);
  ai.fail = false;
  assert.equal((await service.retryAttempt(a.id)).status, 'pending');
  await service.settle();
  assert.equal(store.attempts.get(a.id)!.grade, 'right');

  const b = attempt(items[0].id);
  store.update(tx => tx.putAttempt({ ...store.attempts.get(a.id)!, id: b.id, requestHash: 'x', status: 'pending', grade: undefined }));
  const restarted = new PracticeService(store, ai, { engine });
  await restarted.recover();
  await restarted.settle();
  assert.equal(store.attempts.get(b.id)!.status, 'complete');
});

test('items can be fixed, regenerated, suspended and resumed', async () => {
  const { store, service, ai } = fixture();
  const { items, concepts } = await service.addGeneratedItems('mark', 'course', 'doc', [generated('Mitochondria')], [citation]);
  const fixed = await service.patchItem(items[0].id, { prompt: 'What makes ATP?' });
  assert.deepEqual([fixed.phrasings, fixed.revision], [['What makes ATP?'], 2]);
  assert.equal('reference' in fixed, false);
  ai.generated = [generated('Mitochondria', { phrasings: ['Which organelle makes ATP?'], sourceQuote: 'not in the page' })];
  await service.regenerateItem(items[0].id, { complaint: 'Too vague' });
  await service.settle();
  assert.equal(store.items.get(items[0].id)!.revision, 2);
  assert.deepEqual([ai.generateCalls[0].complaint, ai.generateCalls[0].previousPrompt], ['Too vague', 'What makes ATP?']);
  ai.generated = [generated('Mitochondria', { phrasings: ['Which organelle makes ATP?'] })];
  await service.regenerateItem(items[0].id, { complaint: 'Too vague' });
  await service.settle();
  assert.deepEqual([store.items.get(items[0].id)!.revision, store.items.get(items[0].id)!.phrasings[0]], [3, 'Which organelle makes ATP?']);

  await service.suspend(concepts[0].id, { reason: 'bad_question' });
  const session = await service.createSession({ id: randomUUID(), timeZone: 'UTC', kind: 'practice' });
  assert.equal(session.items.length, 0);
  assert.equal((await service.resume(concepts[0].id)).suspendReason, undefined);
  assert.equal(service.suspendSource({ courseId: 'course' }, 'course_paused'), 1);
  assert.equal(store.concepts.get(concepts[0].id)!.suspendReason, 'course_paused');
  assert.equal(service.resumeSource({ courseId: 'course' }, 'course_paused'), 1);
  assert.equal((await service.createSession({ id: randomUUID(), timeZone: 'UTC', kind: 'practice' })).items.length, 1);
});

test('free recall enforces the sitting time and seeds forgotten points', async () => {
  const { store, service, ai, setClock } = fixture();
  const id = randomUUID();
  const request = { id, courseId: 'course', minimumMinutes: 10 as const };
  const started = await service.freeRecall(request);
  assert.equal(started.status, 'pending');
  setClock('2026-12-01T10:05:00.000Z');
  await assert.rejects(service.freeRecall({ ...request, answerText: 'ATP' }), (e: unknown) => e instanceof PracticeError && e.status === 409);
  setClock('2026-12-01T10:10:00.000Z');
  ai.generated = [generated('Ribosomes', { sourceQuote: 'Ribosomes build proteins', reference: 'They build proteins.' }), generated('Ungrounded', { sourceQuote: 'invented' })];
  await service.freeRecall({ ...request, answerText: 'ATP' });
  await service.settle();
  const done = await service.getFreeRecall(id);
  assert.deepEqual([done.status, done.forgotten], ['complete', ['Ribosomes build proteins']]);
  const seeded = store.readConcepts().map(c => c.title);
  assert.deepEqual(seeded, ['Ribosomes']);
  assert.equal([...store.items.values()][0].citation.page, 3);
  await assert.rejects(service.freeRecall({ ...request, answerText: 'different' }), (e: unknown) => e instanceof PracticeError && e.status === 409);
  const quick = await service.freeRecall({ id: randomUUID(), markId: 'mark', courseId: 'course', minimumMinutes: 0, answerText: 'cells' });
  assert.equal(quick.status, 'pending');
});

test('weekly quiz mixes recent and older concepts as early reviews', async () => {
  const { store, service, attempt, setClock } = fixture('2026-11-01T10:00:00.000Z');
  await service.addGeneratedItems('mark', 'course', 'doc', ['O1', 'O2', 'O3', 'O4', 'O5', 'O6', 'O7'].map(t => generated(t)), Array(7).fill(citation));
  const older = store.readConcepts().map(c => c.id);
  store.marks.set('mark2', { ...store.marks.get('mark')!, id: 'mark2', createdAt: '2026-12-08T09:00:00.000Z' });
  setClock('2026-12-09T10:00:00.000Z');
  await service.addGeneratedItems('mark2', 'course', 'doc', ['R1', 'R2', 'R3', 'R4', 'R5', 'R6'].map(t => generated(t)), Array(6).fill(citation));
  const quiz = await service.createSession({ id: randomUUID(), courseId: 'course', timeZone: 'UTC', kind: 'weekly' });
  assert.equal(quiz.items.length, 10);
  assert.equal(quiz.items.filter(i => older.includes(i.conceptId)).length, 5);
  const submitted = await service.submitAttempt(attempt(quiz.items[0].id, { sessionId: quiz.id }));
  assert.equal(submitted.kind, 'early');
  assert.equal(submitted.elapsedDays, older.includes(quiz.items[0].conceptId) ? 38 : 1);
  assert.equal(store.readWeekly('course', '2026-12-07')?.quizSessionId, quiz.id);
});

test('weekly entry asks a question, comments on the paragraph and reviews the sheet', async () => {
  const { service } = fixture('2026-12-09T10:00:00.000Z');
  await service.addGeneratedItems('mark', 'course', 'doc', [generated('Mitochondria')], [citation]);
  await assert.rejects(service.submitParagraph('course', { answer: 'Early.' }), (e: unknown) => e instanceof PracticeError && e.status === 409);
  const entry = await service.weekly('course', 'UTC');
  assert.equal(entry.weekOf, '2026-12-07');
  await service.settle();
  assert.equal((await service.weekly('course', 'UTC')).paragraph?.question, 'How do organelles cooperate?');
  await service.submitParagraph('course', { answer: 'They share energy.', timeZone: 'UTC' });
  await service.submitSheet('course', { text: 'Mitochondria → ATP', images: [photo] });
  await service.settle();
  const done = await service.weekly('course', 'UTC');
  assert.equal(done.paragraph?.comment, 'You linked energy and protein synthesis well.');
  assert.deepEqual(done.summarySheet?.missingLinks, ['Connect ribosomes to ATP use.']);
  assert.equal(done.summarySheet?.snapshotIds.length, 1);
  await service.submitParagraph('course', { images: [photo], timeZone: 'UTC' });
  await service.settle();
  const onPaper = (await service.weekly('course', 'UTC')).paragraph;
  assert.equal(onPaper?.answer, undefined);
  assert.equal(onPaper?.snapshotIds?.length, 1);
  assert.equal(onPaper?.comment, 'You linked energy and protein synthesis well.');
});

test('overview counts due concepts and only delayed attempts in the record', async () => {
  const { store, service, attempt, setClock } = fixture();
  const { items } = await service.addGeneratedItems('mark', 'course', 'doc', [generated('A'), generated('B')], [citation, citation]);
  let overview = await service.overview('UTC');
  assert.deepEqual([overview.due, overview.nextDueDay, overview.courses[0].due], [2, '2026-12-01', 2]);
  assert.equal(overview.weekly.length, 1);
  await service.submitAttempt(attempt(items[0].id));
  await service.settle();
  overview = await service.overview('UTC');
  assert.deepEqual(overview.courses[0].delayedRecall, { right: 0, total: 0 });
  setClock('2026-12-03T10:00:00.000Z');
  await service.submitAttempt(attempt(items[0].id));
  await service.submitAttempt(attempt(items[1].id, { answerText: 'no idea' }));
  await service.settle();
  overview = await service.overview('UTC');
  assert.deepEqual(overview.courses[0].delayedRecall, { right: 1, total: 2 });
  assert.equal(store.readAttempts({}).filter(a => (a.elapsedDays ?? 0) >= 1).length, 2);
});

function realFixture() {
  const fx = fixture();
  let clock = new Date('2026-12-01T10:00:00.000Z');
  const service = new PracticeService(fx.store, fx.ai, { clock: () => clock });
  return { ...fx, service, setClock: (day: string, hour = 10) => { clock = new Date(`${day}T${String(hour).padStart(2, '0')}:00:00.000Z`); } };
}

test('map: ideas fill only after recall on a later day, show due without a title, and never empty', async () => {
  const { store, service, attempt, setClock } = realFixture();
  store.documents.set('doc', { ...store.documents.get('doc')!, workspaceId: 'ws' });
  const { items, concepts } = await service.addGeneratedItems('mark', 'course', 'doc', ['Same day', 'Relearned', 'Overridden', 'Paused'].map(t => generated(t)), [citation, citation, citation, citation]);
  const [sameDay, relearned, overridden] = items.map(i => i.id);
  await service.suspend(concepts[3].id, { reason: 'not_important' });
  const states = async () => Object.fromEntries((await service.map('UTC')).ideas.map(i => [i.title ?? i.id, i.state]));

  await service.submitAttempt(attempt(sameDay));
  await service.settle();
  const map = await service.map('UTC');
  assert.equal(map.ideas.length, 3);
  assert.deepEqual(map.ideas[0], { id: concepts[0].id, courseId: 'course', workspaceId: 'ws', documentId: 'doc', title: 'Same day', state: 'learned', createdDay: '2026-12-01' });

  setClock('2026-12-02');
  assert.deepEqual(await states(), { [concepts[0].id]: 'due', [concepts[1].id]: 'due', [concepts[2].id]: 'due' });
  await service.submitAttempt(attempt(sameDay));
  await service.submitAttempt(attempt(relearned, { answerText: 'no idea' }));
  const missed = attempt(overridden, { answerText: 'no idea' });
  await service.submitAttempt(missed);
  await service.settle();
  setClock('2026-12-02', 11);
  await service.submitAttempt(attempt(relearned));
  await service.override(missed.id, { grade: 'right', reason: 'Said the same thing.' });
  await service.settle();
  assert.deepEqual(await states(), { 'Same day': 'remembered', Relearned: 'learned', Overridden: 'remembered' });

  setClock('2026-12-05');
  await service.submitAttempt(attempt(sameDay, { answerText: 'no idea' }));
  await service.settle();
  assert.equal((await states())['Same day'], 'remembered');
  setClock('2026-12-06');
  assert.equal((await service.map('UTC')).ideas.find(i => i.id === concepts[0].id)!.state, 'due');
});

test('graded attempts carry the next due day as it stood after each one', async () => {
  const { service, attempt, setClock } = realFixture();
  const { items } = await service.addGeneratedItems('mark', 'course', 'doc', [generated('Mitochondria')], [citation]);
  const first = attempt(items[0].id);
  await service.submitAttempt(first);
  assert.equal((await service.getAttempts([first.id]))[0].nextDueDay, undefined);
  await service.settle();
  setClock('2026-12-02');
  const second = attempt(items[0].id);
  await service.submitAttempt(second);
  const unreadable = attempt(items[0].id, { answerText: undefined, images: [photo] });
  await service.submitAttempt(unreadable);
  await service.settle();
  const views = new Map((await service.getAttempts([first.id, second.id, unreadable.id])).map(v => [v.id, v.nextDueDay]));
  assert.deepEqual([views.get(first.id), views.get(second.id), views.get(unreadable.id)], ['2026-12-02', '2026-12-05', undefined]);
  assert.equal((await service.override(second.id, { grade: 'wrong', reason: 'I peeked.' })).nextDueDay, '2026-12-03');
  setClock('2026-12-03');
  assert.equal((await service.submitAttempt(attempt(items[0].id, { confidence: 'dont_know', answerText: undefined }))).nextDueDay, '2026-12-04');
});

const learningFor = (id: string, documentId: string, tags: string[]): Learning => ({
  id, markId: `${id}-mark`, documentId, courseId: 'course', number: 1, title: id, summary: `${id} summary`, tags,
  points: [{ id: `${id}-point`, text: `${id} point`, quote: 'The mitochondria make ATP.', page: 2 }],
  fromPage: 1, toPage: 3, day: '2026-12-01', status: 'ready', revision: 1, createdAt: '2026-12-01T10:00:00.000Z', updatedAt: '2026-12-01T10:00:00.000Z',
});

test('items and concepts carry their learning and chunks; the map and tag sessions follow learning tags across books', async () => {
  const { store, service } = fixture();
  store.documents.set('doc2', { ...store.documents.get('doc')!, id: 'doc2', title: 'Brains' });
  store.learnings.set('l1', learningFor('l1', 'doc', ['memory']));
  store.learnings.set('l2', learningFor('l2', 'doc2', ['memory', 'brains']));
  store.learnings.set('l3', learningFor('l3', 'doc2', ['other']));
  await service.addGeneratedItems('mark', 'course', 'doc', [generated('A'), generated('B')], [citation, citation], { learningId: 'l1', chunkIds: [['c1', 'c2'], []] });
  await service.addGeneratedItems('mark2', 'course', 'doc2', [generated('C'), generated('D')], [citation, citation], { learningId: 'l2', chunkIds: [['c3'], ['c4']] });
  await service.addGeneratedItems('mark3', 'course', 'doc2', [generated('E')], [citation], { learningId: 'l3', chunkIds: [[]] });
  const items = [...store.items.values()];
  assert.deepEqual(items.map(i => [i.learningId, i.chunkIds]), [['l1', ['c1', 'c2']], ['l1', undefined], ['l2', ['c3']], ['l2', ['c4']], ['l3', undefined]]);
  assert.ok([...store.concepts.values()].every(c => c.learningId));

  const map = await service.map('UTC', ' Memory');
  assert.deepEqual(map.ideas.map(i => i.learningId).sort(), ['l1', 'l1', 'l2', 'l2']);
  assert.equal((await service.map('UTC')).ideas.length, 5);

  const session = await service.createSession({ id: randomUUID(), tag: 'memory', timeZone: 'UTC', kind: 'practice' });
  const learningOf = new Map(items.map(i => [i.id, i.learningId]));
  assert.deepEqual(session.itemIds.map(id => learningOf.get(id)).sort(), ['l1', 'l1', 'l2', 'l2']);
  for (const item of session.items) assert.equal('tags' in item, false);
});

test('a tag session tops up with ideas not yet due, and those answers count as early', async () => {
  const { store, service } = fixture();
  store.learnings.set('l1', learningFor('l1', 'doc', ['memory']));
  await service.addGeneratedItems('mark', 'course', 'doc', [generated('A'), generated('B')], [citation, citation], { learningId: 'l1', chunkIds: [[], []] });
  for (const concept of store.concepts.values()) store.concepts.set(concept.id, { ...concept, schedule: { ...concept.schedule, box: 2, dueDay: '2999-01-01' } });
  assert.equal((await service.createSession({ id: randomUUID(), timeZone: 'UTC', kind: 'practice' })).itemIds.length, 0);
  const session = await service.createSession({ id: randomUUID(), tag: 'memory', timeZone: 'UTC', kind: 'practice' });
  assert.equal(session.itemIds.length, 2);
  const attempt = await service.submitAttempt({ id: randomUUID(), itemId: session.itemIds[0], sessionId: session.id, kind: 'scheduled', confidence: 'dont_know', hintUsed: false, durationMs: 1000, timeZone: 'UTC' });
  assert.equal(attempt.kind, 'early');
});

test('the review list shows every idea with its source and due day, hides due titles, and starts a quiz on chosen ideas', async () => {
  const { store, service } = fixture();
  store.documents.set('doc', { ...store.documents.get('doc')!, workspaceId: 'ws' });
  const { concepts } = await service.addGeneratedItems('mark', 'course', 'doc', [generated('Later'), generated('Now')], [citation, citation]);
  store.concepts.set(concepts[0].id, { ...store.concepts.get(concepts[0].id)!, schedule: { ...concepts[0].schedule, box: 2, dueDay: '2026-12-04' } });
  const { today, ideas } = await service.ideas('UTC');
  assert.equal(today, '2026-12-01');
  assert.deepEqual(ideas.map(i => [i.id, i.title, i.state, i.dueDay, i.workspaceId, i.pages]), [
    [concepts[1].id, undefined, 'due', '2026-12-01', 'ws', { from: 1, to: 3 }],
    [concepts[0].id, 'Later', 'learned', '2026-12-04', 'ws', { from: 1, to: 3 }],
  ]);
  const session = await service.createSession({ id: randomUUID(), conceptIds: [concepts[0].id], timeZone: 'UTC', kind: 'practice' });
  assert.deepEqual(session.items.map(i => i.conceptId), [concepts[0].id]);
  const attempt = await service.submitAttempt({ id: randomUUID(), itemId: session.itemIds[0], sessionId: session.id, kind: 'scheduled', confidence: 'dont_know', hintUsed: false, durationMs: 1000, timeZone: 'UTC' });
  assert.equal(attempt.kind, 'early');
});

test('a confirmed link adds one relate item on a concept from either side, grounded in both ideas', async () => {
  const { store, ai, service } = fixture();
  store.learnings.set('l1', learningFor('l1', 'doc', []));
  await service.addGeneratedItems('mark', 'course', 'doc', [generated('Mitochondria')], [citation], { learningId: 'l1', chunkIds: [['c1']] });
  const [concept] = store.readConcepts();
  const connection: Connection = { id: 'link', a: { kind: 'passage', documentId: 'doc', page: 3, quote: 'Ribosomes build proteins from amino acids.' }, b: { kind: 'point', learningId: 'l1', id: 'l1-point' },
    note: 'Ribosomes need the energy', source: 'learner', status: 'confirmed', createdAt: '2026-12-01T10:00:00.000Z' };
  assert.equal(await service.addLinkItem({ ...connection, status: 'suggested' }), null);
  const item = (await service.addLinkItem(connection))!;
  assert.deepEqual([item.conceptId, item.form, item.learningId, item.citation.page], [concept.id, 'relate', 'l1', 2]);
  assert.equal(ai.linkCalls[0].note, 'Ribosomes need the energy');
  assert.deepEqual(ai.linkCalls[0].ideas.map(i => i.sourceText), ['Ribosomes build proteins from amino acids.', 'The mitochondria make ATP.']);
  assert.deepEqual((await service.addLinkItem(connection))!.id, item.id);
  assert.equal(ai.linkCalls.length, 1);
  assert.equal(await service.addLinkItem({ ...connection, id: 'other', b: { kind: 'annotation', documentId: 'doc', id: 'missing' } }), null);
});

test('a question block reaches the learner without its answer, travels with the attempt to grading, and is revealed after', async () => {
  const { store, ai, service, attempt } = fixture();
  const block = { kind: 'code' as const, language: 'python' as const, starter: 'def add(a, b):\n    pass', tests: [{ name: 'adds', code: 'assert add(1, 2) == 3' }], solution: 'def add(a, b):\n    return a + b' };
  const { items } = await service.addGeneratedItems('mark', 'course', 'doc', [generated('Adding', { block })], [citation]);
  const shown = (await service.markSession('mark', 'UTC'))!.items[0];
  assert.equal(shown.block?.kind, 'code');
  assert.equal('solution' in shown.block!, false);
  await assert.rejects(service.submitAttempt(attempt(items[0].id, { block: { kind: 'plot', source: 'y = x' } })), (e: unknown) => e instanceof PracticeError && e.status === 400);
  const unrun = { kind: 'code', code: 'def add(a, b):\n    return a + b', ran: false, tests: [], output: '' };
  await assert.rejects(service.submitAttempt(attempt(items[0].id, { answerText: undefined, block: unrun })), (e: unknown) => e instanceof PracticeError && e.status === 400);
  const ran = { ...unrun, ran: true, tests: [{ name: 'adds', passed: true, message: '' }] };
  const submitted = attempt(items[0].id, { answerText: undefined, block: ran });
  await service.submitAttempt(submitted);
  await service.settle();
  assert.deepEqual(ai.gradeCalls[0].items[0].block, { spec: block, result: ran });
  assert.deepEqual(store.attempts.get(submitted.id)!.blockResult, ran);
  const [view] = await service.getAttempts([submitted.id]);
  assert.equal(view.block?.kind === 'code' && view.block.solution, block.solution);
  assert.equal(service.itemBlock(items[0].id)?.kind, 'code');
});

test('a variant of an idea that came with a block asks for another kind', async () => {
  const { ai, service } = fixture();
  const plot = { kind: 'plot' as const, task: 'predict' as const, source: 'y = a x\na = 1 in [0, 3]', reveal: 'y = 2 x' };
  const { concepts } = await service.addGeneratedItems('mark', 'course', 'doc', [generated('Slope', { block: plot })], [citation]);
  ai.generated = [generated('Slope', { block: { kind: 'records', title: 'Rates', columns: ['x', 'y'], rows: [['1', '2']], document: null, source: null } })];
  const variant = await service.addVariant(concepts[0].id, 'v1');
  assert.match(ai.generateCalls[0].complaint ?? '', /plot block: pose it through another kind/);
  assert.equal(variant?.block?.kind, 'records');
});

test('spoken answers are graded from their transcript; nothing heard is never graded wrong; errors are kept', async () => {
  const { store, ai } = fixture();
  const heardId = '00000000-0000-4000-8000-000000000001', silentId = '00000000-0000-4000-8000-000000000002';
  const recordings = new Map([
    [heardId, { id: heardId, createdAt: '2026-12-01T10:00:00.000Z', durationMs: 4200, language: 'en', transcript: 'The cell makes energy.', segments: [{ start: 0, end: 4.2, text: 'The cell makes energy.' }] }],
    [silentId, { id: silentId, createdAt: '2026-12-01T10:00:00.000Z', durationMs: 3000, language: 'en', transcript: '', segments: [] }],
  ]);
  const service = new PracticeService(store, ai, { engine, clock: () => new Date('2026-12-01T10:00:00.000Z'), recording: id => recordings.get(id) });
  const { items } = await service.addGeneratedItems('mark', 'course', 'doc', [generated('Mitochondria'), generated('Ribosome')], [citation, citation]);
  const base = { kind: 'scheduled', confidence: 'sure', hintUsed: false, durationMs: 1000, timeZone: 'UTC' };
  await assert.rejects(service.submitAttempt({ ...base, id: randomUUID(), itemId: items[0].id, recordingIds: [randomUUID()] }), (e: unknown) => e instanceof PracticeError && e.status === 404);
  const original = ai.gradeBatch.bind(ai);
  ai.gradeBatch = async input => Object.fromEntries(Object.entries(await original(input)).map(([id, result]) =>
    [id, { ...result, errors: [{ line: 'Say which organelle.', at: { recording: 0, seconds: 1.5 } }] }]));
  const spoken = { ...base, id: randomUUID(), itemId: items[0].id, recordingIds: [heardId] };
  const silent = { ...base, id: randomUUID(), itemId: items[1].id, recordingIds: [silentId] };
  await service.submitAttempt(spoken);
  await service.submitAttempt(silent);
  await service.settle();
  assert.equal(ai.gradeCalls.length, 1);
  assert.deepEqual(ai.gradeCalls[0].items[0].spoken, [{ durationSeconds: 4.2, segments: [{ start: 0, end: 4.2, text: 'The cell makes energy.' }] }]);
  const [heard, unheard] = await service.getAttempts([spoken.id, silent.id]);
  assert.deepEqual([heard.grade, heard.recordingIds, heard.errors], ['wrong', [heardId], [{ line: 'Say which organelle.', at: { recording: 0, seconds: 1.5 } }]]);
  assert.deepEqual([unheard.status, unheard.evidence, unheard.grade], ['complete', 'unreadable', undefined]);
  assert.equal(store.concepts.get(unheard.conceptId)!.schedule.reviews, 0);
  assert.equal((await service.override(spoken.id, { grade: 'right', reason: 'I said mitochondria.' })).override?.grade, 'right');
});

test('a finished review leaves one line: the area, how many were answered, and when the soonest come back', async () => {
  assert.equal(reviewReceipt(['Biology'], 5, [1, 1, 3]), 'Biology · 5 answered · 2 back tomorrow');
  assert.equal(reviewReceipt(['Biology', 'Maths'], 2, [0, 4]), 'Biology and Maths · 2 answered · 1 again today');
  assert.equal(reviewReceipt(['A', 'B', 'C'], 1, [4]), '3 areas · 1 answered · 1 back in 4 days');

  const { store, ai } = fixture();
  const receipts: { sessionId: string; text: string; workspaceId?: string }[] = [];
  const service = new PracticeService(store, ai, { engine, clock: () => new Date('2026-12-01T10:00:00.000Z'), finished: receipt => receipts.push(receipt) });
  await service.addGeneratedItems('mark', 'course', 'doc', [generated('A'), generated('B')], [citation, citation]);
  const session = await service.createSession({ id: randomUUID(), timeZone: 'UTC', kind: 'practice' });
  assert.equal(session.itemIds.length, 2);
  const answer = (itemId: string, extra: Record<string, unknown> = {}) => service.submitAttempt({ id: randomUUID(), itemId, sessionId: session.id, kind: 'scheduled', confidence: 'sure', answerText: 'mitochondria', hintUsed: false, durationMs: 1000, timeZone: 'UTC', ...extra });
  await answer(session.itemIds[0]);
  await service.settle();
  assert.deepEqual(receipts, [], 'not until every question is answered');
  await answer(session.itemIds[1], { confidence: 'dont_know', answerText: undefined });
  await service.settle();
  assert.deepEqual(receipts, [{ sessionId: session.id, text: 'Biology · 2 answered · 2 back tomorrow' }]);
});

test('an area session draws on ideas linked to it from other areas; quiz me on a tag needs the tag on a learning', async () => {
  const { store, ai } = fixture();
  let built: Parameters<PracticeEngine['buildSession']>[0] | undefined;
  const service = new PracticeService(store, ai, { engine: { ...engine, buildSession: input => { built = input; return engine.buildSession(input); } },
    clock: () => new Date('2026-12-01T10:00:00.000Z'), linked: ids => new Set(ids.includes('near') ? ['far'] : []) });
  store.courses.set('other', { id: 'other', title: 'Maths', paused: false, createdAt: '2026-12-01T10:00:00.000Z' });
  const concept = (id: string, courseId: string): PracticeConcept => ({ id, courseId, title: id, sourceKind: 'mark', sourceId: 'mark', importance: 2, association: false, grasped: true, status: 'active',
    schedule: initialSchedule('2026-12-01'), createdAt: '2026-12-01T10:00:00.000Z', learningId: id === 'near' ? 'l1' : undefined });
  store.update(tx => { for (const c of [concept('near', 'course'), concept('far', 'other'), concept('stranger', 'other')]) tx.putConcept(c); });
  await service.createSession({ id: randomUUID(), courseId: 'course', timeZone: 'UTC', kind: 'practice' });
  assert.deepEqual(built?.concepts.map(c => c.id), ['near', 'far']);
  assert.deepEqual([...built?.linked ?? []], ['far']);
  await service.createSession({ id: randomUUID(), timeZone: 'UTC', kind: 'practice' });
  assert.equal(built?.linked, undefined, 'a review of everything is already mixed');

  store.learnings.set('l1', learningFor('l1', 'doc', ['memory']));
  assert.deepEqual(service.tagQuiz(' Memory '), { tag: 'memory', ideas: 1 });
  assert.deepEqual(service.tagQuiz('sleep'), { tags: ['memory'] });
});

test('the back comes with the commit; grading uses the wording shown and the item as it was then; a right answer gets no fix line, a partial keeps whether the core was missing', async () => {
  const { store, service, attempt, ai } = fixture();
  const { items } = await service.addGeneratedItems('mark', 'course', 'doc', [generated('Mitochondria')], [citation]);
  let release!: () => void;
  ai.gate = new Promise(r => { release = r; });
  const shown = 'Explain Mitochondria.';
  const right = attempt(items[0].id, { prompt: shown });
  const view = await service.submitAttempt(right);
  assert.deepEqual([view.status, view.reference], ['pending', 'Mitochondria makes ATP.']);
  await service.patchItem(items[0].id, { prompt: 'Changed?', reference: 'Changed.' });
  release();
  await service.settle();
  assert.deepEqual([ai.gradeCalls[0].items[0].prompt, ai.gradeCalls[0].items[0].reference], [shown, 'Mitochondria makes ATP.']);
  const [graded] = await service.getAttempts([right.id]);
  assert.deepEqual([graded.grade, graded.oneFix, graded.reference], ['right', '', 'Mitochondria makes ATP.']);
  ai.coreMissing = true;
  const partial = attempt(items[0].id, { answerText: 'a cell part' });
  await service.submitAttempt(partial);
  await service.settle();
  assert.deepEqual([store.attempts.get(partial.id)!.grade, store.attempts.get(partial.id)!.coreMissing], ['partial', true]);
});

test('re-grades and overrides are kept as revisions; a failed re-grade keeps the grade; unreadable work cannot be given a grade', async () => {
  const { store, service, attempt, ai } = fixture();
  const { items, concepts } = await service.addGeneratedItems('mark', 'course', 'doc', [generated('Mitochondria')], [citation]);
  const a = attempt(items[0].id, { answerText: 'something else' });
  await service.submitAttempt(a);
  await service.settle();
  const reviews = store.concepts.get(concepts[0].id)!.schedule.reviews;
  ai.fail = true;
  await service.disagree(a.id, { argument: 'The text supports my answer.' });
  await service.settle();
  const kept = store.attempts.get(a.id)!;
  assert.deepEqual([kept.status, kept.grade, kept.argument, store.concepts.get(concepts[0].id)!.schedule.reviews], ['complete', 'wrong', undefined, reviews]);
  ai.fail = false;
  await service.disagree(a.id, { argument: 'Again: the text supports it.' });
  await service.settle();
  await service.override(a.id, { grade: 'partial', reason: 'Half of it.' });
  assert.deepEqual(store.attempts.get(a.id)!.revisions!.map(r => [r.grade, r.override?.grade]), [['wrong', undefined], ['wrong', undefined], ['right', undefined]]);
  const unreadable = attempt(items[0].id, { answerText: undefined, images: [photo] });
  await service.submitAttempt(unreadable);
  await service.settle();
  await assert.rejects(service.override(unreadable.id, { grade: 'right', reason: 'It is readable.' }), (e: unknown) => e instanceof PracticeError && e.status === 409);
});

test('after Again one different question comes back in the sitting, unscored and once per idea', async () => {
  const { store, service, attempt, ai } = fixture();
  await service.addGeneratedItems('mark', 'course', 'doc', [generated('Mitochondria')], [citation]);
  const session = await service.createSession({ id: randomUUID(), timeZone: 'UTC', kind: 'practice' });
  const missed = attempt(session.itemIds[0], { sessionId: session.id, answerText: 'no idea at all' });
  await service.submitAttempt(missed);
  await service.settle();
  const schedule = store.concepts.get(session.items[0].conceptId)!.schedule;
  ai.generated = [generated('Mitochondria', { phrasings: ['Which organelle makes ATP?'] })];
  const { item } = await service.retryQuestion(missed.id);
  assert.equal(item?.prompt, 'Which organelle makes ATP?');
  assert.match(ai.generateCalls.at(-1)!.complaint!, /just missed/);
  const retry = attempt(item!.id, { sessionId: session.id, retryOf: missed.id, prompt: item!.prompt });
  assert.equal((await service.submitAttempt(retry)).kind, 'relearn');
  await service.settle();
  assert.deepEqual(store.concepts.get(session.items[0].conceptId)!.schedule, schedule);
  assert.equal((await service.retryQuestion(missed.id)).item, null);
  await assert.rejects(service.submitAttempt(attempt(item!.id, { sessionId: session.id, retryOf: missed.id })), (e: unknown) => e instanceof PracticeError && e.status === 409);
});

test("an answer to Imprint's own unchecked working gets feedback but no grade", async () => {
  const { store, service, attempt } = fixture();
  const { items, concepts } = await service.addGeneratedItems('mark', 'course', 'doc', [generated('Work', { form: 'problem' })], [citation]);
  const a = attempt(items[0].id);
  await service.submitAttempt(a);
  await service.settle();
  const graded = store.attempts.get(a.id)!;
  assert.deepEqual([graded.status, graded.grade, graded.unchecked], ['complete', undefined, true]);
  assert.equal(store.concepts.get(concepts[0].id)!.schedule.reviews, 0);
  assert.equal((await service.getAttempts([a.id]))[0].unverified, true);
});

test('a mark recall asks the ideas the mark extended; free recall neither blocks the mark set nor takes a mark past eight ideas', async () => {
  const { store, service, ai, setClock } = fixture();
  await service.addGeneratedItems('mark', 'course', 'doc', [generated('Mitochondria')], [citation]);
  const earlier = store.readConcepts()[0];
  store.marks.set('mark2', { ...store.marks.get('mark')!, id: 'mark2' });
  await service.addGeneratedItems('mark2', 'course', 'doc', [generated('Mitochondria', { existingConceptId: earlier.id, phrasings: ['Where is ATP made?'] })], [citation]);
  const recall = (await service.markSession('mark2', 'UTC'))!;
  assert.deepEqual(recall.items.map(i => i.prompt), ['Where is ATP made?']);

  store.marks.set('mark3', { ...store.marks.get('mark')!, id: 'mark3', recall: 'pending' });
  ai.generated = ['A', 'B', 'C'].map(t => generated(t, { sourceQuote: 'Ribosomes build proteins' }));
  await service.freeRecall({ id: randomUUID(), markId: 'mark3', courseId: 'course', minimumMinutes: 0, answerText: 'ATP' });
  await service.settle();
  setClock('2026-12-01T11:00:00.000Z');
  const own = await service.addGeneratedItems('mark3', 'course', 'doc', [generated('Own')], [citation]);
  assert.deepEqual(own.concepts.map(c => c.title), ['Own']);
  ai.generated = ['D', 'E', 'F', 'G', 'H', 'I'].map(t => generated(t, { sourceQuote: 'Ribosomes build proteins' }));
  await service.freeRecall({ id: randomUUID(), markId: 'mark3', courseId: 'course', minimumMinutes: 0, answerText: 'cells' });
  await service.settle();
  assert.equal(store.readConcepts({ markId: 'mark3' }).length, 8);
});

test('a pretest made after its section was marked joins the schedule', async () => {
  const { store, service } = fixture();
  service.addPretest({ id: 'pretest', sessionId: randomUUID(), courseId: 'course', documentId: 'doc', timeZone: 'UTC', items: [generated('Ahead')], citations: [{ ...citation, page: 3 }] });
  const concept = store.readConcepts().find(c => c.sourceKind === 'pretest')!;
  assert.deepEqual([concept.status, concept.markId], ['active', 'mark']);
});

test('replay starts from the day the idea was made and keeps a bring-back until a later answer', async () => {
  const { store, service, attempt, setClock } = fixture();
  const { concepts, items } = await service.addGeneratedItems('mark', 'course', 'doc', [generated('Mitochondria'), generated('Ribosomes')], [citation, citation]);
  const [made, other] = concepts;
  const due = () => store.concepts.get(made.id)!.schedule.dueDay;
  await service.submitAttempt(attempt(items[0].id));
  await service.settle();
  assert.equal(due(), '2026-12-02');
  setClock('2026-12-01T10:30:00.000Z');
  service.bringBack([made.id], 'UTC');
  await service.submitAttempt(attempt(items[0].id, { answerText: undefined, images: [photo] }));
  await service.settle();
  assert.equal(due(), '2026-12-01');
  setClock('2026-12-01T11:00:00.000Z');
  await service.submitAttempt(attempt(items[0].id));
  await service.settle();
  assert.equal(due(), '2026-12-03');

  store.concepts.set(other.id, { ...store.concepts.get(other.id)!, createdDay: '2026-11-25' });
  await service.submitAttempt(attempt(items[1].id, { answerText: undefined, images: [photo, photo, photo, photo, photo] }));
  await service.settle();
  assert.equal(store.concepts.get(other.id)!.schedule.dueDay, '2026-11-25');
});

test("each idea is replayed with its workspace's longest gap, else the general one", async () => {
  const { store, ai, attempt } = fixture();
  store.documents.set('doc2', { ...store.documents.get('doc')!, id: 'doc2', workspaceId: 'ws' });
  const seen = new Map<string, unknown>();
  const watched: PracticeEngine = { ...engine, foldAttempts: (attempts, firstDay, conceptId, settings) => { seen.set(conceptId, settings); return engine.foldAttempts(attempts, firstDay, conceptId, settings); } };
  const preferences = { notifications: true, notificationWorkspace: false, usualTimes: [], launchAtLogin: false, typingAnswers: false, watchWhileWorking: false, webSearch: false,
    scheduler: 'book' as const, longestGap: 60, workspaces: { ws: { longestGap: 10 } } };
  const service = new PracticeService(store, ai, { engine: watched, clock: () => new Date('2026-12-01T10:00:00.000Z'), preferences: () => preferences });
  const inWorkspace = await service.addGeneratedItems('mark', 'course', 'doc2', [generated('A')], [citation]);
  store.marks.set('mark2', { ...store.marks.get('mark')!, id: 'mark2' });
  const general = await service.addGeneratedItems('mark2', 'course', 'doc', [generated('B')], [citation]);
  for (const item of [inWorkspace.items[0], general.items[0]]) await service.submitAttempt(attempt(item.id));
  await service.settle();
  assert.deepEqual(seen.get(inWorkspace.concepts[0].id), { scheduler: 'book', longestGap: 10 });
  assert.deepEqual(seen.get(general.concepts[0].id), { scheduler: 'book', longestGap: 60 });
});

const recordingId = randomUUID();
const recording = (transcript: string) => ({ id: recordingId, transcript, durationMs: 2000, segments: transcript ? [{ start: 0, end: 2, text: transcript }] : [] }) as never;

test('clues never carry the answer, are made once per revision, and any clue makes the answer Again', async () => {
  const { store, ai, attempt } = fixture();
  let calls = 0;
  const clues = { clues: async () => { calls++; return ['It is about where a cell gets its energy.', 'Mitochondria makes ATP.', 'Mitochondria ____ a molecule every cell spends.']; } };
  const service = new PracticeService(store, ai, { engine, clock: () => new Date('2026-12-01T10:00:00.000Z'), clues });
  const { items } = await service.addGeneratedItems('mark', 'course', 'doc', [generated('Mitochondria')], [citation]);
  const session = await service.createSession({ id: randomUUID(), timeZone: 'UTC', kind: 'practice' });
  assert.deepEqual(await service.clue(items[0].id, { level: 1, sessionId: session.id }), { clue: { level: 1, text: 'It is about where a cell gets its energy.' } });
  assert.deepEqual(await service.clue(items[0].id, { level: 2, sessionId: session.id }), { clue: { level: 3, text: 'Mitochondria ____ a molecule every cell spends.' } });
  assert.deepEqual(await service.clue(items[0].id, { level: 4, sessionId: session.id }).catch(() => 'rejected'), 'rejected');
  assert.equal(calls, 1);
  assert.equal('clues' in session.items[0], false);
  const a = attempt(items[0].id, { sessionId: session.id });
  await service.submitAttempt(a);
  await service.settle();
  const graded = store.attempts.get(a.id)!;
  assert.deepEqual([graded.grade, graded.clueLevel, graded.hintUsed], ['right', 3, true]);
  assert.equal(effectiveGrade(graded), 'wrong');
});

test('a clearer page re-grades the same attempt and keeps the unreadable one', async () => {
  const { store, service, attempt } = fixture();
  const { items, concepts } = await service.addGeneratedItems('mark', 'course', 'doc', [generated('Mitochondria')], [citation]);
  const a = attempt(items[0].id, { answerText: undefined, images: [photo] });
  await service.submitAttempt(a);
  await service.settle();
  assert.equal(store.attempts.get(a.id)!.evidence, 'unreadable');
  const first = store.attempts.get(a.id)!.snapshotIds;
  const clearer = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
  await service.sendPages(a.id, { images: [clearer] });
  await service.settle();
  const regraded = store.attempts.get(a.id)!;
  assert.equal(store.attempts.size, 1);
  assert.deepEqual(regraded.earlierPageIds, first);
  assert.deepEqual(regraded.revisions?.map(r => r.evidence), ['unreadable']);
  assert.equal(regraded.status, 'complete');
  assert.equal(store.concepts.get(concepts[0].id)!.schedule.reviews, 0);
  await assert.rejects(service.sendPages(attempt(items[0].id).id, { images: [clearer] }), (e: unknown) => e instanceof PracticeError && e.status === 404);
});

test('saying it back after a miss is checked but never moves the schedule, once per idea per sitting', async () => {
  const { store, ai, attempt } = fixture();
  const checks: unknown[] = [];
  const sayBack = { check: async (input: unknown) => { checks.push(input); return { evidence: 'readable' as const, feedback: 'You named the organelle; it makes ATP, not proteins.' }; } };
  const service = new PracticeService(store, ai, { engine, clock: () => new Date('2026-12-01T10:00:00.000Z'), sayBack, recording: () => recording('mitochondria make proteins') });
  const { items, concepts } = await service.addGeneratedItems('mark', 'course', 'doc', [generated('Mitochondria')], [citation]);
  const session = await service.createSession({ id: randomUUID(), timeZone: 'UTC', kind: 'practice' });
  const right = attempt(items[0].id, { sessionId: session.id });
  await service.submitAttempt(right);
  await service.settle();
  await assert.rejects(service.sayBack(right.id, { answerText: 'ATP' }), (e: unknown) => e instanceof PracticeError && e.status === 409);
  const missed = attempt(items[0].id, { confidence: 'dont_know', answerText: undefined, sessionId: session.id });
  await service.submitAttempt(missed);
  const schedule = structuredClone(store.concepts.get(concepts[0].id)!.schedule);
  const view = await service.sayBack(missed.id, { recordingIds: [recordingId] });
  assert.equal(view.sayBack?.status, 'pending');
  await service.settle();
  const after = store.attempts.get(missed.id)!;
  assert.deepEqual([after.sayBack?.status, after.sayBack?.feedback, after.grade], ['complete', 'You named the organelle; it makes ATP, not proteins.', 'wrong']);
  assert.deepEqual(store.concepts.get(concepts[0].id)!.schedule, schedule);
  const again = attempt(items[0].id, { confidence: 'dont_know', answerText: undefined, sessionId: session.id });
  await service.submitAttempt(again);
  await assert.rejects(service.sayBack(again.id, { answerText: 'It makes ATP.' }), (e: unknown) => e instanceof PracticeError && e.status === 409);
  assert.equal(checks.length, 1);
});

test('the end-of-sitting line comes only after a hard sitting, names a next step, and never a count or talent', async () => {
  const { store, service, attempt } = fixture();
  await service.addGeneratedItems('mark', 'course', 'doc', [generated('Mitochondria'), generated('Ribosomes')], [citation, citation]);
  const session = await service.createSession({ id: randomUUID(), timeZone: 'UTC', kind: 'practice' });
  await service.submitAttempt(attempt(session.itemIds[0], { sessionId: session.id, answerText: 'the cell' }));
  await service.settle();
  assert.equal((await service.sittingEffort(session.id)).line, null);
  await service.submitAttempt(attempt(session.itemIds[1], { sessionId: session.id, confidence: 'unsure', answerText: 'no idea' }));
  await service.settle();
  const { line } = await service.sittingEffort(session.id);
  assert.match(line!, /^Questions that take effort help most when you can work them out\. Next time on Ribosomes, name the organelle\.$/);
  assert.doesNotMatch(line!, /\d|talent|smart|natural|clever|gifted|right|wrong/i);
  assert.equal(store.sessions.size, 1);
});

test('a right Unsure answer keeps one line on why; an answer the sources cannot settle is held back like unchecked work', async () => {
  const { store, service, attempt, ai } = fixture();
  const { items, concepts } = await service.addGeneratedItems('mark', 'course', 'doc', [generated('Mitochondria')], [citation]);
  ai.extra = { why: 'The passage says mitochondria make ATP.' };
  const unsure = attempt(items[0].id, { confidence: 'unsure' });
  await service.submitAttempt(unsure);
  await service.settle();
  assert.equal(store.attempts.get(unsure.id)!.why, 'The passage says mitochondria make ATP.');
  const reviews = store.concepts.get(concepts[0].id)!.schedule.reviews;
  ai.extra = { groundingStatus: 'insufficient_source' };
  const unsettled = attempt(items[0].id);
  await service.submitAttempt(unsettled);
  await service.settle();
  const held = store.attempts.get(unsettled.id)!;
  assert.deepEqual([held.grade, held.unchecked, held.groundingStatus, held.why], [undefined, true, 'insufficient_source', undefined]);
  assert.equal(store.concepts.get(concepts[0].id)!.schedule.reviews, reviews);
});

class FakeVerify implements VerifyAI {
  solveCalls: Exercise[] = []; judgeCalls: JudgeInput[] = [];
  verdicts: Partial<Verdict>[] = []; gate?: Promise<void>;
  async solve(exercise: Exercise) {
    this.solveCalls.push(structuredClone(exercise));
    return [{ model: 'solver-a', answer: 'x = 4', steps: 'Subtract 2.', confidence: 'high' as const }, { model: 'solver-b', answer: 'x = 4', steps: 'Move 2 across.', confidence: 'high' as const }];
  }
  async judge(input: JudgeInput): Promise<Verdict> {
    this.judgeCalls.push(structuredClone(input));
    if (this.gate) await this.gate;
    return { verdict: 'holds', agreeing: 2, solversAgree: true, supportIds: [], corrected: '', reason: 'Both solutions reach x = 4.', reply: '', model: 'judge-model', ...this.verdicts.shift() };
  }
}
const WORKING = 'Imprint working: x = 4';
function verifying(sources?: PracticeOptions['sources']) {
  const { store, ai, attempt } = fixture();
  const verify = new FakeVerify();
  const service = new PracticeService(store, ai, { engine, clock: () => new Date('2026-12-01T10:00:00.000Z'), verify, ...(sources ? { sources } : {}) });
  const add = async () => (await service.addGeneratedItems('mark', 'course', 'doc', [generated('Equation', { form: 'problem', reference: WORKING })], [citation])).items[0];
  return { store, ai, attempt, verify, service, add };
}
const graded = async (store: FakeStore, id: string) => { while (store.attempts.get(id)?.status !== 'complete') await new Promise(resolve => setImmediate(resolve)); };

test("solvers never receive Imprint's working or the learner's answer", async () => {
  const { store, attempt, verify, service, add } = verifying();
  const item = await add();
  const a = attempt(item.id, { answerText: 'LEARNER-ANSWER-7' });
  await service.submitAttempt(a);
  await service.settle();
  await service.dispute(a.id, { argument: 'The answer is 7, not 4.' });
  await service.settle();
  assert.equal(verify.solveCalls.length, 2);
  for (const call of verify.solveCalls) for (const secret of [WORKING, 'LEARNER-ANSWER-7', 'not 4']) assert.ok(!JSON.stringify(call).includes(secret));
  assert.ok(JSON.stringify(verify.judgeCalls.at(-1)).includes('LEARNER-ANSWER-7'));
  assert.equal(store.attempts.get(a.id)!.dispute?.turns.length, 2);
});

test("a new item with Imprint's own working is checked in the background before anyone answers it", async () => {
  const { store, verify, service, add } = verifying();
  const item = await add();
  await service.settle();
  const check = store.items.get(item.id)!.checks![0];
  assert.equal(store.attempts.size, 0);
  assert.equal(verify.solveCalls.length, 1);
  assert.deepEqual([check.status, check.revision, check.reference, check.solutions?.map(s => s.model), check.judge?.model], ['checked', 1, WORKING, ['solver-a', 'solver-b'], 'judge-model']);
  await service.recover();
  await service.settle();
  assert.equal(verify.solveCalls.length, 1);
});

test('wrong working becomes a corrected revision, checked once more, and earlier answers are graded again against it', async () => {
  const { store, ai, attempt, verify, service, add } = verifying();
  let release!: () => void;
  verify.gate = new Promise(resolve => { release = resolve; });
  verify.verdicts = [{ verdict: 'wrong', agreeing: 0, solversAgree: true, corrected: 'Corrected working: the mitochondria give x = 4' }, { verdict: 'holds' }];
  const item = await add();
  const a = attempt(item.id);
  await service.submitAttempt(a);
  await graded(store, a.id);
  assert.deepEqual([store.attempts.get(a.id)!.grade, store.attempts.get(a.id)!.unchecked], [undefined, true]);
  release();
  await service.settle();
  const fixed = store.items.get(item.id)!;
  assert.deepEqual([fixed.revision, fixed.reference, fixed.checks?.map(c => [c.revision, c.reason, c.status, c.reference])],
    [2, 'Corrected working: the mitochondria give x = 4', [[1, 'new', 'wrong', WORKING], [2, 'correction', 'checked', 'Corrected working: the mitochondria give x = 4']]]);
  const after = store.attempts.get(a.id)!;
  assert.deepEqual([after.asked?.reference, after.key, after.grade, after.unchecked, after.revisions?.length],
    [WORKING, { revision: 2, reference: 'Corrected working: the mitochondria give x = 4' }, 'right', undefined, 1]);
  const last = ai.gradeCalls.at(-1)!.items[0];
  assert.deepEqual([last.reference, last.tutorWorking], ['Corrected working: the mitochondria give x = 4', { checked: true }]);
});

test('a passage that only restates the exercise is never support', async () => {
  const exerciseOnly = { id: 'chunk-1', text: 'The mitochondria make ATP.', fromPage: 2, toPage: 2 };
  const { store, verify, service, add } = verifying(async () => [exerciseOnly]);
  verify.verdicts = [{ verdict: 'holds', agreeing: 0, solversAgree: false, supportIds: ['chunk-1'] }];
  const item = await add();
  await service.settle();
  assert.deepEqual(verify.judgeCalls[0].exercise.passages, []);
  const check = store.items.get(item.id)!.checks![0];
  assert.deepEqual([check.status, check.judge?.supportIds], ['undecided', []]);
  assert.equal(restatesExercise('The mitochondria make ATP.', item), true);
  assert.equal(restatesExercise('The mitochondria make ATP. Each turn of the cycle yields two molecules, so ten turns yield twenty.', item), false);
});

test('an answer on undecided working is never scored, even when the grader calls it supported and right', async () => {
  const { store, ai, attempt, verify, service, add } = verifying();
  verify.verdicts = [{ verdict: 'undecided', agreeing: 1, solversAgree: false }];
  ai.extra = { groundingStatus: 'supported' };
  const item = await add();
  await service.settle();
  const a = attempt(item.id);
  await service.submitAttempt(a);
  await service.settle();
  const held = store.attempts.get(a.id)!;
  assert.deepEqual([held.grade, held.unchecked], [undefined, true]);
  assert.equal(store.concepts.get(item.conceptId)!.schedule.reviews, 0);
  assert.equal((await service.getAttempts([a.id]))[0].working, 'undecided');
  assert.deepEqual((await service.undecided()).map(card => card.attempt.id), [a.id]);
});

test('each dispute turn is stored with its check, and nothing earlier is overwritten', async () => {
  const { store, attempt, verify, service, add } = verifying();
  const item = await add();
  await service.settle();
  const a = attempt(item.id, { answerText: 'a cell answer' });
  await service.submitAttempt(a);
  await service.settle();
  verify.verdicts = [{ verdict: 'holds', reply: 'My working holds: both solutions reach x = 4.' }];
  await service.disagree(a.id, { argument: 'It should be 5.' });
  await service.settle();
  verify.verdicts = [{ verdict: 'wrong', agreeing: 0, solversAgree: true, corrected: 'x = 5', reply: 'My working was wrong.' }, { verdict: 'holds' }];
  await service.dispute(a.id, { argument: 'Check the sign again.' });
  await service.settle();
  const after = store.attempts.get(a.id)!;
  assert.deepEqual(after.dispute?.turns.map(t => [t.by, t.text, t.outcome]), [
    ['learner', 'It should be 5.', undefined], ['imprint', 'My working holds: both solutions reach x = 4.', 'held'],
    ['learner', 'Check the sign again.', undefined], ['imprint', 'My working was wrong.', 'corrected']]);
  assert.equal(after.dispute?.status, 'open');
  assert.equal(after.asked?.reference, WORKING);
  assert.equal(after.key?.reference, 'x = 5');
  assert.ok((after.revisions?.length ?? 0) >= 2);
  const fixed = store.items.get(item.id)!;
  assert.deepEqual(fixed.checks?.map(c => [c.revision, c.reason, c.status]), [[1, 'new', 'checked'], [1, 'dispute', 'checked'], [1, 'dispute', 'wrong'], [2, 'correction', 'checked']]);
  assert.equal(fixed.checks?.[0].reference, WORKING);
});
