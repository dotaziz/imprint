import { ChangeDetectionStrategy, Component, computed, effect, inject, input, output, untracked } from '@angular/core';
import { LucideChevronRight } from '@lucide/angular';
import type { ReviewIdea } from '../../../shared/practice';
import { courseTint } from '../../../shared/library';
import { UiAlertComponent } from '../../components/ui/alert.component';
import { UiBadgeComponent, UiCourseDotDirective } from '../../components/ui/badge.component';
import { UiButtonComponent } from '../../components/ui/button.component';
import { SHELL_LIBRARY } from '../../app/shell-ports';
import { PracticeStore } from '../practice/practice.store';
import { dayText } from '../practice/dates';

type Row = { key: string; ids: string[]; state: ReviewIdea['state']; title: string; source: string; due: string };
type Group = { key: string; courseId: string; title: string; ideas: ReviewIdea[] };

const dayNumber = (day: string) => Date.UTC(+day.slice(0, 4), +day.slice(5, 7) - 1, +day.slice(8, 10)) / 86400000;

function dueText(idea: ReviewIdea, today: string) {
  const days = dayNumber(idea.dueDay) - dayNumber(today);
  if (idea.state === 'due' || days <= 0) return 'Due now';
  return days === 1 ? 'Tomorrow' : dayText(idea.dueDay, true);
}

const pagesText = (pages?: ReviewIdea['pages']) => !pages ? '' : pages.from === pages.to ? `p. ${pages.from}` : `pp. ${pages.from}–${pages.to}`;

/** Every idea under review, by area and workspace. A due idea shows where it comes from, never its title, so due ideas from the same pages share one row. `start` (React's onStart) carries the idea ids. */
@Component({
  selector: 'app-review-list',
  imports: [UiAlertComponent, UiBadgeComponent, UiCourseDotDirective, UiButtonComponent, LucideChevronRight],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { style: 'display: contents' },
  template: `@if (error()) {
      <div appUiAlert variant="destructive">{{ error() }}<button appUiButton variant="ghost" size="sm" (click)="practice.loadIdeas(true)">Try again</button></div>
    } @else if (data() && groups().length) {
      <div class="review-groups">
        @for (group of groups(); track group.key) {
          @let area = areas().get(group.courseId);
          @let due = dueIds(group);
          <section class="ui-card review-group" data-slot="card" [attr.aria-labelledby]="'review-group-' + group.key">
            <header class="review-group-head">
              <h2 [id]="'review-group-' + group.key" class="review-group-title">@if (area) { <span appUiCourseDot [tint]="tint(area)"></span> }{{ group.title }}</h2>
              @if (due.length) { <button appUiButton size="sm" (click)="start.emit(due)">Start</button> }
            </header>
            <ul class="sitting-rows">
              @for (row of rowsOf(group); track row.key) {
                <li>
                  <button appUiButton variant="plain" class="sitting-row review-idea" [attr.data-state]="row.state" (click)="start.emit(row.ids)">
                    <span class="review-idea-text">
                      <span class="review-idea-title">{{ row.title }}</span>
                      @if (row.source) { <span class="review-idea-source">{{ row.source }}</span> }
                    </span>
                    @if (row.state === 'remembered') { <span appUiBadge tone="success">Remembered</span> }
                    <span class="review-idea-due">{{ row.due }}</span>
                    <svg lucideChevronRight [size]="16" class="sitting-row-chevron" aria-hidden="true" />
                  </button>
                </li>
              }
            </ul>
          </section>
        }
      </div>
    }`,
})
export class ReviewListComponent {
  readonly courseId = input<string>();
  readonly start = output<string[]>();
  protected readonly practice = inject(PracticeStore);
  private readonly library = inject(SHELL_LIBRARY).data;
  protected readonly data = this.practice.ideas;
  protected readonly error = this.practice.ideasError;
  protected readonly areas = computed(() => new Map(this.library()?.courses.map(course => [course.id, course])));
  private readonly workspaces = computed(() => new Map(this.library()?.workspaces.map(workspace => [workspace.id, workspace])));
  private readonly documents = computed(() => new Map(this.library()?.documents.map(document => [document.id, document])));
  protected readonly groups = computed(() => {
    const groups = new Map<string, Group>();
    const courseId = this.courseId();
    for (const idea of this.data()?.ideas ?? []) {
      if (courseId && idea.courseId !== courseId) continue;
      const key = idea.workspaceId ?? idea.courseId;
      const area = this.areas().get(idea.courseId)?.title ?? 'Unsorted';
      const workspace = idea.workspaceId ? this.workspaces().get(idea.workspaceId)?.title : undefined;
      if (!groups.has(key)) groups.set(key, { key, courseId: idea.courseId, title: workspace ? `${area} › ${workspace}` : area, ideas: [] });
      groups.get(key)!.ideas.push(idea);
    }
    return [...groups.values()];
  });
  protected readonly tint = courseTint;

  constructor() {
    // Reloads whenever the overview changes (after a sitting).
    effect(() => {
      this.practice.overview();
      untracked(() => void this.practice.loadIdeas());
    });
  }

  protected dueIds(group: Group) { return group.ideas.filter(idea => idea.state === 'due').map(idea => idea.id); }
  protected rowsOf(group: Group): Row[] {
    const rows = new Map<string, Row>();
    for (const idea of group.ideas) {
      const source = this.sourceOf(idea);
      const key = idea.title ? idea.id : 'due:' + source;
      const row = rows.get(key);
      if (row) row.ids.push(idea.id);
      else rows.set(key, { key, ids: [idea.id], state: idea.state, title: idea.title ?? (source || 'Question'), source: idea.title ? source : '', due: dueText(idea, this.data()!.today) });
    }
    return [...rows.values()];
  }
  private sourceOf(idea: ReviewIdea) {
    const document = idea.documentId ? this.documents().get(idea.documentId) : undefined;
    return [document?.title, pagesText(idea.pages)].filter(Boolean).join(' · ');
  }
}
