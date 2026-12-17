import { booleanAttribute, ChangeDetectionStrategy, Component, computed, effect, ElementRef, inject, input, output, signal, untracked } from '@angular/core';
import { LucideChevronLeft, LucideChevronRight, LucideHighlighter, LucideLink2, LucideMessageSquareText, LucideTrash2 } from '@lucide/angular';
import 'foliate-js/view.js';
import type { FoliateTocItem, View } from 'foliate-js/view.js';
import { Overlayer } from 'foliate-js/overlayer.js';
import type { EpubAnnotationInput, EpubLayout } from '../../../shared/epub';
import type { DocumentAnnotation, MarkAnchor, ReadingPosition } from '../../../shared/library';
import type { PassageThread } from '../../../shared/canvas';
import { errorText, requestJson } from '../../lib/api';
import { UiButtonComponent } from '../../components/ui/button.component';
import { UiImprintLoaderComponent } from '../../components/ui/imprint-mark.component';
import { isTypingTarget } from '../../components/ui/kbd';
import { UI_TOOLBAR } from '../../components/ui/toolbar.component';
import { NameDialogComponent } from './name-dialog.component';
import { pageAt, rangeAt, sectionOfPage, visibleBefore } from './epub-text';
import type { SurfacePoint } from './pdf-surface.component';
import type { OutlineItem, PageState, ReaderSurfaceHandle, Save } from './surface';

/** x, top and bottom place the selection within the surface; start is where it begins in its section, in visible characters. */
export interface EpubSelection { quote: string; page: number; cfi: string; sectionIndex: number; start: number; x: number; top: number; bottom: number }

export interface EpubSurfaceHandle extends ReaderSurfaceHandle {
  addBookmark(name: string): Promise<void>;
  show(annotation: DocumentAnnotation): void;
  /** Turns to the thread's passage and returns where it now sits. */
  revealThread(thread: PassageThread): Promise<SurfacePoint | null>;
  outline(): Promise<OutlineItem[]>;
}

type Drawn = { kind: 'annotation'; annotation: DocumentAnnotation } | { kind: 'thread'; thread: PassageThread };
type Picked = SurfacePoint & { annotation: DocumentAnnotation };

const squash = (text: string) => text.replace(/\s+/g, ' ').trim();
const QUOTE_WORDS = 12;

function themeStyles() {
  const style = getComputedStyle(document.documentElement), token = (name: string) => style.getPropertyValue(name).trim();
  return `html { color-scheme: ${style.colorScheme}; }
html, body, body * { color: ${token('--imprint-text')} !important; background-color: transparent !important; border-color: ${token('--imprint-border')} !important; }
a, a * { color: ${token('--imprint-accent')} !important; }
::selection { background: ${token('--imprint-highlight')}; }`;
}

/**
 * EpubSurface: foliate-js's paginated view with Imprint's highlights, notes, bookmarks and passage threads.
 * study: shows only the pages. activity: the learner turned a page, moved or typed in the book.
 * askable / connectable: show "Ask Imprint" / "Connect…".
 */
