import type { ScannedPage } from '../shared/library.js';
import type { LibraryStore } from './library-contracts.js';
import type { ScanReader } from './ocr-reader.js';
import { normalizePageText } from './pdf-pages.js';

/** A page with fewer characters than this is a picture, whatever stray text it carries. */
const THIN_PAGE = 20;
/** Search takes in what has been read so far this often, so a long book is usable before it is finished. */
const INDEX_EVERY = 50;
const FAILED = 'Imprint couldn\'t read the scanned pages. Check your connection and try again.';

/**
 * Finds the pages of a PDF that are only pictures and reads their text, newest document first, beside the library's own queue.
 * The file itself is never changed.
 */
export class ScanService {
  private running: Promise<void> | undefined;
  private readonly waiting = new Set<string>();
  private stopped = false;

  constructor(private readonly store: LibraryStore, private readonly reader: ScanReader, private readonly onRead: (documentId: string) => unknown = () => undefined) {}

  stop() { this.stopped = true; }
  async settle() { while (this.running) await this.running; }

  /** Carries on after a restart, and checks PDFs added before Imprint could read scans. */
  recover() { for (const document of this.store.readLibrary().documents) this.check(document.id); }

  check(documentId: string) {
    const document = this.document(documentId);
    if (document?.format !== 'pdf' || document.status !== 'ready') return;
    if (!document.scan) this.save(documentId, { pages: this.store.readThinPages(documentId, THIN_PAGE).length, read: 0 });
    const scan = this.document(documentId)!.scan!;
    if (scan.read < scan.pages) this.queue(documentId);
  }

  retry(documentId: string) {
    const scan = this.document(documentId)?.scan;
    if (!scan || scan.read >= scan.pages) return;
    this.save(documentId, { pages: scan.pages, read: scan.read });
    this.queue(documentId);
  }

  pages(documentId: string, offset: number): ScannedPage[] { return this.store.readScan(documentId).slice(offset); }

  private document(id: string) { return this.store.readLibrary().documents.find(d => d.id === id); }
  private save(id: string, scan: { pages: number; read: number; error?: string }) {
    this.store.update(tx => { const document = this.document(id); if (document) tx.putDocument({ ...document, scan }); });
  }

  private queue(id: string) {
    if (this.stopped) return;
    this.waiting.add(id);
    this.running ??= this.run().finally(() => { this.running = undefined; });
  }

  private async run() {
    // The caller finishes its own change first.
    await Promise.resolve();
    for (let id = this.newest(); id && !this.stopped; id = this.newest()) {
      this.waiting.delete(id);
      try { await this.read(id); } catch (error) {
        console.warn('A scan could not be read.', error instanceof Error ? error.message : error);
        const scan = this.document(id)?.scan;
        if (scan && !this.stopped) this.save(id, { ...scan, error: FAILED });
      }
    }
  }

  private newest() { return this.store.readLibrary().documents.filter(d => this.waiting.has(d.id)).sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0]?.id; }

  private async read(id: string) {
    const document = this.document(id), file = document && this.store.readFile(document.fileSha256);
    if (this.stopped || !document || !file) return;
    const done = new Set(this.store.readScan(id).map(scan => scan.page));
    const unread = this.store.readThinPages(id, THIN_PAGE).filter(page => !done.has(page));
    const total = done.size + unread.length;
    let read = done.size, fresh = false;
    await this.reader.read(file.data, unread, (page, lines) => {
      if (this.stopped || !this.document(id)) return false;
      const text = normalizePageText(lines.map(line => line.text).join('\n'));
      this.store.update(tx => {
        tx.putScan(id, { page, lines });
        if (text) tx.putPages(id, [{ page, text }]);
        tx.putDocument({ ...this.document(id)!, scan: { pages: total, read: ++read } });
      });
      fresh ||= !!text;
      if (fresh && read % INDEX_EVERY === 0) { fresh = false; this.onRead(id); }
      // Something added since goes first; this one carries on afterwards.
      const next = read < total ? this.document(this.newest() ?? '') : undefined;
      if (!next || next.createdAt <= document.createdAt) return true;
      this.waiting.add(id);
      return false;
    });
    if (this.stopped || !this.document(id)) return;
    if (!unread.length) this.save(id, { pages: total, read });
    if (fresh) this.onRead(id);
  }
}
