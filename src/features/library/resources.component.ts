import { booleanAttribute, ChangeDetectionStrategy, Component, computed, effect, inject, input, output, signal, untracked } from '@angular/core';
import { NgTemplateOutlet } from '@angular/common';
import { LucideExternalLink, LucideFileText, LucideFolderInput, LucideEllipsis, LucidePencil, LucidePlus, LucideRotateCcw, LucideTrash2 } from '@lucide/angular';
import { UNSORTED_AREA_ID, type LibraryDocument, type LibraryMark } from '../../../shared/library';
import { errorText } from '../../lib/api';
import { displayTitle } from '../../lib/titles';
import { AppLinkComponent } from '../../components/app-link.component';
import { ToastStore } from '../../components/ui/toast.store';
import { UiAlertComponent } from '../../components/ui/alert.component';
import { UiButtonComponent } from '../../components/ui/button.component';
import { UiCardDirective } from '../../components/ui/card.directive';
import { UiProgressComponent } from '../../components/ui/progress.component';
import { UiReadingLineComponent } from '../../components/ui/reading-line.component';
import { UI_MENU } from '../../components/ui/menu.component';
import { coverUrl, currentDocument, dayLabel, lastOpened, readingProgress, sectionsRead } from '../workspace/progress';
import { DeleteDialogComponent } from './delete-dialog.component';
import type { DocumentPickerLike } from './document-picker';
import { LibraryStore, type PendingUpload } from './library.store';
import { NameDialogComponent } from './name-dialog.component';
import { recallPath, resourcePath } from './paths';

type Row = { id: string; title: string; createdAt: string; document?: LibraryDocument; upload?: PendingUpload };

const openRecall = new Set(['pending', 'generating', 'ready', 'failed']);

/** RecallLink: the latest stop whose questions are pending, ready or failed. */
function recallLink(library: LibraryStore, document: LibraryDocument) {
  const pending = library.details()[document.id]?.marks.filter(mark => openRecall.has(mark.recall)).at(-1);
  if (!pending) return null;
  const label = pending.recall === 'ready' ? 'Questions ready' : pending.recall === 'failed' ? 'Questions failed' : 'Preparing questions';
  return { label, path: recallPath(document.courseId ?? UNSORTED_AREA_ID, pending.id) };
}

/** Meta: progress, sections read, due questions and when it was last opened. */
function meta(document: LibraryDocument, marks: LibraryMark[] | undefined) {
  return { sections: sectionsRead(marks), opened: dayLabel(lastOpened(document, marks)) };
}

/** Shown for scans only: a book with a few blank or picture pages is read quietly. */
function scanProgress(document: LibraryDocument | undefined) {
  const scan = document?.scan;
  return document && scan && scan.read < scan.pages && scan.pages * 5 >= document.pageCount ? scan : null;
}

const seenKey = (id: string) => 'imprint:reading-seen:' + id;

@Component({
  selector: 'button[appAddResources]',
  imports: [LucidePlus],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { type: 'button', class: 'resource-drop', '(click)': 'appAddResources().pick()' },
  template: `<svg lucidePlus [size]="18" aria-hidden="true" />{{ label() }}`,
})
export class AddResourcesComponent {
  readonly appAddResources = input.required<DocumentPickerLike>();
  readonly label = input('Add a book or notes');
}

/** Cover: the document's cover image, or its title (large) or a file icon. */
@Component({
  selector: 'span[appCover]',
  imports: [LucideFileText],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    class: 'resource-cover', 'aria-hidden': 'true',
    '[attr.data-large]': 'large() ? "true" : null',
    '[attr.data-image]': 'image() ? "" : null',
    '[attr.data-failed]': '!image() && failed() ? "true" : null',
  },
  template: `@if (image(); as src) {
      <img [src]="src" alt="" loading="lazy" (error)="broken.set(true)" />
    } @else if (large() && document()) {
      <span class="resource-cover-title">{{ title() }}</span>
    } @else {
      <svg lucideFileText [size]="large() ? 24 : 16" />
    }`,
})
export class CoverComponent {
  readonly document = input<LibraryDocument>();
  readonly large = input(false, { transform: booleanAttribute });
  readonly failed = input(false, { transform: booleanAttribute });
  protected readonly broken = signal(false);
  protected readonly image = computed(() => {
    const document = this.document();
    const src = document && document.status === 'ready' ? coverUrl(document) : undefined;
    return src && !this.broken() ? src : undefined;
  });
  protected readonly title = computed(() => displayTitle(this.document()?.title ?? ''));
}

