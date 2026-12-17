import { booleanAttribute, ChangeDetectionStrategy, Component, computed, DestroyRef, effect, inject, input, output, signal } from '@angular/core';
import { LucidePlay, LucideSquare } from '@lucide/angular';
import { UiAlertComponent } from '../../components/ui/alert.component';
import { UiButtonComponent } from '../../components/ui/button.component';
import type { BlockResultOf, BlockRevealOf, BlockSpecOf } from './block-types';

/** Only voices installed on this computer: the clip never leaves it. */
function localVoice(lang: string) {
  const voices = typeof speechSynthesis === 'undefined' ? [] : speechSynthesis.getVoices().filter(voice => voice.localService);
  const base = lang.split('-')[0].toLowerCase();
  return voices.find(voice => voice.lang === lang) ?? voices.find(voice => voice.lang.toLowerCase().startsWith(base));
}

/** A clip spoken by the computer's own voice, limited to a few plays; the answer is spoken or written as usual. */
@Component({
  selector: 'app-audio-block',
  imports: [UiAlertComponent, UiButtonComponent, LucidePlay, LucideSquare],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { style: 'display: contents' },
  template: `@if (settled() && !voice()) {
      <div appUiAlert>This computer has no voice for this language.</div>
    } @else {
      <div class="audio-block">
        <button appUiButton variant="outline" size="lg" [disabled]="!voice() || (!speaking() && left() <= 0)" [attr.aria-pressed]="speaking()" (click)="play()">
          @if (speaking()) { <svg lucideSquare [size]="16" /> } @else { <svg lucidePlay [size]="16" /> }{{ speaking() ? 'Stop' : 'Play' }}
        </button>
        @if (reveal()) { <blockquote class="audio-block-text" [attr.lang]="spec().lang">{{ spec().say }}</blockquote> }
      </div>
    }`,
})
export class AudioBlockComponent {
  readonly spec = input.required<BlockSpecOf<'audio'>>();
  readonly result = input<BlockResultOf<'audio'>>();
  readonly locked = input(false, { transform: booleanAttribute });
  readonly reveal = input<BlockRevealOf<'audio'>>();
  readonly itemId = input('');
  readonly resultChange = output<BlockResultOf<'audio'>>();

  protected readonly voice = signal<SpeechSynthesisVoice | undefined>(undefined);
  protected readonly settled = signal(false);
  protected readonly speaking = signal(false);
  private readonly plays = computed(() => this.result()?.plays ?? 0);
  protected readonly left = computed(() => this.reveal() ? Infinity : this.spec().plays - this.plays());

  constructor() {
    // useLocalVoice: voices load late in some browsers, so look again on voiceschanged and once more after a moment.
    effect(onCleanup => {
      const lang = this.spec().lang;
      const found = localVoice(lang);
      this.voice.set(found);
      this.settled.set(!!found);
      if (typeof speechSynthesis === 'undefined') { this.settled.set(true); return; }
      const update = () => { this.voice.set(localVoice(lang)); this.settled.set(true); };
      update();
      const late = window.setTimeout(update, 1500);
      speechSynthesis.addEventListener('voiceschanged', update);
      onCleanup(() => { window.clearTimeout(late); speechSynthesis.removeEventListener('voiceschanged', update); });
    });
    inject(DestroyRef).onDestroy(() => { if (typeof speechSynthesis !== 'undefined') speechSynthesis.cancel(); });
  }

  protected play() {
    const voice = this.voice();
    if (!voice) return;
    if (this.speaking()) { speechSynthesis.cancel(); this.speaking.set(false); return; }
    if (this.left() <= 0) return;
    const spec = this.spec();
    const utterance = new SpeechSynthesisUtterance(spec.say);
    utterance.voice = voice; utterance.lang = voice.lang; utterance.rate = spec.rate;
    utterance.onend = utterance.onerror = () => this.speaking.set(false);
    speechSynthesis.cancel();
    speechSynthesis.speak(utterance);
    this.speaking.set(true);
    if (!this.reveal() && !this.locked()) this.resultChange.emit({ kind: 'audio', plays: this.plays() + 1 });
  }
}
