import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { z } from 'zod';
import { createApp } from '../server/app.js';
import type { AiPauseService } from '../server/ai-pause.js';
import { LearningProviderError } from '../server/learning-provider.js';
import type { AIAsk } from '../server/ai.js';
import type { StateStore } from '../server/state.js';
import type { LibraryStore } from '../server/library-contracts.js';
import type { LibraryApi } from '../server/library-routes.js';
import type { LearningsApi } from '../server/learnings-routes.js';
import type { PracticeApi } from '../server/practice-routes.js';
import type { LibraryCourse, LibraryDocument, LibraryMark } from '../shared/library.js';
import type { PracticeAttempt, PracticeConcept, PracticeItem } from '../shared/practice.js';

class Status extends Error { constructor(public status: number, message: string) { super(message); } }
type Call = [string, ...unknown[]];

const courseId = randomUUID(), documentId = randomUUID(), markId = randomUUID();
const course: LibraryCourse = { id: courseId, title: 'Synthetic physics', paused: false, createdAt: '2026-01-01T00:00:00.000Z' };
const doc: LibraryDocument = { id: documentId, courseId, title: 'Notes', filename: 'notes "v1".pdf', format: 'pdf', fileSha256: 'a'.repeat(64), pageCount: 2, status: 'ready', extractedPages: 2, createdAt: course.createdAt };
const mark: LibraryMark = { id: markId, documentId, createdAt: course.createdAt, timeZone: 'UTC', anchor: { kind: 'pdf', page: 2 }, section: { fromPage: 1, toPage: 2, offset: 0 }, kind: 'new', recall: 'ready' };
const schedule = { box: 1 as const, dueDay: '2026-01-02', lastDay: null, rightInBox3: 0, partials: 0, lapses: 0, reviews: 0, missStreak: 0, schedulerVersion: 1 };
const concept: PracticeConcept = { id: randomUUID(), courseId, title: 'Momentum', sourceKind: 'mark', sourceId: markId, documentId, markId, importance: 2, association: false, grasped: false, status: 'active', schedule, createdAt: course.createdAt };
const item: PracticeItem = { id: randomUUID(), conceptId: concept.id, form: 'explain', phrasings: ['Why is momentum conserved?'], reference: 'No external force.', sourceQuote: 'momentum is conserved', citation: { label: 'p. 2', documentId, page: 2, source: 'book' }, revision: 1 };
const attemptOn = (createdAt: string, status: PracticeAttempt['status'] = 'complete'): PracticeAttempt => ({ id: randomUUID(), itemId: item.id, conceptId: concept.id, createdAt, day: createdAt.slice(0, 10), timeZone: 'UTC', kind: 'scheduled', confidence: 'sure', answerText: 'Because forces cancel.', snapshotIds: [], hintUsed: false, durationMs: 1000, requestHash: 'h', status, grade: 'right', missing: [] });

function fakeStore(attempts: PracticeAttempt[]): LibraryStore {
  return {
    readLibrary: () => ({ courses: [course], documents: [doc] }), readWorkspaces: () => [], readProposals: () => [], readMarks: id => id === documentId ? [mark] : [],
    readPages: () => [{ page: 1, text: 'page text must not be exported' }], readFile: () => ({ data: Buffer.from('%PDF-bytes'), mimeType: 'application/pdf' }),
    readConcepts: () => [concept], readItems: ids => ids.includes(concept.id) ? [item] : [], readItemsById: ids => ids.includes(item.id) ? [item] : [],
    readThinPages: () => [], readScan: () => [], readRevisions: () => [], readRevisionFile: () => null, readAnnotations: () => [], readLearnings: () => [],
    readAttempts: filter => attempts.filter(a => !filter.sinceDay || a.day >= filter.sinceDay), readSession: () => null, readFreeRecall: () => null, readFreeRecalls: () => [], readSnapshot: () => null, readWeekly: () => null,
    update: () => { throw new Error('read only'); },
  };
}