/** The row/current-resource "More" menu items: rename, move (when offered) and remove. */
@Component({
  selector: 'app-resource-menu',
  imports: [UiButtonComponent, ...UI_MENU, LucideEllipsis, LucideExternalLink, LucidePencil, LucideFolderInput, LucideTrash2],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { style: 'display: contents' },
  template: `<button appUiButton variant="icon" size="icon" [attr.aria-label]="'More for ' + title()" [appUiMenuTrigger]="menu"><svg lucideEllipsis [size]="16" /></button>
    <ng-template #menu>
      <app-ui-menu side="bottom" align="end">
        <button appUiMenuItem (click)="rename.emit()"><svg lucidePencil [size]="16" />Rename…</button>
        @if (canMove()) { <button appUiMenuItem (click)="move.emit()"><svg lucideFolderInput [size]="16" />Move to…</button> }
        @if (source(); as source) { <button appUiMenuItem (click)="openSource(source)"><svg lucideExternalLink [size]="16" />Open web page</button> }
        <app-ui-menu-separator />
        <button appUiMenuItem class="resource-menu-danger" (click)="remove.emit()"><svg lucideTrash2 [size]="16" />Remove…</button>
      </app-ui-menu>
    </ng-template>`,
})
export class ResourceMenuComponent {
  readonly title = input.required<string>();
  readonly canMove = input(false, { transform: booleanAttribute });
  /** The web page this was saved from. */
  readonly source = input<string>();
  protected openSource(url: string) { window.open(url, '_blank', 'noopener'); }
  readonly rename = output<void>();
  readonly move = output<void>();
  readonly remove = output<void>();
}

@Component({
  selector: 'article[appCurrentResource]',
  imports: [AppLinkComponent, CoverComponent, UiReadingLineComponent, ResourceMenuComponent, NameDialogComponent, DeleteDialogComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'resource-current', 'aria-labelledby': 'resource-current-title' },
  template: `<a [appLink]="path()" class="resource-current-cover" tabindex="-1" aria-hidden="true"><span appCover [document]="document()" large></span></a>
    <div class="resource-current-copy">
      <h2 id="resource-current-title">{{ title() }}</h2>
      <app-ui-reading-line [value]="progress().value" [max]="progress().max" [label]="'Read of ' + title()" [valueText]="progress().text" [from]="from()" />
      <p class="resource-meta">
        <span class="resource-meta-place">{{ progress().text }}</span>
        @if (meta().sections > 0) { <span>{{ meta().sections }} {{ meta().sections === 1 ? 'section' : 'sections' }} read</span> }
        @if (meta().opened) { <span>{{ meta().opened }}</span> }
      </p>
      @if (scan(); as scan) {
        <p class="resource-scan" [attr.role]="scan.error ? 'alert' : 'status'">
          {{ scan.error || 'Reading scanned pages, ' + scan.read + ' of ' + scan.pages }}
          @if (scan.error) { <button appUiButton variant="outline" size="sm" (click)="retryScan()">Try again</button> }
        </p>
      }
    </div>
    <div class="resource-current-actions">
      <a [appLink]="path()" variant="primary" size="lg" aria-keyshortcuts="C">{{ progress().started ? 'Continue' : 'Open' }}</a>
      @if (recall(); as recall) { <a [appLink]="recall.path" variant="ghost" size="sm">{{ recall.label }}</a> }
      <app-resource-menu [title]="title()" [source]="document().sourceUrl" canMove (rename)="renaming.set(true)" (move)="move.emit(document())" (remove)="deleting.set(true)" />
    </div>
    <app-name-dialog [(open)]="renaming" heading="Rename" label="Title" [initial]="document().title" action="Save" [submit]="rename" />
    <app-delete-dialog [(open)]="deleting" [title]="title()" [confirm]="remove" />`,
})
export class CurrentResourceComponent {
  readonly document = input.required<LibraryDocument>();
  readonly due = input(0);
  readonly move = output<LibraryDocument>();
  private readonly library = inject(LibraryStore);
  private readonly toasts = inject(ToastStore);
  protected readonly renaming = signal(false);
  protected readonly deleting = signal(false);
  private readonly marks = computed(() => this.library.details()[this.document().id]?.marks);
  protected readonly progress = computed(() => readingProgress(this.document(), this.marks()));
  protected readonly meta = computed(() => meta(this.document(), this.marks()));
  protected readonly title = computed(() => displayTitle(this.document().title));
  protected readonly path = computed(() => resourcePath(this.document()));
  protected readonly recall = computed(() => recallLink(this.library, this.document()));
  /** useFillFrom: the position this resource last showed here, when it has moved on since; the line fills from it once. */
  protected readonly from = signal<number | undefined>(undefined);
  private fromRead = false;
  protected readonly scan = computed(() => scanProgress(this.document()));
  protected readonly rename = (title: string) => this.library.renameDocument(this.document().id, title);
  protected readonly remove = (keepItems: boolean) => this.library.removeDocument(this.document().id, keepItems);

