import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { COURSE_TINTS, courseTint, UNSORTED_AREA_ID, type DocumentAnnotation, type LibraryCourse, type LibraryDocument, type LibraryMark, type LibraryWorkspace, type OrganizeProposal, type ScannedPage } from '../shared/library.js';
import type { Citation, PracticeConcept } from '../shared/practice.js';
import type { ExtractedLearning, GeneratedItem, LearningInput, LibraryAI, LibraryStore, LibraryTx, OrganizeInput, OrganizeSuggestion, PageExtractor } from '../server/library-contracts.js';
import type { Learning } from '../shared/learnings.js';
import { chunkPages, LibraryError, LibraryService, resolveOffset, type LibraryPractice, type LibraryServiceOptions, type PracticeSource } from '../server/library-service.js';
import type { LearningRequest } from '../server/library-ai.js';
import { PreferencesStore } from '../server/preferences-store.js';
import { textPages } from '../shared/text-pages.js';

type State = {
  courses: LibraryCourse[]; workspaces: LibraryWorkspace[]; proposals: OrganizeProposal[]; documents: LibraryDocument[]; marks: LibraryMark[]; pages: Map<string, { page: number; text: string }[]>;
  files: Map<string, { data: Buffer; mimeType: string }>; concepts: PracticeConcept[]; learnings: Learning[]; numbers: Map<string, number>; scans: Map<string, ScannedPage[]>;
};
function memoryStore() {
  let state: State = { courses: [], workspaces: [], proposals: [], documents: [], marks: [], pages: new Map(), files: new Map(), concepts: [], learnings: [], numbers: new Map(), scans: new Map() };
  const put = <T extends { id: string }>(list: T[], value: T) => { const i = list.findIndex(x => x.id === value.id); if (i < 0) list.push(structuredClone(value)); else list[i] = structuredClone(value); };
  const unsupported = () => { throw new Error('unused'); };
  const tx: LibraryTx = {
    putCourse: c => put(state.courses, c),
    deleteCourse: id => { state.courses = state.courses.filter(c => c.id !== id); state.workspaces = state.workspaces.filter(w => w.areaId !== id); state.documents = state.documents.filter(d => d.courseId !== id); },
    putWorkspace: w => put(state.workspaces, w),
    deleteWorkspace: id => { if (state.documents.some(d => d.workspaceId === id)) throw new Error('Workspace still holds documents.'); state.workspaces = state.workspaces.filter(w => w.id !== id); },
    putProposal: p => put(state.proposals, p),
    putDocument: d => put(state.documents, d),
    deleteDocument: id => { state.documents = state.documents.filter(d => d.id !== id); state.marks = state.marks.filter(m => m.documentId !== id); state.pages.delete(id); },
    putFile: (data, mimeType) => { const sha = createHash('sha256').update(data).digest('hex'); state.files.set(sha, { data, mimeType }); return sha; },
    putPages: (documentId, pages) => state.pages.set(documentId, [...(state.pages.get(documentId) ?? []).filter(p => !pages.some(q => q.page === p.page)), ...structuredClone(pages)].sort((a, b) => a.page - b.page)),
    putMark: m => put(state.marks, m),
    deleteMark: id => { state.marks = state.marks.filter(m => m.id !== id); },
    putConcept: c => put(state.concepts, c),
    putLearning: l => put(state.learnings, l),
    deleteLearning: id => { state.learnings = state.learnings.filter(l => l.id !== id); },
    nextLearningNumber: scope => { const next = (state.numbers.get(scope) ?? 0) + 1; state.numbers.set(scope, next); return next; },
    putScan: (documentId, scan) => { state.scans.set(documentId, [...state.scans.get(documentId) ?? [], structuredClone(scan)]); },
    putRevision: unsupported, putAnnotations: unsupported,
    putItem: unsupported, putAttempt: unsupported, putSession: unsupported, putFreeRecall: unsupported, putWeekly: unsupported, saveSnapshot: unsupported,
  };
  const store: LibraryStore & { state: () => State } = {
    state: () => state,
    readLibrary: () => structuredClone({ courses: state.courses, documents: state.documents }),
    readWorkspaces: () => structuredClone([...state.workspaces].sort((a, b) => a.order - b.order)),
    readProposals: () => structuredClone(state.proposals),
    readMarks: documentId => structuredClone(state.marks.filter(m => m.documentId === documentId)),
    readPages: (documentId, from, to) => structuredClone((state.pages.get(documentId) ?? []).filter(p => p.page >= from && p.page <= to)),
    readFile: sha => state.files.get(sha) ?? null,
    readConcepts: filter => structuredClone(state.concepts.filter(c => (!filter?.courseId || c.courseId === filter.courseId) && (!filter?.status || c.status === filter.status) && (!filter?.dueOnOrBefore || c.schedule.dueDay <= filter.dueOnOrBefore) && (!filter?.documentId || c.documentId === filter.documentId))),
    readThinPages: (documentId, characters) => (state.pages.get(documentId) ?? []).filter(p => p.text.trim().length < characters).map(p => p.page), readScan: documentId => structuredClone(state.scans.get(documentId) ?? []),
    readRevisions: () => [], readRevisionFile: () => null, readAnnotations: () => [],
    readLearnings: filter => structuredClone(state.learnings.filter(l => (!filter?.id || l.id === filter.id) && (!filter?.documentId || l.documentId === filter.documentId) && (!filter?.markId || l.markId === filter.markId)
      && (!filter?.workspaceId || l.workspaceId === filter.workspaceId) && (!filter?.courseId || l.courseId === filter.courseId))),
    readItems: () => [], readItemsById: () => [], readAttempts: () => [], readSession: () => null, readFreeRecall: () => null, readFreeRecalls: () => [], readSnapshot: () => null, readWeekly: () => null,
    update: work => {
      const backup = { ...state, courses: structuredClone(state.courses), workspaces: structuredClone(state.workspaces), proposals: structuredClone(state.proposals), documents: structuredClone(state.documents), marks: structuredClone(state.marks), pages: new Map(state.pages), files: new Map(state.files), concepts: structuredClone(state.concepts), learnings: structuredClone(state.learnings), numbers: new Map(state.numbers) };
      try { return work(tx); } catch (error) { state = backup; throw error; }
    },
  };
  return store;
}