@Component({
  selector: 'div[appEpubSurface]',
  imports: [...UI_TOOLBAR, UiButtonComponent, UiImprintLoaderComponent, NameDialogComponent,
    LucideChevronLeft, LucideChevronRight, LucideHighlighter, LucideMessageSquareText, LucideLink2, LucideTrash2],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'library-epub', tabindex: '-1', '[attr.data-status]': 'status()', '(keydown)': 'hostKey($event)' },
  template: `@if (!study() && status() === 'ready') {
      <button appUiButton variant="ghost" size="icon" class="library-epub-turn" data-side="left" aria-label="Previous page" (click)="goLeft()"><svg lucideChevronLeft [size]="18" /></button>
      <button appUiButton variant="ghost" size="icon" class="library-epub-turn" data-side="right" aria-label="Next page" (click)="goRight()"><svg lucideChevronRight [size]="18" /></button>
    }
    @if (place(); as place) {
      @if (selection()) {
        <div appUiToolbar class="library-selection" aria-label="Selection" [attr.data-side]="place.above ? 'above' : 'below'" [style.left.px]="place.left" [style.top.px]="place.top">
          <button appUiToolbarButton size="sm" (click)="act('highlight')"><svg lucideHighlighter [size]="15" />Highlight</button>
          <button appUiToolbarButton size="sm" (click)="act('comment')"><svg lucideMessageSquareText [size]="15" />Note</button>
          @if (askable()) { <button appUiToolbarButton size="sm" (click)="act('ask')"><app-ui-imprint-loader [size]="15" />Ask Imprint</button> }
          @if (connectable()) { <button appUiToolbarButton size="sm" (click)="act('connect')"><svg lucideLink2 [size]="15" />Connect…</button> }
        </div>
      }
      @if (picked(); as picked) {
        <div appUiToolbar class="library-selection" aria-label="Note" [attr.data-side]="place.above ? 'above' : 'below'" [style.left.px]="place.left" [style.top.px]="place.top">
          @if (picked.annotation.text) { <span class="library-note-text">{{ picked.annotation.text }}</span> }
          <button appUiToolbarButton size="sm" (click)="remove(picked.annotation)"><svg lucideTrash2 [size]="15" />Remove</button>
        </div>
      }
    }
    @if (status() === 'loading') { <div class="library-surface-state" role="status" aria-label="Opening document"><app-ui-imprint-loader [size]="56" /></div> }
    @if (status() === 'error') {
      <div class="library-surface-state" role="alert">
        <p>This book could not be opened.</p>
        <button appUiButton variant="outline" (click)="attempt.set(attempt() + 1)">Try again</button>
      </div>
    }
    <app-name-dialog [open]="!!noting()" (openChange)="$event || noting.set(null)" heading="Note" label="Note" action="Add" [submit]="addNote" />`,
})
export class EpubSurfaceComponent implements EpubSurfaceHandle {
  readonly documentId = input.required<string>();
  readonly initialPage = input<number>();
  readonly position = input<ReadingPosition>();
  readonly study = input(false, { transform: booleanAttribute });
  readonly threads = input<PassageThread[]>();
  readonly askable = input(false, { transform: booleanAttribute });
  readonly connectable = input(false, { transform: booleanAttribute });
  readonly pageChange = output<PageState>();
  readonly positionChange = output<Omit<ReadingPosition, 'updatedAt'>>();
  readonly annotationsChange = output<DocumentAnnotation[]>();
  readonly saved = output<Save>();
  readonly ask = output<EpubSelection>();
  readonly connect = output<EpubSelection>();
  readonly openThread = output<{ thread: PassageThread; at: SurfacePoint }>();
  readonly activity = output<void>();

  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
  private view: View | null = null;
  private layout: EpubLayout | null = null;
  private section = 0;
  private annotations: DocumentAnnotation[] = [];
  private readonly drawn = new Map<string, Drawn>();
  private start: { initialPage?: number; position?: ReadingPosition } | null = null;
  protected readonly status = signal<'loading' | 'ready' | 'error'>('loading');
  protected readonly attempt = signal(0);
  protected readonly selection = signal<EpubSelection | null>(null);
  protected readonly picked = signal<Picked | null>(null);
  protected readonly noting = signal<EpubSelection | null>(null);
  protected readonly place = computed(() => {
    const floating = this.selection() ?? this.picked();
    if (!floating) return null;
    const width = this.host.clientWidth, above = floating.top > 56;
    return { above, left: Math.min(Math.max(floating.x, 210), Math.max(210, width - 210)), top: above ? floating.top : floating.bottom };
  });

  private readonly base = computed(() => `/api/library/documents/${encodeURIComponent(this.documentId())}`);

  constructor() {
    effect(onCleanup => {
      this.documentId(); this.attempt();
      untracked(() => onCleanup(this.load()));
    });
    effect(() => {
      const threads = this.threads() ?? [];
      if (this.status() !== 'ready') return;
      untracked(() => {
        const wanted = new Map(threads.flatMap(thread => thread.cfi ? [[thread.cfi, thread] as const] : []));
        for (const [value, entry] of this.drawn) if (entry.kind === 'thread' && !wanted.has(value)) this.draw(value, null);
        for (const [value, thread] of wanted) if (this.drawn.get(value)?.kind !== 'annotation') this.draw(value, { kind: 'thread', thread });
      });
    });
  }

  protected goLeft() { void this.view?.goLeft(); }
  protected goRight() { void this.view?.goRight(); }

