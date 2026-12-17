import {
  afterRenderEffect, booleanAttribute, ChangeDetectionStrategy, Component, computed, DestroyRef, effect, ElementRef, inject, input, output, signal, untracked, viewChild,
} from '@angular/core';
import { LucideArrowLeft, LucideArrowRight, LucideHighlighter, LucideLink2, LucideMessageSquareText, LucideTrash2 } from '@lucide/angular';
import type { EpubAnnotationKind, TextAnnotationInput } from '../../../shared/epub';
import type { DocumentAnnotation, MarkAnchor, ReadingPosition } from '../../../shared/library';
import type { PassageThread } from '../../../shared/canvas';
import { textPages } from '../../../shared/text-pages';
import { MarkdownComponent } from '../../markdown.component';
import { errorText, requestJson } from '../../lib/api';
import { UiButtonComponent } from '../../components/ui/button.component';
import { UiImprintLoaderComponent } from '../../components/ui/imprint-mark.component';
import { UI_TOOLBAR } from '../../components/ui/toolbar.component';
import { NameDialogComponent } from './name-dialog.component';
import type { SurfacePoint } from './pdf-surface.component';
import { lastVisibleLine, quoteIn, selectedText } from './quote';
import type { PageState, ReaderSurfaceHandle, Save } from './surface';
import { quoteRange, visibleOffset } from './text-ranges';

/** offset: visible characters before the selection on its page. x, top and bottom place it within the surface. */
export interface TextSelection extends SurfacePoint { quote: string; page: number; offset: number }

export interface TextSurfaceHandle extends ReaderSurfaceHandle {
  addBookmark(name: string): Promise<void>;
  show(annotation: DocumentAnnotation): void;
  /** Turns to the thread's passage and returns where it now sits. */
  revealThread(thread: PassageThread): Promise<SurfacePoint | null>;
}

type Drawn = { range: Range } & ({ kind: 'annotation'; annotation: DocumentAnnotation } | { kind: 'thread'; thread: PassageThread });
type Reveal = { page: number; quote?: string; near?: number; resolve?: (point: SurfacePoint | null) => void };

const squash = (text: string) => text.replace(/\s+/g, ' ').trim();
const QUOTE_WORDS = 12;
const HIGHLIGHT = 'imprint-text-highlight', THREAD = 'imprint-text-thread';
const highlights = () => typeof Highlight === 'undefined' ? null : CSS.highlights;

function caretAt(x: number, y: number): { node: Node; offset: number } | null {
  const doc = document as Document & { caretRangeFromPoint?: (x: number, y: number) => Range | null };
  const position = doc.caretPositionFromPoint?.(x, y);
  if (position) return { node: position.offsetNode, offset: position.offset };
  const range = doc.caretRangeFromPoint?.(x, y);
  return range ? { node: range.startContainer, offset: range.startOffset } : null;
}

