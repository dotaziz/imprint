import {
  ChangeDetectionStrategy, Component, computed, DestroyRef, effect, ElementRef, inject, input, linkedSignal, signal, untracked, viewChild, viewChildren, type TemplateRef,
} from '@angular/core';
import { NgTemplateOutlet } from '@angular/common';
import {
  LucideBookmark, LucideChevronLeft, LucideEllipsis, LucideMaximize, LucideMinimize, LucideMinus, LucidePlus, LucideTableOfContents, LucideZoomIn, LucideZoomOut,
} from '@lucide/angular';
import { UNSORTED_AREA_ID, type DocumentAnnotation, type LibraryDocument, type LibraryMark } from '../../../shared/library';
import type { PassageThread } from '../../../shared/canvas';
import { errorText, requestJson } from '../../lib/api';
import { displayTitle } from '../../lib/titles';
import { injectNarrow, injectTopBar, showConversationEvent } from '../../app/top-bar.service';
import { AppLinkComponent } from '../../components/app-link.component';
import { UiAlertComponent } from '../../components/ui/alert.component';
import { UiBreadcrumbComponent, type BreadcrumbItem } from '../../components/ui/breadcrumb.component';
import { UiButtonComponent } from '../../components/ui/button.component';
import { UiImprintLoaderComponent } from '../../components/ui/imprint-mark.component';
import { isTypingTarget } from '../../components/ui/kbd';
import { UiKbdDirective } from '../../components/ui/kbd.component';
import { UI_MENU } from '../../components/ui/menu.component';
import { UiProgressComponent } from '../../components/ui/progress.component';
import { UiReadingLineComponent } from '../../components/ui/reading-line.component';
import { UiSelectComponent, type SelectOption } from '../../components/ui/select.component';
import { UI_TOOLBAR } from '../../components/ui/toolbar.component';
import { UiTooltipDirective } from '../../components/ui/tooltip.directive';
import { setStudying } from '../agent/presence';
import { ConnectDialogComponent, type Idea } from '../connections/connect-dialog.component';
import { ContentsComponent } from './contents.component';
import { EpubSurfaceComponent, type EpubSelection } from './epub-surface.component';
import { LibraryStore } from './library.store';
import { NameDialogComponent } from './name-dialog.component';
import { injectLibraryNavigate } from './navigate';
import { PassageChatComponent, type Discussion, type PassageExchange } from './passage-chat.component';
import { placePath, recallPath } from './paths';
import { PdfSurfaceComponent, type PdfSelection, type SurfacePoint, type ZoomState } from './pdf-surface.component';
import type { PageState, ReaderSurfaceHandle, Save } from './surface';
import { TextSurfaceComponent, type TextSelection } from './text-surface.component';

const IDLE_MS = 2500;
const PILL_MS = 2000;
/** Toolbar widths below which zoom, then everything but "I got here", move into the "More" menu. */
const FULL_WIDTH = 760, NARROW_WIDTH = 560;
const ZOOMS = [0.5, 0.75, 1, 1.25, 1.5, 2, 3];
const percent = (scale: number) => Math.round(scale * 100) + '%';

/**
 * Reader: `<section appReader [document]="doc" placeTitle="…" [trail]="…" [initialPage]="…" [menuItems]="items" [toolbarEnd]="toggle"
 * [showConversation]="fn" [discussion]="discussion">`. discussion lets the learner ask Imprint about a selected passage;
 * trail is where the resource lives, for the breadcrumb; menuItems are actions on the resource itself, listed in the "More" menu;
 * toolbarEnd is the conversation toggle and showConversation opens it. PDF and EPUB surfaces load lazily (@defer).
 */
