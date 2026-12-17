import { ChangeDetectionStrategy, Component, computed, effect, ElementRef, inject, input, signal, untracked } from '@angular/core';
import { LucideChevronDown, LucideLink2, LucideRotateCcw, LucideTrash2 } from '@lucide/angular';
import type { Connection, ConnectionView, IdeaRef, IdeaView, Learning } from '../../../shared/learnings';
import type { LibraryDocument } from '../../../shared/library';
import { errorText } from '../../lib/api';
import { displayTitle } from '../../lib/titles';
import { AppLinkComponent } from '../../components/app-link.component';
import { UiAlertComponent } from '../../components/ui/alert.component';
import { UiButtonComponent } from '../../components/ui/button.component';
import { UiCardDirective } from '../../components/ui/card.directive';
import { UiImprintLoaderComponent } from '../../components/ui/imprint-mark.component';
import { RouteState } from '../../app/route-state.service';
import { dayText } from '../practice/dates';
import { resourcePath } from '../library/paths';
import { ConnectDialogComponent, type Idea } from '../connections/connect-dialog.component';
import { connectionsApi, ideaKey } from '../connections/connections-api';
import { injectLearnings, retryLearning, saveTags, type LearningFilter } from './learnings-api';
import { learningLabel, learningParam, pagesText } from './learnings';
import { TagsComponent } from './tags.component';

export { learningLabel, learningParam, pagesText } from './learnings';

const shownAtFirst = 5;
const kindLabel: Record<IdeaRef['kind'], string> = { learning: 'A learning', point: 'A key point', annotation: 'A note', concept: 'An idea', passage: 'A passage', thread: 'A question you asked' };

@Component({
  selector: 'section[appLearningConnections]',
  imports: [UiAlertComponent, UiButtonComponent, ConnectDialogComponent, LucideLink2, LucideTrash2],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'learning-connections', 'aria-label': 'Connections' },
  template: `@if (shown().length) {
      <ul class="learning-links">
        @for (connection of shown(); track connection.id) {
          @let otherIndex = otherOf(connection);
          @let other = connection.ideas?.[otherIndex];
          <li>
            <svg lucideLink2 [size]="14" aria-hidden="true" />
            <span class="learning-link-copy">
              <strong>{{ other ? other.title || placeOf()(other) : kindLabel[(otherIndex ? connection.b : connection.a).kind] }}</strong>
              @if (connection.note) { <span>{{ connection.note }}</span> }
            </span>
            <button appUiButton variant="icon" size="icon" aria-label="Remove connection" (click)="remove(connection)"><svg lucideTrash2 [size]="14" /></button>
          </li>
        }
      </ul>
    }
    @if (error()) { <div appUiAlert variant="destructive" dismissible (dismiss)="error.set('')">{{ error() }}</div> }
    <button appUiButton variant="ghost" size="sm" class="learning-connect" (click)="from.set({ ref: self(), title: learning().title })"><svg lucideLink2 [size]="14" />Connect…</button>
    <app-connect-dialog [from]="from()" (openChange)="$event || from.set(null)" (connected)="tick.set(tick() + 1)" />`,
})
export class LearningConnectionsComponent {
  readonly learning = input.required<Learning>();
  readonly placeOf = input.required<(idea: IdeaView) => string>();
  protected readonly list = signal<ConnectionView[] | null>(null);
  protected readonly error = signal('');
  protected readonly from = signal<Idea | null>(null);
  protected readonly tick = signal(0);
  protected readonly kindLabel = kindLabel;
  protected readonly self = computed<IdeaRef>(() => ({ kind: 'learning', id: this.learning().id }));
  protected readonly shown = computed(() => this.list()?.filter(connection => connection.status === 'confirmed') ?? []);

  constructor() {
    effect(onCleanup => {
      const id = this.learning().id;
      this.tick();
      let live = true;
      connectionsApi.list('learning', id).then(result => { if (live) { this.list.set(result); this.error.set(''); } },
        failure => { if (live) this.error.set(errorText(failure)); });
      onCleanup(() => { live = false; });
    });
  }

  protected otherOf(connection: ConnectionView) { return ideaKey(connection.a) === ideaKey(this.self()) ? 1 : 0; }

  protected async remove(connection: Connection) {
    this.error.set('');
    try { await connectionsApi.remove(connection.id); this.list.update(current => current?.filter(item => item.id !== connection.id) ?? null); }
    catch (failure) { this.error.set(errorText(failure)); }
  }
}