function fakeServices(calls: Call[]) {
  const record = (name: string, result: unknown) => (...args: unknown[]) => { calls.push([name, ...args]); return result as never; };
  const library: LibraryApi & LearningsApi & { recover(): void; stop(): void } = {
    view: record('view', { courses: [], documents: [] }), createCourse: record('createCourse', course),
    patchCourse: (id: string) => { if (id !== courseId) throw new Status(404, 'Course not found.'); return course; },
    deleteCourse: record('deleteCourse', undefined), upload: record('upload', doc), document: record('document', { ...doc, marks: [mark] }),
    file: record('file', { data: Buffer.from('%PDF-1.7 synthetic'), mimeType: 'application/pdf', filename: doc.filename }),
    setPosition: record('setPosition', { ok: true }), deleteDocument: record('deleteDocument', undefined), retryDocument: record('retryDocument', doc),
    createMark: (_id: string, body: unknown) => { calls.push(['createMark', body]); z.object({ id: z.string() }).strict().parse(body); return mark; },
    undoMark: record('undoMark', undefined), skipMark: record('skipMark', mark), retryMark: record('retryMark', mark),
    createWorkspace: record('createWorkspace', {}), patchWorkspace: record('patchWorkspace', {}), deleteWorkspace: record('deleteWorkspace', undefined),
    addLink: record('addLink', doc), uploadUnsorted: record('uploadUnsorted', doc), uploadToWorkspace: record('uploadToWorkspace', doc), placeDocument: record('placeDocument', doc), renameDocument: record('renameDocument', doc),
    revisions: record('revisions', []), revisionFile: record('revisionFile', { data: Buffer.from('%PDF-1.7 synthetic'), mimeType: 'application/pdf', filename: doc.filename }),
    annotations: record('annotations', []), saveRevision: record('saveRevision', {}),
    acceptProposal: record('acceptProposal', {}), changeProposal: record('changeProposal', {}), dismissProposal: record('dismissProposal', {}), undoProposal: record('undoProposal', {}),
    learnings: record('learnings', []), learning: record('learning', {}), retryLearning: record('retryLearning', {}), tags: record('tags', []), patchLearning: record('patchLearning', {}),
    recover: record('libraryRecover', undefined), stop: () => undefined,
  };
  const practice: PracticeApi & { recover(): Promise<void>; stop(): void } = {
    overview: record('overview', { due: 0, nextDueDay: null, courses: [], weekly: [] }), map: record('map', { ideas: [] }), createSession: record('createSession', {}),
    markSession: (id: string) => { calls.push(['markSession', id]); return null; }, submitAttempt: record('submitAttempt', {}),
    getAttempts: record('getAttempts', []), retryAttempt: record('retryAttempt', {}), disagree: record('disagree', {}), override: record('override', {}),
    patchItem: record('patchItem', item), regenerateItem: record('regenerateItem', undefined), suspend: record('suspend', concept), resume: record('resume', concept),
    freeRecall: record('freeRecall', {}), getFreeRecall: record('getFreeRecall', {}), weekly: record('weekly', {}), submitParagraph: record('submitParagraph', {}), submitSheet: record('submitSheet', {}),
    recover: async () => { calls.push(['practiceRecover']); }, stop: () => undefined,
  };
  return { library, practice };
}

async function fixture(options: { attempts?: PracticeAttempt[]; ai?: AIAsk; distPath?: string } = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'imprint-library-api-'));
  const calls: Call[] = [];
  const app = createApp({ dbPath: join(dir, 'state.sqlite'), legacyStatePath: join(dir, 'legacy.json'), ai: options.ai, aiConfigured: Boolean(options.ai), model: 'test',
    distPath: options.distPath ?? join(dir, 'no-dist'), libraryStore: fakeStore(options.attempts ?? []), libraryServices: fakeServices(calls) });
  const server = app.listen(0, '127.0.0.1');
  await new Promise<void>(resolve => server.once('listening', resolve));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const request = (route: string, init: RequestInit = {}) => fetch(url + route, init);
  const json = (route: string, method: string, data: unknown) => request(route, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) });
  const close = async () => {
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    (app.locals.store as StateStore).close();
    await rm(dir, { recursive: true, force: true });
  };
  return { calls, request, json, close, app };
}

const upload = (body: Buffer, type: string): RequestInit => ({ method: 'POST', headers: { 'Content-Type': type }, body: new Uint8Array(body) });
const uploadRoute = `/api/library/courses/${courseId}/documents?id=${documentId}&title=Notes&filename=notes.pdf`;