type AIInput = Parameters<LibraryAI['generateItems']>[0];
function fixture(options: { pdf?: { page: number; text: string }[]; ai?: boolean; passageThreads?: LibraryServiceOptions['passageThreads']; learningMode?: LibraryServiceOptions['learningMode']; onWorkspaceDeleted?: LibraryServiceOptions['onWorkspaceDeleted'] } = {}) {
  const store = memoryStore();
  const practiceCalls: { method: string; args: unknown[] }[] = [];
  const practice: LibraryPractice = {
    addGeneratedItems: (...args) => { practiceCalls.push({ method: 'addGeneratedItems', args }); },
    suspendSource: (...args) => { practiceCalls.push({ method: 'suspendSource', args }); },
    resumeSource: (...args) => { practiceCalls.push({ method: 'resumeSource', args }); },
    deferMark: (...args) => { practiceCalls.push({ method: 'deferMark', args }); },
  };
  let gate: Promise<void> | undefined;
  let extractFailure: Error | undefined;
  const extractor: PageExtractor = {
    async pdfPages(_bytes, onProgress) {
      if (gate) await gate;
      if (extractFailure) throw extractFailure;
      const pages = options.pdf ?? [];
      for (let i = 0; i < pages.length; i += 2) onProgress?.(Math.min(i + 2, pages.length), pages.length);
      return pages.map(p => ({ ...p, label: String(p.page) }));
    },
  };
  const aiCalls: AIInput[] = [];
  const organizeCalls: OrganizeInput[] = [];
  let organizeReply: (input: OrganizeInput) => OrganizeSuggestion | null = () => null;
  let respond: (input: AIInput) => GeneratedItem[] | Promise<GeneratedItem[]> = input => [item('Topic', input.sectionText.trim().split(/\s+/).slice(0, 4).join(' '))];
  const learnCalls: LearningRequest[] = [];
  let learn: (input: LearningInput) => ExtractedLearning | null = () => null;
  const ai: LibraryAI = {
    generateItems: async input => { aiCalls.push(input); if (gate) await gate; return respond(input); },
    extractLearning: async input => {
      learnCalls.push(input);
      const generation: AIInput = { ...(input.courseGoal ? { courseGoal: input.courseGoal } : {}), sectionText: input.pages.map(p => p.text).join('\n\n'), existingConcepts: input.existingConcepts, typeRegistry: input.typeRegistry, maxConcepts: input.maxConcepts };
      if (input.maxConcepts) aiCalls.push(generation);
      if (gate) await gate;
      return { learning: learn(input), items: input.maxConcepts ? await respond(generation) : [] };
    },
    generateLinkItem: async () => null,
    gradeBatch: async () => ({}), compareFreeRecall: async () => ({ remembered: [], forgotten: [] }), weeklyQuestion: async () => '', commentParagraph: async () => '', reviewSummarySheet: async () => [],
    organize: async input => { organizeCalls.push(input); return organizeReply(input); },
  };
  const announced: OrganizeProposal[] = [];
  const readyLearnings: Learning[] = [];
  const service = new LibraryService(store, extractor, options.ai === false ? null : ai, practice, { today: () => '2026-12-06', announce: proposal => { announced.push(proposal); },
    markChunks: () => [{ id: 'chunk-1', kind: 'page', fromPage: 1, toPage: 1 }, { id: 'chunk-2', kind: 'page', fromPage: 1, toPage: 3 }, { id: 'note', kind: 'annotation', fromPage: 1, toPage: 3 }],
    learningChunkIds: id => [`${id}-chunk`], onLearningReady: learning => { readyLearnings.push(learning); }, passageThreads: options.passageThreads, learningMode: options.learningMode, onWorkspaceDeleted: options.onWorkspaceDeleted });
  return {
    store, service, practiceCalls, aiCalls, organizeCalls, announced, learnCalls, readyLearnings,
    learnWith(fn: typeof learn) { learn = fn; },
    organizeWith(fn: typeof organizeReply) { organizeReply = fn; },
    setGate(value: Promise<void> | undefined) { gate = value; },
    failExtraction(error: Error | undefined) { extractFailure = error; },
    respond(fn: typeof respond) { respond = fn; },
  };
}
function item(conceptTitle: string, sourceQuote: string, extra: Partial<GeneratedItem> = {}): GeneratedItem {
  return { conceptTitle, importance: 2, association: false, form: 'define', phrasings: [`What is ${conceptTitle}?`], reference: `${conceptTitle} reference`, sourceQuote, selfContained: true, ...extra };
}
const pdf = Buffer.from('%PDF-1.7 synthetic');
const quote = (exact: string, prefix = '', suffix = '') => ({ exact, prefix, suffix });
async function readyPdf(f: ReturnType<typeof fixture>) {
  const course = f.service.createCourse({ id: randomUUID(), title: 'Biology', goal: 'Pass the exam' });
  const doc = f.service.upload(course.id, { id: randomUUID(), title: 'Cells', filename: 'cells.pdf' }, pdf, 'application/pdf');
  await f.service.settle();
  return { course, doc: f.service.document(doc.id) };
}
const status = (code: number) => (error: unknown) => error instanceof LibraryError && error.status === code;
const pdfPages = [
  { page: 1, text: 'Cells are the basic unit of life. Mitochondria produce energy.' },
  { page: 2, text: 'Ribosomes build proteins. The nucleus stores DNA.' },
  { page: 3, text: 'Membranes control transport. Diffusion moves molecules.' },
  { page: 4, text: '' },
];

test('textPages splits at paragraph breaks into ~3k pages and hard-splits long paragraphs', () => {
  const para = (n: number) => `${'word '.repeat(n).trim()}.`;
  const pages = textPages([para(300), para(300), para(300), para(2000)].join('\n\n'));
  assert.ok(pages.length >= 4);
  assert.ok(pages.every(p => p.text.length <= 3000));
  assert.deepEqual(pages.map(p => p.page), pages.map((_, i) => i + 1));
  assert.equal(pages[0].text.split('\n\n').length, 1 + Number(para(300).length * 2 + 2 <= 3000));
  assert.deepEqual(textPages('﻿a\r\n\r\nb').map(p => p.text), ['a\n\nb']);
  assert.deepEqual(textPages('   \n\n  '), []);
});

test('resolveOffset finds the quote end with whitespace normalisation and prefix/suffix disambiguation', () => {
  const text = 'Alpha beta.\nGamma   delta. Alpha beta. Omega.';
  assert.equal(resolveOffset(text, quote('Gamma delta.')), text.indexOf('delta.') + 'delta.'.length);
  assert.equal(resolveOffset(text, quote('Alpha beta.')), 'Alpha beta.'.length);
  assert.equal(resolveOffset(text, quote('Alpha beta.', 'delta.', 'Omega')), text.lastIndexOf('Alpha beta.') + 'Alpha beta.'.length);
  assert.equal(resolveOffset(text, quote('missing')), text.length);
  assert.equal(resolveOffset(text), text.length);
});

test('chunkPages splits by page range at the character limit', () => {
  const pages = [1, 2, 3, 4].map(page => ({ page, text: 'x'.repeat(30) }));
  assert.deepEqual(chunkPages(pages, 70).map(c => c.map(p => p.page)), [[1, 2], [3, 4]]);
  assert.deepEqual(chunkPages([{ page: 1, text: 'x'.repeat(100) }], 70).map(c => c.length), [1]);
});

