import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { after, test } from 'node:test';
import type { LibraryCourse, LibraryDocument, LibraryMark, LibraryWorkspace } from '../shared/library.js';
import type { PracticeAttempt, PracticeConcept, PracticeItem } from '../shared/practice.js';
import { StateStore } from '../server/state.js';

const dirs: string[] = [];
after(() => { dirs.forEach(dir => rmSync(dir, { recursive: true, force: true })); });
const fixture = () => {
  const dir = mkdtempSync(join(tmpdir(), 'imprint-library-store-'));
  dirs.push(dir);
  return join(dir, 'state.sqlite');
};
const now = '2026-12-06T12:00:00.000Z';
const image = `data:image/png;base64,${Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 0]).toString('base64')}`;
const pdf = Buffer.from('%PDF-1.7 synthetic');
const course: LibraryCourse = { id: 'course', title: 'Biology', paused: false, createdAt: now };
const workspace: LibraryWorkspace = { id: 'workspace', areaId: 'course', title: 'Cells', order: 0, createdAt: now };
const document = (fileSha256: string, id = 'document'): LibraryDocument => ({
  id, courseId: 'course', workspaceId: 'workspace', title: 'Cells', filename: 'cells.pdf', format: 'pdf', fileSha256, pageCount: 2, status: 'ready', extractedPages: 2, createdAt: now,
});
const mark: LibraryMark = {
  id: 'mark', documentId: 'document', createdAt: now, timeZone: 'Europe/Paris', anchor: { kind: 'pdf', page: 2 },
  section: { fromPage: 1, toPage: 2, offset: 0 }, kind: 'new', recall: 'pending',
};
const concept: PracticeConcept = {
  id: 'concept', courseId: 'course', title: 'Mitochondria', sourceKind: 'mark', sourceId: 'mark', documentId: 'document', markId: 'mark',
  importance: 2, association: false, grasped: false, status: 'active', createdAt: now,
  schedule: { box: 1, dueDay: '2026-12-07', lastDay: null, rightInBox3: 0, partials: 0, lapses: 0, reviews: 0, missStreak: 0, schedulerVersion: 1 },
};
const item: PracticeItem = {
  id: 'item', conceptId: 'concept', form: 'recall', phrasings: ['What does the mitochondrion do?'], reference: 'Produces ATP.',
  sourceQuote: 'The mitochondrion produces ATP.', citation: { label: 'Cells, p. 2', documentId: 'document', page: 2, source: 'book' }, revision: 1,
};
const attempt = (snapshotIds: string[] = []): PracticeAttempt => ({
  id: 'attempt', itemId: 'item', conceptId: 'concept', createdAt: now, day: '2026-12-07', timeZone: 'Europe/Paris', kind: 'scheduled',
  confidence: 'unsure', answerText: 'Energy', snapshotIds, hintUsed: false, durationMs: 4000, requestHash: 'hash-a', status: 'pending',
});
const seed = (store: StateStore) => store.library.update(tx => {
  tx.putCourse(course);
  tx.putWorkspace(workspace);
  const sha = tx.putFile(pdf, 'application/pdf');
  tx.putDocument(document(sha));
  tx.putPages('document', [{ page: 1, text: 'Cells.' }, { page: 2, text: 'The mitochondrion produces ATP.' }]);
  tx.putMark(mark);
  tx.putConcept(concept);
  tx.putItem(item);
  return sha;
});

test('library and practice records roundtrip with filters', () => {
  const store = new StateStore(fixture());
  const sha = seed(store);
  const library = store.library;
  assert.deepEqual(library.readLibrary(), { courses: [course], documents: [document(sha)] });
  assert.deepEqual(library.readMarks('document'), [mark]);
  assert.deepEqual(library.readPages('document', 2, 5), [{ page: 2, text: 'The mitochondrion produces ATP.' }]);
  assert.deepEqual(library.readFile(sha), { data: pdf, mimeType: 'application/pdf' });
  assert.deepEqual(library.readConcepts({ dueOnOrBefore: '2026-12-07', status: 'active', courseId: 'course', markId: 'mark' }), [concept]);
  assert.deepEqual(library.readConcepts({ dueOnOrBefore: '2026-12-06' }), []);
  assert.deepEqual(library.readItems(['concept', 'other']), [item]);
  library.update(tx => {
    tx.putAttempt(attempt([tx.saveSnapshot(image)]));
    tx.putSession({ id: 'session', createdAt: now, day: '2026-12-07', minutes: 10, kind: 'practice', itemIds: ['item'], blockSize: 3 });
    tx.putFreeRecall({ id: 'recall', markId: 'mark', courseId: 'course', createdAt: now, minimumMinutes: 0, snapshotIds: [], status: 'pending' });
    tx.putWeekly({ id: 'weekly', courseId: 'course', weekOf: '2026-12-07', paragraph: { question: 'Why ATP?' } });
  });
  assert.equal(library.readAttempts({ conceptId: 'concept', sinceDay: '2026-12-07' }).length, 1);
  assert.deepEqual(library.readAttempts({ ids: ['missing'] }), []);
  assert.equal(library.readSession('session')?.blockSize, 3);
  assert.equal(library.readFreeRecall('recall')?.markId, 'mark');
  assert.equal(library.readWeekly('course', '2026-12-07')?.paragraph?.question, 'Why ATP?');
  assert.throws(() => library.update(tx => tx.putWeekly({ id: 'weekly-2', courseId: 'course', weekOf: '2026-12-07' })), /UNIQUE/);
  assert.throws(() => library.update(tx => tx.putItem({ ...item, id: 'orphan', conceptId: 'missing' })), /Concept not found/);
  assert.throws(() => library.update(tx => tx.putDocument({ ...document('0'.repeat(64)), id: 'no-file' })), /file not found/);
  assert.throws(() => library.update(() => library.update(() => undefined)), /Nested/);
  store.close();
});

