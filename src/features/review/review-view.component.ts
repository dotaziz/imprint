import { ChangeDetectionStrategy, Component, computed, effect, inject, input, signal, untracked } from '@angular/core';
import { Location } from '@angular/common';
import { Router } from '@angular/router';
import { UiAlertComponent } from '../../components/ui/alert.component';
import { UiButtonComponent } from '../../components/ui/button.component';
import { UiSelectComponent } from '../../components/ui/select.component';
import { PageHeaderComponent } from '../../components/page-header.component';
import { practicePath, withPreview } from '../../app/routes';
import { RouteState } from '../../app/route-state.service';
import { NavigationService } from '../../app/navigation.service';
import { SHELL_LIBRARY } from '../../app/shell-ports';
import { PracticeStore, runKey, type Run } from '../practice/practice.store';
import { injectChapterBreak, SketchStepComponent } from '../capture/sketch-step.component';
import { SittingComponent } from './sitting.component';
import { SittingFrameComponent, SittingLoadingComponent } from './sitting-frame.component';
import { LandingComponent } from './landing.component';

type Mark = { courseId: string; markId: string };

/** useClose: back where the learner came from, or Home when the sitting was opened directly. Call in an injection context. */
function injectClose() {
  const routeState = inject(RouteState);
  const router = inject(Router);
  const location = inject(Location);
  return () => {
    const { key, search } = untracked(routeState.location);
    if (key === 'default') void router.navigateByUrl(withPreview('/', search), { replaceUrl: true });
    else location.back();
  };
}

function injectArea(courseId: () => string | undefined) {
  const library = inject(SHELL_LIBRARY).data;
  return computed(() => library()?.courses.find(course => course.id === courseId()));
}

