import { booleanAttribute, ChangeDetectionStrategy, Component, computed, effect, ElementRef, inject, input, output, signal, untracked, viewChild } from '@angular/core';
import { LucideHighlighter, LucideLink2, LucideMessageSquareText } from '@lucide/angular';
import { ANNOTATION_TAGS, type DocumentAnnotation, type DocumentRevision, type MarkAnchor, type ReadingPosition } from '../../../shared/library';
import type { PassageThread } from '../../../shared/canvas';
import type { ScannedPage } from '../../../shared/library';
import { errorText, requestJson } from '../../lib/api';
import { UiButtonComponent } from '../../components/ui/button.component';
import { UiImprintLoaderComponent } from '../../components/ui/imprint-mark.component';
import { UI_TOOLBAR } from '../../components/ui/toolbar.component';
import { lastVisibleLine, quoteIn, selectedText } from './quote';
import { applyTheme, configureViewer, EditorMode, isTypingIn, VIEWER_URL, type EditorManager, type ViewerApp, type ViewerWindow } from './pdf-viewer';
import { ScanText } from './scan-text';
import type { OutlineItem, PageState, ReaderSurfaceHandle, Save } from './surface';
import { pageRects, ThreadMarks } from './thread-marks';

/** x, top and bottom place the selection within the surface; rects are its boxes as fractions of the page, on revision. */
export interface PdfSelection { quote: string; page: number; pageLabel: string; x: number; top: number; bottom: number; rects: [number, number, number, number][]; revision: number }
export type SurfacePoint = Pick<PdfSelection, 'x' | 'top' | 'bottom'>;
export type ZoomPreset = 'page-width' | 'page-fit' | 'auto';
/** preset is set while the scale follows the window, as with fit width. */
export interface ZoomState { scale: number; preset?: ZoomPreset }

export interface PdfSurfaceHandle extends ReaderSurfaceHandle {
  /** Writes a visible "I got here" note beside the line the last anchor() found, then saves. */
  addMarker(): Promise<void>;
  addBookmark(name: string): Promise<void>;
  show(annotation: DocumentAnnotation): void;
  /** Saves pending annotations now. */
  flush(): Promise<void>;
  /** Scrolls the thread's passage into view and returns where it now sits. */
  revealThread(thread: PassageThread): SurfacePoint | null;
  pageLabel(page: number): string;
  zoom(to: 'in' | 'out' | ZoomPreset | number): void;
  /** Opens the find bar over the pages. */
  find(): void;
  outline(): Promise<OutlineItem[]>;
}

const POLL_MS = 1000;
const MARKER_COLOR = [200, 98, 42], BOOKMARK_COLOR = [23, 107, 118];
const squash = (text: string) => text.replace(/\s+/g, ' ').trim();
const NARROW = 600;
const presets = new Set<string>(['page-width', 'page-fit', 'auto']);
const nextFrame = (win: Window) => new Promise(resolve => win.requestAnimationFrame(resolve));

/**
 * PdfSurface: pdf.js's viewer in a same-origin frame, with Imprint's selection toolbar, annotation saving and passage marks.
 * study: shows only the pages. activity: the learner moved, scrolled or typed in the document.
 * threads: passage threads on this document, drawn as margin marks; openThread: a mark was clicked.
 * askable / connectable: show "Ask Imprint" / "Connect…" (React passed onAsk / onConnect only when offered).
 */