  private pointOf(range: Range): SurfacePoint | null {
    const frame = range.startContainer.ownerDocument?.defaultView?.frameElement, box = range.getBoundingClientRect(), surface = this.host.getBoundingClientRect();
    if (!frame) return null;
    const offset = frame.getBoundingClientRect();
    return { x: offset.left + box.left + box.width / 2 - surface.left, top: offset.top + box.top - surface.top, bottom: offset.top + box.bottom - surface.top };
  }

  private draw(value: string, entry: Drawn | null) {
    const current = this.view;
    if (!current) return;
    if (entry) this.drawn.set(value, entry); else this.drawn.delete(value);
    void (entry ? current.addAnnotation({ value }) : current.deleteAnnotation({ value })).catch(() => undefined);
  }
  private drawAnnotation(annotation: DocumentAnnotation) {
    if (annotation.cfi && annotation.kind !== 'bookmark') this.draw(annotation.cfi, { kind: 'annotation', annotation });
  }
  private publish(next: DocumentAnnotation[]) {
    this.annotations = next;
    this.annotationsChange.emit(next);
  }

  private async goToPage(page: number) {
    const current = this.view, map = this.layout, found = map && sectionOfPage(map, page);
    if (!current || !map || !found) return;
    const doc = await current.book.sections[found.index].createDocument();
    await current.goTo(current.getCFI(found.index, rangeAt(doc, map.pageStarts[page - 1])));
  }

  /** Opens the book; returns the cleanup. */
  private load() {
    this.start ??= { initialPage: this.initialPage(), position: this.position() };
    const element = this.host;
    let disposed = false;
    const cleanups: (() => void)[] = [];
    this.status.set('loading');
    this.selection.set(null); this.picked.set(null);
    this.drawn.clear();
    const base = this.base();

    const run = async () => {
      const map = await requestJson<EpubLayout>(`${base}/epub`);
      if (disposed) return;
      this.layout = map;
      const reader = window.document.createElement('foliate-view') as View;
      reader.className = 'library-epub-view';
      element.prepend(reader);
      this.view = reader;
      cleanups.push(() => { reader.close(); reader.remove(); this.view = null; });

      reader.addEventListener('relocate', (event => {
        const { range, cfi, section: at } = (event as CustomEvent<NonNullable<View['lastLocation']>>).detail;
        const index = at?.current ?? reader.renderer.getContents()[0]?.index ?? 0;
        this.section = index;
        const chars = range ? visibleBefore(range.startContainer.ownerDocument!, range.startContainer, range.startOffset) : 0;
        const page = pageAt(map, index, chars);
        this.pageChange.emit({ page, label: String(page), count: map.pageStarts.length });
        this.positionChange.emit({ cfi, page });
        this.activity.emit();
        this.selection.set(null); this.picked.set(null);
      }) as EventListener);
      reader.addEventListener('draw-annotation', (event => {
        const { draw: paint, annotation } = (event as CustomEvent<{ draw: (shape: unknown, options: object) => void; annotation: { value: string } }>).detail;
        const entry = this.drawn.get(annotation.value), style = getComputedStyle(window.document.documentElement);
        if (entry?.kind === 'thread') paint(Overlayer.underline, { color: style.getPropertyValue('--imprint-accent').trim(), width: 2 });
        else if (entry) paint(Overlayer.highlight, { color: style.getPropertyValue('--imprint-highlight').trim() });
      }) as EventListener);
      reader.addEventListener('show-annotation', (event => {
        const { value, range } = (event as CustomEvent<{ value: string; range: Range }>).detail;
        const entry = this.drawn.get(value), at = this.pointOf(range);
        if (!entry || !at) return;
        if (entry.kind === 'thread') this.openThread.emit({ thread: entry.thread, at });
        else { this.selection.set(null); this.picked.set({ ...at, annotation: entry.annotation }); }
      }) as EventListener);
      reader.addEventListener('create-overlay', () => { for (const value of this.drawn.keys()) void reader.addAnnotation({ value }).catch(() => undefined); });
      reader.addEventListener('load', (event => {
        const { doc, index } = (event as CustomEvent<{ doc: Document; index: number }>).detail;
        let dragging = false, frameId = 0;
        const place = () => {
          frameId = 0;
          const current = doc.getSelection();
          if (dragging || !current || current.isCollapsed || !current.rangeCount) return this.selection.set(null);
          const range = current.getRangeAt(0), quote = squash(current.toString()), at = this.pointOf(range);
          if (!quote || !at) return this.selection.set(null);
          const begin = visibleBefore(doc, range.startContainer, range.startOffset);
          this.picked.set(null);
          this.selection.set({ quote, page: pageAt(map, index, begin), cfi: reader.getCFI(index, range), sectionIndex: index, start: begin, ...at });
        };
        const schedule = () => { if (!frameId) frameId = doc.defaultView!.requestAnimationFrame(place); };
        doc.addEventListener('selectionchange', schedule);
        doc.addEventListener('pointerdown', () => { dragging = true; this.selection.set(null); this.picked.set(null); });
        doc.addEventListener('pointerup', () => { dragging = false; schedule(); });
        doc.addEventListener('pointermove', () => this.activity.emit(), { passive: true });
        doc.addEventListener('keydown', event => this.turnOrForward(event, true));
      }) as EventListener);

      await reader.open(`${base}/file`);
      if (disposed) return;
      reader.renderer.setStyles(themeStyles());
      const restyle = () => {
        reader.renderer.setStyles(themeStyles());
        for (const value of this.drawn.keys()) void reader.addAnnotation({ value }).catch(() => undefined);
      };
      const theme = new MutationObserver(restyle);
      theme.observe(window.document.documentElement, { attributes: true, attributeFilter: ['data-theme', 'class', 'style'] });
      const scheme = window.matchMedia('(prefers-color-scheme: dark)');
      scheme.addEventListener('change', restyle);
      cleanups.push(() => { theme.disconnect(); scheme.removeEventListener('change', restyle); });

      const { initialPage: page, position: saved } = this.start ?? {};
      if (page && page <= map.pageStarts.length) { await reader.init({ showTextStart: true }); await this.goToPage(page); }
      else await reader.init(saved?.cfi ? { lastLocation: saved.cfi } : { showTextStart: true });
      if (disposed) return;
      this.status.set('ready');
      requestJson<DocumentAnnotation[]>(`${base}/annotations`).then(list => {
        if (disposed) return;
        this.publish(list);
        list.forEach(annotation => this.drawAnnotation(annotation));
      }).catch(error => console.warn('Annotations could not be loaded.', error));
    };
    run().catch(error => {
      if (disposed) return;
      console.error('EPUB could not be opened.', error);
      this.status.set('error');
    });
    return () => {
      disposed = true;
      cleanups.forEach(cleanup => cleanup());
    };
  }

