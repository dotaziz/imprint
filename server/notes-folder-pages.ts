import { Worker } from 'node:worker_threads';
import { pdfParseUrl } from './pdf-pages.js';

export type RenderedPage = { page: number; png: Buffer };

// No PDF-supplied code runs (isEvalSupported: false); a fresh worker per call keeps a bad notebook from hurting the server.
const WORKER_SOURCE = `
const { parentPort, workerData } = require('node:worker_threads');
import(workerData.module).then(async ({ PDFParse }) => {
  const parser = new PDFParse({ data: new Uint8Array(workerData.data), isEvalSupported: false, verbosity: 0 });
  const params = { desiredWidth: workerData.width, imageBuffer: true, imageDataUrl: false };
  if (workerData.pages) params.partial = workerData.pages; else params.last = workerData.last;
  const result = await parser.getScreenshot(params);
  parentPort.postMessage({ total: result.total, pages: result.pages.map(p => ({ page: p.pageNumber, png: p.data })) });
}).catch(() => parentPort.postMessage({ error: true }));
`;

/** Renders pages of a notes PDF to PNG: the last `last` pages, or the given ones. */
export function renderPdfPages(data: Uint8Array, request: { last: number } | { pages: number[] }, width: number, timeoutMs = 60_000): Promise<{ total: number; pages: RenderedPage[] }> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(WORKER_SOURCE, { eval: true, workerData: { data, module: pdfParseUrl(), width, ...request }, resourceLimits: { maxOldGenerationSizeMb: 384 }, stdout: true, stderr: true });
    const timer = setTimeout(() => { void worker.terminate(); reject(new Error('timeout')); }, timeoutMs);
    worker.once('message', (message: { error?: true; total: number; pages: { page: number; png: Uint8Array }[] }) => {
      clearTimeout(timer); void worker.terminate();
      if (message.error) reject(new Error('unreadable'));
      else resolve({ total: message.total, pages: message.pages.map(p => ({ page: p.page, png: Buffer.from(p.png) })) });
    });
    worker.once('error', error => { clearTimeout(timer); reject(error); });
  });
}
