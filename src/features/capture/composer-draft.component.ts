import { ChangeDetectionStrategy, Component, computed, inject, input } from '@angular/core';
import { LucideX } from '@lucide/angular';
import { UiButtonComponent } from '../../components/ui/button.component';
import { PhotoCaptureComponent } from '../../components/photos/photo-capture.component';
import { PhotoDraftComponent } from '../../components/photos/chat-photos.component';
import { AutoCheckStore } from './auto-check.store';
import type { ComposerCapture } from './composer-capture';
import { injectStillCheck } from './live-paper';
import { LiveWordsComponent } from './live-words.component';
import { SpokenAnswersComponent } from './spoken-answers.component';
import { heardKey } from './capture';
import { SpokenTextComponent } from './spoken-text.component';
import { VoiceSetupComponent } from './voice-setup.component';

/** ComposerDraft (slot `capture:draft`): the live page and what is waiting to be sent: photos, recordings and what was said on the phone. */
@Component({
  selector: 'app-composer-draft',
  imports: [UiButtonComponent, PhotoCaptureComponent, PhotoDraftComponent, SpokenAnswersComponent, SpokenTextComponent, LiveWordsComponent, VoiceSetupComponent, LucideX],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { style: 'display: contents' },
  template: `@if (capture().camera()) {
    <div class="composer-camera" (keydown)="keydown($event)">
      <app-photo-capture [camera]="capture().lens" primary (closed)="capture().setCamera(false)" (captured)="captured($event)" />
    </div>
  }
  <app-photo-draft [photos]="capture().photos" [disabled]="disabled() || capture().photos.busy()" />
  @if (spoken()) {
    <div class="composer-spoken">
      @if (capture().voice.recordings().length) {
        <app-spoken-answers [recordings]="capture().voice.recordings()" [remove]="disabled() ? undefined : removeRecording" [voice]="disabled() ? undefined : capture().voice" />
      }
      @for (words of capture().heard(); track $index) {
        <figure class="spoken-answer spoken-answer-bar">
          <figcaption>
            <app-spoken-text [text]="words" [key]="heardKey($index)" [voice]="capture().voice" [save]="disabled() ? undefined : correctHeard" />
          </figcaption>
          @if (!disabled()) {
            <button appUiButton variant="icon" [attr.aria-label]="'Remove what you said ' + ($index + 1)" (click)="capture().removeHeard($index)"><svg lucideX [size]="14" /></button>
          }
        </figure>
      }
      @if (capture().voice.listening() || capture().voice.busy()) { <app-live-words [voice]="capture().voice" /> }
      @if (capture().voice.setup()) { <app-voice-setup [voice]="capture().voice" /> }
    </div>
  }`,
})
export class ComposerDraftComponent {
  readonly capture = input.required<ComposerCapture>();
  readonly disabled = input(false);

  private readonly autoCheck = inject(AutoCheckStore).value;
  protected readonly spoken = computed(() => {
    const { voice } = this.capture();
    return !!voice.recordings().length || !!this.capture().heard().length || voice.listening() || voice.busy() || voice.setup();
  });
  protected readonly heardKey = heardKey;
  protected readonly correctHeard = (text: string, key: string) => this.capture().correctHeard(key, text);
  protected readonly removeRecording = (index: number) => this.capture().voice.remove(index);

  constructor() {
    injectStillCheck(() => this.capture().lens, () => this.capture().camera() && this.autoCheck(), () => void this.capture().snap());
  }

  protected keydown(event: KeyboardEvent) {
    if (event.key === 'Escape' && !event.defaultPrevented) { event.stopPropagation(); this.capture().setCamera(false); }
  }

  protected captured(image: string) {
    if (this.capture().photos.add([image])) this.capture().setCamera(false);
  }
}