@Component({
  selector: 'section[appReader]',
  imports: [
    NgTemplateOutlet, AppLinkComponent, UiAlertComponent, UiBreadcrumbComponent, UiButtonComponent, UiImprintLoaderComponent, UiKbdDirective, ...UI_MENU,
    UiProgressComponent, UiReadingLineComponent, UiSelectComponent, ...UI_TOOLBAR, UiTooltipDirective, ConnectDialogComponent, ContentsComponent,
    EpubSurfaceComponent, NameDialogComponent, PassageChatComponent, PdfSurfaceComponent, TextSurfaceComponent,
    LucideBookmark, LucideChevronLeft, LucideEllipsis, LucideMaximize, LucideMinimize, LucideMinus, LucidePlus, LucideTableOfContents, LucideZoomIn, LucideZoomOut,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    class: 'library-reader',
    '[attr.aria-label]': 'title()',
    '[attr.data-study]': 'study() ? "true" : null',
    '(pointermove)': 'study() && active()',
    '(window:keydown)': 'keydown($event)',
  },
  templateUrl: './reader.component.html',
})
export class ReaderComponent {
  readonly document = input.required<LibraryDocument>();
  readonly placeTitle = input.required<string>();
  readonly trail = input<readonly BreadcrumbItem[]>([]);
  readonly initialPage = input<number>();
  readonly menuItems = input<TemplateRef<unknown>>();
  readonly toolbarEnd = input<TemplateRef<unknown>>();
  readonly showConversation = input<() => void>();
  readonly discussion = input<Discussion>();

  protected readonly library = inject(LibraryStore);
  protected readonly Math = Math;
  private readonly go = injectLibraryNavigate();
  private readonly section = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
  // By template name, so the PDF and EPUB surfaces stay in their own @defer chunks.
  private readonly pdfSurface = viewChild<PdfSurfaceComponent>('pdf');
  private readonly epubSurface = viewChild<EpubSurfaceComponent>('epub');
  private readonly textSurface = viewChild(TextSurfaceComponent);
  private readonly contentsButton = viewChild('contentsButton', { read: ElementRef<HTMLElement> });
  private readonly moreButtons = viewChildren('moreButton', { read: ElementRef<HTMLElement> });
  private readonly topBarActions = viewChild<TemplateRef<unknown>>('topBarActions');

  protected readonly annotations = signal<DocumentAnnotation[]>([]);
  protected readonly saveError = signal('');
  private saveFailed = false;
  protected readonly naming = signal(false);
  protected readonly page = signal<PageState | null>(null);
  protected readonly jump = signal<string | null>(null);
  protected readonly jumpInvalid = signal(false);
  protected readonly marking = signal(false);
  protected readonly error = signal('');
  protected readonly study = signal(false);
  protected readonly idle = signal(false);
  private idleTimer = 0;
  protected readonly asking = signal<PassageExchange | null>(null);
  protected readonly connecting = signal<Idea | null>(null);
  protected readonly threads = signal<PassageThread[]>([]);
  protected readonly zoom = signal<ZoomState | null>(null);
  protected readonly contentsOpen = signal(false);
  protected readonly pill = signal(false);
  private pillTimer = 0;
  private readonly width = signal(Infinity);
  protected readonly shellNarrow = injectNarrow();
  /** The position when the reader opened; the surfaces start there (React kept it in state). */
  protected readonly position = linkedSignal({ source: () => this.document().id, computation: () => untracked(() => this.document().position) });

  protected readonly fit = computed(() => this.shellNarrow() || this.width() < NARROW_WIDTH ? 'narrow' : this.width() < FULL_WIDTH ? 'compact' : 'full');
  protected readonly narrow = computed(() => this.fit() === 'narrow');
  private readonly threadsUrl = computed(() => `/api/library/documents/${encodeURIComponent(this.document().id)}/threads`);
  private readonly discussing = computed(() => Boolean(this.discussion()));
  private readonly conversationLength = computed(() => this.discussion()?.messages().length ?? 0);
  protected readonly marks = computed(() => [...this.library.details()[this.document().id]?.marks ?? []].sort((a, b) => b.createdAt.localeCompare(a.createdAt)));
  protected readonly fileUrl = computed(() => `/api/library/documents/${encodeURIComponent(this.document().id)}/file`);
  protected readonly epub = computed(() => this.document().format === 'epub');
  protected readonly pdf = computed(() => this.document().format === 'pdf');
  protected readonly markable = computed(() => this.document().status !== 'extracting');
  protected readonly bookmarks = computed(() => this.annotations().filter(annotation => annotation.kind === 'bookmark' || (!this.pdf() && annotation.kind === 'comment')));
  protected readonly progress = computed(() => { const document = this.document(); return document.pageCount ? Math.round(document.extractedPages / document.pageCount * 100) : 0; });
  protected readonly title = computed(() => displayTitle(this.document().title));
  protected readonly placePath = computed(() => placePath(this.document()));
  protected readonly bookmarked = computed(() => { const page = this.page(); return !!page && this.bookmarks().some(bookmark => bookmark.kind === 'bookmark' && bookmark.page === page.page); });
  protected readonly zoomValue = computed(() => { const zoom = this.zoom(); return !zoom ? '' : zoom.preset && zoom.preset !== 'auto' ? zoom.preset : String(Math.round(zoom.scale * 100) / 100); });
  protected readonly zoomOptions = computed<SelectOption[]>(() => {
    const value = this.zoomValue(), custom = value && !value.startsWith('page') ? Number(value) : null;
    const scales = [...new Set([...ZOOMS, ...custom ? [custom] : []])].sort((a, b) => a - b);
    return [{ value: 'page-width', label: 'Fit width' }, { value: 'page-fit', label: 'Fit page' }, ...scales.map(scale => ({ value: String(scale), label: percent(scale) }))];
  });
  private readonly outlineLoader = () => (this.pdfSurface() ?? this.epubSurface())?.outline() ?? Promise.resolve([]);
  protected readonly loadOutline = computed(() => this.pdf() || this.epub() ? this.outlineLoader : undefined);
  protected readonly contentsAnchor = computed(() => this.narrow()
    ? this.moreButtons().map(ref => ref.nativeElement).find(element => element.isConnected) ?? null
    : this.contentsButton()?.nativeElement ?? null);
  protected readonly pageLabel = (page: number) => this.pdfSurface()?.pageLabel(page) ?? String(page);

