import { afterNextRender, ChangeDetectionStrategy, Component, effect, ElementRef, input, output, signal, untracked, viewChild } from '@angular/core';
import { LucideBookOpen, LucideCircle, LucideDynamicIcon, LucideHighlighter, LucideMessageSquareText, LucideQuote, LucideSearch, type LucideIconInput } from '@lucide/angular';
import type { ConnectionPrompt, IdeaRef, IdeaSummary } from '../../../shared/learnings';
import { errorText } from '../../lib/api';
import { UiAlertComponent } from '../../components/ui/alert.component';
import { UiButtonComponent } from '../../components/ui/button.component';
import { UiDialogComponent, UiDialogContentDirective, UiDialogTitleDirective } from '../../components/ui/dialog.component';
import { UiInputDirective } from '../../components/ui/input.directive';
import { connectionsApi, ideaKey, type Idea } from './connections-api';
import { RelateAnswerComponent } from './relate-answer.component';

export type { Idea } from './connections-api';

const icons: Record<IdeaRef['kind'], LucideIconInput> = {
  learning: LucideBookOpen, point: LucideQuote, annotation: LucideHighlighter, concept: LucideCircle, passage: LucideQuote, thread: LucideMessageSquareText,
};

/** IdeaSearch: find the other idea, as you type. */
@Component({
  selector: 'app-idea-search',
  imports: [UiAlertComponent, UiButtonComponent, UiInputDirective, LucideDynamicIcon, LucideSearch],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { style: 'display: contents' },
  template: `<div class="idea-search">
    <div class="idea-search-field">
      <svg lucideSearch [size]="16" aria-hidden="true" />
      <input #field appUiInput aria-label="Find an idea" placeholder="Find an idea…" [value]="query()" (input)="query.set(field.value)" />
    </div>
    @if (error()) { <div appUiAlert variant="destructive">{{ error() }}</div> }
    @if (results(); as list) {
      @if (list.length) {
        <ul class="idea-results" aria-label="Ideas">
          @for (idea of list; track key(idea)) {
            <li><button appUiButton variant="ghost" class="idea-result" (click)="pick.emit(idea)">
              <svg [lucideIcon]="icons[idea.ref.kind]" [size]="15" aria-hidden="true" /><span>{{ idea.title }}</span>@if (idea.page) { <small>p. {{ idea.page }}</small> }
            </button></li>
          }
        </ul>
      } @else { <p class="idea-none">No matches</p> }
    }
  </div>`,
})
export class IdeaSearchComponent {
  readonly from = input.required<Idea>();
  readonly pick = output<IdeaSummary>();

  protected readonly query = signal('');
  protected readonly results = signal<IdeaSummary[] | null>(null);
  protected readonly error = signal('');
  protected readonly icons = icons;
  protected readonly key = (idea: IdeaSummary) => ideaKey(idea.ref);
  private readonly field = viewChild.required<ElementRef<HTMLInputElement>>('field');

  constructor() {
    afterNextRender(() => this.field().nativeElement.focus());
    effect(onCleanup => {
      const query = this.query().trim(), from = this.from();
      const controller = new AbortController();
      const timer = window.setTimeout(() => {
        connectionsApi.ideas(query, controller.signal)
          .then(list => { this.results.set(list.filter(idea => idea.title && ideaKey(idea.ref) !== ideaKey(from.ref))); this.error.set(''); })
          .catch(failure => { if (!controller.signal.aborted) this.error.set(errorText(failure)); });
      }, 180);
      onCleanup(() => { controller.abort(); window.clearTimeout(timer); });
    });
  }
}

/** ConnectDialog: connect one idea to another: pick the other (unless `to` is given), then answer how they relate. Open while `from` is set. */
@Component({
  selector: 'app-connect-dialog',
  imports: [UiAlertComponent, UiDialogComponent, UiDialogContentDirective, UiDialogTitleDirective, RelateAnswerComponent, IdeaSearchComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { style: 'display: contents' },
  template: `<app-ui-dialog [open]="!!from()" (openChange)="openChange.emit($event)" panelClass="relate-dialog">
    <ng-template appUiDialogContent>
      @if (prompt(); as current) {
        <h2 appUiDialogTitle class="relate-question">{{ current.question }}</h2>
        @for (id of [current.id]; track id) { <app-relate-answer [prompt]="current" [later]="close" (answered)="answered()" /> }
      } @else {
        <h2 appUiDialogTitle>Connect “{{ from()?.title }}”</h2>
        @if (error()) { <div appUiAlert variant="destructive">{{ error() }}</div> }
        @if (!to() && from(); as source) { <app-idea-search [from]="source" (pick)="connect($event.ref)" /> }
        @if (busy()) { <p class="idea-none" role="status">Connecting…</p> }
      }
    </ng-template>
  </app-ui-dialog>`,
})
export class ConnectDialogComponent {
  readonly from = input<Idea | null>(null);
  readonly to = input<Idea>();
  readonly openChange = output<boolean>();
  readonly connected = output<void>();

  protected readonly prompt = signal<ConnectionPrompt | null>(null);
  protected readonly busy = signal(false);
  protected readonly error = signal('');
  private started = '';
  protected readonly close = () => this.openChange.emit(false);

  constructor() {
    effect(() => {
      const from = this.from(), to = this.to();
      untracked(() => {
        this.prompt.set(null); this.error.set(''); this.busy.set(false);
        // With both ends given, connect at once, once per pair.
        const pair = from && to ? ideaKey(from.ref) + '|' + ideaKey(to.ref) : '';
        if (!pair) { this.started = ''; return; }
        if (this.started === pair) return;
        this.started = pair;
        void this.connect(to!.ref);
      });
    });
  }

  protected async connect(target: IdeaRef) {
    const from = this.from();
    if (!from || this.busy()) return;
    this.busy.set(true); this.error.set('');
    try { this.prompt.set((await connectionsApi.create(from.ref, target)).prompt); this.connected.emit(); }
    catch (failure) { this.error.set(errorText(failure)); }
    finally { this.busy.set(false); }
  }

  protected answered() {
    this.connected.emit();
    this.openChange.emit(false);
  }
}
