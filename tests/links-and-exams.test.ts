import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { defaultPreferences, type Preferences } from '../shared/preferences.js';
import type { PracticeConcept } from '../shared/practice.js';
import { LibraryService, type LibraryPractice, type LibraryServiceOptions } from '../server/library-service.js';
import { PracticeService } from '../server/practice-service.js';
import { StateStore } from '../server/state.js';

const practice: LibraryPractice = { addGeneratedItems: () => undefined, suspendSource: () => undefined, resumeSource: () => undefined, deferMark: () => undefined };
async function open(t: TestContext) {
  const dir = await mkdtemp(join(tmpdir(), 'imprint-links-'));
  const state = new StateStore(join(dir, 'test.sqlite'));
  t.after(async () => { state.db.close(); await rm(dir, { recursive: true, force: true }); });
  return state.library;
}

const article = `<html><body><article><h1>Spacing</h1><p>${'Reviews spread over days hold better than one long sitting. '.repeat(6)}</p></article></body></html>`;
const source = (body: string, type: string, address = 'https://example.org/spacing'): LibraryServiceOptions['fetchSource'] => async () => ({ url: new URL(address), bytes: Buffer.from(body), type });

test('a link becomes a readable document that remembers its address, once', async t => {
  const store = await open(t);
  let asked = '';
  const library = new LibraryService(store, { pdfPages: async () => [] }, null, practice, { fetchSource: async url => { asked = url; return (await source(article, 'text/html; charset=utf-8')!(url)); } });
  const id = randomUUID();
  const saved = await library.addLink({ id, url: 'example.org/spacing' });
  await library.settle();
  assert.equal(asked, 'https://example.org/spacing');
  assert.deepEqual([saved.title, saved.format, saved.filename, saved.sourceUrl], ['Spacing', 'md', 'Spacing.md', 'https://example.org/spacing']);
  assert.equal(library.document(id).status, 'ready');
  assert.match(store.readPages(id, 1, 1)[0].text, /^# Spacing/);
  assert.equal((await library.addLink({ id, url: 'example.org/spacing' })).id, id);
  assert.equal(store.readLibrary().documents.length, 1);
});

test('a link to a PDF is kept as a PDF, and other files are refused', async t => {
  const store = await open(t);
  const add = (fetchSource: LibraryServiceOptions['fetchSource']) => new LibraryService(store, { pdfPages: async () => [{ page: 1, text: 'Words' }] }, null, practice, { fetchSource }).addLink({ id: randomUUID(), url: 'https://example.org/a' });
  const pdf = await add(source('%PDF-1.7', 'application/octet-stream', 'https://example.org/My%20paper.pdf'));
  assert.deepEqual([pdf.title, pdf.format], ['My paper', 'pdf']);
  await assert.rejects(add(source('GIF89a', 'image/gif')), /not this kind of file/);
});

test('setting, moving and clearing an exam changes only the days it decides', async t => {
  const store = await open(t);
  const areaId = randomUUID(), workspaceId = randomUUID(), documentId = randomUUID(), createdAt = '2027-01-01T10:00:00.000Z';
  const concept = (id: string, dueDay: string): PracticeConcept => ({ id, courseId: areaId, title: id, sourceKind: 'mark', sourceId: 'm', documentId, importance: 2, association: false, grasped: true, status: 'active', createdAt, createdDay: '2027-01-01',
    schedule: { box: 4, dueDay, lastDay: '2027-01-02', rightInBox3: 0, partials: 0, lapses: 0, reviews: 3, missStreak: 0, schedulerVersion: 1 } });
  store.update(tx => {
    tx.putCourse({ id: areaId, title: 'Biology', paused: false, createdAt });
    tx.putWorkspace({ id: workspaceId, areaId, title: 'Cells', order: 0, createdAt });
    tx.putDocument({ id: documentId, courseId: areaId, workspaceId, title: 'Book', filename: 'book.pdf', format: 'pdf', fileSha256: tx.putFile(Buffer.from('%PDF-1'), 'application/pdf'), pageCount: 1, status: 'ready', extractedPages: 1, createdAt });
    tx.putConcept(concept('soon', '2027-01-20')); tx.putConcept(concept('late', '2027-05-01'));
  });
  let preferences: Preferences = { ...defaultPreferences, scheduler: 'book' };
  const service = new PracticeService(store, null, { preferences: () => preferences });
  const set = (exam?: { date: string; setOn: string }) => {
    const was = preferences.workspaces[workspaceId]?.exam;
    preferences = { ...preferences, workspaces: { [workspaceId]: exam ? { exam } : {} } };
    service.examChanged(workspaceId, was, exam);
    return Object.fromEntries(store.readConcepts().map(c => [c.id, c.schedule.dueDay]));
  };
  const first = set({ date: '2027-03-12', setOn: '2027-01-05' });
  assert.equal(first.soon, '2027-01-20');
  assert.ok(first.late >= '2027-02-26' && first.late < '2027-03-12');
  const moved = set({ date: '2027-04-12', setOn: '2027-01-06' });
  assert.equal(moved.soon, '2027-01-20');
  assert.ok(moved.late < '2027-04-12');
  assert.equal(set().soon, '2027-01-20');

  // Moving the book takes on the other workspace's exam, and moving it out leaves that exam behind.
  const other = randomUUID();
  store.update(tx => tx.putWorkspace({ id: other, areaId, title: 'Exam prep', order: 1, createdAt }));
  preferences = { ...preferences, workspaces: { [other]: { exam: { date: '2027-03-12', setOn: '2027-01-05' } } } };
  const library = new LibraryService(store, { pdfPages: async () => [] }, null, { ...practice, documentsMoved: moves => service.documentsMoved(moves) });
  const lateDue = () => store.readConcepts().find(c => c.id === 'late')!.schedule.dueDay;
  store.update(tx => tx.putConcept(concept('late', '2027-05-01')));
  library.placeDocument(documentId, { courseId: areaId, workspaceId: other });
  assert.ok(lateDue() >= '2027-02-26' && lateDue() < '2027-03-12');
  library.placeDocument(documentId, {});
  assert.equal(store.readConcepts().find(c => c.id === 'soon')!.schedule.dueDay, '2027-01-20');
});