  constructor() {
    injectTopBar(() => this.shellNarrow() ? { title: this.title(), up: this.placePath(), actions: this.topBarActions() } : {});

    effect(onCleanup => {
      const id = this.document().id;
      untracked(() => {
        this.library.openDocument(id).catch(failure => this.error.set(errorText(failure)));
      });
      onCleanup(() => this.library.flushPosition(id));
    });

    effect(onCleanup => {
      const url = this.threadsUrl();
      this.conversationLength();
      if (!this.discussing()) return;
      let live = true;
      requestJson<PassageThread[]>(url, { cache: 'no-store' }).then(list => { if (live) this.threads.set(list); })
        .catch(failure => console.warn('Passage threads could not be loaded.', failure));
      onCleanup(() => { live = false; });
    });

    effect(onCleanup => {
      if (!this.study()) return;
      untracked(() => { setStudying(true); this.active(); });
      const onFullscreen = () => { if (!window.document.fullscreenElement) this.study.set(false); };
      window.document.addEventListener('fullscreenchange', onFullscreen);
      onCleanup(() => {
        setStudying(false);
        window.document.removeEventListener('fullscreenchange', onFullscreen);
        window.clearTimeout(this.idleTimer);
      });
    });
    effect(() => { this.page(); if (this.study()) untracked(() => this.active()); });

    let shownPage: number | null = null;
    effect(() => {
      const page = this.page()?.page;
      if (page === undefined) return;
      const first = shownPage === null;
      shownPage = page;
      if (first || untracked(this.fit) !== 'narrow') return;
      this.pill.set(true);
      window.clearTimeout(this.pillTimer);
      this.pillTimer = window.setTimeout(() => this.pill.set(false), PILL_MS);
    });

    effect(onCleanup => {
      const show = this.showConversation();
      if (!show) return;
      window.addEventListener(showConversationEvent, show);
      onCleanup(() => window.removeEventListener(showConversationEvent, show));
    });

    const observer = new ResizeObserver(() => this.width.set(this.section.clientWidth));
    observer.observe(this.section);
    // React listened with onScrollCapture: scroll does not bubble, so listen in the capture phase.
    const scrolled = () => { if (this.study()) this.active(); };
    this.section.addEventListener('scroll', scrolled, true);
    inject(DestroyRef).onDestroy(() => {
      observer.disconnect();
      this.section.removeEventListener('scroll', scrolled, true);
      window.clearTimeout(this.pillTimer);
      window.clearTimeout(this.idleTimer);
    });
  }

  private surface(): (ReaderSurfaceHandle & { addBookmark(name: string): Promise<void>; show(annotation: DocumentAnnotation): void; revealThread(thread: PassageThread): SurfacePoint | null | Promise<SurfacePoint | null> }) | undefined {
    return this.pdfSurface() ?? this.epubSurface() ?? this.textSurface();
  }

