import { afterRenderEffect, ChangeDetectionStrategy, Component, computed, ElementRef, inject, input, output, signal, untracked, viewChild } from '@angular/core';
import { LucideX } from '@lucide/angular';
import type { LibraryMark } from '../../../shared/library';
import type { Confidence, ItemForm, PublicItem } from '../../../shared/practice';
import { UiAlertComponent } from '../../components/ui/alert.component';
import { UiButtonComponent } from '../../components/ui/button.component';
import { UiImprintLoaderComponent } from '../../components/ui/imprint-mark.component';
import { UiProgressComponent } from '../../components/ui/progress.component';
import { errorText } from '../../lib/api';
import { displayTitle } from '../../lib/titles';
import { SHELL_LIBRARY } from '../../app/shell-ports';
import { PracticeStore, draftKey, recallDraft, type Run } from '../practice/practice.store';
import { PreferencesStore } from '../settings/preferences.store';
import { injectWatch } from '../capture/live-paper';
import { CaptureActionsComponent } from '../capture/capture-actions.component';
import { CapturePageComponent } from '../capture/capture-page.component';
import { blockAnswers } from '../blocks/question-block.component';
import { injectBlockResult } from '../blocks/store';
import { injectCapture, injectCheck, spokenWords } from './capture';
import { CardFrontComponent } from './card-front.component';
import { CluesPanelComponent } from './clues-panel.component';
import { injectClues } from './clues';
import { CardBackComponent } from './card-back.component';
import { CommitComponent } from './commit.component';
import { SittingSummaryComponent } from './sitting-summary.component';
import { FocusOnMountDirective, SittingFrameComponent, SittingLoadingComponent } from './sitting-frame.component';
import { injectSittingKeys } from './sitting-keys';

/** Forms that stay on paper; every other one can be said aloud as well as written (001 R10-R11). */
const paperForms = new Set<ItemForm>(['problem']);

/** One card's question and the learner's page. Created per card (React keyed it by position), so its capture, clues and commit start fresh. */
@Component({
  selector: 'app-question-step',
  imports: [UiButtonComponent, CapturePageComponent, CaptureActionsComponent, CardFrontComponent, CluesPanelComponent, CommitComponent, LucideX],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { style: 'display: contents' },
  template: `<div class="sitting-stage">
    <article appCardFront [item]="item()" [draft]="draft()"><app-clues-panel slot="footer" [clues]="clues" /></article>
    <section class="sitting-work" aria-label="Your answer">
      <app-capture-page [capture]="capture" label="Your answer" [voice]="spoken()" [check]="snap" (submitted)="focusCommit()" />
      @if (watch.hint()) {
        <p class="capture-hint" role="status">{{ watch.hint() }}
          <button appUiButton variant="icon" aria-label="Dismiss hint" (click)="watch.dismiss()"><svg lucideX [size]="14" /></button></p>
      }
      <div class="sitting-tray">
        <app-capture-actions [capture]="capture" [voice]="spoken()" shortcuts />
        <div appCommit [ready]="(capture.ready() || answeredInBlock()) && !capture.photos.busy()" [busy]="checker.checking()" (commit)="commit($event)"></div>
      </div>
    </section>
  </div>`,
})
export class QuestionStepComponent {
  readonly run = input.required<Run>();
  readonly item = input.required<PublicItem>();
  private readonly practice = inject(PracticeStore);
  private readonly preferences = inject(PreferencesStore).preferences;
  protected readonly draft = computed(() => draftKey(this.run()));
  protected readonly capture = injectCapture(this.practice, () => this.draft(), () => ({ set: `${this.run().key}:${this.run().plan?.id ?? ''}`, number: this.run().position + 1 }));
  protected readonly watch = injectWatch(() => this.capture.lens, () => this.item().id, () => this.preferences().watchWhileWorking && this.capture.camera());
  private readonly blockResult = injectBlockResult(() => this.draft());
  protected readonly answeredInBlock = computed(() => blockAnswers(this.blockResult()));
  protected readonly checker = injectCheck(this.capture, () => undefined, () => this.answeredInBlock());
  protected readonly clues = injectClues(() => this.item().id, () => this.run().plan?.id);
  protected readonly spoken = computed(() => !paperForms.has(this.item().form));
  private readonly commitRow = viewChild.required(CommitComponent);
  private committed = false;

  constructor() {
    injectSittingKeys(() => ({ Escape: this.capture.camera() && (() => this.capture.setCamera(false)) }));
  }

  protected readonly snap = () => void this.capture.snap();

