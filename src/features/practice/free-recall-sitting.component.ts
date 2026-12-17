import { ChangeDetectionStrategy, Component, computed, effect, inject, input, linkedSignal, signal } from '@angular/core';
import { UiButtonComponent } from '../../components/ui/button.component';
import { UiSelectComponent } from '../../components/ui/select.component';
import { PaperAnswerComponent } from './paper-answer.component';
import { RecallComparisonComponent } from './recall-comparison.component';
import { PracticeStore, SITTING_DRAFT, SITTING_MS } from './practice.store';
import { clock } from './dates';

/** Ten minutes of writing down everything remembered from an area, then a comparison with the pages. */
@Component({
  selector: 'app-free-recall-sitting',
  imports: [UiButtonComponent, UiSelectComponent, PaperAnswerComponent, RecallComparisonComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { style: 'display: contents' },
  template: `@if (courses().length) {
    @let sitting = practice.sitting();
    <section [class]="'ui-card practice-card practice-sitting' + (sitting ? ' is-open' : '')" data-slot="card" aria-labelledby="free-recall-heading">
      <header class="practice-card-heading">
        <h2 id="free-recall-heading">What you remember</h2>
        @if (sitting) { <span class="practice-card-meta-text">{{ practice.courseTitle(sitting.courseId) }}</span> }
      </header>
      @if (!sitting) {
        <div class="practice-actions practice-actions-start">
          @if (!courseId() && courses().length > 1) {
            <app-ui-select compact ariaLabel="Area" [value]="target()" (valueChange)="chosen.set($event)" [options]="options()" />
          }
          <button appUiButton size="lg" (click)="practice.startSitting(target())">Start</button>
        </div>
      } @else if (running()) {
        <div appPaperAnswer [draft]="draft" label="Everything you remember" [locked]="!unlocked()" done="Done" [timer]="unlocked() ? undefined : remaining()" [deliver]="practice.submitSitting">
          <button appUiButton variant="ghost" (click)="practice.closeSitting()">Stop</button>
        </div>
      } @else {
        <app-recall-comparison [id]="sitting.recallId!" />
        <div class="practice-actions"><button appUiButton variant="outline" (click)="practice.closeSitting()">Close</button></div>
      }
    </section>
  }`,
})
export class FreeRecallSittingComponent {
  readonly courseId = input<string>();
  protected readonly practice = inject(PracticeStore);
  protected readonly draft = SITTING_DRAFT;
  protected readonly courses = computed(() => this.practice.overview()?.courses ?? []);
  protected readonly options = computed(() => this.courses().map(course => ({ value: course.courseId, label: course.title })));
  /** React's useState(courseId ?? first area), reset whenever courseId is given. */
  protected readonly chosen = linkedSignal<string | undefined, string>({
    source: () => this.courseId(),
    computation: (courseId, previous) => courseId || previous?.value || (this.courses()[0]?.courseId ?? ''),
  });
  protected readonly target = computed(() => this.chosen() || this.courses()[0]?.courseId || '');
  protected readonly running = computed(() => !!this.practice.sitting() && !this.practice.sitting()!.recallId);
  private readonly now = signal(Date.now());
  private readonly elapsed = computed(() => { const sitting = this.practice.sitting(); return sitting ? this.now() - sitting.startedAt : 0; });
  protected readonly unlocked = computed(() => this.elapsed() >= SITTING_MS);
  protected readonly remaining = computed(() => clock(SITTING_MS - this.elapsed()));

  constructor() {
    effect(onCleanup => {
      if (!this.running()) return;
      this.now.set(Date.now());
      const timer = window.setInterval(() => this.now.set(Date.now()), 1000);
      onCleanup(() => window.clearInterval(timer));
    });
  }
}