/** Markdown and text, in Imprint's pages. Highlights, notes and bookmarks are kept by Imprint; passage threads are re-found on the page by their quote. */
@Component({
  selector: 'app-text-surface',
  imports: [...UI_TOOLBAR, UiButtonComponent, UiImprintLoaderComponent, MarkdownComponent, NameDialogComponent,
    LucideArrowLeft, LucideArrowRight, LucideHighlighter, LucideMessageSquareText, LucideLink2, LucideTrash2],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { style: 'display: contents' },
  template: `@if (failed()) {
      <div class="library-surface-state" role="alert">
        <p>This document could not be opened.</p>
        <button appUiButton variant="outline" (click)="attempt.set(attempt() + 1)">Try again</button>
      </div>
    } @else if (!pages()) {
      <div class="library-surface-state" role="status" aria-label="Opening document"><app-ui-imprint-loader [size]="56" /></div>
    } @else {
      <div #host class="library-text">
        <div #scroller class="library-text-scroll" tabindex="0" aria-label="Document" (scroll)="scrolled()">
          <article #article [class]="markdown() ? 'library-text-page' : 'library-text-page library-text-plain'" [attr.aria-label]="'Page ' + shown() + ' of ' + count()"
            (click)="pick($event.clientX, $event.clientY)">
            @if (markdown()) { <app-markdown [source]="text()" [workspaceLinks]="false" /> }
            @else { @for (paragraph of paragraphs(); track $index) { <p>{{ paragraph }}</p> } }
          </article>
          @if (count() > 1) {
            <nav class="library-text-turn" aria-label="Pages">
              <button appUiButton variant="ghost" [disabled]="shown() <= 1" (click)="turn(shown() - 1)"><svg lucideArrowLeft [size]="16" />Previous</button>
              <span>{{ shown() }} / {{ count() }}</span>
              <button appUiButton variant="ghost" [disabled]="shown() >= count()" (click)="turn(shown() + 1)">Next<svg lucideArrowRight [size]="16" /></button>
            </nav>
          }
        </div>
        @if (placed(); as placed) {
          @if (selection()) {
            <div appUiToolbar class="library-selection" aria-label="Selection" [attr.data-side]="placed.above ? 'above' : 'below'" [style.left.px]="placed.left" [style.top.px]="placed.top">
              <button appUiToolbarButton size="sm" (click)="act('highlight')"><svg lucideHighlighter [size]="15" />Highlight</button>
              <button appUiToolbarButton size="sm" (click)="act('comment')"><svg lucideMessageSquareText [size]="15" />Note</button>
              @if (askable()) { <button appUiToolbarButton size="sm" (click)="act('ask')"><app-ui-imprint-loader [size]="15" />Ask Imprint</button> }
              @if (connectable()) { <button appUiToolbarButton size="sm" (click)="act('connect')"><svg lucideLink2 [size]="15" />Connect…</button> }
            </div>
          }
          @if (picked(); as picked) {
            <div appUiToolbar class="library-selection" aria-label="Note" [attr.data-side]="placed.above ? 'above' : 'below'" [style.left.px]="placed.left" [style.top.px]="placed.top">
              @if (picked.annotation.text) { <span class="library-note-text">{{ picked.annotation.text }}</span> }
              <button appUiToolbarButton size="sm" (click)="remove(picked.annotation)"><svg lucideTrash2 [size]="15" />Remove</button>
            </div>
          }
        }
        <app-name-dialog [open]="!!noting()" (openChange)="$event || noting.set(null)" heading="Note" label="Note" action="Add" [submit]="addNote" />
      </div>
    }`,
})
export class TextSurfaceComponent implements TextSurfaceHandle {
  readonly documentId = input.required<string>();
  readonly url = input.required<string>();
  readonly markdown = input(false, { transform: booleanAttribute });
  readonly initialPage = input<number>();
  readonly position = input<ReadingPosition>();
  readonly threads = input<PassageThread[]>();
  readonly askable = input(false, { transform: booleanAttribute });
  readonly connectable = input(false, { transform: booleanAttribute });
  readonly pageChange = output<PageState>();
  readonly positionChange = output<Omit<ReadingPosition, 'updatedAt'>>();
  readonly annotationsChange = output<DocumentAnnotation[]>();
  readonly saved = output<Save>();
  readonly ask = output<TextSelection>();
  readonly connect = output<TextSelection>();
  readonly openThread = output<{ thread: PassageThread; at: SurfacePoint }>();
  readonly activity = output<void>();

  private readonly host = viewChild<ElementRef<HTMLElement>>('host');
  private readonly scroller = viewChild<ElementRef<HTMLElement>>('scroller');
  private readonly article = viewChild<ElementRef<HTMLElement>>('article');
  protected readonly pages = signal<string[] | null>(null);
  protected readonly failed = signal(false);
  protected readonly attempt = signal(0);
  /** null until the first render picks initialPage or the saved position, like React's useState initializer. */
  private readonly page = signal<number | null>(null);
  private readonly annotations = signal<DocumentAnnotation[]>([]);
  protected readonly selection = signal<TextSelection | null>(null);
  protected readonly picked = signal<(SurfacePoint & { annotation: DocumentAnnotation }) | null>(null);
  protected readonly noting = signal<TextSelection | null>(null);
  /** Bumped to redraw and run a pending reveal on the page already shown. */
  private readonly redraw = signal(0);
  private drawn: Drawn[] = [];
  private reveal: Reveal | null = null;
  private readonly base = computed(() => `/api/library/documents/${encodeURIComponent(this.documentId())}`);

  protected readonly count = computed(() => this.pages()?.length ?? 0);
  protected readonly shown = computed(() => Math.min(Math.max(this.page() ?? this.initialPage() ?? this.position()?.page ?? 1, 1), Math.max(this.count(), 1)));
  protected readonly text = computed(() => this.pages()?.[this.shown() - 1] ?? '');
  protected readonly paragraphs = computed(() => this.text().split(/\n{2,}/));
  protected readonly placed = computed(() => {
    const floating = this.selection() ?? this.picked();
    if (!floating) return null;
    const width = this.host()?.nativeElement.clientWidth ?? 0, above = floating.top > 56;
    return { above, left: Math.min(Math.max(floating.x, 210), Math.max(210, width - 210)), top: above ? floating.top : floating.bottom };
  });

