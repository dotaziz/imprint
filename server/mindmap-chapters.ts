import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { Worker } from 'node:worker_threads';
import type { Chapter } from '../shared/mindmaps.js';

const pdfjsUrl = () => pathToFileURL(createRequire(import.meta.url).resolve('pdfjs-dist/legacy/build/pdf.mjs')).href;

// Top-level outline entries and the page each starts on. No PDF-supplied code runs (isEvalSupported: false).
const WORKER_SOURCE = `
const { parentPort, workerData } = require('node:worker_threads');
(async () => {
  const pdfjs = await import(workerData.module);
  const doc = await pdfjs.getDocument({ data: new Uint8Array(workerData.data), isEvalSupported: false, verbosity: 0, disableFontFace: true }).promise;
  const outline = (await doc.getOutline()) || [];
  const entries = [];
  for (const entry of outline) {
    try {
      const dest = typeof entry.dest === 'string' ? await doc.getDestination(entry.dest) : entry.dest;
      if (!Array.isArray(dest) || !dest[0]) continue;
      const page = typeof dest[0] === 'number' ? dest[0] + 1 : (await doc.getPageIndex(dest[0])) + 1;
      entries.push({ title: String(entry.title || '').trim(), page });
    } catch {}
  }
  const pages = doc.numPages;
  await doc.destroy();
  parentPort.postMessage({ entries, pages });
})().catch(() => parentPort.postMessage({ error: 'unreadable' }));
`;

/** Chapters from top-level outline entries: each runs to the page before the next one starts. */
export function chaptersFrom(entries: { title: string; page: number }[], pages: number): Chapter[] {
  const starts = [...entries].filter(entry => entry.title && entry.page >= 1 && entry.page <= pages).sort((a, b) => a.page - b.page)
    .filter((entry, index, all) => index === 0 || entry.page !== all[index - 1].page);
  return starts.map((entry, index) => ({ title: entry.title, fromPage: entry.page, toPage: Math.max(entry.page, (starts[index + 1]?.page ?? pages + 1) - 1) }));
}

/** The chapter a mark's section finished: its last page falls inside the section. */
export function finishedChapter(chapters: Chapter[], section: { fromPage: number; toPage: number }): Chapter | null {
  return chapters.filter(chapter => chapter.toPage >= section.fromPage && chapter.toPage <= section.toPage).at(-1) ?? null;
}

export function pdfChapters(bytes: Uint8Array, { timeoutMs = 60_000, memoryMb = 384 } = {}): Promise<Chapter[]> {
  const data = new Uint8Array(bytes).buffer;
  return new Promise(resolve => {
    const worker = new Worker(WORKER_SOURCE, { eval: true, workerData: { data, module: pdfjsUrl() }, transferList: [data], resourceLimits: { maxOldGenerationSizeMb: memoryMb }, stdout: true, stderr: true });
    let settled = false;
    const finish = (chapters: Chapter[]) => {
      if (settled) return;
      settled = true; clearTimeout(timer); void worker.terminate();
      resolve(chapters);
    };
    const timer = setTimeout(() => finish([]), timeoutMs);
    worker.on('message', (message: { entries?: { title: string; page: number }[]; pages?: number }) =>
      finish(message.entries && message.pages ? chaptersFrom(message.entries, message.pages) : []));
    worker.on('error', () => finish([]));
    worker.on('exit', () => finish([]));
  });
}