test('courses are idempotent, paused through practice, and deleted with their documents', async () => {
  const f = fixture({ pdf: pdfPages });
  const id = randomUUID();
  const course = f.service.createCourse({ id, title: 'Biology' });
  assert.deepEqual(f.service.createCourse({ id, title: 'Biology' }), course);
  assert.throws(() => f.service.createCourse({ id, title: 'Chemistry' }), status(409));
  assert.throws(() => f.service.createCourse({ id: 'not-a-uuid', title: 'X' }));
  f.store.update(tx => tx.putConcept({ id: 'c1', courseId: id, title: 'Cell', sourceKind: 'mark', sourceId: 'm', importance: 2, association: false, grasped: false, status: 'active', schedule: { box: 1, dueDay: '2026-12-06', lastDay: null, rightInBox3: 0, partials: 0, lapses: 0, reviews: 0, missStreak: 0, schedulerVersion: 1 }, createdAt: '' }));
  f.service.upload(id, { id: randomUUID(), title: 'Cells', filename: 'cells.pdf' }, pdf, 'application/pdf');
  await f.service.settle();
  assert.deepEqual(f.service.view().courses.map(c => [c.documentCount, c.dueCount]), [[1, 1]]);

  assert.equal((await f.service.patchCourse(id, { paused: true, goal: 'Exam' })).paused, true);
  await f.service.patchCourse(id, { paused: true });
  await f.service.patchCourse(id, { paused: false, goal: '' });
  assert.equal(f.service.view().courses[0].goal, undefined);
  assert.deepEqual(f.practiceCalls.map(c => [c.method, ...c.args]), [['suspendSource', { courseId: id }, 'course_paused'], ['resumeSource', { courseId: id }, 'course_paused']]);
  await assert.rejects(f.service.patchCourse(randomUUID(), { title: 'X' }), status(404));

  await f.service.deleteCourse(id, false);
  assert.deepEqual(f.service.view(), { courses: [], workspaces: [], documents: [], proposals: [] });
  assert.deepEqual(f.practiceCalls.at(-1)?.args, [{ courseId: id } satisfies PracticeSource, 'source_removed']);
});

test('new courses take the least-used tint; courses without one get a stable fallback', () => {
  const f = fixture();
  const legacy = { id: randomUUID(), title: 'Legacy', paused: false, createdAt: new Date().toISOString() };
  f.store.update(tx => tx.putCourse(legacy));
  const fallback = courseTint(legacy);
  const tints = COURSE_TINTS.slice(0, 5).map(() => f.service.createCourse({ id: randomUUID(), title: 'Course' }).tint);
  assert.deepEqual(new Set([fallback, ...tints]), new Set(COURSE_TINTS));
  assert.equal(f.service.createCourse({ id: randomUUID(), title: 'Seventh' }).tint, COURSE_TINTS[0]);
  assert.equal(f.service.view().courses.find(c => c.id === legacy.id)?.tint, fallback);
});

test('PDF upload extracts in the background with progress, and is idempotent by client id', async () => {
  const f = fixture({ pdf: pdfPages });
  const course = f.service.createCourse({ id: randomUUID(), title: 'Biology' });
  let release!: () => void;
  f.setGate(new Promise(r => { release = r; }));
  const query = { id: randomUUID(), title: 'Cells', filename: 'cells.pdf' };
  const doc = f.service.upload(course.id, query, pdf, 'application/pdf; charset=binary');
  assert.equal(doc.status, 'extracting');
  assert.equal(doc.fileSha256, createHash('sha256').update(pdf).digest('hex'));
  assert.deepEqual(f.service.upload(course.id, query, pdf, 'application/pdf'), doc);
  assert.throws(() => f.service.upload(course.id, query, Buffer.from('%PDF-other'), 'application/pdf'), status(409));
  assert.throws(() => f.service.createMark(doc.id, { id: randomUUID(), anchor: { kind: 'pdf', page: 1 }, timeZone: 'UTC' }), status(409));
  release(); f.setGate(undefined);
  await f.service.settle();
  const ready = f.service.document(doc.id);
  assert.equal(ready.status, 'ready');
  assert.equal(ready.pageCount, 4);
  assert.equal(ready.extractedPages, 4);
  assert.equal(f.store.readPages(doc.id, 1, 4).length, 4);
  assert.deepEqual(f.service.file(doc.id), { data: pdf, mimeType: 'application/pdf', filename: 'cells.pdf' });
});

test('upload validation rejects unsupported, empty and mislabelled files', () => {
  const f = fixture();
  const course = f.service.createCourse({ id: randomUUID(), title: 'Biology' });
  const q = () => ({ id: randomUUID(), title: 'T', filename: 'f' });
  assert.throws(() => f.service.upload(course.id, q(), pdf, 'image/png'), status(415));
  assert.throws(() => f.service.upload(course.id, q(), Buffer.alloc(0), 'text/plain'), status(400));
  assert.throws(() => f.service.upload(course.id, q(), Buffer.from('nope'), 'application/pdf'), status(400));
  assert.throws(() => f.service.upload(course.id, q(), Buffer.from('nope'), 'application/epub+zip'), status(400));
  assert.throws(() => f.service.upload(randomUUID(), q(), pdf, 'application/pdf'), status(404));
  assert.equal(f.store.state().files.size, 0);
});

test('Markdown is paged locally; EPUB fails as unsupported; failures retry', async () => {
  const f = fixture({ pdf: pdfPages });
  const course = f.service.createCourse({ id: randomUUID(), title: 'Notes' });
  const md = f.service.upload(course.id, { id: randomUUID(), title: 'Notes', filename: 'n.md' }, Buffer.from(`# Title\n\n${'Para. '.repeat(700)}\n\nEnd.`), 'text/markdown');
  const epub = f.service.upload(course.id, { id: randomUUID(), title: 'Book', filename: 'b.epub' }, Buffer.from('PK\u0003\u0004'), 'application/epub+zip');
  f.failExtraction(new LibraryError(422, 'Broken PDF.'));
  const broken = f.service.upload(course.id, { id: randomUUID(), title: 'Broken', filename: 'b.pdf' }, pdf, 'application/pdf');
  await f.service.settle();
  const mdDoc = f.service.document(md.id);
  assert.equal(mdDoc.status, 'ready');
  assert.equal(mdDoc.pageCount, 3);
  assert.equal(f.store.readPages(md.id, 1, 1)[0].text, '# Title');
  assert.deepEqual(f.service.document(epub.id).error, 'EPUB extraction is not yet supported.');
  assert.equal(f.service.document(broken.id).status, 'failed');
  assert.throws(() => f.service.retryDocument(md.id), status(409));
  f.failExtraction(undefined);
  assert.equal(f.service.retryDocument(broken.id).status, 'extracting');
  await f.service.settle();
  assert.equal(f.service.document(broken.id).status, 'ready');
  assert.equal(f.service.document(broken.id).error, undefined);
});

test('reading position is validated and stored on the document', async () => {
  const f = fixture({ pdf: pdfPages });
  const { doc } = await readyPdf(f);
  assert.deepEqual(f.service.setPosition(doc.id, { page: 3, zoom: 1.25 }), { ok: true });
  const { position } = f.service.document(doc.id);
  assert.equal(position?.page, 3);
  assert.ok(position?.updatedAt);
  assert.throws(() => f.service.setPosition(doc.id, { page: 0 }));
});

