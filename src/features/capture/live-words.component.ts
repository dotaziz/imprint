import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';
import { UiImprintLoaderComponent } from '../../components/ui/imprint-mark.component';
import { clock } from './marks';
import type { Recordings } from './recordings';

/** What the learner is saying, while they say it and until the saved transcript replaces it. Words that may still change are muted. */
@Component({
  selector: 'app-live-words',
  imports: [UiImprintLoaderComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'live-words' },
  template: `@if (voice().listening()) {
      <div class="live-words-head">
        <span class="capture-listening" role="status">Listening</span>
        <span class="live-words-levels" aria-hidden="true">
          @for (level of voice().levels(); track $index) { <i [style.transform]="'scaleY(' + (0.12 + level * 0.88) + ')'"></i> }
        </span>
        <span class="live-words-time" role="timer">{{ time() }}</span>
      </div>
    } @else if (voice().busy()) {
      <div class="live-words-head" role="status">
        <app-ui-imprint-loader [size]="18" aria-hidden="true" />
        <span class="live-words-writing">Still writing down what you said…</span>
      </div>
    }
    @if (voice().live(); as heard) {
      @if (heard.settled || heard.pending) {
        <p class="spoken-transcript">{{ heard.settled }} <span class="live-words-pending">{{ heard.pending }}</span>
          @if (voice().busy() || voice().behind()) { <span class="live-words-dots" aria-hidden="true"><i></i><i></i><i></i></span> }</p>
      }
    }`,
})
export class LiveWordsComponent {
  readonly voice = input.required<Recordings>();
  protected readonly time = computed(() => clock(this.voice().seconds()));
}