@Component({
  selector: 'div[appPdfSurface]',
  imports: [...UI_TOOLBAR, UiButtonComponent, UiImprintLoaderComponent, LucideHighlighter, LucideMessageSquareText, LucideLink2],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'library-pdf', '[attr.data-status]': 'status()' },
  template: `<iframe #frame class="library-pdf-frame" title="Document"></iframe>
    @if (selection(); as selection) {
      <div appUiToolbar class="library-selection" aria-label="Selection" [attr.data-side]="above() ? 'above' : 'below'"
        [style.left.px]="left(selection.x)" [style.top.px]="above() ? selection.top : selection.bottom">
        <button appUiToolbarButton size="sm" (click)="act('highlight')"><svg lucideHighlighter [size]="15" />Highlight</button>
        <button appUiToolbarButton size="sm" (click)="act('comment')"><svg lucideMessageSquareText [size]="15" />Comment</button>
        @if (askable()) { <button appUiToolbarButton size="sm" (click)="act('ask')"><app-ui-imprint-loader [size]="15" />Ask Imprint</button> }
        @if (connectable()) { <button appUiToolbarButton size="sm" (click)="act('connect')"><svg lucideLink2 [size]="15" />Connect…</button> }
      </div>
    }
    @if (status() === 'loading') { <div class="library-surface-state" role="status" aria-label="Opening document"><app-ui-imprint-loader [size]="56" /></div> }
    @if (status() === 'error') {
      <div class="library-surface-state" role="alert">
        <p>This PDF could not be opened.</p>
        <button appUiButton variant="outline" (click)="attempt.set(attempt() + 1)">Try again</button>
      </div>
    }`,
})
export class PdfSurfaceComponent implements PdfSurfaceHandle {
  readonly documentId = input.required<string>();
  readonly initialPage = input<number>();
  readonly position = input<ReadingPosition>();
  readonly study = input(false, { transform: booleanAttribute });
  readonly threads = input<PassageThread[]>();
  /** How many scanned pages have been read so far; undefined when the file has text of its own. */
  readonly scanned = input<number>();
  readonly askable = input(false, { transform: booleanAttribute });
  readonly connectable = input(false, { transform: booleanAttribute });
  readonly pageChange = output<PageState>();
  readonly zoomChange = output<ZoomState>();
  readonly positionChange = output<Omit<ReadingPosition, 'updatedAt'>>();
  readonly annotations = output<DocumentAnnotation[]>();
  readonly saved = output<Save>();
  readonly ask = output<PdfSelection>();
  readonly connect = output<PdfSelection>();
  readonly openThread = output<{ thread: PassageThread; at: SurfacePoint }>();
  readonly activity = output<void>();

  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
  private readonly frame = viewChild<ElementRef<HTMLIFrameElement>>('frame');
  private viewer: { win: ViewerWindow; app: ViewerApp } | null = null;
  private editors: EditorManager | null = null;
  private labels: string[] | null = null;
  private revision = 0;
  private savedState = { hash: '', failed: '' };
  private queue: Promise<void> = Promise.resolve();
  private anchorLine: { page: number; element: Element } | null = null;
  private marks: ThreadMarks | null = null;
  private scan: ScanText | null = null;
  private scanning: Promise<void> = Promise.resolve();
  /** Where to open first; read once, like React's start ref. */
  private start: { initialPage?: number; position?: ReadingPosition } | null = null;
  private readonly opened = signal(0);
  protected readonly status = signal<'loading' | 'ready' | 'error'>('loading');
  protected readonly attempt = signal(0);
  protected readonly selection = signal<PdfSelection | null>(null);
  protected readonly above = computed(() => { const selection = this.selection(); return selection ? selection.top > 56 : true; });

  private readonly base = computed(() => `/api/library/documents/${encodeURIComponent(this.documentId())}`);
  private revisionUrl(n: number) { return `${this.base()}/revisions/${n}/file`; }

  constructor() {
    effect(onCleanup => {
      const element = this.frame()?.nativeElement;
      this.documentId(); this.attempt();
      if (!element) return;
      untracked(() => onCleanup(this.load(element)));
    });
    effect(() => {
      const threads = this.threads() ?? [];
      this.opened();
      if (this.status() === 'ready') untracked(() => this.marks?.set(threads, this.revision));
    });
    effect(() => {
      if (this.scanned() && this.status() === 'ready') untracked(() => void this.readScan());
    });
    effect(() => {
      const study = this.study(), current = this.viewer;
      if (this.status() !== 'ready' || !current) return;
      current.win.document.documentElement.classList.toggle('imprint-study', study);
      if (study) { current.app.pdfSidebar?.close(); current.app.findBar?.close(); }
      current.win.dispatchEvent(new Event('resize'));
    });
  }