test('marks resolve sections server-side, generate grounded items and hand them to practice', async () => {
  const f = fixture({ pdf: pdfPages });
  const { course, doc } = await readyPdf(f);
  f.respond(input => [
    item('Mitochondria', 'Mitochondria   produce\nenergy.', { importance: 3 }),
    item('Ribosome', 'Ribosomes build proteins.', { existingConceptId: 'unknown-id' }),
    item('Invented', 'Not in the text at all.'),
    item('Blank', '   '),
    ...(input.sectionText.includes('nucleus') ? [] : [item('Leak', 'The nucleus stores DNA.')]),
  ]);
  const first = f.service.createMark(doc.id, { id: randomUUID(), anchor: { kind: 'pdf', page: 2, quote: quote('Ribosomes build proteins.') }, timeZone: 'Europe/London' });
  assert.equal(first.kind, 'new');
  assert.equal(first.recall, 'pending');
  assert.deepEqual(first.section, { fromPage: 1, toPage: 2, offset: 'Ribosomes build proteins.'.length });
  await f.service.settle();
  assert.equal(f.service.document(doc.id).marks[0].recall, 'ready');
  assert.equal(f.aiCalls[0].sectionText, `${pdfPages[0].text}\n\nRibosomes build proteins.`);
  assert.equal(f.aiCalls[0].courseGoal, 'Pass the exam');
  const call = f.practiceCalls.find(c => c.method === 'addGeneratedItems')!;
  const [markId, courseId, documentId, items, citations] = call.args as [string, string, string, GeneratedItem[], Citation[]];
  assert.deepEqual([markId, courseId, documentId], [first.id, course.id, doc.id]);
  assert.deepEqual(items.map(i => i.conceptTitle), ['Mitochondria', 'Ribosome']);
  assert.equal(items[1].existingConceptId, undefined);
  assert.deepEqual(citations.map(c => [c.page, c.documentId, c.source, c.label]), [[1, doc.id, 'book', 'Cells · p. 1'], [2, doc.id, 'book', 'Cells · p. 2']]);

  const second = f.service.createMark(doc.id, { id: randomUUID(), anchor: { kind: 'pdf', page: 3, quote: quote('nothing matches') }, timeZone: 'UTC' });
  assert.deepEqual(second.section, { fromPage: 2, toPage: 3, offset: pdfPages[2].text.length });
  await f.service.settle();
  assert.equal(f.aiCalls[1].sectionText, ` The nucleus stores DNA.\n\n${pdfPages[2].text}`);

  const reread = f.service.createMark(doc.id, { id: randomUUID(), anchor: { kind: 'pdf', page: 2, quote: quote('The nucleus stores DNA.') }, timeZone: 'UTC' });
  assert.deepEqual([reread.kind, reread.recall], ['reread', 'none']);
  assert.deepEqual(reread.section, { fromPage: 2, toPage: 2, offset: pdfPages[1].text.length });
  const same = f.service.createMark(doc.id, { id: randomUUID(), anchor: { kind: 'pdf', page: 3 }, timeZone: 'UTC' });
  assert.equal(same.kind, 'reread');
  await f.service.settle();
  assert.equal(f.aiCalls.length, 2);
});

test('mark requests are idempotent and validated', async () => {
  const f = fixture({ pdf: pdfPages });
  const { doc } = await readyPdf(f);
  const request = { id: randomUUID(), anchor: { kind: 'pdf', page: 1 }, timeZone: 'UTC' };
  const mark = f.service.createMark(doc.id, request);
  assert.deepEqual(f.service.createMark(doc.id, request), mark);
  assert.throws(() => f.service.createMark(doc.id, { ...request, timeZone: 'Europe/Paris' }), status(409));
  assert.throws(() => f.service.createMark(doc.id, { id: randomUUID(), anchor: { kind: 'pdf', page: 9 }, timeZone: 'UTC' }), status(400));
  assert.throws(() => f.service.createMark(doc.id, { id: randomUUID(), anchor: { kind: 'text', page: 1 }, timeZone: 'UTC' }), status(400));
  assert.throws(() => f.service.createMark(doc.id, { id: randomUUID(), anchor: { kind: 'pdf', page: 1 }, timeZone: 'Not/AZone' }));
  await f.service.settle();
  assert.equal(f.aiCalls.length, 1);
});

test('an empty text layer fails recall with No readable text, and a missing tutor fails generation', async () => {
  const f = fixture({ pdf: [{ page: 1, text: '' }, { page: 2, text: '   ' }] });
  const { doc } = await readyPdf(f);
  const mark = f.service.createMark(doc.id, { id: randomUUID(), anchor: { kind: 'pdf', page: 2 }, timeZone: 'UTC' });
  assert.deepEqual([mark.recall, mark.error], ['failed', 'No readable text']);
  await f.service.settle();
  assert.equal(f.aiCalls.length, 0);

  const g = fixture({ pdf: pdfPages, ai: false });
  const ready = await readyPdf(g);
  const pending = g.service.createMark(ready.doc.id, { id: randomUUID(), anchor: { kind: 'pdf', page: 1 }, timeZone: 'UTC' });
  await g.service.settle();
  const failed = g.service.document(ready.doc.id).marks.find(m => m.id === pending.id)!;
  assert.equal(failed.recall, 'failed');
  assert.match(failed.error!, /not connected/);
});

test('long sections are chunked by page range and the concept cap keeps the most important', async () => {
  const big = Array.from({ length: 6 }, (_, i) => ({ page: i + 1, text: `Fact ${i + 1}. ${'filler '.repeat(12_000)}` }));
  const f = fixture({ pdf: big });
  const { doc } = await readyPdf(f);
  f.respond(input => {
    const n = Number(/Fact (\d+)/.exec(input.sectionText)![1]);
    return Array.from({ length: 5 }, (_, i) => item(`C${n}-${i}`, `Fact ${n}. filler`, { importance: i === 0 ? 3 : 1 }));
  });
  f.service.createMark(doc.id, { id: randomUUID(), anchor: { kind: 'pdf', page: 6 }, timeZone: 'UTC' });
  await f.service.settle();
  assert.equal(f.aiCalls.length, 3);
  assert.ok(f.aiCalls.every(c => c.sectionText.length <= 200_000 && c.maxConcepts <= 8 && c.maxConcepts >= 1));
  const items = f.practiceCalls.find(c => c.method === 'addGeneratedItems')!.args[3] as GeneratedItem[];
  assert.equal(new Set(items.map(i => i.conceptTitle)).size, 8);
  assert.deepEqual(items.filter(i => i.importance === 3).map(i => i.conceptTitle), ['C1-0', 'C3-0', 'C5-0']);
});

test('generation sends existing concepts and the type registry', async () => {
  const f = fixture({ pdf: pdfPages });
  const { course, doc } = await readyPdf(f);
  const schedule = { box: 1 as const, dueDay: '2026-12-09', lastDay: null, rightInBox3: 0, partials: 0, lapses: 0, reviews: 0, missStreak: 0, schedulerVersion: 1 };
  f.store.update(tx => {
    tx.putConcept({ id: 'c1', courseId: course.id, title: 'Cell', typeKey: 'organelle', sourceKind: 'mark', sourceId: 'm', importance: 2, association: false, grasped: false, status: 'active', schedule, createdAt: '' });
    tx.putConcept({ id: 'c2', courseId: course.id, title: 'Energy', sourceKind: 'mark', sourceId: 'm', importance: 2, association: false, grasped: false, status: 'active', schedule, createdAt: '' });
  });
  f.respond(() => [item('Mitochondria', 'Mitochondria produce energy.', { existingConceptId: 'c2', typeKey: 'organelle' })]);
  f.service.createMark(doc.id, { id: randomUUID(), anchor: { kind: 'pdf', page: 1 }, timeZone: 'UTC' });
  await f.service.settle();
  assert.deepEqual(f.aiCalls[0].existingConcepts, [{ id: 'c1', title: 'Cell' }, { id: 'c2', title: 'Energy' }]);
  assert.deepEqual(f.aiCalls[0].typeRegistry, [{ typeKey: 'organelle', name: 'organelle' }]);
  assert.equal((f.practiceCalls.find(c => c.method === 'addGeneratedItems')!.args[3] as GeneratedItem[])[0].existingConceptId, 'c2');
  assert.equal(f.service.view().courses[0].dueCount, 0);
});