  protected async retryScan() {
    try { await this.library.retryScan(this.document().id); } catch (failure) { this.toasts.show(errorText(failure)); }
  }

  constructor() {
    effect(() => {
      const id = this.document().id, value = this.progress().value;
      if (!this.fromRead) {
        this.fromRead = true;
        const seen = Number(sessionStorage.getItem(seenKey(id)));
        untracked(() => this.from.set(value !== null && Number.isFinite(seen) && seen > 0 && seen < value ? seen : undefined));
      }
      if (value !== null) sessionStorage.setItem(seenKey(id), String(value));
    });
  }
}

@Component({
  selector: 'li[appResourceRow]',
  imports: [
    AppLinkComponent, CoverComponent, NgTemplateOutlet, UiAlertComponent, UiButtonComponent, UiProgressComponent, UiReadingLineComponent, ResourceMenuComponent,
    NameDialogComponent, DeleteDialogComponent, LucideRotateCcw, LucideFolderInput,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'resource-row', '[attr.data-state]': 'failed() ? "failed" : uploading() || extracting() ? "busy" : "ready"' },
  template: `<ng-template #body>
      <span appCover [document]="ready() ? row().document : undefined" [failed]="!!failed()"></span>
      <span class="resource-row-copy">
        <strong>{{ title() }}</strong>
        @if (ready() && progress(); as progress) {
          <app-ui-reading-line size="thin" [value]="progress.value" [max]="progress.max" [label]="'Read of ' + title()" [valueText]="progress.text" />
          <p class="resource-meta">
            <span class="resource-meta-place">{{ progress.text }}</span>
            @if (meta(); as meta) {
              @if (meta.sections > 0) { <span>{{ meta.sections }} {{ meta.sections === 1 ? 'section' : 'sections' }} read</span> }
              @if (meta.opened) { <span>{{ meta.opened }}</span> }
            }
          </p>
        } @else {
          <span class="resource-meta">{{ status() }}</span>
        }
      </span>
    </ng-template>
    @if (ready()) {
      <a [appLink]="path()" class="resource-row-main"><ng-container [ngTemplateOutlet]="body" /></a>
    } @else {
      <div class="resource-row-main"><ng-container [ngTemplateOutlet]="body" /></div>
    }
    <div class="resource-row-actions">
      @if (failed()) {
        <button appUiButton variant="outline" size="sm" [loading]="busy()" (click)="retry()"><svg lucideRotateCcw [size]="14" />Retry</button>
        <button appUiButton variant="ghost" size="sm" [disabled]="busy()" (click)="removeRow()">Remove</button>
      } @else if (row().document; as document) {
        @if (recall(); as recall) { <a [appLink]="recall.path" variant="ghost" size="sm">{{ recall.label }}</a> }
        @if (tray() && !uploading()) {
          <button appUiButton variant="outline" size="sm" (click)="move.emit(document)"><svg lucideFolderInput [size]="14" />Move to…</button>
        }
        <app-resource-menu [title]="title()" [source]="document.sourceUrl" [canMove]="!tray()" (rename)="renaming.set(true)" (move)="move.emit(document)" (remove)="deleting.set(true)" />
      }
    </div>
    @if (uploading() || extracting()) {
      <app-ui-progress class="resource-row-note" [label]="'Importing ' + title()"
        [value]="uploading() || !row().document?.pageCount ? null : row().document!.extractedPages" [max]="row().document?.pageCount || 100" />
    }
    @if (scan(); as scan) {
      <p class="resource-row-note resource-scan" [attr.role]="scan.error ? 'alert' : 'status'">
        {{ scan.error || 'Reading scanned pages, ' + scan.read + ' of ' + scan.pages }}
        @if (scan.error) { <button appUiButton variant="outline" size="sm" [loading]="busy()" (click)="retryScan()">Try again</button> }
      </p>
    }
    @if (failed() || error()) { <div appUiAlert variant="destructive" class="resource-row-note">{{ error() || failed() }}</div> }
    @if (row().document; as document) {
      <app-name-dialog [(open)]="renaming" heading="Rename" label="Title" [initial]="document.title" action="Save" [submit]="rename" />
      <app-delete-dialog [(open)]="deleting" [title]="title()" [confirm]="remove" />
    }`,
})
export class ResourceRowComponent {
  readonly row = input.required<Row>();
  readonly tray = input(false, { transform: booleanAttribute });
  readonly due = input(0);
  readonly move = output<LibraryDocument>();
  private readonly library = inject(LibraryStore);
  protected readonly renaming = signal(false);
  protected readonly deleting = signal(false);
  protected readonly busy = signal(false);
  protected readonly error = signal('');