  /** One request at a time: each asks for the pages after those already here. */
  private readScan() {
    return this.scanning = this.scanning.then(async () => {
      const scan = this.scan;
      if (!scan || scan.count >= (this.scanned() ?? 0)) return;
      const pages = await requestJson<ScannedPage[]>(`${this.base()}/scan?offset=${scan.count}`);
      if (this.scan === scan) scan.add(pages);
    }).catch(error => console.warn('The text of scanned pages could not be loaded.', error));
  }

  protected left(x: number) {
    const width = this.host.clientWidth;
    return Math.min(Math.max(x, 210), Math.max(210, width - 210));
  }

  private async put(bytes: Uint8Array, on: number) {
    return fetch(`${this.base()}/file?revision=${on}`, { method: 'PUT', headers: { 'Content-Type': 'application/pdf' }, body: new Blob([bytes as BlobPart]) });
  }

  private async open(app: ViewerApp, page?: number, zoom?: number | ZoomPreset) {
    const hash = [page && `page=${page}`, zoom && `zoom=${typeof zoom === 'number' ? Math.round(zoom * 100) : zoom}`].filter(Boolean).join('&');
    if (hash) app.initialBookmark = hash;
    await app.open({ url: this.revisionUrl(this.revision) });
    this.labels = await app.pdfDocument!.getPageLabels().catch(() => null);
    this.savedState = { hash: app.pdfDocument!.annotationStorage.serializable.hash, failed: '' };
    this.opened.update(count => count + 1);
  }

  /** Another window saved first: put this session's new annotations on top of the latest revision, then reopen it. */
  private async reconcile(win: ViewerWindow, app: ViewerApp) {
    const { map } = app.pdfDocument!.annotationStorage.serializable;
    if (!map || [...map.values()].some(value => value.id)) throw new Error('This document changed in another window. Reload it to see the latest version.');
    const latest = (await requestJson<DocumentRevision[]>(`${this.base()}/revisions`)).at(-1)!;
    const fresh = await win.pdfjsLib.getDocument({ url: this.revisionUrl(latest.revision), isEvalSupported: false }).promise;
    let bytes: Uint8Array;
    try {
      for (const [key, value] of map) (fresh.annotationStorage as unknown as { setValue(key: string, value: unknown): void }).setValue(key, value);
      bytes = await fresh.saveDocument();
    } finally { await fresh.destroy(); }
    const response = await this.put(bytes, latest.revision);
    if (!response.ok) throw new Error('This document changed in another window. Reload it to see the latest version.');
    const result = await response.json() as { revision: DocumentRevision; annotations: DocumentAnnotation[] };
    this.revision = result.revision.revision;
    await this.open(app, app.pdfViewer.currentPageNumber);
    return result;
  }

  private async save() {
    const current = this.viewer, doc = current?.app.pdfDocument;
    if (!current || !doc) return;
    const hash = doc.annotationStorage.serializable.hash;
    if (hash === this.savedState.hash) return;
    try {
      const bytes = await doc.saveDocument();
      const response = await this.put(bytes, this.revision);
      let result: { revision: DocumentRevision; annotations: DocumentAnnotation[] };
      if (response.status === 409) result = await this.reconcile(current.win, current.app);
      else {
        const body = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(typeof body?.error === 'string' && body.error ? body.error : `Saving failed (${response.status}).`);
        result = body;
        this.revision = result.revision.revision;
        this.savedState = { hash, failed: '' };
      }
      this.annotations.emit(result.annotations);
      this.saved.emit({ status: 'saved' });
    } catch (error) {
      this.savedState.failed = hash;
      this.saved.emit({ status: 'failed', message: 'Your notes could not be saved. ' + errorText(error) });
    }
  }