test('a mark sends its workspace\'s learning mode to question writing', async () => {
  const asked: (string | undefined)[] = [];
  const f = fixture({ pdf: pdfPages, learningMode: workspaceId => { asked.push(workspaceId); return 'understand'; } });
  const { doc } = await readyPdf(f);
  f.service.createMark(doc.id, { id: randomUUID(), anchor: { kind: 'pdf', page: 1 }, timeZone: 'UTC' });
  await f.service.settle();
  assert.deepEqual(asked, [doc.workspaceId]);
  assert.ok(f.learnCalls.length && f.learnCalls.every(call => call.learningMode === 'understand'));
  const unset = fixture({ pdf: pdfPages });
  const other = await readyPdf(unset);
  unset.service.createMark(other.doc.id, { id: randomUUID(), anchor: { kind: 'pdf', page: 1 }, timeZone: 'UTC' });
  await unset.service.settle();
  assert.equal(unset.learnCalls[0].learningMode, undefined);
});

test('undo removes only the latest mark and suspends its items; skip defers through practice', async () => {
  const f = fixture({ pdf: pdfPages });
  const { doc } = await readyPdf(f);
  const a = f.service.createMark(doc.id, { id: randomUUID(), anchor: { kind: 'pdf', page: 1 }, timeZone: 'UTC' });
  await f.service.settle();
  const b = f.service.createMark(doc.id, { id: randomUUID(), anchor: { kind: 'pdf', page: 2 }, timeZone: 'Asia/Tokyo' });
  await assert.rejects(f.service.skipMark(b.id), status(409));
  await f.service.settle();
  await assert.rejects(f.service.undoMark(a.id), status(409));

  const skipped = await f.service.skipMark(b.id);
  assert.equal(skipped.recall, 'skipped');
  assert.deepEqual(await f.service.skipMark(b.id), skipped);
  assert.deepEqual(f.practiceCalls.filter(c => c.method === 'deferMark').map(c => c.args), [[b.id, 'Asia/Tokyo']]);

  assert.deepEqual(await f.service.undoMark(b.id), { ok: true });
  assert.deepEqual(f.practiceCalls.at(-1), { method: 'suspendSource', args: [{ markId: b.id }, 'source_removed'] });
  assert.deepEqual(f.service.document(doc.id).marks.map(m => m.id), [a.id]);
  await assert.rejects(f.service.undoMark(b.id), status(404));
  await f.service.undoMark(a.id);
  assert.equal(f.service.document(doc.id).marks.length, 0);
});

test('undo during generation discards the late result', async () => {
  const f = fixture({ pdf: pdfPages });
  const { doc } = await readyPdf(f);
  let release!: () => void;
  f.setGate(new Promise(r => { release = r; }));
  const mark = f.service.createMark(doc.id, { id: randomUUID(), anchor: { kind: 'pdf', page: 1 }, timeZone: 'UTC' });
  await new Promise(r => setImmediate(r));
  assert.equal(f.service.document(doc.id).marks[0].recall, 'generating');
  await f.service.undoMark(mark.id);
  release(); f.setGate(undefined);
  await f.service.settle();
  assert.equal(f.practiceCalls.filter(c => c.method === 'addGeneratedItems').length, 0);
  assert.equal(f.service.document(doc.id).marks.length, 0);
});

test('AI failures fail the mark with a safe message, and retry regenerates', async () => {
  const f = fixture({ pdf: pdfPages });
  const { doc } = await readyPdf(f);
  f.respond(() => { throw new Error('secret provider internals'); });
  const mark = f.service.createMark(doc.id, { id: randomUUID(), anchor: { kind: 'pdf', page: 1 }, timeZone: 'UTC' });
  await f.service.settle();
  const failed = f.service.document(doc.id).marks[0];
  assert.equal(failed.recall, 'failed');
  assert.doesNotMatch(failed.error!, /secret/);
  assert.throws(() => f.service.retryMark(randomUUID()), status(404));
  f.respond(() => [item('Mitochondria', 'Mitochondria produce energy.')]);
  assert.equal(f.service.retryMark(mark.id).recall, 'pending');
  await f.service.settle();
  const ready = f.service.document(doc.id).marks[0];
  assert.deepEqual([ready.recall, ready.error], ['ready', undefined]);
  assert.throws(() => f.service.retryMark(mark.id), status(409));
});

test('recover fails interrupted extraction and generation; stop halts the queue', async () => {
  const f = fixture({ pdf: pdfPages });
  const { course, doc } = await readyPdf(f);
  f.store.update(tx => {
    tx.putDocument({ ...doc, id: 'stuck', status: 'extracting', extractedPages: 2 });
    tx.putMark({ id: 'm1', documentId: doc.id, createdAt: '2026-12-06T10:00:00.000Z', timeZone: 'UTC', anchor: { kind: 'pdf', page: 1 }, section: { fromPage: 1, toPage: 1, offset: 10 }, kind: 'new', recall: 'generating' });
  });
  f.service.recover();
  assert.equal(f.service.document('stuck').status, 'failed');
  assert.match(f.service.document('stuck').error!, /interrupted/);
  assert.equal(f.service.document(doc.id).marks[0].recall, 'failed');

  f.service.stop();
  const later = f.service.upload(course.id, { id: randomUUID(), title: 'Later', filename: 'l.pdf' }, Buffer.from('%PDF-later'), 'application/pdf');
  await f.service.settle();
  assert.equal(f.service.document(later.id).status, 'extracting');
});

test('deleting a document keeps or suspends its items', async () => {
  const f = fixture({ pdf: pdfPages });
  const { doc } = await readyPdf(f);
  await f.service.deleteDocument(doc.id, true);
  assert.equal(f.practiceCalls.length, 0);
  await assert.rejects(f.service.deleteDocument(doc.id, false), status(404));
  const other = await readyPdf(f);
  await f.service.deleteDocument(other.doc.id, false);
  assert.deepEqual(f.practiceCalls, [{ method: 'suspendSource', args: [{ documentId: other.doc.id }, 'source_removed'] }]);
  assert.throws(() => f.service.document(other.doc.id), status(404));
});