  protected readonly failed = computed(() => {
    const { upload, document } = this.row();
    return upload?.error ?? (document?.status === 'failed' ? document.error || 'Import failed.' : undefined);
  });
  protected readonly uploading = computed(() => !!this.row().upload && !this.row().upload!.error);
  protected readonly extracting = computed(() => !this.uploading() && this.row().document?.status === 'extracting');
  protected readonly ready = computed(() => !!this.row().document && !this.failed() && !this.uploading() && !this.extracting());
  private readonly marks = computed(() => { const document = this.row().document; return document && this.library.details()[document.id]?.marks; });
  protected readonly progress = computed(() => { const document = this.row().document; return document && readingProgress(document, this.marks()); });
  protected readonly meta = computed(() => { const document = this.row().document; return document && meta(document, this.marks()); });
  protected readonly title = computed(() => displayTitle(this.row().title));
  protected readonly path = computed(() => this.row().document ? resourcePath(this.row().document!) : '');
  protected readonly recall = computed(() => { const document = this.row().document; return document ? recallLink(this.library, document) : null; });
  protected readonly status = computed(() => {
    const document = this.row().document;
    return this.uploading() ? 'Uploading' : this.extracting() ? `Importing ${document!.extractedPages} of ${document!.pageCount || '…'} pages`
      : this.failed() ? 'Couldn\'t add this file' : '';
  });
  protected readonly scan = computed(() => scanProgress(this.row().document));
  protected readonly rename = (title: string) => this.library.renameDocument(this.row().id, title);
  protected readonly remove = (keepItems: boolean) => this.library.removeDocument(this.row().id, keepItems);