test('updates roll back every write, including snapshots and files, when the work throws', () => {
  const path = fixture();
  const store = new StateStore(path);
  assert.throws(() => store.library.update(tx => {
    tx.putCourse(course);
    tx.putFile(pdf, 'application/pdf');
    tx.saveSnapshot(image);
    throw new Error('stop');
  }), /stop/);
  assert.throws(() => store.library.update(async tx => { tx.putCourse(course); }), /synchronous/);
  assert.deepEqual(store.library.readLibrary(), { courses: [], documents: [] });
  store.close();
  const db = new DatabaseSync(path);
  for (const table of ['library_courses', 'library_files', 'snapshots']) assert.equal(db.prepare(`SELECT COUNT(*) AS count FROM ${table}`).get()!.count, 0, table);
  db.close();
});

test('attempts are append-only and idempotent by request hash', () => {
  const store = new StateStore(fixture());
  seed(store);
  store.library.update(tx => tx.putAttempt(attempt()));
  store.library.update(tx => tx.putAttempt({ ...attempt(), status: 'complete', grade: 'partial', evidence: 'readable', missing: ['ATP'] }));
  assert.equal(store.library.readAttempts({ ids: ['attempt'] })[0].grade, 'partial');
  assert.throws(() => store.library.update(tx => tx.putAttempt({ ...attempt(), requestHash: 'hash-b' })), /different request/);
  assert.throws(() => store.library.update(tx => tx.putAttempt({ ...attempt(), answerText: 'Changed' })), /Only attempt status/);
  assert.throws(() => store.library.update(tx => tx.putAttempt({ ...attempt(), id: 'other', conceptId: 'wrong' })), /item not found/);
  assert.throws(() => store.library.update(tx => tx.putAttempt({ ...attempt(), id: 'other', snapshotIds: ['00000000-0000-4000-8000-000000000000'] })), /Snapshot not found/);
  assert.equal(store.library.readAttempts({ itemId: 'item' }).length, 1);
  store.close();
});

test('files are content-addressed, shared between documents and removed with their last document', () => {
  const path = fixture();
  const store = new StateStore(path);
  const sha = seed(store);
  store.library.update(tx => {
    assert.equal(tx.putFile(pdf, 'application/pdf'), sha);
    tx.putDocument(document(sha, 'copy'));
  });
  const count = () => {
    const db = new DatabaseSync(path);
    try { return db.prepare('SELECT COUNT(*) AS count FROM library_files').get()!.count; } finally { db.close(); }
  };
  assert.equal(count(), 1);
  store.library.update(tx => tx.deleteDocument('document'));
  assert.deepEqual(store.library.readMarks('document'), []);
  assert.deepEqual(store.library.readPages('document', 0, 10), []);
  assert.deepEqual(store.library.readFile(sha)?.data, pdf);
  store.library.update(tx => tx.deleteCourse('course'));
  assert.deepEqual(store.library.readLibrary(), { courses: [], documents: [] });
  assert.equal(store.library.readFile(sha), null);
  assert.equal(count(), 0);
  assert.throws(() => store.library.update(tx => tx.putFile(pdf, 'application/x-msdownload')), /Unsupported/);
  store.close();
});

test('library state is isolated by learner, including files and identical record IDs', () => {
  const path = fixture();
  const first = new StateStore(path, { learnerId: 'learner-a' });
  const second = new StateStore(path, { learnerId: 'learner-b' });
  const sha = seed(first);
  assert.deepEqual(second.library.readLibrary(), { courses: [], documents: [] });
  assert.equal(second.library.readFile(sha), null);
  assert.deepEqual(second.library.readConcepts(), []);
  assert.deepEqual(second.library.readItems(['concept']), []);
  assert.throws(() => second.library.update(tx => tx.putPages('document', [{ page: 1, text: 'Intrusion' }])), /Document not found/);
  assert.throws(() => second.library.update(tx => tx.putAttempt(attempt())), /item not found/);
  seed(second);
  second.library.update(tx => tx.putCourse({ ...course, title: 'Second learner' }));
  assert.equal(first.library.readLibrary().courses[0].title, 'Biology');
  second.library.update(tx => tx.deleteCourse('course'));
  assert.deepEqual(first.library.readFile(sha)?.data, pdf);
  assert.equal(first.library.readMarks('document').length, 1);
  first.close(); second.close();
});