const reviewedSchedule = { box: 2 as const, dueDay: '2026-12-06', lastDay: '2026-12-03', rightInBox3: 0, partials: 1, lapses: 0, reviews: 3, missStreak: 0, schedulerVersion: 1 };
const conceptOn = (documentId: string, id: string, courseId = UNSORTED_AREA_ID): PracticeConcept => ({
  id, courseId, title: 'Cell', sourceKind: 'mark', sourceId: 'm', documentId, importance: 2, association: false, grasped: true, status: 'active', schedule: reviewedSchedule, createdAt: '2026-12-01T00:00:00.000Z',
});
const markdown = (title: string, text = `# ${title}\n\nMitochondria produce energy.`) => [{ id: randomUUID(), title, filename: `${title}.md` }, Buffer.from(text), 'text/markdown'] as const;
const organizeAgain = (service: LibraryService, documentId: string) => (service as unknown as { organize(id: string): Promise<void> }).organize(documentId);

test('an unsorted resource is proposed a place once ready; accepting re-points its concepts and keeps their schedules', async () => {
  const f = fixture();
  const area = f.service.createCourse({ id: randomUUID(), title: 'Biology' });
  const workspace = f.service.createWorkspace({ id: randomUUID(), areaId: area.id, title: 'Cells', goal: 'Know the organelles' });
  f.organizeWith(input => ({ documentIds: [input.resource.id], target: { workspaceId: workspace.id }, reason: 'Cell notes fits Biology, Cells.' }));
  const doc = f.service.uploadUnsorted(...markdown('Cell notes'));
  assert.deepEqual([doc.courseId, doc.workspaceId], [undefined, undefined]);
  await f.service.settle();
  assert.deepEqual(f.organizeCalls[0].areas, [{ id: area.id, title: 'Biology', workspaces: [{ id: workspace.id, title: 'Cells', goal: 'Know the organelles', resources: [] }] }]);
  assert.match(f.organizeCalls[0].resource.text, /Mitochondria produce energy/);
  const [proposal] = f.announced;
  assert.deepEqual([proposal.status, proposal.reason, proposal.documentIds], ['proposed', 'Cell notes fits Biology, Cells.', [doc.id]]);
  assert.deepEqual(proposal.actions, [{ kind: 'place', documentId: doc.id, areaId: area.id, workspaceId: workspace.id }]);
  assert.deepEqual(f.service.view().proposals, [proposal]);

  f.store.update(tx => tx.putConcept(conceptOn(doc.id, 'c1')));
  const view = f.service.acceptProposal(proposal.id);
  assert.deepEqual([view.documents[0].courseId, view.documents[0].workspaceId], [area.id, workspace.id]);
  assert.deepEqual(view.workspaces.map(w => [w.documentCount, w.dueCount]), [[1, 1]]);
  assert.deepEqual(view.courses.map(c => [c.documentCount, c.dueCount]), [[1, 1]]);
  assert.deepEqual(f.store.state().concepts, [conceptOn(doc.id, 'c1', area.id)]);
  assert.equal(f.service.acceptProposal(proposal.id).proposals[0].status, 'accepted');
  assert.throws(() => f.service.dismissProposal(proposal.id), status(409));

  f.service.placeDocument(doc.id, {});
  assert.deepEqual(f.store.state().concepts, [conceptOn(doc.id, 'c1')]);
});

test('undo restores areas, workspaces, placements and concepts exactly, latest accepted first', async () => {
  const f = fixture();
  f.service.createCourse({ id: randomUUID(), title: 'Biology' });
  const a = f.service.uploadUnsorted(...markdown('Chance'));
  await f.service.settle();
  assert.equal(f.announced.length, 0);
  f.store.update(tx => tx.putConcept(conceptOn(a.id, 'ca')));
  f.organizeWith(input => ({ documentIds: [input.resource.id, ...input.unsorted.map(d => d.id)], target: { area: { title: 'Mathematics' }, workspace: { title: 'Probability', goal: 'Reason about chance' } }, reason: 'These two books both cover probability.' }));
  const b = f.service.uploadUnsorted(...markdown('Dice'));
  await f.service.settle();
  const [proposal] = f.announced;
  assert.deepEqual(proposal.documentIds, [b.id, a.id]);
  assert.deepEqual(proposal.actions.map(action => action.kind), ['create_area', 'create_workspace', 'place', 'place']);

  const snapshot = () => structuredClone((({ courses, workspaces, documents, concepts }) => ({ courses, workspaces, documents, concepts }))(f.store.state()));
  const before = snapshot();
  const accepted = f.service.acceptProposal(proposal.id);
  const created = accepted.courses.find(c => c.title === 'Mathematics')!;
  const probability = accepted.workspaces.find(w => w.title === 'Probability')!;
  assert.deepEqual([probability.areaId, probability.goal, probability.documentCount], [created.id, 'Reason about chance', 2]);
  assert.equal(f.store.state().concepts[0].courseId, created.id);

  const other = f.service.createWorkspace({ id: randomUUID(), areaId: created.id, title: 'Statistics' });
  const later: OrganizeProposal = { id: randomUUID(), createdAt: new Date(Date.now() + 1000).toISOString(), documentIds: [a.id], reason: 'Chance fits Statistics.', status: 'proposed',
    actions: [{ kind: 'place', documentId: a.id, areaId: created.id, workspaceId: other.id }] };
  f.store.update(tx => tx.putProposal(later));
  f.service.acceptProposal(later.id);
  assert.throws(() => f.service.undoProposal(proposal.id), status(409));
  f.service.undoProposal(later.id);
  f.service.deleteWorkspace(other.id);

  const undone = f.service.undoProposal(proposal.id);
  assert.deepEqual(snapshot(), before);
  assert.deepEqual(undone.proposals.map(p => p.status), ['undone', 'undone']);
  assert.deepEqual(f.service.undoProposal(proposal.id).proposals[0].status, 'undone');
  assert.throws(() => f.service.acceptProposal(proposal.id), status(409));
});

test('dismissed sets are never proposed again, an open proposal blocks another, and moving by hand sets it aside', async () => {
  const f = fixture();
  const area = f.service.createCourse({ id: randomUUID(), title: 'Biology' });
  const workspace = f.service.createWorkspace({ id: randomUUID(), areaId: area.id, title: 'Cells' });
  let grouped: string[] = [];
  f.organizeWith(input => ({ documentIds: [input.resource.id, ...grouped], target: { workspaceId: workspace.id }, reason: 'Fits Biology, Cells.' }));
  const a = f.service.uploadUnsorted(...markdown('Cells'));
  await f.service.settle();
  const dismissed = f.service.dismissProposal(f.announced[0].id);
  assert.equal(dismissed.status, 'dismissed');
  assert.deepEqual(f.service.dismissProposal(dismissed.id), dismissed);
  await organizeAgain(f.service, a.id);
  assert.equal(f.announced.length, 1);

  f.organizeWith(() => { throw new Error('provider down'); });
  const b = f.service.uploadUnsorted(...markdown('Organelles'));
  await f.service.settle();
  assert.deepEqual([f.service.document(b.id).status, f.announced.length], ['ready', 1]);

  grouped = [b.id];
  f.organizeWith(input => ({ documentIds: [input.resource.id, ...grouped], target: { workspaceId: workspace.id }, reason: 'Both cover cells.' }));
  await organizeAgain(f.service, a.id);
  assert.deepEqual(f.announced.at(-1)?.documentIds, [a.id, b.id]);
  await organizeAgain(f.service, a.id);
  await organizeAgain(f.service, b.id);
  assert.equal(f.announced.length, 2);

  f.service.placeDocument(b.id, { courseId: area.id, workspaceId: workspace.id });
  assert.deepEqual(f.service.view().proposals.map(p => p.status), ['dismissed', 'dismissed']);
  assert.throws(() => f.service.placeDocument(a.id, { courseId: randomUUID(), workspaceId: workspace.id }), status(400));
});

