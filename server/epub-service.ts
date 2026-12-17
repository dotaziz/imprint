import { z } from 'zod';
import type { EpubLayout } from '../shared/epub.js';
import type { DocumentAnnotation, MarkAnchor } from '../shared/library.js';
import { textPages } from '../shared/text-pages.js';
import { visibleLength } from '../shared/epub.js';
import type { LibraryStore } from './library-contracts.js';
import { EpubError, epubText } from './epub-extract.js';
import { LibraryError } from './library-service.js';


type Page = { page: number; text: string };
type Library = Pick<LibraryStore, 'readLibrary' | 'readPages' | 'readAnnotations' | 'update'>;
type Layouts = { get(documentId: string): EpubLayout | undefined; put(layout: EpubLayout): void; documentIds(): string[]; delete(documentId: string): void };
export interface EpubServiceOptions {
  /** Called after the learner's highlights, notes or bookmarks change. */
  onAnnotationsChanged?: (documentId: string, annotations: DocumentAnnotation[]) => unknown;
}

const annotationSchema = z.object({
  kind: z.enum(['highlight', 'comment', 'bookmark']), cfi: z.string().regex(/^epubcfi\(.+\)$/).max(2000),
  sectionIndex: z.number().int().min(0).max(100_000), start: z.number().int().min(0).max(100_000_000),
  quote: z.string().trim().max(4000).optional(), text: z.string().trim().max(4000).optional(),
}).strict();

const textAnnotationSchema = z.object({
  kind: z.enum(['highlight', 'comment', 'bookmark']), page: z.number().int().min(1).max(1_000_000), offset: z.number().int().min(0).max(100_000_000),
  quote: z.string().trim().max(4000).optional(), text: z.string().trim().max(4000).optional(),
}).strict();

const now = () => new Date().toISOString();

/** The pages that open a section with text: search chunks never run across one. */
export const sectionStarts = (layout?: EpubLayout) => layout?.sections.filter(s => s.toPage >= s.fromPage).map(s => s.fromPage);

/** Offset in text just after its first `count` visible characters. */
function offsetAfter(text: string, count: number) {
  if (count <= 0) return 0;
  let seen = 0;
  for (let i = 0; i < text.length; i++) if (!/\s/.test(text[i]) && ++seen === count) return i + 1;
  return text.length;
}

/** Splits an EPUB into Imprint's pages section by section, keeps where each page sits, and maps reader positions back to pages. */
export class EpubService {
  constructor(private readonly layouts: Layouts, private readonly library: Library, private readonly options: EpubServiceOptions = {}) {}

  /** The document's pages; its layout is stored alongside. */
  async pages(documentId: string, data: Buffer): Promise<Page[]> {
    let book;
    try { book = epubText(data); } catch (error) {
      throw new LibraryError(422, error instanceof EpubError ? error.message : 'This EPUB could not be read.');
    }
    const pages: Page[] = [], pageStarts: number[] = [];
    const sections = book.sections.map((section, index) => {
      const fromPage = pages.length + 1;
      let start = 0;
      for (const { text } of textPages(section.text)) {
        pages.push({ page: pages.length + 1, text }); pageStarts.push(start);
        start += visibleLength(text);
      }
      return { index, href: section.href, ...(section.title ? { title: section.title } : {}), fromPage, toPage: pages.length, chars: start };
    });
    this.layouts.put({ documentId, sections, pageStarts });
    return pages;
  }

  layout(documentId: string): EpubLayout {
    this.findEpub(documentId);
    const layout = this.layouts.get(documentId);
    if (!layout) throw new LibraryError(404, 'This EPUB is still being imported.');
    return layout;
  }

  /** Where a mark ends, as a page and an offset in that page's text. */
  resolve(documentId: string, anchor: Extract<MarkAnchor, { kind: 'epub' }>) {
    const section = this.layout(documentId).sections[anchor.sectionIndex];
    if (!section) throw new LibraryError(400, 'This place is outside the book.');
    return this.position(documentId, anchor.sectionIndex, Math.round(anchor.fraction * section.chars));
  }