  constructor() {
    effect(onCleanup => {
      const url = this.url();
      this.attempt();
      const controller = new AbortController();
      untracked(() => this.failed.set(false));
      fetch(url, { signal: controller.signal })
        .then(response => { if (!response.ok) throw new Error(`Request failed (${response.status}).`); return response.text(); })
        .then(text => { const split = textPages(text).map(p => p.text); this.pages.set(split.length ? split : ['']); })
        .catch(error => { if (!controller.signal.aborted) { console.error('Document could not be opened.', error); this.failed.set(true); } });
      onCleanup(() => controller.abort());
    });
    effect(onCleanup => {
      const base = this.base();
      let live = true;
      requestJson<DocumentAnnotation[]>(`${base}/annotations`, { cache: 'no-store' })
        .then(list => { if (live) this.publish(list); })
        .catch(error => console.warn('Annotations could not be loaded.', error));
      onCleanup(() => { live = false; });
    });
    effect(() => {
      const shown = this.shown(), count = this.count();
      if (!count) return;
      untracked(() => {
        if (this.page() === null) this.page.set(shown);
        this.pageChange.emit({ page: shown, label: String(shown), count });
        if (!this.reveal) this.scroller()?.nativeElement.scrollTo({ top: 0 });
        this.selection.set(null); this.picked.set(null);
      });
    });
    afterRenderEffect(() => {
      const root = this.article()?.nativeElement, annotations = this.annotations(), threads = this.threads() ?? [], shown = this.shown();
      this.pages(); this.redraw();
      untracked(() => this.paint(root, annotations, threads, shown));
    });

    let dragging = false, frame = 0;
    const place = () => {
      frame = 0;
      const root = this.article()?.nativeElement, current = document.getSelection();
      if (dragging || !root || !current || current.isCollapsed || !current.rangeCount) return this.selection.set(null);
      const range = current.getRangeAt(0);
      if (!root.contains(range.commonAncestorContainer)) return this.selection.set(null);
      const quote = squash(current.toString()), at = this.pointOf(range);
      if (!quote || !at) return this.selection.set(null);
      this.picked.set(null);
      this.selection.set({ quote, page: this.shown(), offset: visibleOffset(root, range.startContainer, range.startOffset), ...at });
    };
    const schedule = () => { if (!frame) frame = requestAnimationFrame(place); };
    const down = (event: PointerEvent) => {
      if (this.article()?.nativeElement.contains(event.target as Node)) { dragging = true; this.selection.set(null); this.picked.set(null); }
    };
    const up = () => { if (dragging) { dragging = false; schedule(); } };
    document.addEventListener('selectionchange', schedule);
    document.addEventListener('pointerdown', down);
    document.addEventListener('pointerup', up);
    inject(DestroyRef).onDestroy(() => {
      cancelAnimationFrame(frame);
      document.removeEventListener('selectionchange', schedule);
      document.removeEventListener('pointerdown', down);
      document.removeEventListener('pointerup', up);
      highlights()?.delete(HIGHLIGHT); highlights()?.delete(THREAD);
    });
  }

  /** Draws highlights and thread marks on the page shown, then runs a pending reveal. */
  private paint(root: HTMLElement | undefined, annotations: DocumentAnnotation[], threads: PassageThread[], shown: number) {
    const registry = highlights();
    this.drawn = [];
    if (root) {
      for (const annotation of annotations) {
        if (annotation.page !== shown || annotation.kind === 'bookmark' || !annotation.quote) continue;
        const range = quoteRange(root, annotation.quote, annotation.offset);
        if (range) this.drawn.push({ kind: 'annotation', annotation, range });
      }
      for (const thread of threads) {
        if (thread.page !== shown) continue;
        const range = quoteRange(root, thread.quote);
        if (range) this.drawn.push({ kind: 'thread', thread, range });
      }
    }
    registry?.set(HIGHLIGHT, new Highlight(...this.drawn.filter(entry => entry.kind === 'annotation').map(entry => entry.range)));
    registry?.set(THREAD, new Highlight(...this.drawn.filter(entry => entry.kind === 'thread').map(entry => entry.range)));

    const wanted = this.reveal;
    if (!root || !wanted || wanted.page !== shown) return;
    this.reveal = null;
    const range = wanted.quote ? quoteRange(root, wanted.quote, wanted.near) : null;
    const target = range?.startContainer.parentElement;
    if (target) target.scrollIntoView({ block: 'center' }); else this.scroller()?.nativeElement.scrollTo({ top: 0 });
    if (wanted.resolve) requestAnimationFrame(() => wanted.resolve!(range && this.pointOf(range)));
  }

  private publish(next: DocumentAnnotation[]) {
    this.annotations.set(next);
    this.annotationsChange.emit(next);
  }

  private pointOf(range: Range): SurfacePoint | null {
    const box = range.getBoundingClientRect(), surface = this.host()?.nativeElement.getBoundingClientRect();
    if (!surface || (!box.width && !box.height)) return null;
    return { x: box.left + box.width / 2 - surface.left, top: box.top - surface.top, bottom: box.bottom - surface.top };
  }