test('without a tutor an unsorted resource stays unsorted and silent', async () => {
  const f = fixture({ ai: false });
  const doc = f.service.uploadUnsorted(...markdown('Cells'));
  await f.service.settle();
  const view = f.service.view();
  assert.deepEqual([view.documents[0].status, view.documents[0].workspaceId, view.proposals], ['ready', undefined, []]);
  assert.equal(f.service.document(doc.id).error, undefined);
});

test('workspaces hold resources; deleting one leaves its resources unsorted with their concepts', async () => {
  const f = fixture({ pdf: pdfPages });
  const { course, doc } = await readyPdf(f);
  const [first] = f.service.view().workspaces;
  assert.deepEqual([first.title, first.goal, first.order, doc.workspaceId], ['Biology', 'Pass the exam', 0, first.id]);
  const request = { id: randomUUID(), areaId: course.id, title: 'Genetics' };
  const second = f.service.createWorkspace(request);
  assert.equal(second.order, 1);
  assert.deepEqual(f.service.createWorkspace(request), second);
  assert.throws(() => f.service.createWorkspace({ ...request, title: 'Other' }), status(409));
  assert.throws(() => f.service.createWorkspace({ ...request, id: randomUUID(), areaId: randomUUID() }), status(404));
  assert.equal(f.service.patchWorkspace(second.id, { goal: 'Read genes' }).goal, 'Read genes');
  assert.equal('goal' in f.service.patchWorkspace(second.id, { goal: '' }), false);
  const placed = f.service.uploadToWorkspace(second.id, ...markdown('Genes'));
  assert.deepEqual([placed.courseId, placed.workspaceId], [course.id, second.id]);

  f.store.update(tx => tx.putConcept(conceptOn(doc.id, 'c1', course.id)));
  f.service.deleteWorkspace(first.id);
  assert.deepEqual([f.service.document(doc.id).courseId, f.service.document(doc.id).workspaceId], [undefined, undefined]);
  assert.deepEqual(f.store.state().concepts, [conceptOn(doc.id, 'c1')]);
  assert.deepEqual(f.service.view().workspaces.map(w => w.id), [second.id]);

  f.service.createMark(doc.id, { id: randomUUID(), anchor: { kind: 'pdf', page: 2 }, timeZone: 'UTC' });
  await f.service.settle();
  const [, areaId, , , citations] = f.practiceCalls.find(c => c.method === 'addGeneratedItems')!.args as [string, string, string, GeneratedItem[], Citation[]];
  assert.equal(areaId, UNSORTED_AREA_ID);
  assert.ok(citations.length && citations.every(c => c.courseId === undefined));
});

test('deleting a workspace leaves its resources unsorted and forgets its own settings', async () => {
  const preferences = new PreferencesStore(new DatabaseSync(':memory:'), 'learner');
  const f = fixture({ pdf: pdfPages, onWorkspaceDeleted: id => preferences.forgetWorkspace(id) });
  const { course, doc } = await readyPdf(f);
  const workspaceId = doc.workspaceId!;
  const kept = f.service.createWorkspace({ id: randomUUID(), areaId: course.id, title: 'Genetics' });
  preferences.update({ workspaces: { [workspaceId]: { learningMode: 'understand' }, [kept.id]: { longestGap: 30 } } });

  f.service.deleteWorkspace(workspaceId);
  assert.deepEqual([f.service.document(doc.id).courseId, f.service.document(doc.id).workspaceId], [undefined, undefined]);
  assert.deepEqual(preferences.read().workspaces, { [kept.id]: { longestGap: 30 } });
});

test('deleting an area keeps its resources unsorted and forgets its workspaces\' settings', async () => {
  const preferences = new PreferencesStore(new DatabaseSync(':memory:'), 'learner');
  const f = fixture({ pdf: pdfPages, onWorkspaceDeleted: id => preferences.forgetWorkspace(id) });
  const { course, doc } = await readyPdf(f);
  preferences.update({ workspaces: { [doc.workspaceId!]: { learningMode: 'understand' } } });

  await f.service.deleteCourse(course.id, true);
  assert.deepEqual([f.service.document(doc.id).courseId, f.service.document(doc.id).workspaceId], [undefined, undefined]);
  assert.deepEqual(preferences.read().workspaces, {});
});

test('a new mark becomes a numbered learning with grounded points, tags and items tied to it; a reread revises it', async () => {
  const f = fixture({ pdf: pdfPages });
  const { doc } = await readyPdf(f);
  f.respond(() => [item('Mitochondria', 'Mitochondria produce energy.', { importance: 3 })]);
  f.learnWith(input => ({ title: `Cells ${input.pages[0].page}`, summary: 'Organelles divide the work.', tags: ['cells', 'biology'],
    points: [{ text: 'Mitochondria make energy.', quote: 'Mitochondria produce energy.', page: 1 }] }));
  const first = f.service.createMark(doc.id, { id: randomUUID(), anchor: { kind: 'pdf', page: 2, quote: quote('Ribosomes build proteins.') }, timeZone: 'Europe/London' });
  assert.ok(first.learningId);
  assert.equal(f.service.learning(first.learningId).status, 'extracting');
  await f.service.settle();
  const one = f.service.learning(first.learningId);
  assert.deepEqual([one.number, one.status, one.title, one.fromPage, one.toPage, one.revision], [1, 'ready', 'Cells 1', 1, 2, 1]);
  assert.match(one.day, /^\d{4}-\d{2}-\d{2}$/);
  assert.deepEqual(one.tags, ['cells', 'biology']);
  assert.deepEqual(one.points.map(p => [p.quote, p.page]), [['Mitochondria produce energy.', 1]]);
  assert.deepEqual(one.chunkIds, [`${one.id}-chunk`]);
  assert.deepEqual(f.readyLearnings.map(l => l.id), [one.id]);
  assert.deepEqual(f.learnCalls[0].existingTags, []);
  const grounding = f.practiceCalls.find(c => c.method === 'addGeneratedItems')!.args[5];
  assert.deepEqual(grounding, { learningId: one.id, chunkIds: [['chunk-1', 'chunk-2']] });

  const second = f.service.createMark(doc.id, { id: randomUUID(), anchor: { kind: 'pdf', page: 3 }, timeZone: 'UTC' });
  await f.service.settle();
  assert.equal(f.service.learning(second.learningId!).number, 2);
  assert.deepEqual(f.learnCalls[1].existingTags, ['biology', 'cells']);
  assert.deepEqual(f.service.tags(), [{ tag: 'biology', count: 2 }, { tag: 'cells', count: 2 }]);

  f.service.patchLearning(one.id, { tags: ['  Cell Biology ', 'cell biology', 'Energy'] });
  assert.deepEqual(f.service.learning(one.id).tags, ['cell biology', 'energy']);
  assert.deepEqual(f.service.learnings({ tag: 'Energy' }).map(l => l.id), [one.id]);
  assert.deepEqual(f.service.learnings({}).map(l => l.number), [2, 1]);

  const reread = f.service.createMark(doc.id, { id: randomUUID(), anchor: { kind: 'pdf', page: 1 }, timeZone: 'UTC' });
  assert.deepEqual([reread.kind, reread.learningId], ['reread', one.id]);
  await f.service.settle();
  const revised = f.service.learning(one.id);
  assert.deepEqual([revised.revision, revised.status, revised.number], [2, 'ready', 1]);
  assert.deepEqual(revised.tags, ['cell biology', 'energy']);
  assert.equal(revised.points[0].id, one.points[0].id);
  assert.equal(f.learnCalls.at(-1)!.maxConcepts, 0);
  assert.equal(f.readyLearnings.length, 3);
});

