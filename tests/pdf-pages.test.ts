import assert from 'node:assert/strict';
import test from 'node:test';
import { normalizeForMatch, normalizePageText, PdfError, pdfPages } from '../server/pdf-pages.js';

function syntheticPDF(texts: string[], pageLabels = ''): Buffer {
  const pageIds = texts.map((_text, index) => 4 + index * 2);
  const objects = [
    `<< /Type /Catalog /Pages 2 0 R ${pageLabels} >>`,
    `<< /Type /Pages /Kids [${pageIds.map(id => `${id} 0 R`).join(' ')}] /Count ${texts.length} >>`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    ...texts.flatMap((text, index) => {
      const content = `BT /F1 12 Tf 30 180 Td (${text}) Tj ET`;
      return [
        `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 240] /Resources << /Font << /F1 3 0 R >> >> /Contents ${pageIds[index] + 1} 0 R >>`,
        `<< /Length ${content.length} >>\nstream\n${content}\nendstream`,
      ];
    }),
  ];
  let pdf = '%PDF-1.4\n'; const offsets: number[] = [];
  objects.forEach((value, index) => { offsets.push(Buffer.byteLength(pdf)); pdf += `${index + 1} 0 obj\n${value}\nendobj\n`; });
  const start = Buffer.byteLength(pdf);
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map(offset => `${String(offset).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${start}\n%%EOF`;
  return Buffer.from(pdf);
}

test('multi-batch PDFs return every page in order with printed labels and progress', async () => {
  const total = 123;
  const pdf = syntheticPDF(Array.from({ length: total }, (_value, index) => `Retrieval  practice   page ${index + 1}`),
    '/PageLabels << /Nums [0 << /S /r >> 3 << /S /D >>] >>');
  const progress: [number, number][] = [];
  const pages = await pdfPages(pdf, (done, of) => progress.push([done, of]), { workers: 2 });
  assert.deepEqual(pages.map(page => page.page), Array.from({ length: total }, (_value, index) => index + 1));
  assert.equal(pages[0].text, 'Retrieval practice page 1');
  assert.equal(pages[122].text, 'Retrieval practice page 123');
  assert.deepEqual(pages.slice(0, 5).map(page => page.label), ['i', 'ii', 'iii', '1', '2']);
  assert.equal(pages[122].label, '120');
  assert.deepEqual(progress[0], [0, total]);
  assert.deepEqual(progress.at(-1), [total, total]);
  assert.equal(progress.length, 4);
  assert.ok(progress.every(([done], index) => index === 0 || done > progress[index - 1][0]));
});

test('pages without labels omit them, and limits and invalid input fail with a reason', async () => {
  const pdf = syntheticPDF(['One', 'Two', 'Three']);
  const pages = await pdfPages(pdf);
  assert.deepEqual(pages, [{ page: 1, text: 'One' }, { page: 2, text: 'Two' }, { page: 3, text: 'Three' }]);
  await assert.rejects(pdfPages(pdf, undefined, { maxPages: 2 }), (error: PdfError) => error.reason === 'too_many_pages');
  await assert.rejects(pdfPages(Buffer.from('not a pdf')), (error: PdfError) => error.reason === 'invalid');
  await assert.rejects(pdfPages(Buffer.from('%PDF-1.4\ngarbage')), (error: PdfError) => error.reason === 'unreadable');
  await assert.rejects(pdfPages(pdf, undefined, { batchTimeoutMs: 1 }), (error: PdfError) => error.reason === 'timeout');
});

test('whitespace normalisation is stable for storage and quote matching', () => {
  const raw = '  The ﬁrst test\t\tis  hard. \r\n\r\n\r\n­Spaced   retrieval​ works.  ';
  assert.equal(normalizePageText(raw), 'The first test is hard.\n\nSpaced retrieval works.');
  assert.equal(normalizePageText(normalizePageText(raw)), normalizePageText(raw));
  assert.equal(normalizeForMatch(raw), 'The first test is hard. Spaced retrieval works.');
  assert.ok(normalizeForMatch(raw).includes(normalizeForMatch('test is\nhard.  Spaced')));
});