  protected hostKey(event: KeyboardEvent) {
    if (event.target === this.host) this.turnOrForward(event, false);
  }

  /** forward: the key was pressed inside the book's frame, where the reader's own shortcuts cannot hear it. */
  private turnOrForward(event: KeyboardEvent, forward: boolean) {
    if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey || isTypingTarget(event.target)) return;
    this.activity.emit();
    const reader = this.view;
    if (reader && ['ArrowLeft', 'PageUp'].includes(event.key)) { event.preventDefault(); void reader.goLeft(); return; }
    if (reader && ['ArrowRight', 'PageDown', ' '].includes(event.key)) { event.preventDefault(); void reader.goRight(); return; }
    if (event.key === 'Escape') { this.selection.set(null); this.picked.set(null); }
    const shortcut = (['m', 'f', 'c', 'b'].includes(event.key.toLowerCase()) && !event.shiftKey) || event.key === 'Escape';
    if (!forward || !shortcut) return;
    event.preventDefault();
    window.dispatchEvent(new KeyboardEvent('keydown', { key: event.key, code: event.code, cancelable: true }));
  }

  private async save(input: EpubAnnotationInput, id: string = crypto.randomUUID()) {
    try {
      const saved = await requestJson<DocumentAnnotation>(`${this.base()}/epub/annotations/${id}`, { method: 'PUT', body: JSON.stringify(input) });
      this.publish([...this.annotations.filter(a => a.id !== id), saved]);
      this.drawAnnotation(saved);
      this.saved.emit({ status: 'saved' });
    } catch (error) {
      this.saved.emit({ status: 'failed', message: 'Your notes could not be saved. ' + errorText(error) });
      throw error;
    }
  }
  protected async remove(annotation: DocumentAnnotation) {
    this.picked.set(null);
    try {
      await requestJson(`${this.base()}/epub/annotations/${annotation.id}`, { method: 'DELETE' });
      this.publish(this.annotations.filter(a => a.id !== annotation.id));
      if (annotation.cfi) this.draw(annotation.cfi, null);
      this.saved.emit({ status: 'saved' });
    } catch (error) { this.saved.emit({ status: 'failed', message: 'This note could not be removed. ' + errorText(error) }); }
  }

  protected act(kind: 'highlight' | 'comment' | 'ask' | 'connect') {
    const chosen = this.selection();
    if (!chosen) return;
    this.selection.set(null);
    this.view?.renderer.getContents().forEach(({ doc }) => doc.getSelection()?.removeAllRanges());
    if (kind === 'ask') this.ask.emit(chosen);
    else if (kind === 'connect') this.connect.emit(chosen);
    else if (kind === 'comment') this.noting.set(chosen);
    else void this.save({ kind: 'highlight', cfi: chosen.cfi, sectionIndex: chosen.sectionIndex, start: chosen.start, quote: chosen.quote }).catch(() => undefined);
  }

  protected readonly addNote = (text: string) => {
    const noting = this.noting()!;
    return this.save({ kind: 'comment', cfi: noting.cfi, sectionIndex: noting.sectionIndex, start: noting.start, quote: noting.quote, text });
  };

  /** The visible page's range in its section document, or the learner's selection when there is one. */
  private visibleRange() {
    const range = this.view?.lastLocation?.range;
    if (!range) return null;
    const chosen = range.startContainer.ownerDocument?.getSelection();
    return chosen && !chosen.isCollapsed && chosen.rangeCount ? chosen.getRangeAt(0) : range;
  }

  goTo(value: string) {
    const reader = this.view, map = this.layout;
    if (!reader || !map) return false;
    if (value.startsWith('epubcfi(')) { void reader.goTo(value); return true; }
    const page = Number(value.trim());
    if (!Number.isInteger(page) || page < 1 || page > map.pageStarts.length) return false;
    void this.goToPage(page);
    return true;
  }

  anchor(): MarkAnchor | null {
    const reader = this.view, map = this.layout, range = this.visibleRange();
    if (!reader || !map || !range) return null;
    const index = this.section, chars = visibleBefore(range.endContainer.ownerDocument!, range.endContainer, range.endOffset);
    const total = map.sections[index]?.chars ?? 0;
    const exact = squash(range.toString()).split(' ').slice(-QUOTE_WORDS).join(' ');
    return { kind: 'epub', cfi: reader.getCFI(index, range), sectionIndex: index, fraction: total ? Math.min(1, chars / total) : 1, ...(exact ? { quote: { exact, prefix: '', suffix: '' } } : {}) };
  }

  async addBookmark(name: string) {
    const reader = this.view, range = reader?.lastLocation?.range;
    if (!reader || !range) throw new Error('The book is still opening. Try again in a moment.');
    const index = this.section, at = range.cloneRange();
    at.collapse(true);
    await this.save({ kind: 'bookmark', cfi: reader.getCFI(index, at), sectionIndex: index, start: visibleBefore(at.startContainer.ownerDocument!, at.startContainer, at.startOffset), text: name });
  }

  show(annotation: DocumentAnnotation) { if (annotation.cfi) void this.view?.goTo(annotation.cfi); }

  async revealThread(thread: PassageThread) {
    const reader = this.view;
    if (!reader || !thread.cfi) return null;
    const resolved = await reader.goTo(thread.cfi);
    const content = resolved && reader.renderer.getContents().find(item => item.index === resolved.index);
    const range = content && resolved.anchor(content.doc);
    return range instanceof Range ? this.pointOf(range) : null;
  }

  async outline(): Promise<OutlineItem[]> {
    const reader = this.view, map = this.layout;
    if (!reader || !map) return [];
    const build = (items: FoliateTocItem[]): OutlineItem[] => items.map(item => {
      const index = reader.resolveNavigation(item.href)?.index;
      const section = index === undefined ? undefined : map.sections[index];
      return { title: squash(item.label), page: section && section.toPage >= section.fromPage ? section.fromPage : undefined,
        items: build(item.subitems ?? []), open: () => void reader.goTo(item.href) };
    });
    return build(reader.book.toc ?? []);
  }
}
