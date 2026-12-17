import { ChangeDetectionStrategy, Component, computed, DestroyRef, effect, inject, input, signal, untracked } from '@angular/core';
import { LucideArrowLeft, LucideCheck, LucideFileText, LucideFolder, LucideHistory, LucideMessageCircle, LucidePencil, LucideRotateCcw } from '@lucide/angular';
import type { PersonalizationDocument, PersonalizationRead, PersonalizationRevision, PersonalizationView } from '../shared/personalization';
import { UiButtonComponent } from './components/ui/button.component';
import { UiCardDirective } from './components/ui/card.directive';
import { UiDialogComponent, UiDialogTitleDirective } from './components/ui/dialog.component';
import { UiTextareaDirective } from './components/ui/input.directive';
import { learningApi, learningError } from './learning-api';
import { MarkdownComponent } from './markdown.component';

function date(value: string) {
  return new Date(value).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
}
function author(actor: PersonalizationDocument['actor']) {
  return actor === 'user' ? 'you' : actor === 'imprint' ? 'Imprint' : actor === 'migration' ? 'imported notes' : 'a file edit';
}
type Refresh = () => Promise<void>;
type Discuss = (text: string) => void;

@Component({
  selector: 'app-personalization-card',
  imports: [UiButtonComponent, UiCardDirective, UiDialogComponent, UiDialogTitleDirective, UiTextareaDirective, MarkdownComponent,
    LucideCheck, LucideHistory, LucideMessageCircle, LucidePencil, LucideRotateCcw],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { style: 'display: contents' },
  template: `<section appUiCard class="settings-form personalization-card">
    <div class="card-heading"><h3>{{ title() }}</h3></div>
    @if (editing()) {
      <label>{{ title() }}<textarea appUiTextarea rows="10" maxlength="12000" [value]="content()" (input)="content.set($any($event.target).value)"></textarea></label>
      <div class="personalization-actions"><button appUiButton variant="primary" [loading]="busy()" (click)="save()"><svg lucideCheck [size]="14" />Save notes</button><button appUiButton variant="ghost" [disabled]="busy()" (click)="editing.set(false); error.set('')">Cancel</button></div>
    } @else {
      <div class="personalization-content">@if (document().content) { <app-markdown [source]="document().content" /> } @else { <p class="memory-description">Imprint will build these notes with you as you talk.</p> }</div>
      <div class="personalization-actions"><button appUiButton variant="outline" (click)="discuss()('Let’s review and update ' + title().toLowerCase() + ' in ' + document().path + '. ')"><svg lucideMessageCircle [size]="14" />Discuss with Imprint</button>
        <button appUiButton variant="ghost" (click)="edit()"><svg lucidePencil [size]="14" />Edit</button>
        <button appUiButton variant="ghost" (click)="openHistory()"><svg lucideHistory [size]="14" />History</button></div>
    }
    <small class="personalization-updated">Updated {{ date(document().updatedAt) }} · {{ author(document().actor) }}</small>
    @if (error() && !historyOpen()) { <p class="inline-error" role="alert">{{ error() }}</p> }@if (status()) { <p class="status-line" role="status">{{ status() }}</p> }
    <app-ui-dialog [(open)]="historyOpen" panelClass="personalization-history">
      <h2 appUiDialogTitle>{{ title() }} history</h2>
      @if (historyLoading()) { <p role="status">Loading versions…</p> }
      @else if (revisions().length) {
        <div class="personalization-history-body">
          <div class="personalization-revisions" aria-label="Saved versions">@for (item of revisions(); track item.revision) {
            <button appUiButton [variant]="selectedRevision() === item.revision ? 'secondary' : 'ghost'" [attr.aria-pressed]="selectedRevision() === item.revision" (click)="selectedRevision.set(item.revision)"><span>{{ date(item.updatedAt) }}<small>{{ author(item.actor) }} · version {{ item.revision }}{{ item.deleted ? ' · deleted' : '' }}</small></span></button>
          }</div>
          @if (revision(); as current) {
            <div class="personalization-revision"><app-markdown [source]="current.deleted ? 'This file was deleted in this version.' : current.content || 'No notes in this version.'" /><button appUiButton variant="outline" [loading]="busy()" [disabled]="current.deleted || current.hash === document().hash" (click)="restore()"><svg lucideRotateCcw [size]="14" />Restore this version</button></div>
          }
        </div>
      } @else { <p>No earlier versions yet.</p> }
      @if (error()) { <p class="inline-error" role="alert">{{ error() }}</p> }
    </app-ui-dialog>
  </section>`,
})
export class PersonalizationCardComponent {
  readonly document = input.required<PersonalizationDocument>();
  readonly title = input.required<string>();
  readonly refresh = input.required<Refresh>();
  readonly discuss = input.required<Discuss>();
  protected readonly date = date;
  protected readonly author = author;
  protected readonly editing = signal(false);
  protected readonly content = signal('');
  private expectedHash = '';
  protected readonly busy = signal(false);
  protected readonly error = signal('');
  protected readonly status = signal('');
  protected readonly historyOpen = signal(false);
  protected readonly historyLoading = signal(false);
  protected readonly revisions = signal<PersonalizationRevision[]>([]);
  protected readonly selectedRevision = signal<number | null>(null);
  protected readonly revision = computed(() => this.revisions().find(item => item.revision === this.selectedRevision()));

