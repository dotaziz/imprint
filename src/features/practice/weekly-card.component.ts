import { ChangeDetectionStrategy, Component, computed, effect, inject, input, output, signal, untracked } from '@angular/core';
import { LucideCheck, LucideChevronDown } from '@lucide/angular';
import type { WeeklyEntry } from '../../../shared/practice';
import { UiAlertComponent } from '../../components/ui/alert.component';
import { UiButtonComponent } from '../../components/ui/button.component';
import { UiImprintLoaderComponent } from '../../components/ui/imprint-mark.component';
import { PhotoSetComponent, PhotoViewerComponent } from '../../components/study/photos.component';
import { MarkdownComponent } from '../../markdown.component';
import { PaperAnswerComponent } from './paper-answer.component';
import { PracticeStore, runKey } from './practice.store';
import type { WrittenAnswer } from './practice-api';
import { dayText } from './dates';

type Step = 'paragraph' | 'sheet' | 'quiz';

@Component({
  selector: 'div[appStepRow]',
  imports: [UiButtonComponent, LucideCheck, LucideChevronDown],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { '[class]': '"practice-step" + (done() ? " is-done" : "")' },
  template: `<button appUiButton variant="plain" class="practice-step-toggle" [attr.aria-expanded]="open()" (click)="toggled.emit()">
      <span class="practice-step-check" aria-hidden="true">@if (done()) { <svg lucideCheck [size]="13" /> }</span>
      <span class="practice-step-title">{{ heading() }}</span>@if (done()) { <span class="sr-only">, done</span> }
      <svg lucideChevronDown [size]="16" class="practice-step-chevron" aria-hidden="true" />
    </button>
    @if (open()) { <div class="practice-step-body"><ng-content /></div> }`,
})
export class StepRowComponent {
  readonly heading = input.required<string>();
  readonly done = input.required<boolean>();
  readonly open = input.required<boolean>();
  readonly toggled = output<void>();
}

@Component({
  selector: 'div[appWeeklyWaiting]',
  imports: [UiImprintLoaderComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'practice-inline-wait', role: 'status' },
  template: `<app-ui-imprint-loader [size]="28" /><span class="sr-only">Imprint is reading</span>`,
})
export class WeeklyWaitingComponent {}

