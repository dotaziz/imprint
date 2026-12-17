import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { ANNOTATION_TAGS, type DocumentAnnotation } from '../shared/library.js';
import { LibraryService, type LibraryPractice } from '../server/library-service.js';
import { pdfDate } from '../server/pdf-annotations.js';
import { StateStore } from '../server/state.js';

const dirs: string[] = [];
after(() => { dirs.forEach(dir => rmSync(dir, { recursive: true, force: true })); });
const sha = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');

/** A one-page PDF with a single line of Helvetica text at (72, 700). */
function textPdf(line: string) {
  const content = `BT /F1 12 Tf 72 700 Td (${line}) Tj ET`;
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    `<< /Length ${content.length} >>\nstream\n${content}\nendstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ];
  let body = '%PDF-1.7\n';
  const offsets = objects.map((object, index) => { const at = body.length; body += `${index + 1} 0 obj\n${object}\nendobj\n`; return at; });
  const xref = body.length;
  body += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map(at => `${String(at).padStart(10, '0')} 00000 n \n`).join('')}`;
  body += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(body, 'latin1');
}

/** What the reader does in the browser: add editor annotations, then saveDocument(). */
async function annotate(bytes: Uint8Array, editors: Record<string, unknown>[]) {
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const doc = await pdfjs.getDocument({ data: new Uint8Array(bytes), isEvalSupported: false, verbosity: 0 }).promise;
  editors.forEach((editor, index) => doc.annotationStorage.setValue(`pdfjs_internal_editor_${index}`, editor));
  const saved = await doc.saveDocument();
  await doc.destroy();
  return Buffer.from(saved);
}

function fixture() {
  const dir = mkdtempSync(join(tmpdir(), 'imprint-pdf-revisions-'));
  dirs.push(dir);
  const store = new StateStore(join(dir, 'state.sqlite'), { legacyPath: join(dir, 'legacy.json') });
  const practice = { addGeneratedItems() {}, suspendSource() {}, resumeSource() {}, deferMark() {} } as LibraryPractice;
  const changes: { documentId: string; annotations: DocumentAnnotation[] }[] = [];
  const library = new LibraryService(store.library, { pdfPages: async () => [] }, null, practice, { onAnnotationsChanged: (documentId, annotations) => { changes.push({ documentId, annotations }); } });
  const original = textPdf('Retrieval makes learning stick');
  const id = randomUUID();
  store.library.update(tx => {
    const fileSha256 = tx.putFile(original, 'application/pdf');
    tx.putDocument({ id, title: 'Stick', filename: 'stick.pdf', format: 'pdf', fileSha256, pageCount: 1, status: 'ready', extractedPages: 1, createdAt: '2026-12-06T12:00:00.000Z' });
  });
  return { store, library, original, id, changes };
}

const highlight = { annotationType: 9, color: [255, 255, 152], opacity: 1, thickness: 12, quadPoints: [72, 712, 400, 712, 72, 698, 400, 698], outlines: [[72, 698, 72, 712, 400, 712, 400, 698]], pageIndex: 0, rect: [72, 698, 400, 712], rotation: 0, popup: { contents: 'Test, then read again', deleted: false } };
const freeText = (value: string, user?: string) => ({ annotationType: 3, color: [0, 0, 0], fontSize: 10, value, pageIndex: 0, rect: [72, 740, 220, 754], rotation: 0, ...(user ? { user } : {}) });

test('annotated saves become new revisions stored as suffixes, and the original never changes', async () => {
  const { store, library, original, id, changes } = fixture();
  const first = await annotate(original, [highlight, freeText('Chapter 1', ANNOTATION_TAGS.bookmark)]);
  const saved = await library.saveRevision(id, { revision: '0' }, first);
  assert.equal(saved.revision.revision, 1);
  assert.equal(saved.revision.fileSha256, sha(first));
  assert.deepEqual(saved.annotations.map(a => [a.kind, a.quote, a.text]).sort(), [
    ['bookmark', undefined, 'Chapter 1'],
    ['highlight', 'Retrieval makes learning stick', 'Test, then read again'],
  ]);
  assert.deepEqual(changes.map(change => change.annotations.length), [2]);
  await assert.rejects(library.saveRevision(id, { revision: '0' }, first), { status: 409 });

  const second = await annotate(original, [highlight, freeText('I got here · 6 Dec', ANNOTATION_TAGS.marker), freeText('Spacing')]);
  const next = await library.saveRevision(id, { revision: '1' }, second);
  assert.equal(next.revision.revision, 2);
  assert.deepEqual(next.annotations.map(a => a.kind).sort(), ['freetext', 'highlight', 'marker']);
  assert.equal((await library.saveRevision(id, { revision: '2' }, second)).revision.revision, 2, 'identical bytes add no revision');

  assert.deepEqual(library.revisions(id).map(r => [r.revision, r.bytes]), [[0, original.length], [1, first.length], [2, second.length]]);
  assert.equal(sha(library.revisionFile(id, '0').data), sha(original));
  assert.equal(sha(library.revisionFile(id, '1').data), sha(first));
  assert.equal(sha(library.file(id).data), sha(second));
  assert.deepEqual(library.annotations(id).map(a => a.revision), [2, 2, 2]);
  const stored = (store as unknown as { db: import('node:sqlite').DatabaseSync }).db
    .prepare('SELECT revision, base_revision, length(data) AS size FROM library_revisions ORDER BY revision').all();
  assert.deepEqual(stored.map(row => [row.revision, row.base_revision, row.size]), [[1, 0, first.length - original.length], [2, 0, second.length - original.length]]);

  await library.deleteDocument(id, true);
  assert.equal((store as unknown as { db: import('node:sqlite').DatabaseSync }).db.prepare('SELECT COUNT(*) AS n FROM library_revisions').get()!.n, 0);
  store.close();
});

test('PDF dates are read with their offsets', () => {
  assert.equal(pdfDate("D:20261206233837+01'00'"), '2026-12-06T22:38:37.000Z');
  assert.equal(pdfDate('D:20261206233837'), '2026-12-06T23:38:37.000Z');
  assert.equal(pdfDate('not a date'), undefined);
});