/** A sitting on what was just read (a mark), then a chapter sketch when the mark ended a chapter. */
@Component({
  selector: 'app-mark-review',
  imports: [SittingComponent, SittingFrameComponent, SittingLoadingComponent, SketchStepComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { style: 'display: contents' },
  template: `@if (sketching() && chapter(); as chapter) {
      <div appSittingFrame [area]="area()" (closed)="close()">
        <app-sketch-step [markId]="mark().markId" [chapter]="chapter" [existing]="chapterBreak()?.mindMap ?? null" (done)="close()" />
      </div>
    } @else if (run(); as run) {
      <app-sitting [run]="run" (closed)="close()" (retry)="practice.retryMark(mark().markId)" (later)="later()" (finished)="done()" />
    } @else {
      <div appSittingFrame [area]="area()" (closed)="close()"><div appSittingLoading></div></div>
    }`,
})
export class MarkReviewComponent {
  readonly mark = input.required<Mark>();
  protected readonly practice = inject(PracticeStore);
  protected readonly close = injectClose();
  private readonly key = computed(() => runKey.mark(this.mark().markId));
  protected readonly chapterBreak = injectChapterBreak(() => this.mark().markId);
  protected readonly sketching = signal(new URLSearchParams(inject(RouteState).location().search).has('sketch'));
  protected readonly run = computed(() => this.practice.runs()[this.key()]);
  protected readonly area = injectArea(() => this.mark().courseId);
  protected readonly chapter = computed(() => this.chapterBreak()?.chapter ?? this.chapterBreak()?.mindMap?.chapter);

  constructor() {
    effect(() => {
      const { courseId, markId } = this.mark();
      untracked(() => this.practice.openMark(courseId, markId));
    });
  }

  protected later() {
    if (this.practice.runs()[this.key()]) this.practice.finish(this.key());
    this.close();
  }

  protected done() {
    if (this.practice.runs()[this.key()]) this.practice.finish(this.key());
    const found = this.chapterBreak();
    if (found?.chapter && found.mindMap?.status !== 'complete') this.sketching.set(true); else this.close();
  }
}

const TRY_FIRST = 'Have a go. Wrong is fine.';

/** Questions the agent prepared before the learner reads a section. */
@Component({
  selector: 'app-pretest-review',
  imports: [SittingComponent, SittingFrameComponent, SittingLoadingComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { style: 'display: contents' },
  template: `@if (run(); as run) {
      <app-sitting [run]="run" [line]="line" (closed)="close()" (retry)="start()" (finished)="done()" (later)="done()" />
    } @else {
      <div appSittingFrame [area]="area()" [line]="line" (closed)="close()"><div appSittingLoading></div></div>
    }`,
})
export class PretestReviewComponent {
  readonly pretest = input.required<string>();
  readonly courseId = input<string>();
  protected readonly practice = inject(PracticeStore);
  protected readonly close = injectClose();
  protected readonly line = TRY_FIRST;
  private readonly key = computed(() => runKey.pretest(this.pretest()));
  protected readonly run = computed(() => this.practice.runs()[this.key()]);
  protected readonly area = injectArea(() => this.courseId());

  constructor() {
    effect(() => {
      this.pretest(); this.courseId();
      untracked(() => this.start());
    });
  }

  protected start() { void this.practice.startPretest(this.pretest(), this.courseId()); }
  protected done() { this.practice.finish(this.key()); this.close(); }
}

/** The Review page, and the practice sitting it starts. */
@Component({
  selector: 'app-session-review',
  imports: [UiAlertComponent, UiButtonComponent, UiSelectComponent, PageHeaderComponent, SittingComponent, SittingLoadingComponent, LandingComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { style: 'display: contents' },
  template: `@if (run(); as run) {
      <app-sitting [run]="run" (closed)="leave()" (retry)="retry(run)" (finished)="finished(run)" (later)="finished(run)" />
    } @else {
      <section class="page review-screen">
        <header appPageHeader [title]="'Review'">
          @if (!offer() && areas().length > 1) {
            <app-ui-select slot="actions" compact ariaLabel="Area" [value]="courseId() ?? 'all'" [options]="areaOptions()" (valueChange)="pickArea($event)" />
          }
          @if (!offer() && due() > 0) {
            <button slot="actions" appUiButton size="lg" (click)="startHere()">Start</button>
          }
        </header>
        @if (practice.overviewError()) {
          <div appUiAlert variant="destructive">{{ practice.overviewError() }}<button appUiButton variant="ghost" size="sm" (click)="practice.refresh()">Try again</button></div>
        }
        @if (!practice.overview()) {
          @if (!practice.overviewError()) { <div appSittingLoading></div> }
        } @else {
          <app-review-landing [courseId]="courseId()" [offer]="offer()" (startIdeas)="startHere($event)" />
        }
      </section>
    }`,
})
export class SessionReviewComponent {
  readonly courseId = input<string>();
  readonly tag = input<string>();
  readonly startNow = input(false);
  protected readonly practice = inject(PracticeStore);
  private readonly close = injectClose();
  private readonly navigation = inject(NavigationService);
  private readonly routeState = inject(RouteState);
  private readonly active = computed(() => { const active = this.practice.active(); return active ? this.practice.runs()[active] : undefined; });
  protected readonly run = computed(() => { const active = this.active(); return active?.plan && !active.queue.length ? undefined : active; });
  protected readonly due = computed(() => {
    const overview = this.practice.overview(), courseId = this.courseId();
    return (courseId ? overview?.courses.find(item => item.courseId === courseId) : overview)?.due ?? 0;
  });
  protected readonly offer = computed(() => {
    const query = new URLSearchParams(this.routeState.location().search);
    return query.has('recall') ? 'recall' as const : query.has('week') ? 'weekly' as const : undefined;
  });
  protected readonly areas = computed(() => this.practice.overview()?.courses ?? []);
  protected readonly areaOptions = computed(() => [{ value: 'all', label: 'All areas' }, ...this.areas().map(area => ({ value: area.courseId, label: area.title }))]);
  private opened = false;
  private autoStarted = false;
  private sittingOffered = false;

  constructor() {
    // Loads beside the overview, so the page fills in one step.
    void this.practice.loadIdeas(true);
    // A planned run with no questions is over before it starts.
    effect(() => {
      const active = this.active();
      if (active?.plan && !active.queue.length) untracked(() => this.practice.finish(active.key));
    });
    // Once the overview first arrives: resume the paused sitting, or start one when the link asked for it.
    effect(() => {
      if (!this.practice.overview()) return;
      untracked(() => {
        if (this.opened) return;
        this.opened = true;
        const active = this.active(), tag = this.tag(), courseId = this.courseId(), startNow = this.startNow();
        if (this.offer()) { if (active) this.practice.setActive(null); return; }
        if (active) return;
        const paused = this.practice.runs()[runKey.practice];
        this.autoStarted = !!(tag || courseId || startNow);
        if (paused && !paused.ideas && paused.courseId === courseId && paused.tag === tag) this.practice.setActive(paused.key);
        else if (tag || ((courseId || startNow) && this.due() > 0)) this.start();
      });
    });
    // A recall offer opens its ten-minute sitting right away.
    effect(() => {
      const target = this.courseId() || this.practice.overview()?.courses[0]?.courseId;
      if (this.offer() !== 'recall' || !target) return;
      untracked(() => {
        if (this.sittingOffered) return;
        this.sittingOffered = true;
        if (!this.practice.sitting()) this.practice.startSitting(target);
      });
    });
  }

  private start(ideas?: string[]) {
    const courseId = this.courseId(), tag = this.tag();
    const paused = this.practice.runs()[runKey.practice];
    if (paused && (ideas || paused.ideas || paused.courseId !== courseId || paused.tag !== tag)) this.practice.finish(paused.key);
    void this.practice.startSession('practice', ideas ? undefined : courseId, ideas ? undefined : tag, ideas);
  }

  protected startHere(ideas?: string[]) { this.autoStarted = false; this.start(ideas); }
  protected leave() { this.practice.setActive(null); if (this.autoStarted) this.close(); }
  protected retry(run: Run) {
    void this.practice.startSession(run.source === 'weekly' ? 'weekly' : 'practice', run.courseId, run.tag, run.ideas);
  }
  protected finished(run: Run) {
    this.practice.finish(run.key);
    if (run.source === 'practice' && !run.ideas && this.autoStarted) this.close();
  }
  protected pickArea(value: string) {
    this.navigation.go(practicePath(value === 'all' ? undefined : value), true);
  }
}

/** The `view:review` slot (React's ReviewView): a mark's sitting, a pretest, or the Review page. Inputs as the frame passes them. */
@Component({
  selector: 'app-review-view',
  imports: [MarkReviewComponent, PretestReviewComponent, SessionReviewComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { style: 'display: contents' },
  template: `@if (mark(); as mark) {
      @for (key of [mark.courseId + ':' + mark.markId]; track key) { <app-mark-review [mark]="mark" /> }
    } @else if (pretest(); as pretest) {
      <app-pretest-review [pretest]="pretest" [courseId]="courseId()" />
    } @else {
      <app-session-review [courseId]="courseId()" [tag]="tag()" [startNow]="!!startNow()" />
    }`,
})
export class ReviewViewComponent {
  readonly courseId = input<string>();
  readonly tag = input<string>();
  readonly pretest = input<string>();
  readonly startNow = input<boolean>();
  readonly mark = input<Mark>();
}