  protected edit() {
    this.content.set(this.document().content); this.expectedHash = this.document().hash;
    this.editing.set(true); this.error.set(''); this.status.set('');
  }

  protected async save() {
    if (this.busy()) return;
    this.busy.set(true); this.error.set(''); this.status.set('');
    try {
      await learningApi('/personalization/file', { path: this.document().path, content: this.content(), expectedHash: this.expectedHash }, 'PUT');
      await this.refresh()(); this.editing.set(false); this.status.set('Saved');
    } catch (failure) { this.error.set(learningError(failure)); } finally { this.busy.set(false); }
  }

  protected async openHistory() {
    this.historyOpen.set(true); this.historyLoading.set(true); this.error.set(''); this.revisions.set([]); this.selectedRevision.set(null);
    try {
      const result = await learningApi<{ revisions: PersonalizationRevision[] }>('/personalization/history?path=' + encodeURIComponent(this.document().path));
      this.revisions.set(result.revisions); this.selectedRevision.set(result.revisions[0]?.revision ?? null);
    } catch (failure) { this.error.set(learningError(failure)); } finally { this.historyLoading.set(false); }
  }

  protected async restore() {
    const revision = this.revision();
    if (!revision || this.busy()) return;
    this.busy.set(true); this.error.set(''); this.status.set('');
    try {
      await learningApi('/personalization/restore', { path: this.document().path, revision: revision.revision, expectedHash: this.document().hash });
      await this.refresh()(); this.historyOpen.set(false); this.editing.set(false); this.status.set('Restored');
    } catch (failure) { this.error.set(learningError(failure)); } finally { this.busy.set(false); }
  }
}

