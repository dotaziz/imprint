import type { PassageThread } from '../../../shared/canvas';
import type { ViewerApp } from './pdf-viewer';

type Rect = [number, number, number, number];
/** Where a thread sits on the open revision; top means its quote was not found and the mark sits at the page top. */
type Anchor = { page: number; rects: Rect[] | null; top?: boolean };

const NEARBY = [0, -1, 1, -2, 2];
const MAX_RECTS = 200;
const ICON = '<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2z"/></svg>';
const strip = (text: string) => text.replace(/\s+/g, '');
const clip = (value: number) => Math.min(1, Math.max(0, value));

/** The selection's boxes as fractions of the page box, one per line fragment. */
export function pageRects(range: Range, page: HTMLElement): Rect[] {
  const box = page.getBoundingClientRect();
  if (!box.width || !box.height) return [];
  return [...range.getClientRects()].filter(rect => rect.width > 1 && rect.height > 1).slice(0, MAX_RECTS).map(rect => [
    clip((rect.left - box.left) / box.width), clip((rect.top - box.top) / box.height), clip(rect.width / box.width), clip(rect.height / box.height),
  ]);
}

/** Finds the quote in a rendered text layer, ignoring whitespace, and returns its range. */
function findInLayer(layer: Element, quote: string): Range | null {
  const wanted = strip(quote);
  if (!wanted) return null;
  const walker = layer.ownerDocument.createTreeWalker(layer, NodeFilter.SHOW_TEXT);
  const positions: [Text, number][] = [];
  let text = '';
  for (let node = walker.nextNode() as Text | null; node; node = walker.nextNode() as Text | null) {
    const value = node.data;
    for (let offset = 0; offset < value.length; offset++) if (!/\s/.test(value[offset])) { text += value[offset]; positions.push([node, offset]); }
  }
  const at = text.indexOf(wanted);
  if (at < 0) return null;
  const range = layer.ownerDocument.createRange();
  const [startNode, startOffset] = positions[at], [endNode, endOffset] = positions[at + wanted.length - 1];
  range.setStart(startNode, startOffset);
  range.setEnd(endNode, endOffset + 1);
  return range;
}

/** Margin marks beside each passage thread, drawn into pdf.js's page boxes (no PDF revision). */
export class ThreadMarks {
  private threads: PassageThread[] = [];
  private revision = 0;
  private anchors = new Map<string, Anchor>();
  private locating = new Map<string, Promise<void>>();
  private readonly redraw = ({ pageNumber }: { pageNumber: number }) => this.draw(pageNumber);

  constructor(private readonly app: ViewerApp, private readonly onOpen: (thread: PassageThread, box: DOMRect) => void) {
    app.eventBus.on('textlayerrendered', this.redraw as never);
    app.eventBus.on('pagerendered', this.redraw as never);
  }

  dispose() {
    this.app.eventBus.off('textlayerrendered', this.redraw as never);
    this.app.eventBus.off('pagerendered', this.redraw as never);
    this.threads = [];
    this.drawAll();
  }

  set(threads: PassageThread[], revision: number) {
    if (revision !== this.revision) this.anchors.clear();
    this.threads = threads;
    this.revision = revision;
    for (const thread of threads) if (!this.anchors.has(thread.id)) this.locate(thread);
    this.drawAll();
  }

  /** The thread's place on the page, as fractions; undefined while it is still being looked for. */
  anchor(thread: PassageThread): { page: number; rects: Rect[] } | undefined {
    const anchor = this.anchors.get(thread.id);
    if (!anchor) return undefined;
    return { page: anchor.page, rects: anchor.top ? [] : anchor.rects ?? this.domRects(thread, anchor.page) ?? [] };
  }

  /** Same revision: the stored rects. Otherwise the quote is looked for on the same or nearby pages. */
  private locate(thread: PassageThread) {
    if (thread.revision === this.revision) { this.anchors.set(thread.id, { page: thread.page, rects: thread.rects }); return; }
    if (this.locating.has(thread.id)) return;
    const revision = this.revision;
    const search = (async () => {
      const doc = this.app.pdfDocument, count = this.app.pdfViewer.pagesCount, wanted = strip(thread.quote);
      let found: number | undefined;
      for (const offset of NEARBY) {
        const page = thread.page + offset;
        if (!doc || page < 1 || page > count) continue;
        const content = await (await doc.getPage(page)).getTextContent();
        if (strip(content.items.map(item => 'str' in item ? item.str : '').join('')).includes(wanted)) { found = page; break; }
      }
      if (revision !== this.revision) return;
      this.anchors.set(thread.id, found === undefined ? { page: Math.min(thread.page, Math.max(count, 1)), rects: [], top: true }
        : { page: found, rects: found === thread.page && thread.rects.length ? thread.rects : null });
    })().catch(() => { this.anchors.set(thread.id, { page: thread.page, rects: [], top: true }); })
      .finally(() => { this.locating.delete(thread.id); this.drawAll(); });
    this.locating.set(thread.id, search);
  }

  private domRects(thread: PassageThread, page: number): Rect[] | null {
    const view = this.app.pdfViewer.getPageView(page - 1);
    const layer = view?.div.querySelector('.textLayer');
    const range = layer && findInLayer(layer, thread.quote);
    return range && view ? pageRects(range, view.div) : null;
  }

  private drawAll() {
    for (let page = 1; page <= this.app.pdfViewer.pagesCount; page++) this.draw(page);
  }

  private draw(page: number) {
    const div = this.app.pdfViewer.getPageView(page - 1)?.div;
    if (!div) return;
    div.querySelectorAll(':scope > .imprint-thread-mark').forEach(mark => mark.remove());
    for (const thread of this.threads) {
      const anchor = this.anchor(thread);
      if (!anchor || anchor.page !== page) continue;
      const mark = div.ownerDocument.createElement('button');
      mark.type = 'button';
      mark.className = 'imprint-thread-mark';
      mark.innerHTML = ICON;
      mark.setAttribute('aria-label', `Your question on this page: ${thread.quote.slice(0, 80)}`);
      mark.title = thread.quote.length > 80 ? thread.quote.slice(0, 79).trimEnd() + '…' : thread.quote;
      mark.style.top = `${(anchor.rects[0]?.[1] ?? 0) * 100}%`;
      mark.addEventListener('pointerdown', event => event.stopPropagation());
      mark.addEventListener('click', event => { event.stopPropagation(); this.onOpen(thread, mark.getBoundingClientRect()); });
      div.append(mark);
    }
  }
}