@Component({
  selector: 'li[appLearningEntry]',
  imports: [AppLinkComponent, UiAlertComponent, UiButtonComponent, UiImprintLoaderComponent, TagsComponent, LearningConnectionsComponent, LucideChevronDown, LucideRotateCcw],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'learning', '[id]': '"learning-" + learning().id', '[attr.data-status]': 'learning().status', '[attr.data-open]': 'open() || null' },
  template: `@let item = learning();
    <div class="learning-head">
      @if (ready()) {
        <button appUiButton variant="plain" class="learning-toggle" [attr.aria-expanded]="open()" [attr.aria-controls]="'learning-body-' + item.id" (click)="open.set(!open())">
          <span class="learning-number">{{ label(item) }}</span>
          <span class="learning-title">{{ item.title }}</span>
          <svg lucideChevronDown [size]="16" aria-hidden="true" class="learning-chevron" />
        </button>
      } @else {
        <span class="learning-toggle">
          <span class="learning-number">{{ label(item) }}</span>
          @if (item.withheld) { <span class="learning-title learning-withheld">{{ area() }}</span> }
          @else if (item.status === 'extracting') { <app-ui-imprint-loader [size]="20" label="Preparing" /> }
          @else { <span class="learning-failed">{{ item.error || 'This learning could not be prepared.' }}</span> }
        </span>
      }
      <span class="learning-meta">
        @if (source()) { <span class="learning-source">{{ source() }}</span> }
        @if (pageLink(item.fromPage); as pages) { <a [appLink]="pages" class="learning-pages">{{ pagesText(item) }}</a> } @else { <span>{{ pagesText(item) }}</span> }
        <time [attr.datetime]="item.day">{{ dayText(item.day) }}</time>
      </span>
      @if (item.status === 'failed') {
        <button appUiButton variant="outline" size="sm" [loading]="busy()" (click)="retry()"><svg lucideRotateCcw [size]="14" />Retry</button>
      }
    </div>
    @if (ready()) {
      <p class="learning-summary">{{ item.summary }}</p>
      <app-tags [tags]="item.tags ?? []" [save]="saveTags" />
    }
    @if (error()) { <div appUiAlert variant="destructive" dismissible (dismiss)="error.set('')">{{ error() }}</div> }
    @if (ready() && open()) {
      <div [id]="'learning-body-' + item.id" class="learning-body">
        <ul class="learning-points">
          @for (point of item.points; track point.id) {
            <li>
              <p>{{ point.text }}</p>
              <blockquote class="learning-quote">{{ point.quote }}
                @if (pageLink(point.page); as link) { <a [appLink]="link" class="learning-cite">p. {{ point.page }}</a> } @else { <cite>p. {{ point.page }}</cite> }
              </blockquote>
            </li>
          }
        </ul>
        <section appLearningConnections [learning]="item" [placeOf]="placeOf()"></section>
      </div>
    }`,
})
export class LearningEntryComponent {
  readonly learning = input.required<Learning>();
  readonly document = input<LibraryDocument>();
  readonly source = input<string>();
  readonly focused = input(false);
  readonly reload = input.required<() => void>();
  readonly put = input.required<(learning: Learning) => void>();
  readonly placeOf = input.required<(idea: IdeaView) => string>();
  readonly area = input.required<string>();
  protected readonly open = signal(false);
  protected readonly busy = signal(false);
  protected readonly error = signal('');
  protected readonly ready = computed(() => this.learning().status === 'ready' && !this.learning().withheld);
  protected readonly label = learningLabel;
  protected readonly pagesText = pagesText;
  protected readonly dayText = dayText;
  private readonly host = inject<ElementRef<HTMLLIElement>>(ElementRef).nativeElement;

  constructor() {
    effect(() => {
      if (!this.focused()) return;
      untracked(() => {
        this.open.set(true);
        this.host.scrollIntoView({ block: 'start' });
      });
    });
  }

  protected pageLink(page: number) {
    const document = this.document();
    return document ? resourcePath(document, page) : undefined;
  }

  protected readonly saveTags = async (tags: string[]) => this.put()(await saveTags(this.learning().id, tags));

  protected async retry() {
    this.busy.set(true); this.error.set('');
    try { await retryLearning(this.learning().id); this.reload()(); }
    catch (failure) { this.error.set(errorText(failure)); }
    finally { this.busy.set(false); }
  }
}

/** The learnings of a workspace (or of unsorted resources), newest first. One not yet answered, or due again, shows only its number and area.
 * placeOf names the workspace or area of a connected idea whose title is withheld because it is due. */
@Component({
  selector: 'section[appLearnings], app-learnings',
  imports: [UiAlertComponent, UiButtonComponent, UiCardDirective, LearningEntryComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'learnings', 'aria-labelledby': 'learnings-heading', '[style.display]': 'hidden() ? "none" : null' },
  template: `@if (!hidden()) {
      <h2 id="learnings-heading" class="learnings-heading">What you’ve learned@if (list().length) { {{ ' ' }}<span class="learnings-count">{{ list().length }}</span>}</h2>
      @if (state.error()) { <div appUiAlert variant="destructive">{{ state.error() }}</div> }
      @if (list().length) {
        <div appUiCard><ol class="learnings-list">
          @for (learning of shown(); track learning.id) {
            @let document = documentOf(learning);
            <li appLearningEntry [learning]="learning" [focused]="learning.id === focus()" [document]="document"
              [source]="sources() && document ? title(document.title) : undefined" [reload]="state.reload" [put]="state.put" [placeOf]="placeOf()" [area]="areaOf()(learning.courseId)"></li>
          }
        </ol></div>
      }
      @if (shown().length < list().length) {
        <button appUiButton variant="ghost" class="learnings-more" (click)="all.set(true)">Show all {{ list().length }}</button>
      }
    }`,
})
export class LearningsComponent {
  readonly filter = input.required<LearningFilter>();
  readonly documents = input.required<LibraryDocument[]>();
  readonly placeOf = input.required<(idea: IdeaView) => string>();
  readonly areaOf = input.required<(courseId: string) => string>();
  protected readonly state = injectLearnings(() => this.filter());
  private readonly routeState = inject(RouteState);
  protected readonly focus = computed(() => new URLSearchParams(this.routeState.location().search).get(learningParam) ?? '');
  protected readonly all = signal(false);
  protected readonly list = computed(() => this.state.learnings() ?? []);
  /** React rendered nothing at all here; the host stays but is hidden. */
  protected readonly hidden = computed(() => !this.state.learnings()?.length && !this.state.error());
  protected readonly shown = computed(() => {
    const list = this.list();
    return this.all() || list.findIndex(learning => learning.id === this.focus()) >= shownAtFirst ? list : list.slice(0, shownAtFirst);
  });
  protected readonly sources = computed(() => new Set(this.list().map(learning => learning.documentId)).size > 1);
  protected readonly title = displayTitle;

  protected documentOf(learning: Learning) { return this.documents().find(entry => entry.id === learning.documentId); }
}
