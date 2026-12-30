import { afterRenderEffect, booleanAttribute, ChangeDetectionStrategy, Component, computed, ElementRef, inject, input, output, untracked, viewChild } from '@angular/core';
import { LucideX } from '@lucide/angular';
import { UiAlertComponent } from '../../components/ui/alert.component';
import { UiButtonComponent } from '../../components/ui/button.component';
import { UiCardDirective } from '../../components/ui/card.directive';
import { UiTextareaDirective } from '../../components/ui/input.directive';
import { PhotoCaptureComponent } from '../../components/photos/photo-capture.component';
import { AutoCheckStore } from './auto-check.store';
import { heardKey, type Capture } from './capture';
import { injectStillCheck } from './live-paper';
import { LiveWordsComponent } from './live-words.component';
import { SpokenAnswersComponent } from './spoken-answers.component';
import { SpokenTextComponent } from './spoken-text.component';
import { VoiceSetupComponent } from './voice-setup.component';

/**
 * React's `Page` (features/review/Capture.tsx): the learner's page for one capture, or the live camera while it is on.
 * Ported here because the sketch and connection answers use it with nothing from review.
 * `check` (React's onCheck) is a function input: with it the page is taken by itself once still (auto check on).
 * `submitted` fires on Cmd/Ctrl+Enter in the text box.
 */
@Component({
  selector: 'app-capture-page',
  imports: [UiAlertComponent, UiButtonComponent, UiCardDirective, UiTextareaDirective, PhotoCaptureComponent, SpokenAnswersComponent, SpokenTextComponent, LiveWordsComponent, VoiceSetupComponent, LucideX],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { style: 'display: contents' },
  template: `@if (capture().camera() && !locked()) {
    <div appUiCard class="review-camera">
      <app-photo-capture [camera]="capture().lens" primary (closed)="capture().setCamera(false)" (captured)="captured($event)" />
      @if (capture().photos.error(); as error) { <div appUiAlert variant="destructive" dismissible (dismiss)="capture().photos.setError('')">{{ error }}</div> }
    </div>
  } @else {
    <div appUiCard [class]="'review-page' + (blank() ? ' is-blank' : '') + (locked() ? ' is-locked' : '')">
      @if (blank() && !locked()) {
        <p class="review-page-hint">{{ hint() }}</p>
      }
      @if (capture().photos.images().length) {
        <div class="review-page-photos">@for (image of capture().photos.images(); track $index) {
          <figure class="review-page-photo">
            <img [src]="image" [alt]="'Photo ' + ($index + 1) + ' of your page'" />
            @if (!locked()) {
              <button appUiButton variant="icon" class="review-page-remove" [attr.aria-label]="'Remove photo ' + ($index + 1)" (click)="capture().photos.remove($index)"><svg lucideX [size]="14" /></button>
            }
          </figure>
        }</div>
      }
      @if (capture().voice.recordings().length) {
        <app-spoken-answers [recordings]="capture().voice.recordings()" [remove]="locked() ? undefined : removeRecording" [voice]="locked() ? undefined : capture().voice" />
      }
      @for (words of capture().heard(); track $index) {
        <figure class="spoken-answer spoken-answer-bar">
          <figcaption>
            <app-spoken-text [text]="words" [key]="heardKey($index)" [voice]="capture().voice" [save]="locked() ? undefined : correctHeard" />
          </figcaption>
          @if (!locked()) {
            <button appUiButton variant="icon" [attr.aria-label]="'Remove what you said ' + ($index + 1)" (click)="capture().removeHeard($index)"><svg lucideX [size]="14" /></button>
          }
        </figure>
      }
      @if (capture().voice.listening() || capture().voice.busy()) { <app-live-words [voice]="capture().voice" /> }
      @if (capture().voice.setup()) { <app-voice-setup [voice]="capture().voice" /> }
      @if (capture().typing()) {
        <textarea #text appUiTextarea class="review-page-text" [attr.aria-label]="label()" [attr.placeholder]="placeholder() ?? null" [value]="capture().text()"
          [readOnly]="locked()" [rows]="capture().photos.images().length ? 4 : 10" (input)="capture().setText(text.value)" (keydown)="keydown($event)"></textarea>
      }
      @if (capture().photos.error(); as error) { <div appUiAlert variant="destructive" dismissible (dismiss)="capture().photos.setError('')">{{ error }}</div> }
      @if (capture().voice.error(); as error) { <div appUiAlert variant="destructive" dismissible (dismiss)="capture().voice.setError('')">{{ error }}</div> }
    </div>
  }`,
})
export class CapturePageComponent {
  readonly capture = input.required<Capture>();
  readonly locked = input(false, { transform: booleanAttribute });
  readonly label = input.required<string>();
  readonly placeholder = input<string>();
  /** Off where the answer stays on paper, so the empty page does not offer it. */
  readonly voice = input(true, { transform: booleanAttribute });
  readonly check = input<() => void>();
  readonly submitted = output<void>();

  private readonly autoCheck = inject(AutoCheckStore).value;
  private readonly text = viewChild<ElementRef<HTMLTextAreaElement>>('text');

  protected readonly hint = computed(() => this.capture().canType()
    ? this.voice() ? 'Write on paper and add a photo, answer by voice, or type.' : 'Write on paper and add a photo, or type.'
    : 'Write on paper, then add a photo of the page.' + (this.voice() ? ' Or answer by voice.' : ''));
  protected readonly blank = computed(() => {
    const { photos, voice } = this.capture();
    return !photos.images().length && !this.capture().typing() && !voice.recordings().length && !this.capture().heard().length && !voice.listening() && !voice.busy() && !voice.setup();
  });
  protected readonly heardKey = heardKey;
  protected readonly correctHeard = (text: string, key: string) => this.capture().correctHeard(key, text);
  protected readonly removeRecording = (index: number) => this.capture().voice.remove(index);

  constructor() {
    injectStillCheck(() => this.capture().lens, () => this.capture().camera() && !this.locked() && this.autoCheck() && !!this.check(), () => this.check()?.());
    // React's autoFocus: focus the text box when it appears, unless locked or already written in.
    let focused: HTMLTextAreaElement | undefined;
    afterRenderEffect(() => {
      const node = this.text()?.nativeElement;
      if (!node || node === focused) return;
      focused = node;
      if (untracked(() => !this.locked() && !this.capture().text())) node.focus();
    });
  }

  protected captured(image: string) {
    if (this.capture().photos.add([image])) this.capture().setCamera(false);
  }

  protected keydown(event: KeyboardEvent) {
    if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) { event.preventDefault(); this.submitted.emit(); }
  }
}