test('an upgraded schema-5 database keeps existing data and gains library tables', async () => {
  const path = fixture();
  const first = new StateStore(path);
  await first.update(state => { state.profile.name = 'Existing learner'; });
  await first.updateLearning(data => { data.messages.push({ id: 'message', role: 'user', content: 'Kept', createdAt: now, status: 'complete' }); });
  const before = { state: await first.read(), learning: await first.readLearning() };
  first.close();
  const db = new DatabaseSync(path);
  for (const table of ['library_courses', 'library_workspaces', 'library_proposals', 'library_documents', 'library_files', 'library_pages', 'library_marks', 'practice_concepts', 'practice_items',
    'practice_attempts', 'practice_sessions', 'practice_free_recall', 'practice_weekly']) db.exec(`DROP TABLE ${table}`);
  db.close();
  const upgraded = new StateStore(path);
  assert.deepEqual(await upgraded.read(), before.state);
  assert.deepEqual(await upgraded.readLearning(), before.learning);
  seed(upgraded);
  assert.equal(upgraded.library.readLibrary().documents.length, 1);
  upgraded.close();
});

test('schema-5 courses become areas with one workspace holding their documents, once', () => {
  const path = fixture();
  new StateStore(path).close();
  const db = new DatabaseSync(path);
  db.exec(`DROP TABLE library_documents;
    CREATE TABLE library_documents (learner_id TEXT NOT NULL, id TEXT NOT NULL, course_id TEXT NOT NULL, file_sha256 TEXT NOT NULL, payload TEXT NOT NULL, PRIMARY KEY (learner_id, id));
    DELETE FROM metadata WHERE key LIKE 'library_workspaces:%';
    UPDATE metadata SET value = '5' WHERE key = 'schema_version';`);
  const sha = 'b'.repeat(64);
  const empty: LibraryCourse = { id: 'empty', title: 'Chemistry', goal: 'Balance equations', paused: false, createdAt: now };
  const legacy = { ...document(sha), workspaceId: undefined };
  db.prepare('INSERT INTO library_courses (learner_id, id, ordinal, payload) VALUES (?, ?, ?, ?)').run('local', course.id, 0, JSON.stringify(course));
  db.prepare('INSERT INTO library_courses (learner_id, id, ordinal, payload) VALUES (?, ?, ?, ?)').run('local', empty.id, 1, JSON.stringify(empty));
  db.prepare('INSERT INTO library_files (sha256, mime_type, size, data) VALUES (?, ?, ?, ?)').run(sha, 'application/pdf', pdf.length, pdf);
  db.prepare('INSERT INTO library_documents (learner_id, id, course_id, file_sha256, payload) VALUES (?, ?, ?, ?, ?)').run('local', legacy.id, 'course', sha, JSON.stringify(legacy));
  db.prepare('INSERT INTO practice_concepts (learner_id, id, course_id, due_day, status, mark_id, payload) VALUES (?, ?, ?, ?, ?, ?, ?)').run('local', concept.id, 'course', concept.schedule.dueDay, 'active', 'mark', JSON.stringify(concept));
  db.close();

  const migrated = new StateStore(path);
  const workspaces = migrated.library.readWorkspaces();
  assert.deepEqual(workspaces.map(w => [w.areaId, w.title, w.goal, w.order]), [['course', 'Biology', undefined, 0], ['empty', 'Chemistry', 'Balance equations', 0]]);
  assert.deepEqual(migrated.library.readLibrary().documents, [{ ...legacy, workspaceId: workspaces[0].id }]);
  assert.deepEqual(migrated.library.readConcepts(), [concept]);
  migrated.close();

  const reopened = new StateStore(path);
  assert.deepEqual(reopened.library.readWorkspaces(), workspaces);
  assert.equal(reopened.library.readLibrary().documents[0].workspaceId, workspaces[0].id);
  reopened.library.update(tx => tx.deleteWorkspace(workspaces[1].id));
  reopened.close();
  const last = new StateStore(path);
  assert.deepEqual(last.library.readWorkspaces(), [workspaces[0]]);
  last.close();
});

test('documents are placed as a whole: both area and workspace, from the same area, or neither', () => {
  const store = new StateStore(fixture());
  const sha = seed(store);
  const other: LibraryCourse = { ...course, id: 'other' };
  store.library.update(tx => tx.putCourse(other));
  const { courseId: _courseId, workspaceId: _workspaceId, ...unsorted } = document(sha);
  store.library.update(tx => tx.putDocument(unsorted));
  assert.deepEqual(store.library.readLibrary().documents, [unsorted]);
  assert.throws(() => store.library.update(tx => tx.putDocument({ ...unsorted, courseId: 'course' })), /both an area and a workspace/);
  assert.throws(() => store.library.update(tx => tx.putDocument({ ...unsorted, courseId: 'other', workspaceId: 'workspace' })), /different area/);
  assert.throws(() => store.library.update(tx => tx.putWorkspace({ ...workspace, areaId: 'other' })), /cannot change area/);
  store.library.update(tx => tx.putDocument(document(sha)));
  assert.throws(() => store.library.update(tx => tx.deleteWorkspace('workspace')), /still holds documents/);
  store.close();
});