test('learning numbers are per workspace or unsorted document, never reused; undo removes the learning; failures fail it', async () => {
  const f = fixture({ pdf: pdfPages });
  const { doc } = await readyPdf(f);
  f.learnWith(() => ({ title: 'Cells', summary: 'S', tags: [], points: [] }));
  f.service.createMark(doc.id, { id: randomUUID(), anchor: { kind: 'pdf', page: 1 }, timeZone: 'UTC' });
  await f.service.settle();
  const second = f.service.createMark(doc.id, { id: randomUUID(), anchor: { kind: 'pdf', page: 2 }, timeZone: 'UTC' });
  await f.service.settle();
  await f.service.undoMark(second.id);
  assert.throws(() => f.service.learning(second.learningId!), status(404));
  const third = f.service.createMark(doc.id, { id: randomUUID(), anchor: { kind: 'pdf', page: 2 }, timeZone: 'UTC' });
  await f.service.settle();
  assert.equal(f.service.learning(third.learningId!).number, 3);

  const loose = f.service.uploadUnsorted({ id: randomUUID(), title: 'Loose', filename: 'loose.pdf' }, pdf, 'application/pdf');
  await f.service.settle();
  const looseMark = f.service.createMark(loose.id, { id: randomUUID(), anchor: { kind: 'pdf', page: 1 }, timeZone: 'UTC' });
  await f.service.settle();
  const looseLearning = f.service.learning(looseMark.learningId!);
  assert.deepEqual([looseLearning.number, looseLearning.courseId, looseLearning.workspaceId], [1, UNSORTED_AREA_ID, undefined]);

  const g = fixture({ pdf: pdfPages, ai: false });
  const ready = await readyPdf(g);
  const failing = g.service.createMark(ready.doc.id, { id: randomUUID(), anchor: { kind: 'pdf', page: 1 }, timeZone: 'UTC' });
  await g.service.settle();
  const failed = g.service.learning(failing.learningId!);
  assert.equal(failed.status, 'failed');
  assert.match(failed.error!, /not connected/);
  assert.equal(g.service.retryLearning(failed.id).status, 'extracting');
});

test('the learning call gets the notes and Ask-about-this threads inside the marked range, without markers, bookmarks or what precedes the section', async () => {
  const thread = (page: number, quoted: string) => ({ page, quote: quoted, question: `Why ${quoted}`, answer: 'Because.' });
  const f = fixture({ pdf: pdfPages, passageThreads: () => [thread(1, 'Cells are the basic unit of life.'), thread(2, 'The nucleus stores DNA.')] });
  const { doc } = await readyPdf(f);
  const note = (page: number, kind: DocumentAnnotation['kind'], fields: Partial<DocumentAnnotation>): DocumentAnnotation => ({ id: randomUUID(), documentId: doc.id, revision: 1, page, kind, createdAt: '', updatedAt: '', ...fields });
  f.store.readAnnotations = () => [
    note(1, 'highlight', { quote: 'Cells are the basic unit of life.' }), note(1, 'highlight', { quote: 'Mitochondria produce energy.' }),
    note(2, 'marker', { text: 'I got here' }), note(2, 'bookmark', { text: 'Chapter 2' }), note(2, 'comment', { text: 'Ask about this' }), note(4, 'highlight', { quote: 'Elsewhere entirely.' }),
  ];
  f.service.createMark(doc.id, { id: randomUUID(), anchor: { kind: 'pdf', page: 1, quote: quote('Cells are the basic unit of life.') }, timeZone: 'UTC' });
  await f.service.settle();
  f.service.createMark(doc.id, { id: randomUUID(), anchor: { kind: 'pdf', page: 3 }, timeZone: 'UTC' });
  await f.service.settle();
  const call = f.learnCalls[1];
  assert.deepEqual(call.annotations, [{ page: 1, kind: 'highlight', quote: 'Mitochondria produce energy.' }, { page: 2, kind: 'comment', text: 'Ask about this' }]);
  assert.deepEqual(call.threads, [thread(2, 'The nucleus stores DNA.')]);
});

test('a mark over contents only makes no learning and shows no error', async () => {
  const f = fixture({ pdf: pdfPages });
  const { doc } = await readyPdf(f);
  f.respond(() => []);
  f.learnWith(() => null);
  const mark = f.service.createMark(doc.id, { id: randomUUID(), anchor: { kind: 'pdf', page: 1 }, timeZone: 'UTC' });
  await f.service.settle();
  const [saved] = f.service.document(doc.id).marks;
  assert.deepEqual([saved.recall, saved.error, saved.learningId], ['ready', undefined, undefined]);
  assert.throws(() => f.service.learning(mark.learningId!), status(404));
  assert.deepEqual(f.service.learnings({}), []);
});

test('items made while the resource moved are filed under its new area, without links to the old area\'s ideas', async () => {
  const f = fixture({ pdf: pdfPages });
  const { course, doc } = await readyPdf(f);
  const schedule = { box: 1 as const, dueDay: '2026-12-09', lastDay: null, rightInBox3: 0, partials: 0, lapses: 0, reviews: 0, missStreak: 0, schedulerVersion: 1 };
  f.store.update(tx => tx.putConcept({ id: 'old', courseId: course.id, title: 'Energy', sourceKind: 'mark', sourceId: 'm', importance: 2, association: false, grasped: false, status: 'active', schedule, createdAt: '' }));
  f.respond(() => [item('Energy', 'Mitochondria produce energy.', { existingConceptId: 'old' })]);
  let release!: () => void;
  f.setGate(new Promise(r => { release = r; }));
  f.service.createMark(doc.id, { id: randomUUID(), anchor: { kind: 'pdf', page: 1 }, timeZone: 'UTC' });
  await new Promise(r => setImmediate(r));
  const area = f.service.createCourse({ id: randomUUID(), title: 'Chemistry' });
  const workspace = f.service.createWorkspace({ id: randomUUID(), areaId: area.id, title: 'Energy' });
  f.service.placeDocument(doc.id, { courseId: area.id, workspaceId: workspace.id });
  release(); f.setGate(undefined);
  await f.service.settle();
  const [, courseId, , items, citations] = f.practiceCalls.find(c => c.method === 'addGeneratedItems')!.args as [string, string, string, GeneratedItem[], Citation[]];
  assert.equal(courseId, area.id);
  assert.equal(items[0].existingConceptId, undefined);
  assert.deepEqual(citations.map(c => c.courseId), [area.id]);
});
