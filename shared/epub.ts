import type { AnnotationKind } from './library.js';

/** An EPUB's text is split into Imprint's own fixed pages, as Markdown and text are. They are the "p. N" that marks, learnings, threads and search cite.
 * Positions inside a section are counted in visible characters: every character of the section's body text that is not whitespace.
 * The server (from the file) and the reader (from the rendered document) count the same way, so a position means the same place on both sides. */
export interface EpubSection {
  /** Index in the reading order (the book's spine items that exist). */
  index: number; href: string; title?: string;
  /** The section's pages; toPage < fromPage when the section has no text (a cover image, say). */
  fromPage: number; toPage: number;
  chars: number;
}

export interface EpubLayout {
  documentId: string; sections: EpubSection[];
  /** For page N, pageStarts[N - 1] is where it starts inside its section, in visible characters. */
  pageStarts: number[];
}

/** Highlights, notes and bookmarks the learner makes in an EPUB. Unlike PDFs they cannot live in the file, so Imprint keeps them. */
export type EpubAnnotationKind = Extract<AnnotationKind, 'highlight' | 'comment' | 'bookmark'>;
export interface EpubAnnotationInput {
  kind: EpubAnnotationKind; cfi: string; sectionIndex: number;
  /** Visible characters before the annotation's start in its section. */
  start: number;
  quote?: string; text?: string;
}

export const visibleLength = (text: string) => text.replace(/\s+/g, '').length;
/** Text inside these never shows on the page, so neither side counts it. */
export const HIDDEN_TEXT = new Set(['script', 'style', 'template', 'noscript', 'head']);

/** API contract (under /api/library; JSON)
 * GET    /documents/:id/epub                    → EpubLayout   (404 until the EPUB is extracted)
 * PUT    /documents/:id/epub/annotations/:aid   EpubAnnotationInput → DocumentAnnotation (with cfi; revision 0)
 * DELETE /documents/:id/epub/annotations/:aid   → { ok: true }
 * GET    /documents/:id/annotations             → DocumentAnnotation[] (EPUB ones carry cfi)
 * Marks: anchor { kind: 'epub', cfi, sectionIndex, fraction, quote } where fraction is how far through the section's visible characters the mark sits.
 * Passage threads: ChatPassage.cfi and PassageThread.cfi hold the selection's CFI range; page is Imprint's page.
 *
 * Markdown and text keep their highlights, notes and bookmarks the same way, anchored to Imprint's page:
 * PUT    /documents/:id/text/annotations/:aid   TextAnnotationInput → DocumentAnnotation (with offset; revision 0)
 * DELETE /documents/:id/text/annotations/:aid   → { ok: true }
 * Their passage threads carry no rects or cfi and are re-found on the page by their quote.
 */
export interface TextAnnotationInput { kind: EpubAnnotationKind; page: number; offset: number; quote?: string; text?: string }
