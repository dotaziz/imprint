import { ChangeDetectionStrategy, Component, computed, inject, input, output } from '@angular/core';
import { NgTemplateOutlet } from '@angular/common';
import { UiEmptyStateComponent } from '../../components/ui/empty-state.component';
import { PracticeStore } from '../practice/practice.store';
import { WeeklyCardComponent } from '../practice/weekly-card.component';
import { FreeRecallSittingComponent } from '../practice/free-recall-sitting.component';
import { dayText } from '../practice/dates';
import { UndecidedComponent } from './undecided.component';
import { ReviewListComponent } from './review-list.component';

/** The review page under its header, with no sitting running. An offer link shows only what it offers. `startIdeas` (React's onStartIdeas) carries idea ids. */
@Component({
  selector: 'app-review-landing',
  imports: [NgTemplateOutlet, UiEmptyStateComponent, WeeklyCardComponent, FreeRecallSittingComponent, UndecidedComponent, ReviewListComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { style: 'display: contents' },
  template: `@if (practice.overview()) {
    <div class="review-landing">
      @if (offer() === 'recall') {
        <app-free-recall-sitting [courseId]="courseId()" />
      } @else if (offer() === 'weekly' && weekly().length) {
        <ng-container [ngTemplateOutlet]="weeklyCards" />
      } @else {
        @if (!scope()?.due) { <section appUiEmptyState [title]="'Nothing due'" [data]="nextDue()"></section> }
        <ng-container [ngTemplateOutlet]="weeklyCards" />
        <app-review-list [courseId]="courseId()" (start)="startIdeas.emit($event)" />
        <app-undecided [courseId]="courseId()" />
      }
    </div>
  }
  <ng-template #weeklyCards>
    @for (entry of weekly(); track entry.id) {
      <section appWeeklyCard [entry]="entry" (quiz)="practice.startSession('weekly', entry.courseId)"></section>
    }
  </ng-template>`,
})
export class LandingComponent {
  readonly courseId = input<string>();
  readonly offer = input<'recall' | 'weekly'>();
  readonly startIdeas = output<string[]>();
  protected readonly practice = inject(PracticeStore);
  protected readonly scope = computed(() => {
    const overview = this.practice.overview(), courseId = this.courseId();
    return courseId ? overview?.courses.find(item => item.courseId === courseId) : overview;
  });
  protected readonly nextDue = computed(() => { const day = this.scope()?.nextDueDay; return day ? 'Next: ' + dayText(day, true) : undefined; });
  protected readonly weekly = computed(() => (this.practice.overview()?.weekly ?? [])
    .filter(entry => !this.courseId() || entry.courseId === this.courseId())
    .map(entry => this.practice.weeklyEntry(entry.courseId) ?? entry));
}