  protected async retry() {
    this.busy.set(true); this.error.set('');
    try { await this.library.retryDocument(this.row().id); } catch (failure) { this.error.set(errorText(failure)); } finally { this.busy.set(false); }
  }
  protected async retryScan() {
    this.busy.set(true); this.error.set('');
    try { await this.library.retryScan(this.row().id); } catch (failure) { this.error.set(errorText(failure)); } finally { this.busy.set(false); }
  }
  protected removeRow() {
    if (this.row().document) { this.deleting.set(true); return; }
    this.library.removeDocument(this.row().id, true).catch(failure => this.error.set(errorText(failure)));
  }
}

/**
 * Resources: `<app-resources [workspaceId]="id" [picker]="picker" (move)="…" [due]="due"> <x slot="empty" /> </app-resources>`;
 * the projected `[slot=empty]` replaces the default "Add a book or notes" button.
 * A workspace shows its current resource first, then the rest; Unsorted (no workspaceId) is a tray where each resource waits for a place.
 */
@Component({
  selector: 'app-resources, div[appResources]',
  imports: [UiAlertComponent, UiCardDirective, AddResourcesComponent, CurrentResourceComponent, ResourceRowComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'resources' },
  template: `@if (picker().error()) { <div appUiAlert variant="destructive" dismissible (dismiss)="picker().setError('')">{{ picker().error() }}</div> }
    @if (current(); as current) { <article appCurrentResource [document]="current" (move)="move.emit($event)"></article> }
    @if (rows().length > 0) {
      <section class="resource-section" [attr.aria-labelledby]="tray() ? null : 'resources-more'" [attr.aria-label]="tray() ? 'Unsorted' : null">
        @if (current()) { <h2 id="resources-more" class="workspace-section-heading">Also here</h2> }
        <div appUiCard><ul class="resource-list">
          @for (row of rows(); track row.id) {
            <li appResourceRow [row]="row" [tray]="tray()" [due]="due()?.get(row.id) ?? 0" (move)="move.emit($event)"></li>
          }
        </ul></div>
      </section>
    }
    @if (!current() && !rows().length) {
      <ng-content select="[slot=empty]">
        @if (tray()) { <button [appAddResources]="picker()" label="Add files"></button> } @else { <button [appAddResources]="picker()"></button> }
      </ng-content>
    }`,
})
export class ResourcesComponent {
  readonly workspaceId = input<string>();
  readonly picker = input.required<DocumentPickerLike>();
  readonly due = input<Map<string, number>>();
  readonly move = output<LibraryDocument>();
  private readonly library = inject(LibraryStore);

  protected readonly tray = computed(() => !this.workspaceId());
  private readonly documents = computed(() => this.library.data()?.documents.filter(document => document.workspaceId === this.workspaceId()) ?? []);
  private readonly marksOf = (id: string) => this.library.details()[id]?.marks;
  private readonly unopened = computed(() => this.documents()
    .filter(document => document.status === 'ready' && !this.library.details()[document.id]).map(document => document.id).join('|'));
  protected readonly current = computed(() => this.tray() ? undefined
    : currentDocument(this.documents().filter(document => !this.library.uploads()[document.id]), this.marksOf));
  protected readonly rows = computed<Row[]>(() => {
    const documents = this.documents(), uploads = this.library.uploads(), current = this.current();
    const pending = Object.values(uploads).filter(upload => upload.workspaceId === this.workspaceId() && !documents.some(document => document.id === upload.id))
      .map(upload => ({ id: upload.id, title: upload.title, createdAt: new Date().toISOString(), upload }));
    const touched = (row: Row) => row.document ? lastOpened(row.document, this.marksOf(row.id)) || row.createdAt : row.createdAt;
    return [
      ...pending,
      ...documents.filter(document => document.id !== current?.id)
        .map(document => ({ id: document.id, title: document.title, createdAt: document.createdAt, document, upload: uploads[document.id] }))
        .sort((a, b) => touched(b).localeCompare(touched(a))),
    ];
  });

  constructor() {
    effect(() => {
      const unopened = this.unopened();
      for (const id of unopened ? unopened.split('|') : []) {
        this.library.openDocument(id).catch(failure => console.warn('Resource details could not be loaded.', failure));
      }
    });
  }
}
