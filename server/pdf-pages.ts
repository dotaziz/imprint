import { createRequire } from 'node:module';
import { availableParallelism } from 'node:os';
import { pathToFileURL } from 'node:url';
import { Worker } from 'node:worker_threads';
import type { PageExtractor } from './library-contracts.js';

export type PdfPage = { page: number; label?: string; text: string };
export type PdfFailure = 'invalid' | 'protected' | 'too_many_pages' | 'timeout' | 'memory' | 'unreadable';
export type PdfOptions = { maxPages?: number; workers?: number; memoryMb?: number; batchTimeoutMs?: number; timeoutMs?: number };

export class PdfError extends Error {
  constructor(readonly reason: PdfFailure) { super(`PDF extraction failed: ${reason}`); }
}

const BATCH_PAGES = 50;
const defaultWorkers = () => Math.max(1, Math.min(3, availableParallelism() - 1));
/** Resolved here because workers resolve bare specifiers from process.cwd(), which is userData in the packaged app. */
export const pdfParseUrl = () => pathToFileURL(createRequire(import.meta.url).resolve('pdf-parse')).href;

export const isPdf = (bytes: Uint8Array) => Buffer.from(bytes.buffer, bytes.byteOffset, Math.min(1024, bytes.byteLength)).includes('%PDF-', 0, 'latin1');

export function normalizePageText(text: string): string {
  return text.normalize('NFKC')
    .replace(/\r\n?/g, '\n')
    .replace(/[­​-‍⁠﻿]/g, '')
    .replace(/[^\S\n]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/** For quote matching: page text and quotes compared after this are equal regardless of line breaks. */
export const normalizeForMatch = (text: string) => normalizePageText(text).replace(/\s+/g, ' ');

// No PDF-supplied code runs (isEvalSupported: false); each worker loads the document once and serves page ranges.
const WORKER_SOURCE = `
const { parentPort, workerData } = require('node:worker_threads');
let parser;
const ready = import(workerData.module).then(({ PDFParse }) => {
  parser = new PDFParse({ data: new Uint8Array(workerData.data).slice(), isEvalSupported: false, verbosity: 0 });
  return parser.load();
});
parentPort.on('message', async task => {
  try {
    const doc = await ready;
    if (task.info) {
      const labels = await doc.getPageLabels().catch(() => null);
      parentPort.postMessage({ total: doc.numPages, labels });
    } else {
      const result = await parser.getText({ first: task.first, last: task.last });
      parentPort.postMessage({ pages: result.pages.map(p => ({ page: p.num, text: p.text })) });
    }
  } catch (error) { parentPort.postMessage({ error: error && error.name === 'PasswordException' ? 'protected' : 'unreadable' }); }
});
`;

type Pending = { resolve: (value: never) => void; reject: (error: PdfError) => void };

class PdfWorker {
  private readonly worker: Worker;
  private pending?: Pending;
  private dead?: PdfError;

  constructor(data: SharedArrayBuffer, memoryMb: number, module: string) {
    this.worker = new Worker(WORKER_SOURCE, { eval: true, workerData: { data, module }, resourceLimits: { maxOldGenerationSizeMb: memoryMb }, stdout: true, stderr: true });
    this.worker.on('message', (message: { error?: PdfFailure }) => {
      const pending = this.pending; this.pending = undefined;
      if (message.error) pending?.reject(new PdfError(message.error)); else pending?.resolve(message as never);
    });
    this.worker.on('error', (error: NodeJS.ErrnoException) => this.fail(new PdfError(error.code === 'ERR_WORKER_OUT_OF_MEMORY' ? 'memory' : 'unreadable')));
    this.worker.on('exit', () => this.fail(new PdfError('unreadable')));
  }

  private fail(error: PdfError) {
    this.dead ??= error;
    const pending = this.pending; this.pending = undefined;
    pending?.reject(error);
  }

  call<T>(task: object, timeoutMs: number): Promise<T> {
    if (this.dead) return Promise.reject(this.dead);
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => { this.fail(new PdfError('timeout')); void this.worker.terminate(); }, timeoutMs);
      this.pending = {
        resolve: value => { clearTimeout(timer); resolve(value); },
        reject: error => { clearTimeout(timer); reject(error); },
      };
      this.worker.postMessage(task);
    });
  }

  terminate() { this.dead ??= new PdfError('unreadable'); return this.worker.terminate(); }
}

function pageRanges(total: number): [number, number][] {
  const ranges: [number, number][] = [];
  for (let first = 1; first <= total; first += BATCH_PAGES) ranges.push([first, Math.min(total, first + BATCH_PAGES - 1)]);
  return ranges;
}

export async function pdfPages(bytes: Uint8Array, onProgress?: (done: number, total: number) => void, options: PdfOptions = {}): Promise<PdfPage[]> {
  if (!isPdf(bytes)) throw new PdfError('invalid');
  const { maxPages, memoryMb = 384, batchTimeoutMs = 60_000, timeoutMs } = options;
  const shared = new SharedArrayBuffer(bytes.byteLength);
  new Uint8Array(shared).set(bytes);
  const workers: PdfWorker[] = [];
  const module = pdfParseUrl();
  const spawn = () => { const worker = new PdfWorker(shared, memoryMb, module); workers.push(worker); return worker; };

  const extract = async () => {
    const pool = Array.from({ length: options.workers ?? defaultWorkers() }, spawn);
    const { total, labels } = await pool[0].call<{ total: number; labels: string[] | null }>({ info: true }, batchTimeoutMs);
    if (maxPages !== undefined && total > maxPages) throw new PdfError('too_many_pages');
    const ranges = pageRanges(total);
    for (const idle of pool.splice(Math.max(1, ranges.length))) void idle.terminate();
    const results: PdfPage[][] = [];
    let next = 0, done = 0;
    onProgress?.(0, total);
    await Promise.all(pool.map(async worker => {
      while (next < ranges.length) {
        const index = next++;
        const [from, to] = ranges[index];
        const { pages } = await worker.call<{ pages: { page: number; text: string }[] }>({ first: from, last: to }, batchTimeoutMs);
        results[index] = pages.map(({ page, text }) => {
          const label = labels?.[page - 1]?.trim();
          return { page, ...(label ? { label } : {}), text: normalizePageText(text) };
        });
        done += to - from + 1;
        onProgress?.(done, total);
      }
    }));
    return results.flat();
  };

  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    if (!timeoutMs) return await extract();
    return await Promise.race([extract(), new Promise<never>((_resolve, reject) => { timer = setTimeout(() => reject(new PdfError('timeout')), timeoutMs); })]);
  } finally {
    clearTimeout(timer);
    await Promise.all(workers.map(worker => worker.terminate()));
  }
}

export const pdfExtractor: PageExtractor = { pdfPages: (bytes, onProgress) => pdfPages(bytes, onProgress) };