  protected async stop() {
    if (this.marking()) return;
    const anchor = this.surface()?.anchor();
    if (!anchor) return;
    const document = this.document(), pdf = this.pdfSurface();
    this.marking.set(true); this.error.set('');
    try {
      if (document.format === 'pdf') {
        await pdf?.flush();
        if (this.saveFailed) { this.marking.set(false); return; }
      }
      const mark = await this.library.addMark(document.id, anchor);
      if (document.format === 'pdf') {
        await pdf?.addMarker();
        if (this.saveFailed) { this.marking.set(false); return; }
      }
      this.library.flushPosition(document.id);
      void this.go(recallPath(document.courseId ?? UNSORTED_AREA_ID, mark.id));
    } catch (failure) {
      this.error.set(errorText(failure));
      this.marking.set(false);
    }
  }

  protected enterStudy() {
    this.study.set(true);
    this.section.requestFullscreen?.({ navigationUI: 'hide' }).catch(() => undefined);
  }
  protected leaveStudy() {
    this.study.set(false);
    if (window.document.fullscreenElement === this.section) window.document.exitFullscreen().catch(() => undefined);
  }
  protected active() {
    this.idle.set(false);
    window.clearTimeout(this.idleTimer);
    this.idleTimer = window.setTimeout(() => this.idle.set(true), IDLE_MS);
  }
  /** The surfaces report activity only in study mode, as React passed onActivity only then. */
  protected surfaceActivity() { if (this.study()) this.active(); }

  protected askAbout({ quote, page, pageLabel, x, top, bottom, rects, revision }: PdfSelection) {
    const existing = this.threads().find(thread => thread.page === page && thread.quote === quote);
    if (existing) return void this.openThread(existing, { x, top, bottom });
    this.asking.set({ passage: { documentId: this.document().id, page, text: quote, threadId: crypto.randomUUID(), revision, rects }, pageLabel, anchor: { x, top, bottom }, ids: [] });
  }
  protected askAboutEpub({ quote, page, cfi, x, top, bottom }: EpubSelection) {
    const existing = this.threads().find(thread => thread.cfi === cfi || (thread.page === page && thread.quote === quote));
    if (existing) return void this.openThread(existing, { x, top, bottom });
    this.asking.set({ passage: { documentId: this.document().id, page, text: quote, threadId: crypto.randomUUID(), cfi }, pageLabel: String(page), anchor: { x, top, bottom }, ids: [] });
  }
  protected askAboutText({ quote, page, x, top, bottom }: TextSelection) {
    const existing = this.threads().find(thread => thread.page === page && thread.quote === quote);
    if (existing) return void this.openThread(existing, { x, top, bottom });
    this.asking.set({ passage: { documentId: this.document().id, page, text: quote, threadId: crypto.randomUUID() }, pageLabel: String(page), anchor: { x, top, bottom }, ids: [] });
  }
  protected async openThread(thread: PassageThread, anchor: SurfacePoint) {
    if (!this.discussion()) return;
    this.error.set('');
    try {
      const { messageIds } = await requestJson<PassageThread & { messageIds: string[] }>(`/api/library/threads/${encodeURIComponent(thread.id)}`, { cache: 'no-store' });
      this.asking.set({
        passage: { documentId: thread.documentId, page: thread.page, text: thread.quote, threadId: thread.id,
          ...(thread.cfi ? { cfi: thread.cfi } : this.pdf() ? { revision: thread.revision, rects: thread.rects } : {}) },
        pageLabel: this.pageLabel(thread.page), anchor, ids: messageIds,
      });
    } catch (failure) { this.error.set(errorText(failure)); }
  }
  protected async revealThread(thread: PassageThread) {
    const anchor = await this.surface()?.revealThread(thread);
    if (anchor) void this.openThread(thread, anchor);
  }
  protected connectFrom({ quote, page }: { quote: string; page: number }) {
    this.asking.set(null);
    this.connecting.set({ ref: { kind: 'passage', documentId: this.document().id, page, quote }, title: quote.length > 80 ? quote.slice(0, 79).trimEnd() + '…' : quote });
  }
  protected sent(id: string) {
    const asking = this.asking();
    if (!asking) return;
    const { passage } = asking, at = new Date().toISOString();
    this.asking.set({ ...asking, ids: [...asking.ids, id] });
    this.threads.update(current => current.some(thread => thread.id === passage.threadId)
      ? current.map(thread => thread.id === passage.threadId ? { ...thread, messageCount: thread.messageCount + 1, updatedAt: at } : thread)
      : [...current, { id: passage.threadId!, documentId: passage.documentId, page: passage.page, revision: passage.revision ?? 0, rects: passage.rects ?? [],
        ...(passage.cfi ? { cfi: passage.cfi } : {}), quote: passage.text, messageCount: 1, createdAt: at, updatedAt: at }]);
  }
  protected closePassage() {
    this.asking.set(null);
    this.section.querySelector<HTMLElement>('.library-pdf-frame, .library-text-scroll, .library-epub')?.focus();
  }
  protected openConversation(messageId: string) {
    this.leaveStudy();
    this.asking.set(null);
    this.discussion()?.open(messageId);
  }

