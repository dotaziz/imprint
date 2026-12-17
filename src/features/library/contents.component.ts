import {
  afterNextRender, ChangeDetectionStrategy, Component, computed, DestroyRef, effect, ElementRef, inject, Injector, input, model, output, signal,
  TemplateRef, untracked, viewChild, ViewContainerRef,
} from '@angular/core';
import type { OverlayRef } from '@angular/cdk/overlay';
import { TemplatePortal } from '@angular/cdk/portal';
import { LucideBookmark, LucideChevronRight, LucideMessageSquareText, LucideUndo2 } from '@lucide/angular';
import type { DocumentAnnotation, LibraryMark } from '../../../shared/library';
import type { PassageThread } from '../../../shared/canvas';
import { UiBadgeComponent } from '../../components/ui/badge.component';
import { UiButtonComponent } from '../../components/ui/button.component';
import { UiImprintLoaderComponent } from '../../components/ui/imprint-mark.component';
import { connectedOverlay, connectedPositions, flag, Presence, type Side } from '../../components/ui/overlay';
import { UiSegmentedControlComponent, type SegmentedOption } from '../../components/ui/segmented-control.component';
import type { OutlineItem } from './surface';

type Tab = 'contents' | 'bookmarks' | 'stops';
type Row = { item: OutlineItem; key: string; depth: number };

const excerpt = (text: string, max = 64) => text.length > max ? text.slice(0, max - 1).trimEnd() + '…' : text;

function markTime(mark: LibraryMark) {
  const options: Intl.DateTimeFormatOptions = { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' };
  try { return new Date(mark.createdAt).toLocaleString(undefined, { ...options, timeZone: mark.timeZone }); }
  catch { return new Date(mark.createdAt).toLocaleString(undefined, options); }
}
const markPage = ({ anchor, section }: LibraryMark) => anchor.kind === 'epub' ? String(section.toPage) : anchor.kind === 'pdf' && anchor.pageLabel ? anchor.pageLabel : String(anchor.page);

/** The keys of the entries that lead to the last one starting at or before the page. */
function pathTo(items: OutlineItem[], page: number, prefix = ''): string[] {
  let found: string[] = [];
  items.forEach((item, index) => {
    const key = prefix + index;
    if (item.page !== undefined && item.page <= page) found = [key];
    const deeper = pathTo(item.items, page, key + '.');
    if (deeper.length) found = [key, ...deeper];
  });
  return found;
}

function visibleRows(items: OutlineItem[], open: Set<string>, prefix = '', depth = 0): Row[] {
  return items.flatMap((item, index) => {
    const key = prefix + index;
    return [{ item, key, depth }, ...open.has(key) ? visibleRows(item.items, open, key + '.', depth + 1) : []];
  });
}

@Component({
  selector: 'ul[appOutlineList]',
  imports: [LucideChevronRight],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'reader-contents-list' },
  template: `@for (row of rows(); track row.key) {
    <li class="reader-contents-row" [style.--depth]="row.depth">
      @if (row.item.items.length > 0) {
        <button type="button" class="reader-contents-toggle" [attr.aria-expanded]="open().has(row.key)"
          [attr.aria-label]="(open().has(row.key) ? 'Collapse ' : 'Expand ') + row.item.title" (click)="toggle(row.key)"><svg lucideChevronRight [size]="14" /></button>
      } @else {
        <span class="reader-contents-toggle" aria-hidden="true"></span>
      }
      <button type="button" class="reader-contents-item" [attr.aria-current]="row.key === current() ? 'location' : null"
        (click)="picked.emit(row.item)">
        <span class="reader-contents-title">{{ row.item.title }}</span>
        @if (row.item.page !== undefined) { <span class="reader-contents-page">{{ pageLabel()(row.item.page) }}</span> }
      </button>
    </li>
  }`,
})
export class OutlineListComponent {
  readonly appOutlineList = input.required<OutlineItem[]>();
  readonly page = input.required<number>();
  readonly pageLabel = input.required<(page: number) => string>();
  readonly picked = output<OutlineItem>();
  private readonly path = computed(() => pathTo(this.appOutlineList(), this.page()));
  /** Opened once, at the current entry, like React's useState initializer. */
  protected readonly open = signal(new Set<string>());
  protected readonly current = computed(() => this.path().at(-1));
  protected readonly rows = computed(() => visibleRows(this.appOutlineList(), this.open()));
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
  private started = false;

