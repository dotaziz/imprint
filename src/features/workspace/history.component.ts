import { ChangeDetectionStrategy, Component, computed, effect, inject, input, signal } from '@angular/core';
import { LucideChevronRight, LucideDynamicIcon } from '@lucide/angular';
import type { HistoryEntry, WorkHistory } from '../../../shared/past-work';
import type { Grade } from '../../../shared/practice';
import { NavigationService } from '../../app/navigation.service';
import { practicePath } from '../../app/routes';
import { UiAlertComponent } from '../../components/ui/alert.component';
import { UiBadgeComponent } from '../../components/ui/badge.component';
import { UiButtonComponent } from '../../components/ui/button.component';
import { UiEmptyStateComponent } from '../../components/ui/empty-state.component';
import { UiImprintLoaderComponent } from '../../components/ui/imprint-mark.component';
import { UiSegmentedControlComponent, type SegmentedOption } from '../../components/ui/segmented-control.component';
import { requestJson } from '../../lib/api';
import { MarkdownComponent } from '../../markdown.component';
import { timeZone } from '../practice/practice-api';
import { statusIcons } from '../review/card-back.component';
import { gradeWord, statusWord, type Status } from '../review/sitting-status';
import { PaletteSearchStore } from '../search/palette-search.store';

type Filter = 'all' | Grade;
type Sitting = { key: string; day: string; time: string; entries: HistoryEntry[] };

const kindWord: Partial<Record<HistoryEntry['kind'], string>> = { pretest: 'Before reading', weekly: 'Weekly', relearn: 'Relearning', early: 'Early' };
const dayLabel = (day: string) => new Date(day + 'T12:00:00').toLocaleDateString(undefined,
  { weekday: 'short', day: 'numeric', month: 'short', ...(day.slice(0, 4) === String(new Date().getFullYear()) ? {} : { year: 'numeric' as const }) });
const timeLabel = (at: string) => new Date(at).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });

function statusOf(entry: HistoryEntry): Status {
  if (entry.status === 'failed') return 'failed';
  if (entry.status === 'pending') return 'pending';
  if (entry.evidence === 'unreadable' || entry.evidence === 'irrelevant') return entry.evidence;
  return entry.grade ?? 'unchecked';
}

/** Every answer given in an area or a workspace, newest first and grouped by sitting; a row opens the answer as it was checked. */
@Component({
  selector: 'app-history',
  imports: [UiAlertComponent, UiBadgeComponent, UiButtonComponent, UiEmptyStateComponent, UiImprintLoaderComponent, UiSegmentedControlComponent,
    MarkdownComponent, LucideChevronRight, LucideDynamicIcon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'history' },
  template: `@if (totals(); as totals) {
      @if (totals.answered > 0) {
        <div class="history-head">
          <p class="history-totals">{{ totals.answered }} {{ totals.answered === 1 ? 'answer' : 'answers' }}
            <span data-status="right">{{ totals.right }} got it</span><span data-status="partial">{{ totals.partial }} partly</span><span data-status="wrong">{{ totals.wrong }} not yet</span>
          </p>
          <app-ui-segmented-control ariaLabel="Show" [options]="filters" [value]="filter()" (valueChange)="setFilter($any($event))" />
        </div>
      }
    }
    @if (error()) {
      <div appUiAlert variant="destructive">{{ error() }}<button appUiButton variant="ghost" size="sm" (click)="reload()">Try again</button></div>
    } @else if (!loaded()) {
      <app-ui-imprint-loader [size]="36" label="Loading your answers" />
    } @else if (sittings().length === 0) {
      <section appUiEmptyState [title]="emptyTitle()"
        [data]="filter() === 'all' ? 'Answers you give in a sitting show here, with how each was marked.' : ''"></section>
    } @else {
      <div class="history-sittings">
        @for (sitting of sittings(); track sitting.key) {
          <section class="ui-card review-group history-sitting" data-slot="card" [attr.aria-label]="sitting.day + ', ' + sitting.time">
            <header class="review-group-head">
              <h3 class="history-sitting-title">{{ sitting.day }}<span>{{ sitting.time }}</span></h3>
              <span class="history-sitting-count">{{ sitting.entries.length }} {{ sitting.entries.length === 1 ? 'question' : 'questions' }}</span>
            </header>
            <ul class="sitting-rows">
              @for (entry of sitting.entries; track entry.attemptId) {
                @let status = statusOf(entry);
                <li [attr.data-status]="status">
                  <button appUiButton variant="plain" class="sitting-row history-row" (click)="open(entry)" [attr.aria-label]="statusWord(status) + ': ' + entry.prompt">
                    @if (status === 'pending') { <app-ui-imprint-loader [size]="18" /> } @else { <svg [lucideIcon]="statusIcons[status]" [size]="16" aria-hidden="true" /> }
                    <span class="history-row-text">
                      <span class="sitting-row-prompt"><app-markdown [source]="entry.prompt" [workspaceLinks]="false" /></span>
                      <span class="history-row-meta">
                        <span>{{ statusWord(status) }}</span>
                        @if (entry.source) { <span>{{ entry.source }}</span> }
                        @if (entry.confidence === 'dont_know') { <span>Didn't know</span> }
                        @if (entry.retry) { <span>Retry</span> } @else if (kindWord[entry.kind]) { <span>{{ kindWord[entry.kind] }}</span> }
                      </span>
                    </span>
                    @if (entry.due) { <span appUiBadge tone="accent">Due, answer it first</span> }
                    <svg lucideChevronRight [size]="16" class="sitting-row-chevron" aria-hidden="true" />
                  </button>
                </li>
              }
            </ul>
          </section>
        }
      </div>
      @if (next()) {
        <div class="history-more"><button appUiButton variant="outline" [disabled]="loadingMore()" (click)="more()">{{ loadingMore() ? 'Loading' : 'Show older answers' }}</button></div>
      }
    }`,
})
export class HistoryComponent {
  readonly courseId = input<string>();
  readonly workspaceId = input<string>();

