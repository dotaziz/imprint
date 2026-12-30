import { availableParallelism } from 'node:os';
import { parentPort, workerData } from 'node:worker_threads';
import type { ScannedLine } from '../shared/library.js';
import { OcrEngine } from './ocr-engine.js';
import { ocrModel } from './ocr-models.js';

export type OcrWorkerData = { data: SharedArrayBuffer; cacheDir: string; module: string; wasmUrl: string };
export type OcrReply = { page: number; lines?: ScannedLine[]; failed?: 'model' | 'page'; reason?: string };

/** Wide enough for footnotes; the detector shrinks it, the reader uses all of it. */
const RENDER_WIDTH = 1400;
const { data, cacheDir, module, wasmUrl } = workerData as OcrWorkerData;
const reason = (error: unknown) => error instanceof Error ? error.message : String(error);

const engine = ocrModel(cacheDir).then(directory => OcrEngine.load(directory, Math.max(1, Math.min(4, availableParallelism() >> 1))));
engine.catch(() => undefined);
const parser = import(module).then(({ PDFParse }: typeof import('pdf-parse')) =>
  new PDFParse({ data: new Uint8Array(data).slice(), isEvalSupported: false, verbosity: 0, wasmUrl }));
parser.catch(() => undefined);

parentPort!.on('message', async ({ page }: { page: number }) => {
  const reply = (message: Omit<OcrReply, 'page'>) => parentPort!.postMessage({ page, ...message } satisfies OcrReply);
  let reader: OcrEngine;
  try { reader = await engine; } catch (error) { return reply({ failed: 'model', reason: reason(error) }); }
  try {
    const { pages } = await (await parser).getScreenshot({ partial: [page], desiredWidth: RENDER_WIDTH, imageBuffer: true, imageDataUrl: false });
    reply({ lines: await reader.read(pages[0].data) });
  } catch (error) { reply({ failed: 'page', reason: reason(error) }); }
});
