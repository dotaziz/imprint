import { ChangeDetectionStrategy, Component, computed, effect, input, linkedSignal, output, signal, untracked } from '@angular/core';
import { LucideRotateCw } from '@lucide/angular';
import type { Chapter, MindMap } from '../../../shared/mindmaps';
import { UiAlertComponent } from '../../components/ui/alert.component';
import { UiButtonComponent } from '../../components/ui/button.component';
import { UiImprintLoaderComponent } from '../../components/ui/imprint-mark.component';
import { photoSource } from '../../components/study/photos';
import { errorText, requestJson } from '../../lib/api';
import { injectCaptureState, injectCheck } from './capture';
import { CaptureActionsComponent } from './capture-actions.component';
import { CapturePageComponent } from './capture-page.component';
import { MarkedPhotoComponent } from './marked-photo.component';
import { pinsOn } from './marks';
import { sketchSeen } from './sketches.store';

export { injectChapterBreak, type ChapterBreak } from './chapter-break';

const POLL_MS = 3000, POLLS = 80;
const timeZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;
const plural = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;

/** SketchStep: at a chapter break, draw the chapter from memory, then see what it left out on your own page. */
@Component({
  selector: 'app-sketch-step',
  imports: [UiAlertComponent, UiButtonComponent, UiImprintLoaderComponent, CaptureActionsComponent, CapturePageComponent, MarkedPhotoComponent, LucideRotateCw],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { style: 'display: contents' },
  template: `@let current = map();
  @if (!current || again()) {
    <div class="review-answer">
      <section class="review-question" aria-label="Question">
        <p class="review-prompt">Draw {{ chapter().title }} from memory as a mind map.</p>
      </section>
      <section class="review-work" aria-label="Your mind map">
        <app-capture-page [capture]="capture" label="Your mind map" [check]="checkNow" (submitted)="checkNow()" />
        @if (error()) { <div appUiAlert variant="destructive" dismissible (dismiss)="error.set('')">{{ error() }}</div> }
        <app-capture-actions [capture]="capture" [voice]="false">
          <button appUiButton variant="ghost" [disabled]="busy()" (click)="done.emit()">Later</button>
          <button appUiButton size="lg" [disabled]="!capture.photos.images().length && !capture.live()" [title]="capture.photos.images().length || capture.live() ? '' : 'Add a photo of your sketch first'" [loading]="busy()" (click)="checkNow()">Done</button>
        </app-capture-actions>
      </section>
    </div>
  } @else {
    <div class="sketch">
      <figure class="review-sheet" aria-label="Your mind map">
        @for (id of current.snapshotIds; track id; let index = $index) {
          <app-marked-photo [src]="photoSource(id)" [pins]="pinsOn(missing(), index)" [label]="'Photo ' + (index + 1) + ' of your mind map'" />
        }
      </figure>
      <article class="sketch-result" aria-live="polite">
        @if (current.status === 'pending') {
          <app-ui-imprint-loader [size]="36" label="Reading your mind map" />
        } @else if (current.status === 'failed') {
          <div appUiAlert variant="destructive">{{ current.error ?? 'Reading failed.' }}<button appUiButton variant="ghost" size="sm" (click)="retry()"><svg lucideRotateCw [size]="14" />Retry</button></div>
        } @else if (!readable()) {
          <h2>{{ current.evidence === 'irrelevant' ? 'Not a mind map of this chapter' : "Couldn't read it" }}</h2>
        } @else {
          <h2>{{ missing().length ? plural(missing().length, 'part', 'parts') + ' missing' : 'Nothing missing' }}</h2>
          @if (missing().length) {
            <ol class="error-lines">@for (gap of missing(); track $index) { <li>{{ gap.line }}</li> }</ol>
          }
          @if (current.connectionIds?.length) {
            <p>{{ plural(current.connectionIds!.length, 'line you drew is now a link', 'lines you drew are now links') }}</p>
          }
          @if (current.broughtBack) { <p class="review-back">{{ plural(current.broughtBack, 'question comes', 'questions come') }} back today</p> }
        }
        @if (error()) { <div appUiAlert variant="destructive" dismissible (dismiss)="error.set('')">{{ error() }}</div> }
        <div class="sketch-actions">
          @if (current.status === 'complete' && !readable()) { <button appUiButton variant="outline" (click)="again.set(true)">Retake</button> }
          <button appUiButton size="lg" (click)="done.emit()">Done</button>
        </div>
      </article>
    </div>
  }`,
})
export class SketchStepComponent {
  readonly markId = input.required<string>();
  readonly chapter = input.required<Chapter>();
  readonly existing = input.required<MindMap | null>();
  readonly done = output<void>();

  private readonly text = signal('');
  protected readonly capture = injectCaptureState(() => 'sketch:' + this.markId(), this.text, value => this.text.set(value));
  /** useMindMap: starts from `existing`, then follows the reading until it is no longer pending. */
  protected readonly map = linkedSignal<MindMap | null>(() => this.existing());
  protected readonly busy = signal(false);
  protected readonly error = signal('');
  protected readonly again = signal(false);
  private readonly checker = injectCheck(this.capture, images => void this.send(images));
  protected readonly checkNow = () => void this.checker.check();

  protected readonly missing = computed(() => this.map()?.missing ?? []);
  protected readonly readable = computed(() => this.map()?.status === 'complete' && this.map()?.evidence === 'readable');
  protected readonly photoSource = photoSource;
  protected readonly pinsOn = pinsOn;
  protected readonly plural = plural;

  constructor() {
    const pending = computed(() => { const map = this.map(); return map?.status === 'pending' ? map.id : null; });
    effect(onCleanup => {
      const id = pending();
      if (!id) return;
      let live = true, polls = 0, timer = 0;
      const load = () => requestJson<MindMap>('/api/mindmaps/' + encodeURIComponent(id), { cache: 'no-store' }, { timeoutMs: 30_000 }).then(next => {
        if (!live) return;
        if (next.status !== 'pending') this.map.set(next);
        else if (++polls < POLLS) timer = window.setTimeout(load, POLL_MS);
      }, () => { if (live && ++polls < POLLS) timer = window.setTimeout(load, POLL_MS); });
      timer = window.setTimeout(load, POLL_MS);
      onCleanup(() => { live = false; window.clearTimeout(timer); });
    });

    const seenKey = computed(() => { const map = this.map(); return map ? `${map.id}|${map.status}|${this.again()}` : ''; });
    effect(() => {
      if (!seenKey()) return;
      const map = untracked(this.map);
      if (map && map.status !== 'pending' && !map.seenAt && !untracked(this.again)) void sketchSeen(map.id).catch(() => undefined);
    });
  }

  private async send(images: string[]) {
    if (!images.length || this.busy()) return;
    this.busy.set(true); this.error.set('');
    try {
      const created = await requestJson<MindMap>('/api/mindmaps', { method: 'POST', body: JSON.stringify({ id: crypto.randomUUID(), markId: this.markId(), images, timeZone: timeZone() }) }, { timeoutMs: 60_000 });
      this.capture.clear(); this.again.set(false); this.map.set(created);
    } catch (failure) { this.error.set(errorText(failure)); }
    finally { this.busy.set(false); }
  }

  protected async retry() {
    const map = this.map();
    if (!map) return;
    this.error.set('');
    try { this.map.set(await requestJson<MindMap>('/api/mindmaps/' + encodeURIComponent(map.id) + '/retry', { method: 'POST', body: '{}' }, { timeoutMs: 30_000 })); }
    catch (failure) { this.error.set(errorText(failure)); }
  }
}
