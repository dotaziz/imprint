import { afterRenderEffect, ChangeDetectionStrategy, Component, DestroyRef, ElementRef, inject, input, untracked, viewChildren } from '@angular/core';
import { LucideX } from '@lucide/angular';
import type { Recording } from '../../../shared/answers';
import { UiButtonComponent } from '../../components/ui/button.component';
import type { Players } from './marks';
import { recordingAudio } from './recordings';

/**
 * SpokenAnswers: the local recording, with its transcript when known. `remove` (React's onRemove) is a function
 * input: without it no remove buttons are shown.
 */
@Component({
  selector: 'app-spoken-answers',
  imports: [UiButtonComponent, LucideX],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { style: 'display: contents' },
  template: `<div class="spoken-answers">
    @for (recording of recordings(); track idOf(recording); let index = $index) {
      <figure class="spoken-answer">
        <div class="spoken-answer-bar">
          <audio #audio controls preload="metadata" [src]="audioOf(recording)" [attr.aria-label]="'Recording ' + (index + 1)"></audio>
          @if (remove(); as onRemove) {
            <button appUiButton variant="icon" [attr.aria-label]="'Remove recording ' + (index + 1)" (click)="onRemove(index)"><svg lucideX [size]="14" /></button>
          }
        </div>
        @if (transcriptOf(recording); as transcript) { <figcaption class="spoken-transcript">{{ transcript.text }}</figcaption> }
      </figure>
    }
  </div>`,
})
export class SpokenAnswersComponent {
  readonly recordings = input.required<(Recording | string)[]>();
  readonly players = input<Players>();
  readonly remove = input<(index: number) => void>();

  private readonly audios = viewChildren<ElementRef<HTMLAudioElement>>('audio');
  protected readonly idOf = (recording: Recording | string) => typeof recording === 'string' ? recording : recording.id;
  protected readonly audioOf = (recording: Recording | string) => recordingAudio(this.idOf(recording));
  /** Wrapped so an empty transcript still renders its figcaption, as React did. */
  protected readonly transcriptOf = (recording: Recording | string) => typeof recording === 'string' ? null : { text: recording.transcript };

  constructor() {
    let registered = 0;
    // React registered each <audio> through a ref callback; this keeps the players' list in step with the rendered list.
    afterRenderEffect(() => {
      const nodes = this.audios().map(audio => audio.nativeElement);
      const players = this.players();
      untracked(() => {
        if (!players) return;
        nodes.forEach((node, index) => players.register(index)(node));
        for (let index = nodes.length; index < registered; index++) players.register(index)(null);
        registered = nodes.length;
      });
    });
    inject(DestroyRef).onDestroy(() => {
      const players = this.players();
      for (let index = 0; index < registered; index++) players?.register(index)(null);
    });
  }
}