  protected scrolled() {
    this.selection.set(null); this.picked.set(null);
    this.activity.emit();
  }

  protected pick(x: number, y: number) {
    if (!document.getSelection()?.isCollapsed) return;
    const caret = caretAt(x, y);
    const hit = caret && this.drawn.find(entry => entry.range.isPointInRange(caret.node, caret.offset));
    const at = hit && this.pointOf(hit.range);
    if (!hit || !at) return;
    if (hit.kind === 'thread') this.openThread.emit({ thread: hit.thread, at });
    else this.picked.set({ ...at, annotation: hit.annotation });
  }

  protected turn(next: number) {
    if (next < 1 || next > this.count() || next === this.shown()) return;
    this.page.set(next);
    this.positionChange.emit({ page: next });
  }

  private async save(input: TextAnnotationInput, id: string = crypto.randomUUID()) {
    try {
      const saved = await requestJson<DocumentAnnotation>(`${this.base()}/text/annotations/${id}`, { method: 'PUT', body: JSON.stringify(input) });
      this.publish([...this.annotations().filter(a => a.id !== id), saved]);
      this.saved.emit({ status: 'saved' });
    } catch (error) {
      this.saved.emit({ status: 'failed', message: 'Your notes could not be saved. ' + errorText(error) });
      throw error;
    }
  }
  protected async remove(annotation: DocumentAnnotation) {
    this.picked.set(null);
    try {
      await requestJson(`${this.base()}/text/annotations/${annotation.id}`, { method: 'DELETE' });
      this.publish(this.annotations().filter(a => a.id !== annotation.id));
      this.saved.emit({ status: 'saved' });
    } catch (error) { this.saved.emit({ status: 'failed', message: 'This note could not be removed. ' + errorText(error) }); }
  }

  protected act(kind: EpubAnnotationKind | 'ask' | 'connect') {
    const chosen = this.selection();
    if (!chosen) return;
    this.selection.set(null);
    document.getSelection()?.removeAllRanges();
    if (kind === 'ask') this.ask.emit(chosen);
    else if (kind === 'connect') this.connect.emit(chosen);
    else if (kind === 'comment') this.noting.set(chosen);
    else void this.save({ kind: 'highlight', page: chosen.page, offset: chosen.offset, quote: chosen.quote }).catch(() => undefined);
  }

  protected readonly addNote = (text: string) => {
    const noting = this.noting()!;
    return this.save({ kind: 'comment', page: noting.page, offset: noting.offset, quote: noting.quote, text });
  };

  private firstVisible() {
    const root = this.article()?.nativeElement, view = this.scroller()?.nativeElement.getBoundingClientRect();
    if (!root || !view) return null;
    return [...root.querySelectorAll(':is(p, li, h1, h2, h3, h4, h5, h6, blockquote > p, pre, td)')].find(element => element.getBoundingClientRect().bottom > view.top && element.textContent?.trim()) ?? null;
  }

  goTo(value: string) {
    const next = Number(value);
    if (!Number.isInteger(next) || next < 1 || next > this.count()) return false;
    this.turn(next);
    return true;
  }

  anchor(): MarkAnchor | null {
    const root = this.scroller()?.nativeElement, pages = this.pages();
    if (!root || !pages) return null;
    const shown = this.shown();
    const found = selectedText(root)
      ?? lastVisibleLine(root.querySelectorAll('.library-text-page :is(p, li, h1, h2, h3, h4, blockquote > p, pre, td)'), root.getBoundingClientRect());
    return { kind: 'text', page: shown, quote: found ? quoteIn(pages[shown - 1], found.text) : undefined };
  }

  async addBookmark(name: string) {
    const root = this.article()?.nativeElement, element = this.firstVisible();
    const quote = element ? squash(element.textContent ?? '').split(' ').slice(0, QUOTE_WORDS).join(' ') : '';
    await this.save({ kind: 'bookmark', page: this.shown(), offset: root && element ? visibleOffset(root, element, 0) : 0, ...(quote ? { quote } : {}), text: name });
  }

  show(annotation: DocumentAnnotation) {
    this.reveal = { page: annotation.page, quote: annotation.quote, near: annotation.offset };
    if (annotation.page === this.shown()) this.redraw.update(value => value + 1); else this.turn(annotation.page);
  }

  revealThread(thread: PassageThread) {
    return new Promise<SurfacePoint | null>(resolve => {
      this.reveal = { page: thread.page, quote: thread.quote, resolve };
      if (thread.page === this.shown()) this.redraw.update(value => value + 1); else this.turn(thread.page);
    });
  }
}