test('library and practice routes validate ids, map service errors and stay private', async () => {
  const fx = await fixture();
  try {
    assert.deepEqual(fx.calls.filter(([name]) => name.endsWith('Recover')).map(([name]) => name).sort(), ['libraryRecover', 'practiceRecover']);
    const view = await fx.request('/api/library?timeZone=UTC');
    assert.equal(view.status, 200);
    assert.equal(view.headers.get('cache-control'), 'private, no-store');
    assert.equal((await fx.json('/api/library/courses', 'POST', { id: courseId, title: 'Synthetic physics' })).status, 201);
    assert.equal((await fx.json('/api/library/courses/not-a-uuid', 'PATCH', { title: 'x' })).status, 400);
    const missing = await fx.json(`/api/library/courses/${randomUUID()}`, 'PATCH', { title: 'x' });
    assert.equal(missing.status, 404);
    assert.deepEqual(await missing.json(), { error: 'Course not found.' });
    assert.equal((await fx.json(`/api/library/documents/${documentId}/marks`, 'POST', { id: markId, extra: true })).status, 400);
    assert.equal((await fx.json(`/api/library/documents/${documentId}/marks`, 'POST', { id: markId })).status, 202);
    assert.equal((await fx.request(`/api/library/documents/${documentId}?keepItems=false`, { method: 'DELETE' })).status, 200);
    assert.deepEqual(fx.calls.find(([name]) => name === 'deleteDocument'), ['deleteDocument', documentId, false]);
    assert.equal((await fx.request(`/api/library/marks/${markId}`, { method: 'DELETE' })).status, 200);
    assert.equal((await fx.json(`/api/library/marks/${markId}/skip`, 'POST', { unexpected: 1 })).status, 400);

    const pending = await fx.request(`/api/practice/marks/${markId}/session?timeZone=UTC`);
    assert.equal(pending.status, 202);
    assert.equal(pending.headers.get('cache-control'), 'private, no-store');
    assert.equal((await fx.request(`/api/practice/marks/${markId}/session`)).status, 400);
    assert.equal((await fx.request('/api/practice/attempts?ids=bad,ids')).status, 400);
    const ids = [randomUUID(), randomUUID()];
    assert.equal((await fx.request(`/api/practice/attempts?ids=${ids.join(',')}`)).status, 200);
    assert.deepEqual(fx.calls.find(([name]) => name === 'getAttempts'), ['getAttempts', ids]);
    assert.equal((await fx.json('/api/practice/attempts', 'POST', { id: randomUUID() })).status, 202);
    assert.equal((await fx.json(`/api/practice/items/${item.id}/regenerate`, 'POST', { complaint: 'Ambiguous' })).status, 202);
    assert.equal((await fx.json('/api/practice/weekly/nope/paragraph', 'POST', { answer: 'x' })).status, 400);
  } finally { await fx.close(); }
});

test('workspace, unsorted upload, placement and proposal routes reach the service', async () => {
  const fx = await fixture();
  try {
    const workspaceId = randomUUID(), proposalId = randomUUID();
    assert.equal((await fx.json('/api/library/workspaces', 'POST', { id: workspaceId, areaId: courseId, title: 'Mechanics' })).status, 201);
    assert.equal((await fx.json(`/api/library/workspaces/${workspaceId}`, 'PATCH', { order: 1 })).status, 200);
    assert.equal((await fx.request(`/api/library/workspaces/${workspaceId}`, { method: 'DELETE' })).status, 200);
    const query = `?id=${documentId}&title=Notes&filename=notes.md`;
    assert.equal((await fx.request(`/api/library/documents${query}`, upload(Buffer.from('# Notes'), 'text/markdown'))).status, 202);
    assert.equal((await fx.request(`/api/library/workspaces/${workspaceId}/documents${query}`, upload(Buffer.from('# Notes'), 'text/markdown'))).status, 202);
    assert.equal((await fx.request(`/api/library/documents${query}`, upload(Buffer.from('<html>'), 'application/pdf'))).status, 415);
    assert.equal((await fx.json(`/api/library/documents/${documentId}/place`, 'PATCH', {})).status, 200);
    assert.equal((await fx.json(`/api/library/proposals/${proposalId}/accept?timeZone=UTC`, 'POST', {})).status, 200);
    assert.equal((await fx.json(`/api/library/proposals/${proposalId}/accept`, 'POST', { extra: 1 })).status, 400);
    assert.equal((await fx.json(`/api/library/proposals/${proposalId}/change`, 'POST', { actions: [] })).status, 200);
    assert.equal((await fx.json(`/api/library/proposals/${proposalId}/dismiss`, 'POST', {})).status, 200);
    assert.equal((await fx.json(`/api/library/proposals/${proposalId}/undo`, 'POST', {})).status, 200);
    assert.equal((await fx.json('/api/library/proposals/not-a-uuid/undo', 'POST', {})).status, 400);
    assert.deepEqual(fx.calls.filter(([name]) => !name.endsWith('Recover')).map(([name, ...args]) => [name, ...args.filter(arg => typeof arg === 'string')]), [
      ['createWorkspace'], ['patchWorkspace', workspaceId], ['deleteWorkspace', workspaceId],
      ['uploadUnsorted', 'text/markdown'], ['uploadToWorkspace', workspaceId, 'text/markdown'], ['placeDocument', documentId],
      ['acceptProposal', proposalId, 'UTC'], ['changeProposal', proposalId], ['dismissProposal', proposalId], ['undoProposal', proposalId],
    ]);
  } finally { await fx.close(); }
});

