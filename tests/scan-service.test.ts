import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import type { LibraryDocument, ScannedLine } from '../shared/library.js';
import { readingOrder, textBoxes } from '../server/ocr-engine.js';
import type { ScanReader } from '../server/ocr-reader.js';
import { ScanService } from '../server/scan-service.js';
import { StateStore } from '../server/state.js';
import { scanContent } from '../src/features/library/scan-content.js';

const line = (text: string, x = 0.1, y = 0.1, width = 0.8, height = 0.02): ScannedLine => ({ text, x, y, width, height, angle: 0 });

async function fixture(t: TestContext, texts: string[]) {
  const dir = await mkdtemp(join(tmpdir(), 'imprint-scan-'));
  const state = new StateStore(join(dir, 'test.sqlite'));
  t.after(async () => { state.db.close(); await rm(dir, { recursive: true, force: true }); });
  const store = state.library, id = randomUUID();
  store.update(tx => {
    const document: LibraryDocument = { id, title: 'Scan', filename: 'scan.pdf', format: 'pdf', fileSha256: tx.putFile(Buffer.from('%PDF-1.4'), 'application/pdf'), pageCount: texts.length, status: 'ready', extractedPages: texts.length, createdAt: new Date().toISOString() };
    tx.putDocument(document);
    tx.putPages(id, texts.map((text, index) => ({ page: index + 1, text })));
  });
  return { store, id, document: () => store.readLibrary().documents[0], text: (page: number) => store.readPages(id, page, page)[0].text };
}

test('only pages without text are read; blank ones count as read and the rest become searchable', async t => {
  const f = await fixture(t, ['This page already has its own text.', '', '7']);
  const asked: number[] = [], indexed: string[] = [];
  const reader: ScanReader = { async read(_pdf, pages, onPage) { asked.push(...pages); onPage(2, [line('Hello'), line('world')]); onPage(3, []); } };
  const scans = new ScanService(f.store, reader, id => indexed.push(id));
  scans.recover();
  assert.deepEqual(f.document().scan, { pages: 2, read: 0 });
  await scans.settle();
  assert.deepEqual(asked, [2, 3]);
  assert.deepEqual(f.document().scan, { pages: 2, read: 2 });
  assert.equal(f.text(2), 'Hello\nworld');
  assert.equal(f.text(3), '7');
  assert.deepEqual(indexed, [f.id]);
  assert.deepEqual(scans.pages(f.id, 1).map(page => page.page), [3]);
  scans.recover(); await scans.settle();
  assert.deepEqual(asked, [2, 3]);
});

test('a failure is kept on the document and retrying carries on after the pages already read', async t => {
  const f = await fixture(t, ['', '', '']);
  const asked: number[][] = [];
  let broken = true;
  const reader: ScanReader = { async read(_pdf, pages, onPage) { asked.push(pages); onPage(pages[0], [line(`page ${pages[0]}`)]); if (broken) throw new Error('offline'); for (const page of pages.slice(1)) onPage(page, [line(`page ${page}`)]); } };
  const scans = new ScanService(f.store, reader);
  scans.check(f.id); await scans.settle();
  assert.equal(f.document().scan?.read, 1);
  assert.match(f.document().scan?.error ?? '', /couldn't read the scanned pages/);
  broken = false;
  scans.retry(f.id); await scans.settle();
  assert.deepEqual(asked, [[1, 2, 3], [2, 3]]);
  assert.deepEqual(f.document().scan, { pages: 3, read: 3 });
});

test('columns are read one after the other, under a heading that spans them', () => {
  const left = [0.2, 0.3, 0.4].map(y => line(`L${y}`, 0.1, y, 0.35)), right = [0.21, 0.31, 0.41].map(y => line(`R${y}`, 0.55, y, 0.35));
  assert.deepEqual(readingOrder([...right, line('Heading', 0.1, 0.05), ...left]).map(l => l.text), ['Heading', 'L0.2', 'L0.3', 'L0.4', 'R0.21', 'R0.31', 'R0.41']);
});

test('separate areas of text become separate boxes', () => {
  const width = 60, map = new Float32Array(width * 30);
  for (const [top, from, to] of [[5, 5, 50], [20, 10, 40]]) for (let y = top; y < top + 4; y++) for (let x = from; x < to; x++) map[y * width + x] = 0.9;
  const boxes = textBoxes(map, width, 30).sort((a, b) => a.y - b.y);
  assert.equal(boxes.length, 2);
  assert.ok(boxes[0].along > 22 && boxes[0].along < 30 && Math.abs(boxes[0].angle) < 0.01);
});

test('recognised lines sit where they are on the page, also when it is stored sideways', () => {
  const upright = scanContent([line('Hi', 0.1, 0.2, 0.5, 0.05)], { width: 600, height: 800, convertToPdfPoint: (x, y) => [x, 800 - y] }).items[0];
  assert.deepEqual(upright.transform.map(Math.round), [34, 0, 0, 34, 60, 609]);
  assert.equal(Math.round(upright.width), 300);
  const turned = scanContent([line('Hi', 0.1, 0.2, 0.5, 0.05)], { width: 600, height: 800, convertToPdfPoint: (x, y) => [y, x] }).items[0];
  assert.deepEqual(turned.transform.slice(0, 4).map(Math.round), [0, 34, -34, 0]);
});

test('a document added while an older one is being read goes first', async t => {
  const f = await fixture(t, ['', '', '']);
  const newer = randomUUID(), order: string[] = [];
  let scans: ScanService;
  const reader: ScanReader = { async read(_pdf, pages, onPage) {
    for (const page of pages) {
      order.push(`${pages.length}:${page}`);
      if (order.length === 1) {
        f.store.update(tx => { tx.putDocument({ ...f.document(), id: newer, createdAt: '2099-01-01T00:00:00.000Z', scan: undefined }); tx.putPages(newer, [{ page: 1, text: '' }]); });
        scans.check(newer);
      }
      if (!onPage(page, [line('text')])) return;
    }
  } };
  scans = new ScanService(f.store, reader);
  scans.check(f.id); await scans.settle();
  assert.deepEqual(order, ['3:1', '1:1', '2:2', '2:3']);
  assert.ok(f.store.readLibrary().documents.every(d => d.scan!.read === d.scan!.pages));
});