  private readonly search = inject(PaletteSearchStore);
  private readonly navigation = inject(NavigationService);
  protected readonly filter = signal<Filter>('all');
  private readonly entries = signal<HistoryEntry[]>([]);
  protected readonly totals = signal<WorkHistory['totals'] | null>(null);
  protected readonly next = signal<string | undefined>(undefined);
  protected readonly loaded = signal(false);
  protected readonly loadingMore = signal(false);
  protected readonly error = signal('');
  private readonly attempt = signal(0);

  protected readonly filters: SegmentedOption<Filter>[] = [
    { value: 'all', label: 'All' }, { value: 'wrong', label: 'Not yet' }, { value: 'partial', label: 'Partly' }, { value: 'right', label: 'Got it' },
  ];
  protected readonly emptyTitle = computed(() => { const filter = this.filter(); return filter === 'all' ? 'No answers yet' : 'None marked ' + gradeWord[filter].toLowerCase(); });
  protected readonly kindWord = kindWord;
  protected readonly statusIcons = statusIcons as Record<Status, typeof statusIcons['right']>;
  protected readonly statusOf = statusOf;
  protected readonly statusWord = statusWord;

  /** One sitting per session; answers given outside one are grouped by day. */
  protected readonly sittings = computed(() => {
    const sittings: Sitting[] = [];
    for (const entry of this.entries()) {
      const key = entry.sessionId ?? 'day:' + entry.day, last = sittings.at(-1);
      if (last?.key === key) last.entries.push(entry);
      else sittings.push({ key, day: dayLabel(entry.day), time: timeLabel(entry.createdAt), entries: [entry] });
    }
    return sittings;
  });

  constructor() {
    effect(onCleanup => {
      const scope = this.scope(), filter = this.filter();
      this.attempt();
      let live = true;
      this.loaded.set(false); this.error.set(''); this.entries.set([]); this.next.set(undefined);
      this.fetch(scope, filter).then(page => {
        if (!live) return;
        this.entries.set(page.entries); this.totals.set(page.totals); this.next.set(page.next); this.loaded.set(true);
      }, failure => { if (live) this.error.set(failure instanceof Error ? failure.message : 'Could not load your answers. Try again.'); });
      onCleanup(() => { live = false; });
    });
  }

  private scope() {
    const workspaceId = this.workspaceId(), courseId = this.courseId();
    return workspaceId ? { workspaceId } : courseId ? { courseId } : null;
  }

  private fetch(scope: { workspaceId: string } | { courseId: string } | null, filter: Filter, before?: string) {
    if (!scope) return Promise.resolve<WorkHistory>({ entries: [], totals: { answered: 0, right: 0, partial: 0, wrong: 0 } });
    const params = new URLSearchParams({ ...scope, timeZone: timeZone(), ...(filter === 'all' ? {} : { grade: filter }), ...(before ? { before } : {}) });
    return requestJson<WorkHistory>('/api/work/history?' + params, { cache: 'no-store' }, { timeoutMs: 30000, fallbackError: 'Could not load your answers. Try again.' });
  }

  protected setFilter(filter: Filter) {
    this.filter.set(filter);
  }

  protected reload() {
    this.attempt.update(n => n + 1);
  }

  protected async more() {
    const before = this.next();
    if (!before || this.loadingMore()) return;
    this.loadingMore.set(true);
    try {
      const page = await this.fetch(this.scope(), this.filter(), before);
      this.entries.update(entries => [...entries, ...page.entries]);
      this.next.set(page.next);
    } catch (failure) {
      this.error.set(failure instanceof Error ? failure.message : 'Could not load older answers. Try again.');
    } finally {
      this.loadingMore.set(false);
    }
  }

  /** A due idea opens as a review, so its answer is not seen before it is recalled; any other opens as it was checked. */
  protected open(entry: HistoryEntry) {
    if (entry.due) this.navigation.go(practicePath(entry.courseId));
    else this.search.openWork(entry);
  }
}