  private send(confidence: Confidence, images: string[]) {
    if (this.committed) return;
    this.committed = true;
    const capture = this.capture;
    untracked(() => this.practice.commit(this.run().key, confidence, confidence === 'dont_know' ? [] : images, {
      text: capture.typed(), heard: capture.heard().join('\n\n'), recordingIds: capture.voice.recordings().map(recording => recording.id),
      hintUsed: this.watch.used(), clueLevel: this.clues.level(), earlierPages: capture.earlierPages(),
    }));
    capture.clear();
  }

  protected commit(confidence: Confidence) {
    if (this.committed || this.capture.photos.busy()) return;
    if (confidence === 'dont_know') this.send(confidence, []);
    else void this.checker.check(images => this.send(confidence, images));
  }

  protected focusCommit() {
    this.commitRow().element.querySelector<HTMLButtonElement>('.ui-segmented-item:not([data-disabled])')?.focus();
  }
}

/** Right after a mark: what the learner remembers of the pages, before any question. */
@Component({
  selector: 'app-recall-step',
  imports: [UiAlertComponent, UiButtonComponent, UiImprintLoaderComponent, CapturePageComponent, CaptureActionsComponent, CardFrontComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { style: 'display: contents' },
  template: `<div class="sitting-stage">
    <article appCardFront>
      @if (source()) { <p class="sitting-source">{{ source() }}</p> }
      What do you remember{{ pages() ? ' from ' + pages() : '' }}?
    </article>
    <section class="sitting-work" aria-label="What you remember">
      <app-capture-page [capture]="capture" label="What you remember" [check]="done" (submitted)="done()" />
      @if (error()) { <div appUiAlert variant="destructive" dismissible (dismiss)="error.set('')">{{ error() }}</div> }
      @if (!questionsReady()) {
        <p class="capture-hint" role="status">
          @switch (recall().state) {
            @case ('failed') { No questions could be written for this section{{ recall().error ? ': ' + recall().error : '' }}. }
            @case ('none') { This section has no questions to put off. }
            @case ('skipped') { This section has no questions to put off. }
            @default { <app-ui-imprint-loader [size]="18" />Writing questions from this section. You can choose Later once they are ready. }
          }
        </p>
      }
      <div class="sitting-tray">
        <app-capture-actions [capture]="capture" shortcuts>
          <button appUiButton variant="ghost" [loading]="leaving()" [disabled]="!questionsReady()" [title]="questionsReady() ? '' : 'Available once the questions are ready'" (click)="leave()">Later</button>
          <button appUiButton size="lg" [disabled]="!capture.ready() || leaving()" [title]="capture.ready() ? '' : 'Add a photo, a recording or text first'" [loading]="checker.checking()" (click)="done()">Done</button>
        </app-capture-actions>
      </div>
    </section>
  </div>`,
})
export class RecallStepComponent {
  readonly run = input.required<Run>();
  readonly pages = input<string>();
  /** The document the mark is in. */
  readonly source = input<string>();
  readonly recall = input<{ state: LibraryMark['recall']; error?: string }>({ state: 'generating' });
  /** React's onLater: the mark was put off. */
  readonly later = output<void>();
  private readonly practice = inject(PracticeStore);
  protected readonly capture = injectCapture(this.practice, () => recallDraft(this.run()));
  protected readonly leaving = signal(false);
  protected readonly error = signal('');
  protected readonly questionsReady = computed(() => this.recall().state === 'ready');
  protected readonly checker = injectCheck(this.capture, images => {
    this.practice.submitMarkRecall(untracked(this.run).key, { typed: this.capture.typed(), heard: spokenWords(this.capture), images });
    this.capture.clear();
  });

  constructor() {
    injectSittingKeys(() => ({ Escape: this.capture.camera() && (() => this.capture.setCamera(false)) }));
  }

  protected readonly done = () => void this.checker.check();

  protected async leave() {
    this.leaving.set(true); this.error.set('');
    try { await this.practice.later(this.run().markId!); this.later.emit(); }
    catch (failure) { this.error.set(errorText(failure)); this.leaving.set(false); }
  }
}

/** A sitting in the full-screen frame: the free recall after a mark, a question, its back, or the summary.
 * Outputs are React's callbacks: closed (onClose), retry (onRetry), finished (onDone), later (onLater; owners without one bind it like finished). */
@Component({
  selector: 'app-sitting',
  imports: [
    UiAlertComponent, UiButtonComponent, UiProgressComponent, SittingFrameComponent, SittingLoadingComponent, FocusOnMountDirective,
    SittingSummaryComponent, QuestionStepComponent, RecallStepComponent, CardBackComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { style: 'display: contents' },
  template: `<div appSittingFrame [area]="area()" [line]="line()" [closeLabel]="phase() === 'summary' ? 'Close' : 'Pause'" (closed)="closed.emit()">
    @if (progress(); as progress) {
      <app-ui-progress slot="progress" class="review-progress" [label]="progress.label" [value]="progress.value" [max]="progress.total" [valueText]="progress.text" />
    }
    @let current = run();
    @if (phase() === 'free') {
      <app-recall-step [run]="current" [pages]="pages()" [source]="source()" [recall]="recall()" (later)="later.emit()" />
    } @else if (current.error && !current.plan) {
      <div appUiAlert variant="destructive">{{ current.error }}<button appUiButton variant="ghost" size="sm" (click)="retry.emit()">Try again</button></div>
    } @else if (!current.plan) {
      <div appSittingLoading></div>
    } @else if (phase() === 'summary') {
      <section appSittingSummary [run]="current" (finished)="finished.emit()"></section>
    } @else if (!entry() || !item()) {
      <div appSittingLoading></div>
    } @else if (phase() === 'question') {
      @for (position of [current.position]; track position) { <app-question-step [run]="current" [item]="item()!" /> }
    } @else {
      <div class="sitting-stage">
        @if (entry()!.attemptId; as attemptId) {
          @for (key of [attemptId]; track key) {
            <app-card-back [item]="item()!" [entry]="entry()!" [attemptId]="attemptId" [courseId]="current.courseId" [shortcuts]="true" [footer]="true">
              <button slot="footer" appUiButton size="lg" appFocusOnMount (click)="practice.continueRun(current.key)">Next</button>
            </app-card-back>
          }
        }
      </div>
    }
  </div>`,
})
export class SittingComponent {
  readonly run = input.required<Run>();
  readonly line = input<string>();
  readonly closed = output<void>();
  readonly retry = output<void>();
  readonly finished = output<void>();
  readonly later = output<void>();
  protected readonly practice = inject(PracticeStore);
  private readonly shellLibrary = inject(SHELL_LIBRARY);
  private readonly library = this.shellLibrary.data;

  protected readonly phase = computed(() => {
    const run = this.run();
    return run.phase === 'question' && run.plan && run.position >= run.queue.length ? 'summary' : run.phase;
  });
  private readonly shown = computed(() => this.phase() === 'feedback' ? this.run().position - 1 : this.run().position);
  protected readonly entry = computed(() => this.run().queue[this.shown()]);
  protected readonly item = computed(() => {
    const entry = this.entry();
    const planned = entry && this.run().plan?.items.find(candidate => candidate.id === entry.itemId);
    return planned && entry.prompt ? { ...planned, prompt: entry.prompt } : planned;
  });
  protected readonly area = computed(() => {
    const courses = this.library()?.courses ?? [];
    const item = this.item();
    return (item && courses.find(course => course.title === item.courseTitle)) || courses.find(course => course.id === this.run().courseId);
  });
  protected readonly progress = computed(() => {
    const phase = this.phase(), total = this.run().queue.length, shown = this.shown();
    if ((phase !== 'question' && phase !== 'feedback') || total <= 1) return null;
    return { label: `Card ${shown + 1} of ${total}`, value: shown + (phase === 'feedback' ? 1 : 0), total, text: `${shown + 1} of ${total}` };
  });
  /** The mark's document and section, known before the questions are, so the recall card says what it covers. */
  private readonly marked = computed(() => {
    const markId = this.run().markId;
    if (!markId) return undefined;
    for (const detail of Object.values(this.shellLibrary.details())) {
      const mark = detail.marks.find(candidate => candidate.id === markId);
      if (mark) return { title: displayTitle(detail.title), section: mark.section, recall: mark.recall, error: mark.error };
    }
    return undefined;
  });
  protected readonly pages = computed(() => {
    const section = this.run().plan?.section ?? this.marked()?.section;
    return section ? (section.fromPage === section.toPage ? `p. ${section.fromPage}` : `pp. ${section.fromPage}–${section.toPage}`) : undefined;
  });
  protected readonly source = computed(() => this.marked()?.title);

  constructor() {
    const host = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
    // Every card, and every back, starts at its top; the frame would otherwise keep the last one's scroll.
    afterRenderEffect(() => {
      this.phase(); this.shown();
      host.querySelector('.review')?.scrollTo({ top: 0 });
    });
  }

  /** Where the mark's questions stand; the server takes Later only once they are ready. */
  protected readonly recall = computed(() => {
    // The run polls the server until the questions arrive; the document detail is not refreshed, so the run wins when it knows.
    const marked = this.marked(), run = this.run();
    if (run.plan?.items.length) return { state: 'ready' as const };
    if (run.error) return { state: 'failed' as const, error: run.error };
    if (marked) return { state: marked.recall, error: marked.error };
    return { state: run.plan ? 'none' as const : 'generating' as const };
  });
}
