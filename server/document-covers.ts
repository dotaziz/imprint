import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join, posix } from 'node:path';
import { pathToFileURL } from 'node:url';
import { Worker } from 'node:worker_threads';
import sharp from 'sharp';
import type { DocumentFormat } from '../shared/library.js';
import { unzip } from './epub-extract.js';

const COVER_WIDTH = 264;
const pdfjsUrl = () => pathToFileURL(createRequire(import.meta.url).resolve('pdfjs-dist/legacy/build/pdf.mjs')).href;

// Renders page 1 to PNG. No PDF-supplied code runs (isEvalSupported: false).
const WORKER_SOURCE = `
const { parentPort, workerData } = require('node:worker_threads');
(async () => {
  const pdfjs = await import(workerData.module);
  const doc = await pdfjs.getDocument({ data: new Uint8Array(workerData.data), isEvalSupported: false, verbosity: 0, disableFontFace: true }).promise;
  const page = await doc.getPage(1);
  const base = page.getViewport({ scale: 1 });
  const viewport = page.getViewport({ scale: workerData.width / base.width });
  const canvasAndContext = doc.canvasFactory.create(Math.ceil(viewport.width), Math.ceil(viewport.height));
  await page.render({ canvasContext: canvasAndContext.context, canvas: canvasAndContext.canvas, viewport }).promise;
  const png = canvasAndContext.canvas.toBuffer('image/png');
  await doc.destroy();
  parentPort.postMessage({ png });
})().catch(() => parentPort.postMessage({}));
`;

function pdfFirstPage(bytes: Buffer, { timeoutMs = 30_000, memoryMb = 384 } = {}): Promise<Buffer | null> {
  const data = new Uint8Array(bytes).buffer;
  return new Promise(resolve => {
    const worker = new Worker(WORKER_SOURCE, { eval: true, workerData: { data, module: pdfjsUrl(), width: COVER_WIDTH * 2 }, transferList: [data], resourceLimits: { maxOldGenerationSizeMb: memoryMb }, stdout: true, stderr: true });
    let settled = false;
    const finish = (png: Buffer | null) => {
      if (settled) return;
      settled = true; clearTimeout(timer); void worker.terminate();
      resolve(png);
    };
    const timer = setTimeout(() => finish(null), timeoutMs);
    worker.on('message', (message: { png?: Uint8Array }) => finish(message.png ? Buffer.from(message.png) : null));
    worker.on('error', () => finish(null));
    worker.on('exit', () => finish(null));
  });
}

const attr = (tag: string, name: string) => new RegExp(`\\s${name}\\s*=\\s*["']([^"']*)["']`, 'i').exec(tag)?.[1];

/** The image an EPUB names as its cover: EPUB 3 `properties="cover-image"`, else EPUB 2 `<meta name="cover">`. */
export function epubCoverImage(bytes: Buffer): Buffer | null {
  const entries = unzip(bytes);
  const read = (path: string) => entries.get(path)?.();
  const container = read('META-INF/container.xml')?.toString('utf8') ?? '';
  const opfPath = attr(/<rootfile\b[^>]*>/i.exec(container)?.[0] ?? '', 'full-path');
  const opf = opfPath && read(opfPath)?.toString('utf8');
  if (!opfPath || !opf) return null;
  const items = [...opf.matchAll(/<item\b[^>]*>/gi)].map(match => match[0]);
  const coverId = [...opf.matchAll(/<meta\b[^>]*>/gi)].map(match => match[0]).find(tag => attr(tag, 'name') === 'cover');
  const item = items.find(tag => (attr(tag, 'properties') ?? '').split(/\s+/).includes('cover-image'))
    ?? (coverId ? items.find(tag => attr(tag, 'id') === attr(coverId, 'content')) : undefined);
  const href = item && attr(item, 'href');
  if (!href || !(attr(item, 'media-type') ?? 'image/').startsWith('image/')) return null;
  return read(posix.normalize(posix.join(posix.dirname(opfPath), decodeURIComponent(href)))) ?? null;
}

/** Cover thumbnails as JPEG, made once per original file and kept on disk. Text notes have none. */
export class DocumentCovers {
  private readonly making = new Map<string, Promise<Buffer | null>>();
  constructor(private readonly dir: string) {}

  cover(fileSha256: string, format: DocumentFormat, original: () => Buffer | Promise<Buffer>): Promise<Buffer | null> {
    const pending = this.making.get(fileSha256);
    if (pending) return pending;
    const made = this.load(fileSha256, format, original).finally(() => this.making.delete(fileSha256));
    this.making.set(fileSha256, made);
    return made;
  }

  private async load(fileSha256: string, format: DocumentFormat, original: () => Buffer | Promise<Buffer>) {
    const path = join(this.dir, `${fileSha256}.jpg`);
    const cached = await readFile(path).catch(() => null);
    if (cached) return cached;
    if (format !== 'pdf' && format !== 'epub') return null;
    const bytes = await original();
    const source = format === 'pdf' ? await pdfFirstPage(bytes) : safely(() => epubCoverImage(bytes));
    if (!source) return null;
    const jpeg = await sharp(source, { failOn: 'error' }).resize({ width: COVER_WIDTH * 2, withoutEnlargement: true })
      .flatten({ background: '#ffffff' }).jpeg({ quality: 82 }).toBuffer().catch(() => null);
    if (!jpeg) return null;
    await mkdir(this.dir, { recursive: true });
    await writeFile(`${path}.tmp`, jpeg);
    await rename(`${path}.tmp`, path);
    return jpeg;
  }
}

function safely<T>(read: () => T): T | null {
  try { return read(); } catch { return null; }
}