  constructor() {
    effect(() => {
      const path = this.path();
      if (this.started) return;
      this.started = true;
      untracked(() => this.open.set(new Set(path.slice(0, -1))));
    });
    afterNextRender(() => {
      const row = this.host.querySelector<HTMLElement>('[aria-current]'), list = row?.closest<HTMLElement>('.reader-contents-body');
      if (row && list) list.scrollTop = row.offsetTop - list.clientHeight / 2;
    });
  }

  protected toggle(key: string) {
    this.open.update(previous => {
      const next = new Set(previous);
      if (!next.delete(key)) next.add(key);
      return next;
    });
  }
}

/**
 * Contents: a popover of the outline, bookmarks and passage threads, and stops. Opens below `anchor` (the toolbar's
 * Contents button, or the More button when narrow); `[(open)]` controls it.
 */
@Component({
  selector: 'app-reader-contents',
  imports: [UiSegmentedControlComponent, UiImprintLoaderComponent, UiBadgeComponent, UiButtonComponent, OutlineListComponent, LucideBookmark, LucideMessageSquareText, LucideUndo2],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { style: 'display: contents' },
  template: `<ng-template #panel>
    <div #popup class="reader-contents" role="dialog" aria-label="Contents" tabindex="-1" [attr.data-side]="side()"
      [attr.data-open]="flag(presence.open())" [attr.data-closed]="flag(!presence.open())"
      [attr.data-starting-style]="flag(presence.starting())" [attr.data-ending-style]="flag(presence.ending())">
      <app-ui-segmented-control class="reader-contents-tabs" ariaLabel="Show" [value]="tab()" (valueChange)="tab.set($any($event))" [options]="tabs()" />
      <div class="reader-contents-body">
        @switch (tab()) {
          @case ('contents') {
            @if (outline(); as outline) {
              @if (outline.length) { <ul [appOutlineList]="outline" [page]="page()" [pageLabel]="pageLabel()" (picked)="pick(item => item.open(), $event)"></ul> }
              @else { <p class="reader-contents-empty">This file has no contents list.</p> }
            } @else if (outlineFailed()) {
              <p class="reader-contents-empty">The contents could not be read.</p>
            } @else {
              <div class="reader-contents-empty" role="status" aria-label="Reading contents"><app-ui-imprint-loader [size]="32" /></div>
            }
          }
          @case ('bookmarks') {
            @if (bookmarks().length || byPage().length) {
              <ul class="reader-contents-list">
                @for (bookmark of bookmarks(); track bookmark.id) {
                  <li><button type="button" class="reader-contents-item" [title]="bookmark.quote ?? ''" (click)="pick(openBookmark, bookmark)">
                    @if (bookmark.kind === 'comment') { <svg lucideMessageSquareText [size]="15" /> } @else { <svg lucideBookmark [size]="15" /> }
                    <span class="reader-contents-title">{{ bookmark.text ?? 'Bookmark' }}</span>
                    <span class="reader-contents-page">{{ pageLabel()(bookmark.page) }}</span>
                  </button></li>
                }
                @for (thread of byPage(); track thread.id) {
                  <li><button type="button" class="reader-contents-item" [title]="thread.quote" (click)="pick(openThread, thread)">
                    <app-ui-imprint-loader [size]="15" />
                    <span class="reader-contents-title">{{ excerpt(thread.quote) }}</span>
                    @if (thread.messageCount > 1) { <span appUiBadge>{{ thread.messageCount }}</span> }
                    <span class="reader-contents-page">{{ pageLabel()(thread.page) }}</span>
                  </button></li>
                }
              </ul>
            } @else { <p class="reader-contents-empty">No bookmarks yet.</p> }
          }
          @case ('stops') {
            @if (marks().length) {
              <ul class="reader-contents-list">
                @for (mark of marks(); track mark.id) {
                  <li><button type="button" class="reader-contents-item" (click)="pick(openMark, mark)">
                    <span class="reader-contents-title">{{ markTime(mark) }}</span>
                    @if (mark.kind === 'reread') { <span appUiBadge>Re-read</span> }
                    <span class="reader-contents-page">{{ markPage(mark) }}</span>
                  </button></li>
                }
              </ul>
            } @else { <p class="reader-contents-empty">No stops yet.</p> }
          }
        }
      </div>
      @if (tab() === 'stops' && marks().length > 0) {
        <div class="reader-contents-foot">
          <button appUiButton variant="ghost" size="sm" (click)="undo.emit(marks()[0])"><svg lucideUndo2 [size]="15" />Undo latest stop</button>
        </div>
      }
    </div>
  </ng-template>`,
})
export class ContentsComponent {
  readonly open = model(false);
  /** The element it opens beside: the Contents button, or the More button when narrow. */
  readonly anchor = input<HTMLElement | null>();
  readonly loadOutline = input<() => Promise<OutlineItem[]>>();
  readonly page = input.required<number>();
  readonly pageLabel = input.required<(page: number) => string>();
  readonly bookmarks = input.required<DocumentAnnotation[]>();
  readonly threads = input.required<PassageThread[]>();
  readonly marks = input.required<LibraryMark[]>();
  readonly bookmark = output<DocumentAnnotation>();
  readonly thread = output<PassageThread>();
  readonly mark = output<LibraryMark>();
  readonly undo = output<LibraryMark>();

