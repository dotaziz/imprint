import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { Worker } from 'node:worker_threads';
import { ANNOTATION_TAGS, type AnnotationKind } from '../shared/library.js';

export interface PdfAnnotation {
  /** The annotation's object reference in the PDF; stable across incremental saves. */
  ref: string; page: number; kind: AnnotationKind;
  quote?: string; text?: string; rect?: [number, number, number, number];
  createdAt?: string; updatedAt?: string;
}

export class PdfAnnotationError extends Error {
  constructor(readonly reason: 'unreadable' | 'timeout') { super(`PDF annotations could not be read: ${reason}`); }
}

type RawAnnotation = {
  id: string; page: number; annotationType: number; title?: string; contents?: string; rect?: number[];
  quadPoints?: number[]; creationDate?: string | null; modificationDate?: string | null; quote?: string;
};

// pdf.js AnnotationType values.
const KINDS: Record<number, AnnotationKind | null> = {
  1: 'comment', 2: null, 3: 'freetext', 9: 'highlight', 10: 'highlight', 11: 'highlight', 12: 'highlight',
  13: 'stamp', 15: 'ink', 16: null, 20: null,
};

const pdfjsUrl = () => pathToFileURL(createRequire(import.meta.url).resolve('pdfjs-dist/legacy/build/pdf.mjs')).href;

// No PDF-supplied code runs (isEvalSupported: false). Quotes are the text-layer runs inside each highlight's quads,
// cut proportionally where a run only partly overlaps.
const WORKER_SOURCE = `
const { parentPort, workerData } = require('node:worker_threads');
const HIGHLIGHTS = new Set([9, 10, 11, 12]);
function quoteOf(quads, items) {
  const parts = [];
  for (let q = 0; q + 7 < quads.length; q += 8) {
    const xs = [quads[q], quads[q + 2], quads[q + 4], quads[q + 6]], ys = [quads[q + 1], quads[q + 3], quads[q + 5], quads[q + 7]];
    const left = Math.min(...xs), right = Math.max(...xs), bottom = Math.min(...ys), top = Math.max(...ys);
    const line = [];
    for (const item of items) {
      if (!item.str || !item.transform) continue;
      const x = item.transform[4], y = item.transform[5], width = item.width || 0, height = item.height || Math.abs(item.transform[3]) || 1;
      const middle = y + height / 2;
      if (middle < bottom || middle > top || x + width < left || x > right) continue;
      const from = width ? Math.max(0, Math.round((left - x) / width * item.str.length)) : 0;
      const to = width ? Math.min(item.str.length, Math.round((right - x) / width * item.str.length)) : item.str.length;
      if (to > from) line.push({ x, text: item.str.slice(from, to) });
    }
    parts.push(line.sort((a, b) => a.x - b.x).map(part => part.text).join(''));
  }
  return parts.join(' ').replace(/\\s+/g, ' ').trim();
}
(async () => {
  const pdfjs = await import(workerData.module);
  const doc = await pdfjs.getDocument({ data: new Uint8Array(workerData.data), isEvalSupported: false, verbosity: 0, disableFontFace: true }).promise;
  const found = [];
  for (let page = 1; page <= doc.numPages; page++) {
    const pdfPage = await doc.getPage(page);
    const annotations = await pdfPage.getAnnotations({ intent: 'display' });
    let items;
    for (const a of annotations) {
      if ([2, 16, 20].includes(a.annotationType)) continue;
      const entry = { id: a.id, page, annotationType: a.annotationType, title: a.titleObj?.str, contents: a.contentsObj?.str,
        rect: a.rect ? Array.from(a.rect) : undefined, creationDate: a.creationDate, modificationDate: a.modificationDate };
      if (HIGHLIGHTS.has(a.annotationType) && a.quadPoints) {
        items ??= (await pdfPage.getTextContent()).items;
        entry.quadPoints = Array.from(a.quadPoints);
        entry.quote = quoteOf(entry.quadPoints, items);
      }
      found.push(entry);
    }
    pdfPage.cleanup();
  }
  await doc.destroy();
  parentPort.postMessage({ annotations: found });
})().catch(() => parentPort.postMessage({ error: 'unreadable' }));
`;

/** PDF dates look like D:20261206233837+01'00'. */
export function pdfDate(value?: string | null): string | undefined {
  const match = value?.match(/^D:(\d{4})(\d{2})?(\d{2})?(\d{2})?(\d{2})?(\d{2})?([Zz+-])?(\d{2})?'?(\d{2})?/);
  if (!match) return undefined;
  const [, year, month = '01', day = '01', hour = '00', minute = '00', second = '00', sign, offsetHours = '00', offsetMinutes = '00'] = match;
  const zone = !sign || sign.toUpperCase() === 'Z' ? 'Z' : `${sign}${offsetHours}:${offsetMinutes}`;
  const date = new Date(`${year}-${month}-${day}T${hour}:${minute}:${second}${zone}`);
  return Number.isNaN(date.getTime()) ? undefined : date.toISOString();
}

function kindOf(raw: RawAnnotation): AnnotationKind {
  if (raw.title === ANNOTATION_TAGS.bookmark) return 'bookmark';
  if (raw.title === ANNOTATION_TAGS.marker) return 'marker';
  return KINDS[raw.annotationType] ?? 'other';
}

const clean = (text?: string) => text?.replace(/\r\n?/g, '\n').trim() || undefined;

export function toPdfAnnotation(raw: RawAnnotation): PdfAnnotation {
  const rect = raw.rect?.length === 4 && raw.rect.every(Number.isFinite) ? raw.rect as [number, number, number, number] : undefined;
  const createdAt = pdfDate(raw.creationDate), updatedAt = pdfDate(raw.modificationDate) ?? createdAt;
  const quote = clean(raw.quote), text = clean(raw.contents);
  return {
    ref: raw.id, page: raw.page, kind: kindOf(raw),
    ...(quote ? { quote } : {}), ...(text ? { text } : {}), ...(rect ? { rect } : {}),
    ...(createdAt ? { createdAt } : {}), ...(updatedAt ? { updatedAt } : {}),
  };
}

export function pdfAnnotations(bytes: Uint8Array, { timeoutMs = 120_000, memoryMb = 512 } = {}): Promise<PdfAnnotation[]> {
  const data = new Uint8Array(bytes).buffer;
  return new Promise((resolve, reject) => {
    const worker = new Worker(WORKER_SOURCE, { eval: true, workerData: { data, module: pdfjsUrl() }, transferList: [data], resourceLimits: { maxOldGenerationSizeMb: memoryMb }, stdout: true, stderr: true });
    let settled = false;
    const finish = (error?: PdfAnnotationError, value?: PdfAnnotation[]) => {
      if (settled) return;
      settled = true; clearTimeout(timer); void worker.terminate();
      if (error) reject(error); else resolve(value!);
    };
    const timer = setTimeout(() => finish(new PdfAnnotationError('timeout')), timeoutMs);
    worker.on('message', (message: { error?: string; annotations?: RawAnnotation[] }) =>
      message.annotations ? finish(undefined, message.annotations.map(toPdfAnnotation)) : finish(new PdfAnnotationError('unreadable')));
    worker.on('error', () => finish(new PdfAnnotationError('unreadable')));
    worker.on('exit', () => finish(new PdfAnnotationError('unreadable')));
  });
}