test('uploads check declared type and magic bytes, and files download as private attachments', async () => {
  const fx = await fixture();
  try {
    const pdf = await fx.request(uploadRoute, upload(Buffer.from('%PDF-1.7\nsynthetic'), 'application/pdf'));
    assert.equal(pdf.status, 202);
    const call = fx.calls.find(([name]) => name === 'upload')!;
    assert.equal(call[1], courseId);
    assert.deepEqual({ ...call[2] as object }, { id: documentId, title: 'Notes', filename: 'notes.pdf' });
    assert.ok(Buffer.isBuffer(call[3]));
    assert.equal(call[4], 'application/pdf');
    assert.equal((await fx.request(uploadRoute, upload(Buffer.from('<html>not a pdf'), 'application/pdf'))).status, 415);
    assert.equal((await fx.request(uploadRoute, upload(Buffer.from('MZ binary'), 'application/octet-stream'))).status, 415);
    assert.equal((await fx.request(uploadRoute, upload(Buffer.from([0x23, 0, 0x41]), 'text/markdown'))).status, 415);
    assert.equal((await fx.request(uploadRoute, upload(Buffer.from([0xc3, 0x28]), 'text/plain'))).status, 415);
    assert.equal((await fx.request(uploadRoute, upload(Buffer.from('# Heading\n\nÉtude'), 'text/markdown; charset=utf-8'))).status, 202);
    const zip = Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.alloc(26), Buffer.from('mimetypeapplication/epub+zip'), Buffer.alloc(10)]);
    assert.equal((await fx.request(uploadRoute, upload(zip, 'application/epub+zip'))).status, 202);
    assert.equal((await fx.request(uploadRoute, upload(Buffer.concat([zip.subarray(0, 30), Buffer.from('mimetypeapplication/zip+other1'), Buffer.alloc(10)]), 'application/epub+zip'))).status, 415);

    const file = await fx.request(`/api/library/documents/${documentId}/file`);
    assert.equal(file.status, 200);
    assert.equal(file.headers.get('cache-control'), 'private, no-store');
    assert.equal(file.headers.get('x-content-type-options'), 'nosniff');
    assert.match(file.headers.get('content-type') ?? '', /^application\/pdf/);
    assert.match(file.headers.get('content-disposition') ?? '', /^attachment; filename=/);
    assert.equal(await file.text(), '%PDF-1.7 synthetic');
    assert.deepEqual(fx.calls.find(([name]) => name === 'file'), ['file', documentId]);
  } finally { await fx.close(); }
});

test('oversized bodies get a 413', async () => {
  const fx = await fixture();
  try {
    const huge = Buffer.alloc(150 * 1024 * 1024 + 1, 0x20);
    huge.write('%PDF-');
    const tooBig = await fx.request(uploadRoute, upload(huge, 'application/pdf'));
    assert.equal(tooBig.status, 413);
    assert.match((await tooBig.json()).error, /150 MB/);
    const json = await fx.json('/api/practice/attempts', 'POST', { answerText: 'x'.repeat(8 * 1024 * 1024) });
    assert.equal(json.status, 413);
    assert.equal((await json.json()).error, 'Request to POST /api/practice/attempts exceeds the 7 MB limit.');
    assert.ok(!fx.calls.some(([name]) => name === 'upload' || name === 'submitAttempt'));
  } finally { await fx.close(); }
});

