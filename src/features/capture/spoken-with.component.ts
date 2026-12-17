import { ChangeDetectionStrategy, Component, input } from '@angular/core';
import { SpokenAnswersComponent } from './spoken-answers.component';

/** SpokenWith (slot `capture:spoken-with`): recordings and words said with a message, as the transcript shows them. */
@Component({
  selector: 'app-spoken-with',
  imports: [SpokenAnswersComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { style: 'display: contents' },
  template: `@if (recordingIds()?.length || spoken()) {
    <div class="message-spoken">
      @if (recordingIds()?.length) { <app-spoken-answers [recordings]="recordingIds()!" /> }
      @if (spoken()) { <p class="spoken-transcript">{{ spoken() }}</p> }
    </div>
  }`,
})
export class SpokenWithComponent {
  readonly recordingIds = input<string[] | undefined>([]);
  readonly spoken = input<string>();
}
