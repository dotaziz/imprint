import { afterRenderEffect, ChangeDetectionStrategy, Component, DestroyRef, inject, input, untracked, viewChildren } from '@angular/core';
import { LucideX } from '@lucide/angular';
import type { Recording } from '../../../shared/answers';
import { UiButtonComponent } from '../../components/ui/button.component';
import { AudioPlayerComponent } from './audio-player.component';
import type { Players } from './marks';
import { recordingAudio, type Recordings } from './recordings';
import { SpokenTextComponent } from './spoken-text.component';

/**
 * SpokenAnswers: the local recording, with its transcript when known. `remove` (React's onRemove) is a function
 * input: without it no remove buttons are shown.
 */
@Component({
  selector: 'app-spoken-answers',
  imports: [AudioPlayerComponent, SpokenTextComponent, UiButtonComponent, LucideX],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { style: 'display: contents' },
  template: `<div class="spoken-answers">
    @for (recording of recordings(); track idOf(recording); let index = $index) {
      <figure class="spoken-answer">
        <div class="spoken-answer-bar">
          <app-audio-player [src]="audioOf(recording)" [label]="'Recording ' + (index + 1)" [seconds]="secondsOf(recording)" />
          @if (remove(); as onRemove) {
            <button appUiButton variant="icon" [attr.aria-label]="'Remove recording ' + (index + 1)" (click)="onRemove(index)"><svg lucideX [size]="14" /></button>
          }
        </div>
        @if (transcriptOf(recording); as transcript) { <figcaption>
          <app-spoken-text [text]="transcript.text" [key]="idOf(recording)" [label]="'recording ' + (index + 1)" [voice]="voice()" [save]="voice() ? correct : undefined" />
        </figcaption> }
      </figure>
    }
  </div>`,
})
export class SpokenAnswersComponent {
  readonly recordings = input.required<(Recording | string)[]>();
  readonly players = input<Players>();
  readonly remove = input<(index: number) => void>();
  /** The draft's recordings, while their words can still be corrected. */
  readonly voice = input<Recordings>();

  private readonly audios = viewChildren(AudioPlayerComponent);
  protected readonly correct = (text: string, id: string) => this.voice()!.correct(id, text);
  protected readonly idOf = (recording: Recording | string) => typeof recording === 'string' ? recording : recording.id;
  protected readonly audioOf = (recording: Recording | string) => recordingAudio(this.idOf(recording));
  protected readonly secondsOf = (recording: Recording | string) => typeof recording === 'string' ? undefined : recording.durationMs / 1000;
  /** Wrapped so an empty transcript still renders its figcaption, as React did. */
  protected readonly transcriptOf = (recording: Recording | string) => typeof recording === 'string' ? null : { text: recording.transcript };

  constructor() {
    let registered = 0;
    // React registered each <audio> through a ref callback; this keeps the players' list in step with the rendered list.
    afterRenderEffect(() => {
      const nodes = this.audios().map(player => player.audio().nativeElement);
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