/** The week's three steps: a paragraph, a one-page summary, and questions from the week. `quiz` (React's onQuiz) starts or continues the questions. */
@Component({
  selector: 'section[appWeeklyCard]',
  imports: [UiAlertComponent, UiButtonComponent, PhotoSetComponent, PhotoViewerComponent, MarkdownComponent, PaperAnswerComponent, StepRowComponent, WeeklyWaitingComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'ui-card practice-card practice-weekly', 'data-slot': 'card', '[attr.aria-labelledby]': '"week-" + entry().courseId' },
  template: `@let week = entry();
    <header class="practice-card-heading">
      <h2 [id]="'week-' + week.courseId">Week of {{ dayText(week.weekOf) }}</h2>
      <span class="practice-card-meta-text">{{ practice.courseTitle(week.courseId) }}</span>
    </header>
    <div class="practice-steps">
      <div appStepRow heading="The week in a paragraph" [done]="paragraphSent() && !paragraphFailed()" [open]="open() === 'paragraph'" (toggled)="toggle('paragraph')">
        @if (!week.paragraph?.question) { <div appWeeklyWaiting></div> } @else {
          <div class="practice-prompt practice-prompt-small"><app-markdown [source]="week.paragraph!.question" [workspaceLinks]="false" /></div>
          @if (paragraphSent() && !paragraphFailed()) {
            @if (week.paragraph?.answer) { <p class="practice-answer-text">{{ week.paragraph!.answer }}</p> }
            <app-photo-set [ids]="week.paragraph?.snapshotIds ?? []" label="Paragraph photo" (open)="viewer.openPhoto($event)" />
            @if (week.paragraph?.comment === undefined) { <div appWeeklyWaiting></div> }
            @else { <div class="practice-comment"><app-markdown [source]="week.paragraph!.comment!" [workspaceLinks]="false" /></div> }
          } @else {
            <div appPaperAnswer [draft]="paragraphDraft()" label="Your paragraph" [deliver]="submitParagraph"></div>
          }
        }
      </div>
      <div appStepRow heading="One-page summary" [done]="!!week.summarySheet && !sheetFailed()" [open]="open() === 'sheet'" (toggled)="toggle('sheet')">
        @if (week.summarySheet && !sheetFailed()) {
          @let sheet = week.summarySheet;
          @if (sheet.text) { <p class="practice-answer-text">{{ sheet.text }}</p> }
          <app-photo-set [ids]="sheet.snapshotIds" label="One-page summary photo" (open)="viewer.openPhoto($event)" />
          @if (sheet.missingLinks === undefined) { <div appWeeklyWaiting></div> }
          @else if (sheet.missingLinks.length) {
            <div class="practice-comment"><h3>Missing links</h3><ul>@for (link of sheet.missingLinks; track link) { <li>{{ link }}</li> }</ul></div>
          }
        } @else {
          <div appPaperAnswer [draft]="sheetDraft()" label="One-page summary" [deliver]="submitSheet"></div>
        }
      </div>
      <div appStepRow heading="Questions from the week" [done]="!!week.quizSessionId && !quizRun()" [open]="open() === 'quiz'" (toggled)="toggle('quiz')">
        <div class="practice-actions practice-actions-start">
          @if (week.quizSessionId && !quizRun()) { <span class="practice-quiet">Done</span> }
          @else { <button appUiButton size="lg" (click)="quiz.emit()">{{ quizRun() ? 'Continue' : 'Start' }}</button> }
        </div>
      </div>
    </div>
    @if (practice.weeklyError(week.courseId) || failed()) { <div appUiAlert variant="destructive">{{ practice.weeklyError(week.courseId) || failed() }}</div> }
    <app-photo-viewer #viewer />`,
})
export class WeeklyCardComponent {
  readonly entry = input.required<WeeklyEntry>();
  readonly quiz = output<void>();
  protected readonly practice = inject(PracticeStore);
  protected readonly dayText = dayText;
  protected readonly open = signal<Step | null>(null);
  protected readonly paragraphDraft = computed(() => 'weekly-paragraph:' + this.entry().courseId);
  protected readonly sheetDraft = computed(() => 'weekly-sheet:' + this.entry().courseId);
  protected readonly quizRun = computed(() => this.practice.runs()[runKey.weekly(this.entry().courseId)]);
  protected readonly paragraphSent = computed(() => !!this.entry().paragraph?.answer || !!this.entry().paragraph?.snapshotIds?.length);
  protected readonly failed = computed(() => this.entry().error ?? '');
  protected readonly paragraphFailed = computed(() => this.paragraphSent() && this.entry().paragraph?.comment === undefined && !!this.failed());
  protected readonly sheetFailed = computed(() => !!this.entry().summarySheet && this.entry().summarySheet!.missingLinks === undefined && !!this.failed());
  private readonly waiting = computed(() => {
    const entry = this.entry();
    return (!entry.paragraph?.question && this.open() === 'paragraph')
      || (!this.failed() && ((this.paragraphSent() && entry.paragraph?.comment === undefined) || (!!entry.summarySheet && entry.summarySheet.missingLinks === undefined)));
  });

  constructor() {
    effect(onCleanup => {
      if (!this.waiting()) return;
      const courseId = this.entry().courseId;
      untracked(() => void this.practice.loadWeekly(courseId));
      const timer = window.setInterval(() => void this.practice.loadWeekly(courseId), 5000);
      onCleanup(() => window.clearInterval(timer));
    });
  }

  protected toggle(step: Step) { this.open.update(current => current === step ? null : step); }
  protected readonly submitParagraph = (answer: WrittenAnswer) => this.practice.submitParagraph(this.entry().courseId, this.paragraphDraft(), answer);
  protected readonly submitSheet = (answer: WrittenAnswer) => this.practice.submitSheet(this.entry().courseId, this.sheetDraft(), answer);
}