  protected readonly flag = flag;
  protected readonly excerpt = excerpt;
  protected readonly markTime = markTime;
  protected readonly markPage = markPage;
  protected readonly presence = new Presence();
  protected readonly side = signal<Side>('bottom');
  protected readonly tab = signal<Tab>('bookmarks');
  protected readonly outline = signal<OutlineItem[] | null>(null);
  protected readonly outlineFailed = signal(false);
  protected readonly tabs = computed<SegmentedOption<Tab>[]>(() => [
    ...this.loadOutline() ? [{ value: 'contents' as const, label: 'Contents' }] : [], { value: 'bookmarks', label: 'Bookmarks' }, { value: 'stops', label: 'Stops' },
  ]);
  protected readonly byPage = computed(() => [...this.threads()].sort((a, b) => a.page - b.page));

  private readonly panel = viewChild.required<TemplateRef<unknown>>('panel');
  private readonly popup = viewChild<ElementRef<HTMLElement>>('popup');
  private readonly injector = inject(Injector);
  private readonly viewContainer = inject(ViewContainerRef);
  private overlay: OverlayRef | null = null;
  private returnFocus: HTMLElement | null = null;
  private origin: HTMLElement | null = null;
  private tabChosen = false;

  constructor() {
    effect(() => {
      // The first tab is Contents when the file can have one, as React's useState initializer.
      const load = this.loadOutline();
      if (!this.tabChosen) { this.tabChosen = true; untracked(() => this.tab.set(load ? 'contents' : 'bookmarks')); }
    });
    effect(() => {
      const open = this.open(), anchor = this.anchor();
      untracked(() => open && anchor ? this.show(anchor) : this.hide());
    });
    effect(onCleanup => {
      const load = this.loadOutline();
      if (!this.open() || !load || this.outline()) return;
      let live = true;
      untracked(() => this.outlineFailed.set(false));
      load().then(items => { if (live) this.outline.set(items); }).catch(error => {
        console.warn('Contents could not be read.', error);
        if (live) this.outlineFailed.set(true);
      });
      onCleanup(() => { live = false; });
    });
    inject(DestroyRef).onDestroy(() => this.overlay?.dispose());
  }

  protected readonly openBookmark = (bookmark: DocumentAnnotation) => this.bookmark.emit(bookmark);
  protected readonly openThread = (thread: PassageThread) => this.thread.emit(thread);
  protected readonly openMark = (mark: LibraryMark) => this.mark.emit(mark);

  protected pick<T>(go: (value: T) => void, value: T) {
    this.open.set(false);
    go(value);
  }

  private show(anchor: HTMLElement) {
    if (this.overlay && this.origin !== anchor) { this.overlay.dispose(); this.overlay = null; }
    if (this.overlay?.hasAttached() && !this.presence.ending()) return;
    this.origin = anchor;
    this.returnFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    if (!this.overlay) {
      this.overlay = connectedOverlay(this.injector, anchor, connectedPositions('bottom', 'end', 6), 'ui-menu-positioner', side => this.side.set(side));
      this.overlay.keydownEvents().subscribe(event => {
        if (event.key !== 'Escape') return;
        event.preventDefault();
        this.open.set(false);
      });
      this.overlay.outsidePointerEvents().subscribe(event => {
        if (!this.anchor()?.contains(event.target as Node)) this.open.set(false);
      });
    }
    if (this.overlay.hasAttached()) this.overlay.detach();
    this.overlay.hostElement.style.setProperty('--available-height', `${Math.max(120, window.innerHeight - 16)}px`);
    this.overlay.attach(new TemplatePortal(this.panel(), this.viewContainer));
    this.presence.enter();
    requestAnimationFrame(() => this.popup()?.nativeElement.focus({ preventScroll: true }));
  }

  private hide() {
    if (!this.overlay?.hasAttached()) return;
    const popup = this.popup()?.nativeElement, hadFocus = !!popup?.contains(document.activeElement);
    this.presence.leave(() => [this.popup()?.nativeElement], () => this.overlay?.detach());
    if (hadFocus && this.returnFocus?.isConnected) this.returnFocus.focus({ preventScroll: true });
  }
}
