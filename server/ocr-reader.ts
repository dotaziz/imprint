import { createRequire } from 'node:module';
import { dirname, join, sep } from 'node:path';
import { Worker } from 'node:worker_threads';
import type { ScannedLine } from '../shared/library.js';
import type { OcrReply, OcrWorkerData } from './ocr-worker.js';
import { pdfParseUrl } from './pdf-pages.js';

const PAGE_MS = 3 * 60_000;
/** The first page also waits for the model to download. */
const FIRST_PAGE_MS = 12 * 60_000;

export interface ScanReader {
  /** Reads the given pages in order. A page that cannot be read comes back with no lines; onPage returning false stops early. Rejects when nothing can be read at all. */
  read(pdf: Uint8Array, pages: number[], onPage: (page: number, lines: ScannedLine[]) => boolean): Promise<void>;
}

/** Recognises text in a worker of its own, so a long scan never holds up the app. */
export class WorkerScanReader implements ScanReader {
  constructor(private readonly cacheDir: string) {}

  async read(pdf: Uint8Array, pages: number[], onPage: (page: number, lines: ScannedLine[]) => boolean) {
    const data = new SharedArrayBuffer(pdf.byteLength);
    new Uint8Array(data).set(pdf);
    let worker: Worker | undefined, first = true;
    try {
      for (const page of pages) {
        worker ??= this.start(data);
        let lines: ScannedLine[] = [];
        try {
          const reply = await this.ask(worker, page, first ? FIRST_PAGE_MS : PAGE_MS);
          if (reply.failed === 'model') throw new ModelError(reply.reason);
          if (reply.failed) console.warn(`Page ${page} of a scan could not be read.`, reply.reason);
          lines = reply.lines ?? [];
          first = false;
        } catch (error) {
          if (error instanceof ModelError) throw error;
          // One page hung or broke the worker: leave it empty and carry on with a fresh one.
          console.warn(`Page ${page} of a scan could not be read.`, error instanceof Error ? error.message : error);
          void worker.terminate();
          worker = undefined;
        }
        if (!onPage(page, lines)) return;
      }
    } finally { void worker?.terminate(); }
  }

  private start(data: SharedArrayBuffer) {
    const source = import.meta.url.endsWith('.ts') ? './ocr-worker.ts' : './ocr-worker.mjs';
    // Many scans hold JPEG 2000 pictures, which pdf.js decodes with a separate WebAssembly file.
    const wasmUrl = join(dirname(createRequire(import.meta.url).resolve('pdfjs-dist/package.json')), 'wasm') + sep;
    const worker = new Worker(new URL(source, import.meta.url), { workerData: { data, cacheDir: this.cacheDir, module: pdfParseUrl(), wasmUrl } satisfies OcrWorkerData });
    worker.unref();
    return worker;
  }

  private ask(worker: Worker, page: number, timeoutMs: number) {
    return new Promise<OcrReply>((resolve, reject) => {
      const done = (settle: () => void) => { clearTimeout(timer); worker.off('message', onMessage); worker.off('error', onError); worker.off('exit', onExit); settle(); };
      const onMessage = (reply: OcrReply) => done(() => resolve(reply));
      const onError = (error: Error) => done(() => reject(error));
      const onExit = () => done(() => reject(new Error('The text reader stopped.')));
      const timer = setTimeout(() => done(() => reject(new Error('This page took too long.'))), timeoutMs);
      worker.on('message', onMessage); worker.on('error', onError); worker.on('exit', onExit);
      worker.postMessage({ page });
    });
  }
}

class ModelError extends Error { constructor(reason?: string) { super(reason ?? 'The text reader could not start.'); } }