@Component({
  selector: 'app-personalization-memories',
  imports: [UiButtonComponent, UiCardDirective, MarkdownComponent, LucideArrowLeft, LucideFileText, LucideFolder, LucideMessageCircle],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { style: 'display: contents' },
  template: `<section appUiCard class="settings-form personalization-card personalization-memories"><div class="card-heading"><h3>Learning memories</h3><button appUiButton variant="ghost" [attr.aria-expanded]="open()" aria-controls="personalization-memory-browser" (click)="toggle()">{{ open() ? 'Hide memories' : 'Browse memories' }}</button></div>
    @if (open()) {
      <div id="personalization-memory-browser"><div class="memory-directory"><svg lucideFolder [size]="14" /><span>{{ directory() }}</span>@if (directory() !== 'memories/') { <button appUiButton variant="ghost" size="sm" (click)="browse(parentDirectory())"><svg lucideArrowLeft [size]="13" />Up</button> }</div>
        <div class="memory-file-list">@for (folder of folders(); track folder) { <button appUiButton variant="ghost" (click)="browse(folder)"><svg lucideFolder [size]="14" />{{ folder.slice(directory().length) }}</button> }
          @for (item of ownFiles(); track item.path) { <button appUiButton [variant]="selected()?.path === item.path ? 'secondary' : 'ghost'" [attr.aria-pressed]="selected()?.path === item.path" (click)="read(item.path)"><svg lucideFileText [size]="14" />{{ item.path.slice(directory().length) }}</button> }</div>
        @if (!files().length) { <p class="memory-description">No memories here yet</p> }
        @if (loading()) { <p role="status">Opening memory…</p> }@if (error()) { <p class="inline-error" role="alert">{{ error() }}</p> }
        @if (selected(); as note) {
          <div class="memory-file-view"><h3>{{ note.path.slice(directory().length) }}</h3><app-markdown [source]="note.content" />@if (note.truncated) { <p class="memory-description">Showing the first part of this note. Ask Imprint to read more.</p> }<button appUiButton variant="outline" (click)="discuss()('Let’s review the learning memory at ' + note.path + '. ')"><svg lucideMessageCircle [size]="14" />Discuss with Imprint</button></div>
        }
      </div>
    }
  </section>`,
})
export class PersonalizationMemoriesComponent {
  readonly data = input.required<PersonalizationView>();
  readonly discuss = input.required<Discuss>();
  readonly refresh = input.required<Refresh>();
  protected readonly open = signal(false);
  protected readonly directory = signal('memories/');
  protected readonly selected = signal<PersonalizationRead | null>(null);
  protected readonly loading = signal(false);
  protected readonly error = signal('');
  private request = 0;
  protected readonly files = computed(() => this.data().files.filter(item => item.path.startsWith(this.directory())));
  protected readonly ownFiles = computed(() => this.files().filter(item => !item.path.slice(this.directory().length).includes('/')));
  protected readonly folders = computed(() => {
    const directory = this.directory();
    return [...new Set(this.files().map(item => item.path.slice(directory.length)).filter(path => path.includes('/')).map(path => directory + path.split('/')[0] + '/'))].sort();
  });
  protected readonly parentDirectory = computed(() => this.directory().slice(0, -1).split('/').slice(0, -1).join('/') + '/');

  constructor() {
    effect(() => {
      const files = this.data().files;
      const current = untracked(this.selected);
      if (!current) return;
      const entry = files.find(item => item.path === current.path);
      if (!entry) this.selected.set(null);
      else if (entry.hash !== current.hash) void this.read(current.path);
    });
    inject(DestroyRef).onDestroy(() => { this.request++; });
  }

  protected toggle() {
    if (!this.open()) void this.refresh()();
    this.open.update(value => !value);
  }

  protected async read(path: string) {
    const sequence = ++this.request;
    this.loading.set(true); this.error.set(''); this.selected.set(null);
    try {
      const result = await learningApi<PersonalizationRead>('/personalization/file?path=' + encodeURIComponent(path) + '&limit=64000');
      if (sequence === this.request) this.selected.set(result);
    } catch (failure) { if (sequence === this.request) this.error.set(learningError(failure)); } finally { if (sequence === this.request) this.loading.set(false); }
  }

  protected browse(path: string) {
    this.request++; this.directory.set(path); this.selected.set(null); this.loading.set(false); this.error.set('');
  }
}