  protected keydown(event: KeyboardEvent) {
    this.studyKeys(event);
    this.stopKey(event);
    this.panelKeys(event);
    this.findKey(event);
  }

  /** C opens or closes Contents; B bookmarks the page. */
  private panelKeys(event: KeyboardEvent) {
    const key = event.key.toLowerCase();
    if ((key !== 'c' && key !== 'b') || event.repeat || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey || isTypingTarget(event.target)) return;
    if (!this.page() || window.document.querySelector('[role="dialog"]:not(.reader-contents), [role="menu"]')) return;
    event.preventDefault();
    if (key === 'c') this.contentsOpen.update(open => !open); else this.naming.set(true);
  }

  private studyKeys(event: KeyboardEvent) {
    if (event.repeat || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey || isTypingTarget(event.target)) return;
    const on = this.study();
    if (event.key === 'Escape' && on && window.document.fullscreenElement) { event.preventDefault(); this.leaveStudy(); return; }
    if (event.key === 'Escape' && this.asking()) { event.preventDefault(); this.closePassage(); return; }
    if (event.key === 'Escape' && on) { event.preventDefault(); this.leaveStudy(); return; }
    if (event.key.toLowerCase() !== 'f' || window.document.querySelector('[role="dialog"], [role="menu"]')) return;
    event.preventDefault();
    if (on) this.leaveStudy(); else this.enterStudy();
  }

  private stopKey(event: KeyboardEvent) {
    if (!this.markable()) return;
    if (event.key.toLowerCase() !== 'm' || event.repeat || event.metaKey || event.ctrlKey || event.altKey || isTypingTarget(event.target)) return;
    if (window.document.querySelector('[role="dialog"], [role="menu"]')) return;
    event.preventDefault();
    void this.stop();
  }

  private findKey(event: KeyboardEvent) {
    if (!this.pdf()) return;
    if (!(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey || event.key.toLowerCase() !== 'f' || isTypingTarget(event.target)) return;
    event.preventDefault();
    this.pdfSurface()?.find();
  }

  protected submitJump(event: Event) {
    event.preventDefault();
    const jump = this.jump();
    if (jump === null) return;
    const ok = this.surface()?.goTo(jump) ?? false;
    this.jumpInvalid.set(!ok);
    if (ok) this.jump.set(null);
  }
  protected jumpInput(value: string) { this.jump.set(value); this.jumpInvalid.set(false); }
  protected jumpBlur() { this.jump.set(null); this.jumpInvalid.set(false); }

  protected async undo(mark: LibraryMark) {
    this.error.set('');
    try { await this.library.undoMark(this.document().id, mark.id); } catch (failure) { this.error.set(errorText(failure)); }
  }

  protected zoomTo(to: 'in' | 'out' | 'page-width' | string) {
    this.pdfSurface()?.zoom(to === 'in' || to === 'out' || to === 'page-width' || to === 'page-fit' ? to : Number(to));
  }

  protected readonly onPosition = (next: { page?: number; cfi?: string; zoom?: number }) => this.library.savePosition(this.document().id, next);
  protected onSave(result: Save, pdf = false) {
    if (pdf) this.saveFailed = result.status === 'failed';
    this.saveError.set(result.status === 'failed' ? result.message : '');
  }
  protected readonly addBookmark = (name: string) => this.surface()!.addBookmark(name);
  protected showBookmark(bookmark: DocumentAnnotation) { this.surface()?.show(bookmark); }
  protected goToMark(mark: LibraryMark) { this.surface()?.goTo(mark.anchor.kind === 'epub' ? mark.anchor.cfi : String(mark.anchor.page)); }
  protected connectingChange(open: boolean) { if (!open) this.connecting.set(null); }
  protected count(page: PageState) { return page.count.toLocaleString(); }
}