test('content security policy is sent on API and app responses', async () => {
  const dist = await mkdtemp(join(tmpdir(), 'imprint-csp-dist-'));
  await mkdir(dist, { recursive: true });
  await writeFile(join(dist, 'index.html'), '<!doctype html><script type="module" src="/assets/index.js"></script>');
  const fx = await fixture({ distPath: dist });
  try {
    for (const route of ['/api/health', '/practice']) {
      const csp = (await fx.request(route)).headers.get('content-security-policy') ?? '';
      for (const directive of ["script-src 'self' 'unsafe-eval'", "object-src 'none'", "base-uri 'self'", "frame-ancestors 'none'"]) assert.ok(csp.includes(directive), `${route}: ${directive}`);
      assert.doesNotMatch(csp, /default-src|style-src|img-src/);
    }
  } finally { await fx.close(); await rm(dist, { recursive: true, force: true }); }
});

test('export adds library metadata without file bytes or page text', async () => {
  const fx = await fixture({ attempts: [attemptOn('2026-01-02T10:00:00.000Z')] });
  try {
    const response = await fx.request('/api/export');
    assert.equal(response.status, 200);
    const text = await response.text();
    const { library } = JSON.parse(text);
    assert.deepEqual(Object.keys(library).sort(), ['attempts', 'concepts', 'courses', 'documents', 'items', 'learnings', 'marks', 'proposals', 'workspaces']);
    assert.equal(library.documents[0].id, documentId);
    assert.equal(library.marks[0].id, markId);
    assert.equal(library.items[0].reference, item.reference);
    assert.equal(library.attempts.length, 1);
    assert.doesNotMatch(text, /page text must not be exported|%PDF-bytes/);
  } finally { await fx.close(); }
});

test('daily review counts the day’s completed practice attempts in its evidence and fingerprint', async () => {
  const payloads: Record<string, unknown>[] = [];
  const ai: AIAsk = async (task, _instructions, payload) => {
    if (task !== 'review') return {};
    payloads.push(payload as Record<string, unknown>);
    return { summary: 'Practised momentum.', strengths: [], gaps: [], nextSteps: [], memories: [], recommendedModuleIds: [], pace: 'continue' };
  };
  const attempts = [attemptOn('2026-01-02T10:00:00.000Z'), attemptOn('2026-01-02T11:00:00.000Z', 'pending'), attemptOn('2026-01-01T10:00:00.000Z')];
  const fx = await fixture({ attempts, ai });
  try {
    const first = await fx.json('/api/reviews/daily', 'POST', { date: '2026-01-02', timeZone: 'UTC' });
    assert.equal(first.status, 200, await first.clone().text());
    assert.equal(payloads.length, 1);
    const evidence = payloads[0].practiceAttempts as { id: string; grade: string }[];
    assert.deepEqual(evidence.map(a => a.id), [attempts[0].id]);
    assert.equal(evidence[0].grade, 'right');
    assert.equal(JSON.stringify(evidence).includes('Because forces cancel'), false);
    assert.equal((await fx.json('/api/reviews/daily', 'POST', { date: '2026-01-02', timeZone: 'UTC' })).status, 200);
    assert.equal(payloads.length, 1);
    attempts.push(attemptOn('2026-01-02T12:00:00.000Z'));
    assert.equal((await fx.json('/api/reviews/daily', 'POST', { date: '2026-01-02', timeZone: 'UTC' })).status, 200);
    assert.equal(payloads.length, 2);
    assert.equal((await fx.json('/api/reviews/daily', 'POST', { date: '2026-01-05', timeZone: 'UTC' })).status, 400);
  } finally { await fx.close(); }
});

test('when a spent plan works again, work that failed because of it is retried and nothing else', async () => {
  const paused = { ...attemptOn('2026-01-02T10:00:00.000Z', 'failed'), error: 'Your Claude usage limit is reached. Your work is saved, and Imprint will continue automatically when it resets.' };
  const other = { ...attemptOn('2026-01-02T10:05:00.000Z', 'failed'), error: 'Grading returned no grade for a readable answer.' };
  const fx = await fixture({ attempts: [paused, other] });
  const pause = fx.app.locals.aiPause as AiPauseService;
  try {
    pause.observe(new LearningProviderError('CLAUDE_BILLING', 'Credit balance is too low'));
    const during = await (await fx.request('/api/ai-pause')).json();
    assert.equal(during.pause.kind, 'billing');
    assert.match(during.pause.message, /continue automatically/);
    const after = await (await fx.json('/api/ai-pause/check', 'POST', {})).json();
    assert.equal(after.pause, null);
    assert.equal(after.resumed.count, 1);
    assert.deepEqual(fx.calls.filter(([name]) => name === 'retryAttempt'), [['retryAttempt', paused.id]]);
  } finally { pause.stop(); await fx.close(); }
});