  /** The page holding the given visible character of a section; an empty section resolves to the end of the page before it. */
  position(documentId: string, sectionIndex: number, chars: number): { page: number; offset: number } {
    const layout = this.layout(documentId);
    const section = layout.sections[sectionIndex];
    if (!section) throw new LibraryError(400, 'This place is outside the book.');
    if (section.toPage < section.fromPage) {
      const page = section.fromPage - 1;
      if (page < 1) return { page: 1, offset: 0 };
      return { page, offset: this.library.readPages(documentId, page, page)[0]?.text.length ?? 0 };
    }
    let page = section.fromPage;
    while (page < section.toPage && layout.pageStarts[page] <= chars) page++;
    const text = this.library.readPages(documentId, page, page)[0]?.text ?? '';
    return { page, offset: offsetAfter(text, chars - layout.pageStarts[page - 1]) };
  }

  putAnnotation(documentId: string, annotationId: string, raw: unknown): DocumentAnnotation {
    const input = annotationSchema.parse(raw);
    const { page } = this.position(documentId, input.sectionIndex, input.start);
    return this.keep(documentId, annotationId, { page, kind: input.kind, cfi: input.cfi, ...(input.quote ? { quote: input.quote } : {}), ...(input.text ? { text: input.text } : {}) });
  }

  /** Markdown and text: anchored to Imprint's page and the visible characters before it there. */
  putTextAnnotation(documentId: string, annotationId: string, raw: unknown): DocumentAnnotation {
    const input = textAnnotationSchema.parse(raw);
    const document = this.findAnnotatable(documentId);
    if (document.format === 'epub') throw new LibraryError(415, 'This document is not Markdown or text.');
    if (input.page > document.pageCount) throw new LibraryError(400, 'This place is outside the document.');
    return this.keep(documentId, annotationId, { page: input.page, kind: input.kind, offset: input.offset, ...(input.quote ? { quote: input.quote } : {}), ...(input.text ? { text: input.text } : {}) });
  }

  private keep(documentId: string, annotationId: string, place: Pick<DocumentAnnotation, 'page' | 'kind' | 'cfi' | 'offset' | 'quote' | 'text'>): DocumentAnnotation {
    const saved = this.library.update(tx => {
      const all = this.library.readAnnotations(documentId);
      const previous = all.find(a => a.id === annotationId);
      const at = now();
      const annotation: DocumentAnnotation = { id: annotationId, documentId, revision: 0, ...place, createdAt: previous?.createdAt ?? at, updatedAt: at };
      const next = previous ? all.map(a => a.id === annotationId ? annotation : a) : [...all, annotation];
      tx.putAnnotations(documentId, next);
      return { annotation, all: next };
    });
    void this.changed(documentId, saved.all);
    return saved.annotation;
  }

  deleteAnnotation(documentId: string, annotationId: string) {
    this.findAnnotatable(documentId);
    const remaining = this.library.update(tx => {
      const all = this.library.readAnnotations(documentId);
      if (!all.some(a => a.id === annotationId)) return null;
      const next = all.filter(a => a.id !== annotationId);
      tx.putAnnotations(documentId, next);
      return next;
    });
    if (remaining) void this.changed(documentId, remaining);
    return { ok: true as const };
  }

  /** Drops layouts of deleted documents. */
  recover() {
    const live = new Set(this.library.readLibrary().documents.map(d => d.id));
    for (const documentId of this.layouts.documentIds()) if (!live.has(documentId)) this.layouts.delete(documentId);
  }

  /** EPUB, Markdown and text: the formats whose annotations Imprint keeps instead of the file. */
  private findAnnotatable(documentId: string) {
    const document = this.library.readLibrary().documents.find(d => d.id === documentId);
    if (!document) throw new LibraryError(404, 'Document not found.');
    if (!['epub', 'md', 'txt'].includes(document.format)) throw new LibraryError(415, 'Notes for this document live in the file.');
    return document;
  }

  private findEpub(documentId: string) {
    const document = this.library.readLibrary().documents.find(d => d.id === documentId);
    if (!document) throw new LibraryError(404, 'Document not found.');
    if (document.format !== 'epub') throw new LibraryError(415, 'This document is not an EPUB.');
    return document;
  }

  private async changed(documentId: string, annotations: DocumentAnnotation[]) {
    try { await this.options.onAnnotationsChanged?.(documentId, annotations); }
    catch (error) { console.warn('Annotation index update failed.', error instanceof Error ? error.message : error); }
  }
}
