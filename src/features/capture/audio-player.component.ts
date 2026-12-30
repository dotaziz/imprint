import { ChangeDetectionStrategy, Component, computed, ElementRef, input, linkedSignal, signal, viewChild } from '@angular/core';
import { LucidePause, LucidePlay } from '@lucide/angular';
import { UiButtonComponent } from '../../components/ui/button.component';
import { UiSliderComponent } from '../../components/ui/slider.component';
import { clock } from './marks';

/** One recording: play or pause, where it is, and how long it is. `seconds` is its length when already known. */
@Component({
  selector: 'app-audio-player',
  imports: [UiButtonComponent, UiSliderComponent, LucidePause, LucidePlay],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'audio-player', role: 'group', '[attr.aria-label]': 'label()' },
  template: `<audio #audio preload="metadata" [src]="src()" (durationchange)="measure(audio)" (timeupdate)="position.set(audio.currentTime)"
      (play)="playing.set(true)" (pause)="playing.set(false)" (error)="failed.set(true)"></audio>
    @if (failed()) { <span class="audio-player-time">This recording can't be played.</span> } @else {
      <button appUiButton variant="icon" [attr.aria-label]="playing() ? 'Pause' : 'Play'" (click)="toggle(audio)">
        @if (playing()) { <svg lucidePause [size]="16" /> } @else { <svg lucidePlay [size]="16" /> }
      </button>
      <app-ui-slider [value]="position()" (valueChange)="seek(audio, $event)" [max]="length() || 1" [step]="0.1" [largeStep]="5" label="Position" [valueText]="clock" />
      <span class="audio-player-time">{{ clock(position()) }} / {{ length() ? clock(length()) : '–:––' }}</span>
    }`,
})
export class AudioPlayerComponent {
  readonly src = input.required<string>();
  readonly label = input.required<string>();
  readonly seconds = input<number>();

  /** For createPlayers(), which starts a recording from a marked moment. */
  readonly audio = viewChild.required<ElementRef<HTMLAudioElement>>('audio');
  protected readonly clock = clock;
  protected readonly playing = signal(false);
  protected readonly position = signal(0);
  protected readonly failed = linkedSignal({ source: this.src, computation: () => false });
  private readonly measured = signal(0);
  protected readonly length = computed(() => this.measured() || this.seconds() || 0);

  protected measure(audio: HTMLAudioElement) { if (Number.isFinite(audio.duration)) this.measured.set(audio.duration); }

  protected toggle(audio: HTMLAudioElement) {
    if (audio.paused) audio.play().catch((error: unknown) => {
      // Pausing before the sound has loaded also rejects play(); that is not a failure.
      if (!(error instanceof DOMException && error.name === 'AbortError')) this.failed.set(true);
    });
    else audio.pause();
  }

  protected seek(audio: HTMLAudioElement, seconds: number) {
    this.position.set(seconds);
    audio.currentTime = seconds;
  }
}