/** PersonalizationDocuments: the tutor and learner notes. */
@Component({
  selector: 'app-personalization-documents',
  imports: [PersonalizationCardComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { style: 'display: contents' },
  template: `<app-personalization-card [document]="data().tutor" title="Your tutor" [refresh]="refresh()" [discuss]="discuss()" />
    <app-personalization-card [document]="data().user" title="About you" [refresh]="refresh()" [discuss]="discuss()" />`,
})
export class PersonalizationDocumentsComponent {
  readonly data = input.required<PersonalizationView>();
  readonly refresh = input.required<Refresh>();
  readonly discuss = input.required<Discuss>();
}

/** `<app-personalization-settings [data]="…" [refresh]="…" [discuss]="…" [memoryRevision]="…" />` (Settings → Notes). */
@Component({
  selector: 'app-personalization-settings',
  imports: [UiButtonComponent, PersonalizationDocumentsComponent, PersonalizationMemoriesComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { style: 'display: contents' },
  template: `<div class="personalization-settings"><app-personalization-documents [data]="data()" [refresh]="refresh()" [discuss]="discuss()" />
    @if (workspace(); as files) { <app-personalization-memories [data]="files" [discuss]="discuss()" [refresh]="refreshWorkspace" /> }
    @else { <p class="memory-description" [attr.role]="filesError() ? null : 'status'">{{ filesError() || 'Loading learning memories…' }}</p> }
    @if (workspace() && filesError()) { <p class="inline-error" role="alert">{{ filesError() }}</p> }
    <div class="personalization-revisit"><button appUiButton variant="ghost" [loading]="busy()" (click)="revisit()">Revisit setup with Imprint</button>@if (error()) { <p class="inline-error" role="alert">{{ error() }}</p> }</div>
  </div>`,
})
export class PersonalizationSettingsComponent {
  readonly data = input.required<PersonalizationView>();
  readonly refresh = input.required<Refresh>();
  readonly discuss = input.required<Discuss>();
  readonly memoryRevision = input('');
  protected readonly busy = signal(false);
  protected readonly error = signal('');
  protected readonly workspace = signal<PersonalizationView | null>(null);
  protected readonly filesError = signal('');
  private request = 0;
  protected readonly refreshWorkspace = async () => {
    const sequence = ++this.request;
    try {
      const next = await learningApi<PersonalizationView>('/personalization');
      if (sequence === this.request) { this.workspace.set(next); this.filesError.set(''); }
    } catch (failure) { if (sequence === this.request) this.filesError.set(learningError(failure)); }
  };

  constructor() {
    effect(onCleanup => {
      const data = this.data();
      [data.user.hash, data.user.revision, data.tutor.hash, data.tutor.revision, this.memoryRevision()].join();
      void untracked(this.refreshWorkspace);
      const focus = () => void this.refreshWorkspace();
      window.addEventListener('focus', focus);
      onCleanup(() => { this.request++; window.removeEventListener('focus', focus); });
    });
  }

  protected async revisit() {
    this.busy.set(true); this.error.set('');
    try { await learningApi('/onboarding/begin', {}); await this.refresh()(); this.discuss()(''); }
    catch (failure) { this.error.set(learningError(failure)); } finally { this.busy.set(false); }
  }
}

/** OnboardingConversation: shown above the main conversation while setup is new. */
@Component({
  selector: 'app-onboarding-conversation',
  imports: [UiButtonComponent, UiCardDirective, PersonalizationDocumentsComponent, LucideCheck],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { style: 'display: contents' },
  template: `@if (data().onboarding.status === 'new') {
    <section appUiCard class="onboarding-conversation" aria-label="Getting to know you"><div class="onboarding-intro"><strong>Make Imprint your tutor</strong>
      <div class="onboarding-actions">@if (hasAnswer()) { <button appUiButton variant="ghost" size="sm" [attr.aria-expanded]="review()" aria-controls="onboarding-recap" (click)="review.update(toggle)">{{ review() ? 'Hide notes' : 'Review setup' }}</button> }<button appUiButton variant="ghost" size="sm" [disabled]="busy() || disabled()" (click)="decide('skip')">Skip for now</button>
        @if (hasAnswer()) { <button appUiButton variant="outline" size="sm" [loading]="busy()" [disabled]="disabled()" (click)="decide('complete')"><svg lucideCheck [size]="13" />Finish setup</button> }</div></div>
      @if (review()) { <div id="onboarding-recap" class="onboarding-recap"><app-personalization-documents [data]="data()" [refresh]="refresh()" [discuss]="discuss()" /></div> }
      @if (error()) { <p class="inline-error" role="alert">{{ error() }}</p> }
    </section>
  }`,
})
export class OnboardingConversationComponent {
  readonly data = input.required<PersonalizationView>();
  readonly refresh = input.required<Refresh>();
  readonly discuss = input.required<Discuss>();
  readonly hasAnswer = input(false);
  readonly disabled = input(false);
  protected readonly review = signal(false);
  protected readonly busy = signal(false);
  protected readonly error = signal('');
  protected readonly toggle = (value: boolean) => !value;

  constructor() {
    effect(() => { if (this.data().onboarding.status !== 'new') this.review.set(false); });
  }

  protected async decide(action: 'skip' | 'complete') {
    this.busy.set(true); this.error.set('');
    const data = this.data();
    try {
      await learningApi('/onboarding/' + action, action === 'complete' ? { expectedUserHash: data.user.hash, expectedTutorHash: data.tutor.hash } : {});
      await this.refresh()();
    } catch (failure) { this.error.set(learningError(failure)); } finally { this.busy.set(false); }
  }
}