  flush() { return this.queue = this.queue.then(() => this.save()); }

  /** Opens the viewer in the frame; returns the cleanup. */
  private load(element: HTMLIFrameElement) {
    this.start ??= { initialPage: this.initialPage(), position: this.position() };
    let disposed = false;
    const cleanups: (() => void)[] = [];
    this.status.set('loading');
    this.selection.set(null);
    const onLoaded = (event: Event) => {
      const source = (event as CustomEvent<{ source: ViewerWindow }>).detail?.source;
      if (source === element.contentWindow) configureViewer(source.PDFViewerApplicationOptions);
    };
    window.document.addEventListener('webviewerloaded', onLoaded);
    cleanups.push(() => window.document.removeEventListener('webviewerloaded', onLoaded));

    const run = async () => {
      const win = element.contentWindow as ViewerWindow;
      const app = win.PDFViewerApplication;
      await app.initializedPromise;
      if (disposed) return;
      this.viewer = { win, app };
      const doc = win.document;
      const threadMarks = new ThreadMarks(app, (thread, box) => this.openThread.emit({ thread, at: { x: box.left + box.width / 2, top: box.top, bottom: box.bottom } }));
      this.marks = threadMarks;
      this.scan = new ScanText(win, app);
      await this.readScan();
      if (disposed) return;
      cleanups.push(() => { threadMarks.dispose(); this.marks = null; this.scan = null; });
      applyTheme(doc);
      const theme = new MutationObserver(() => applyTheme(doc));
      theme.observe(window.document.documentElement, { attributes: true, attributeFilter: ['data-theme', 'class', 'style'] });
      const scheme = window.matchMedia('(prefers-color-scheme: dark)');
      const onScheme = () => applyTheme(doc);
      scheme.addEventListener('change', onScheme);
      cleanups.push(() => { theme.disconnect(); scheme.removeEventListener('change', onScheme); });

      const report = () => {
        const page = app.pdfViewer.currentPageNumber, count = app.pdfViewer.pagesCount;
        if (count) this.pageChange.emit({ page, label: this.labels?.[page - 1] || String(page), count });
      };
      let zoom = this.start?.position?.zoom;
      app.eventBus.on('annotationeditoruimanager', (({ uiManager }: { uiManager: EditorManager }) => { this.editors = uiManager; }) as never);
      app.eventBus.on('pagechanging', (({ pageNumber }: { pageNumber: number }) => {
        report();
        this.positionChange.emit({ page: pageNumber, ...(zoom ? { zoom } : {}) });
      }) as never);
      app.eventBus.on('scalechanging', (({ scale, presetValue }: { scale: number; presetValue?: string }) => {
        zoom = presetValue ? undefined : scale;
        this.zoomChange.emit({ scale, ...(presetValue && presets.has(presetValue) ? { preset: presetValue as ZoomPreset } : {}) });
        this.positionChange.emit({ page: app.pdfViewer.currentPageNumber, ...(zoom ? { zoom } : {}) });
      }) as never);

      const revisions = await requestJson<DocumentRevision[]>(`${this.base()}/revisions`);
      if (disposed) return;
      this.revision = revisions.at(-1)!.revision;
      const narrow = element.clientWidth < NARROW;
      await this.open(app, this.start?.initialPage ?? this.start?.position?.page, narrow ? 'page-width' : zoom);
      if (disposed) return;
      this.status.set('ready');
      report();
      requestJson<DocumentAnnotation[]>(`${this.base()}/annotations`).then(list => { if (!disposed) this.annotations.emit(list); })
        .catch(error => console.warn('Annotations could not be loaded.', error));

      let pending = '';
      const poll = window.setInterval(() => {
        const storage = app.pdfDocument?.annotationStorage;
        if (!storage) return;
        const { hash } = storage.serializable;
        if (hash === this.savedState.hash || hash === this.savedState.failed) { pending = ''; return; }
        if (hash !== pending) { pending = hash; return; }
        pending = '';
        void this.flush();
      }, POLL_MS);
      cleanups.push(() => window.clearInterval(poll));

      const onKey = (event: KeyboardEvent) => {
        if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey || isTypingIn(event.target)) return;
        this.activity.emit();
        const forward = (['m', 'f', 'c', 'b'].includes(event.key.toLowerCase()) && !event.shiftKey) || (event.code === 'Backslash' && event.shiftKey) || event.key === 'Escape';
        if (event.key === 'Escape') this.selection.set(null);
        if (!forward) return;
        event.preventDefault();
        window.dispatchEvent(new KeyboardEvent('keydown', { key: event.key, code: event.code, shiftKey: event.shiftKey, cancelable: true }));
      };
      let dragging = false, frameId = 0;
      const place = () => {
        frameId = 0;
        const current = win.getSelection();
        if (dragging || !current || current.isCollapsed || !current.rangeCount || (this.editors && this.editors.getMode() !== EditorMode.none)) return this.selection.set(null);
        const range = current.getRangeAt(0);
        const node = range.startContainer;
        const start = (node.nodeType === Node.ELEMENT_NODE ? node : node.parentElement) as Element | null;
        const page = start?.closest('.textLayer') ? start.closest<HTMLElement>('.page') : null;
        const quote = squash(current.toString());
        const box = range.getBoundingClientRect();
        if (!page || !quote || !box.height || box.bottom < 0 || box.top > win.innerHeight) return this.selection.set(null);
        const number = Number(page.dataset['pageNumber']);
        this.selection.set({ quote, page: number, pageLabel: this.labels?.[number - 1] || String(number), x: box.left + box.width / 2, top: box.top, bottom: box.bottom,
          rects: pageRects(range, page), revision: this.revision });
      };
      const schedule = () => { if (!frameId) frameId = win.requestAnimationFrame(place); };
      const active = () => this.activity.emit();
      const scrolled = () => { schedule(); active(); };
      const down = () => { dragging = true; this.selection.set(null); };
      const up = () => { dragging = false; schedule(); };
      const scroller = doc.getElementById('viewerContainer');
      win.addEventListener('keydown', onKey);
      doc.addEventListener('selectionchange', schedule);
      doc.addEventListener('pointerdown', down);
      doc.addEventListener('pointerup', up);
      doc.addEventListener('pointermove', active, { passive: true });
      scroller?.addEventListener('scroll', scrolled, { passive: true });
      cleanups.push(() => {
        win.removeEventListener('keydown', onKey);
        doc.removeEventListener('selectionchange', schedule);
        doc.removeEventListener('pointerdown', down);
        doc.removeEventListener('pointerup', up);
        doc.removeEventListener('pointermove', active);
        scroller?.removeEventListener('scroll', scrolled);
        if (frameId) win.cancelAnimationFrame(frameId);
      });
    };
    const onLoad = () => void run().catch(error => {
      if (disposed) return;
      console.error('PDF could not be opened.', error);
      this.status.set('error');
    });
    element.addEventListener('load', onLoad);
    cleanups.push(() => element.removeEventListener('load', onLoad));
    element.src = VIEWER_URL;
    return () => {
      disposed = true;
      void this.flush();
      cleanups.forEach(cleanup => cleanup());
      this.viewer = null;
      this.editors = null;
    };
  }

  private async addTagged(tag: string, text: string, color: number[], page: number, top?: number) {
    const app = this.viewer?.app, layer = this.editors?.getLayer(page - 1), view = app?.pdfViewer.getPageView(page - 1);
    if (!app || !layer || !view?.pdfPage) throw new Error('This page is still loading. Try again in a moment.');
    const [left, , , pageTop] = view.pdfPage.view;
    const fontSize = 9, width = Math.ceil(text.length * fontSize * 0.56) + 6, height = Math.ceil(fontSize * 1.5);
    const y = top ?? pageTop - 18;
    const spot = await this.freeSpot(page, left + 12, y - height, y, width);
    const editor = await layer.deserialize({
      annotationType: EditorMode.freeText, color, fontSize, value: text, pageIndex: page - 1,
      rect: [spot, y - height, spot + width, y], rotation: 0, isCopy: true,
    });
    if (!editor) throw new Error('This note could not be added.');
    const serialize = editor.serialize.bind(editor);
    editor.serialize = (...args) => { const data = serialize(...args); return data && { ...data, user: tag }; };
    const { x, y: at } = editor;
    layer.add(editor);
    editor.x = x; editor.y = at;
    editor.fixAndSetPosition();
    await this.flush();
  }

  /** The first x from `start` where a label fits beside the page's other text labels in that row, so a bookmark and a stop on one page don't overlap. */
  private async freeSpot(page: number, start: number, bottom: number, top: number, width: number) {
    const boxes: number[][] = [];
    for (const editor of this.editors?.getEditors(page - 1) ?? []) {
      const data = editor.serialize();
      if (data?.annotationType === EditorMode.freeText && data.rect) boxes.push(data.rect);
    }
    const view = this.viewer?.app.pdfViewer.getPageView(page - 1);
    const saved = await view?.pdfPage?.getAnnotations().catch(() => []) ?? [];
    for (const annotation of saved) if (annotation['subtype'] === 'FreeText' && Array.isArray(annotation['rect'])) boxes.push(annotation['rect'] as number[]);
    let x = start;
    for (const [x1, y1, x2, y2] of boxes.sort((a, b) => a[0] - b[0])) {
      if (y2 > bottom && y1 < top && x1 < x + width && x2 > x) x = x2 + 6;
    }
    return x;
  }

  protected async act(kind: 'highlight' | 'comment' | 'ask' | 'connect') {
    const current = this.viewer, picked = this.selection();
    if (!current || !picked) return;
    this.selection.set(null);
    if (kind === 'ask' || kind === 'connect') {
      current.win.getSelection()?.removeAllRanges();
      (kind === 'ask' ? this.ask : this.connect).emit(picked);
      return;
    }
    const manager = this.editors;
    if (!manager) return;
    const backToReading = () => current.app.eventBus.dispatch('switchannotationeditormode', { source: null, mode: EditorMode.none });
    manager.highlightSelection('imprint', kind === 'comment');
    for (let tries = 0; tries < 30 && manager.getMode() !== EditorMode.highlight; tries++) await nextFrame(current.win);
    await nextFrame(current.win);
    const dialog = current.win.document.getElementById('commentManagerDialog') as HTMLDialogElement | null;
    if (kind === 'comment' && dialog?.open) dialog.addEventListener('close', backToReading, { once: true });
    else backToReading();
  }

  goTo(value: string) {
    const app = this.viewer?.app;
    if (!app?.pdfViewer.pagesCount) return false;
    const labelled = this.labels?.indexOf(value.trim()) ?? -1;
    const page = labelled >= 0 ? labelled + 1 : Number(value);
    if (!Number.isInteger(page) || page < 1 || page > app.pdfViewer.pagesCount) return false;
    app.pdfViewer.currentPageNumber = page;
    return true;
  }

  anchor(): MarkAnchor | null {
    const current = this.viewer;
    const container = current?.win.document.getElementById('viewerContainer');
    if (!current || !container || !current.app.pdfViewer.pagesCount) return null;
    const found = selectedText(container)
      ?? lastVisibleLine(container.querySelectorAll('.textLayer span[role="presentation"]'), container.getBoundingClientRect());
    const pageElement = found?.element?.closest<HTMLElement>('.page');
    const page = Number(pageElement?.dataset['pageNumber']) || current.app.pdfViewer.currentPageNumber;
    this.anchorLine = found?.element ? { page, element: found.element } : null;
    const pageText = [...pageElement?.querySelectorAll('.textLayer span[role="presentation"]') ?? []].map(span => span.textContent).join(' ');
    return {
      kind: 'pdf', page, pageLabel: this.labels?.[page - 1] || undefined,
      quote: found ? quoteIn(pageText, found.text) : undefined, pdfFingerprint: current.app.pdfDocument?.fingerprints[0] ?? undefined,
    };
  }

  async addMarker() {
    const app = this.viewer?.app, line = this.anchorLine;
    const page = line?.page ?? app?.pdfViewer.currentPageNumber ?? 1;
    const view = app?.pdfViewer.getPageView(page - 1);
    let top: number | undefined;
    if (line && view) {
      const box = line.element.getBoundingClientRect(), pageBox = view.div.getBoundingClientRect();
      top = view.viewport.convertToPdfPoint(box.left - pageBox.left, box.top - pageBox.top)[1];
    }
    await this.addTagged(ANNOTATION_TAGS.marker, ANNOTATION_TAGS.marker, MARKER_COLOR, page, top);
  }

  async addBookmark(name: string) {
    await this.addTagged(ANNOTATION_TAGS.bookmark, name, BOOKMARK_COLOR, this.viewer?.app.pdfViewer.currentPageNumber ?? 1);
  }

  show(annotation: DocumentAnnotation) {
    const app = this.viewer?.app;
    if (!app?.pdfViewer.pagesCount) return;
    const [left, , , top] = annotation.rect ?? [];
    app.pdfViewer.scrollPageIntoView({ pageNumber: annotation.page, destArray: [null, { name: 'XYZ' }, left ?? null, top === undefined ? null : top + 24, null] });
  }

  revealThread(thread: PassageThread): SurfacePoint | null {
    const app = this.viewer?.app, container = this.viewer?.win.document.getElementById('viewerContainer');
    const anchor = this.marks?.anchor(thread) ?? { page: thread.page, rects: thread.rects };
    const view = app?.pdfViewer.getPageView(anchor.page - 1);
    if (!app || !container || !view) return null;
    app.pdfViewer.scrollPageIntoView({ pageNumber: anchor.page });
    const [, y = 0, , height = 0] = anchor.rects[0] ?? [];
    const into = () => { const page = view.div.getBoundingClientRect(); return { page, top: page.top + y * page.height, bottom: page.top + (y + height) * page.height }; };
    container.scrollTop += into().top - container.getBoundingClientRect().top - container.clientHeight / 3;
    const { page, top, bottom } = into();
    return { x: page.left + page.width / 2, top, bottom };
  }

  pageLabel(page: number) { return this.labels?.[page - 1] || String(page); }

  zoom(to: 'in' | 'out' | ZoomPreset | number) {
    const app = this.viewer?.app;
    if (!app?.pdfViewer.pagesCount) return;
    if (to === 'in') app.zoomIn();
    else if (to === 'out') app.zoomOut();
    else app.pdfViewer.currentScaleValue = String(to);
  }

  find() { this.viewer?.app.findBar?.open(); }

  async outline(): Promise<OutlineItem[]> {
    const app = this.viewer?.app, doc = app?.pdfDocument;
    if (!app || !doc) return [];
    type Node = Awaited<ReturnType<typeof doc.getOutline>>[number];
    const pageOf = async (dest: Node['dest']) => {
      try {
        const explicit = typeof dest === 'string' ? await doc.getDestination(dest) : dest;
        const target: unknown = explicit?.[0];
        if (typeof target === 'number') return target + 1;
        return target && typeof target === 'object' ? await doc.getPageIndex(target as Parameters<typeof doc.getPageIndex>[0]) + 1 : undefined;
      } catch { return undefined; }
    };
    const build = (nodes: Node[]): Promise<OutlineItem[]> => Promise.all(nodes.filter(node => node.dest || node.items.length).map(async node => {
      const items = await build(node.items);
      return { title: squash(node.title), page: node.dest ? await pageOf(node.dest) : items[0]?.page, items,
        open: () => { if (node.dest) void app.pdfLinkService.goToDestination(node.dest); else items[0]?.open(); } };
    }));
    return build(await doc.getOutline() ?? []);
  }
}
