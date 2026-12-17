import { ChangeDetectionStrategy, Component, input, output, signal } from '@angular/core';
import type { ConnectionPrompt } from '../../../shared/learnings';
import { errorText } from '../../lib/api';
import { UiAlertComponent } from '../../components/ui/alert.component';
import { UiButtonComponent } from '../../components/ui/button.component';
import { injectCaptureState, injectCheck } from '../capture/capture';
import { CaptureActionsComponent } from '../capture/capture-actions.component';
import { CapturePageComponent } from '../capture/capture-page.component';
import { connectionsApi } from './connections-api';

/**
 * RelateAnswer: the learner's answer to "How does A relate to B?", on paper or through the shared capture.
 * `later` (React's onLater) is a function input: the Later button shows only with it.
 */
@Component({
  selector: 'app-relate-answer',
  imports: [UiAlertComponent, UiButtonComponent, CaptureActionsComponent, CapturePageComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { style: 'display: contents' },
  template: `<div class="relate-answer">
    <app-capture-page [capture]="capture" label="How they relate" [check]="checkNow" (submitted)="checkNow()" />
    @if (error()) { <div appUiAlert variant="destructive" dismissible (dismiss)="error.set('')">{{ error() }}</div> }
    <app-capture-actions [capture]="capture">
      @if (later(); as onLater) { <button appUiButton variant="ghost" [disabled]="busy()" (click)="onLater()">Later</button> }
      <button appUiButton [disabled]="!capture.ready()" [title]="capture.ready() ? '' : 'Add a photo, a recording or text first'" [loading]="busy()" (click)="checkNow()">Done</button>
    </app-capture-actions>
  </div>`,
})
export class RelateAnswerComponent {
  readonly prompt = input.required<ConnectionPrompt>();
  readonly later = input<() => void>();
  readonly answered = output<void>();

  private readonly text = signal('');
  protected readonly capture = injectCaptureState(() => 'relate:' + this.prompt().id, this.text, value => this.text.set(value));
  protected readonly busy = signal(false);
  protected readonly error = signal('');
  private readonly checker = injectCheck(this.capture, images => void this.send(images));
  protected readonly checkNow = () => void this.checker.check();

  private async send(images: string[]) {
    if (this.busy()) return;
    const answerText = [this.capture.typed(), this.capture.voice.transcript()].filter(Boolean).join('\n\n');
    this.busy.set(true); this.error.set('');
    try {
      await connectionsApi.answer(this.prompt().id, { ...(answerText ? { answerText } : {}), ...(images.length ? { images } : {}) });
      this.capture.clear();
      this.answered.emit();
    } catch (failure) { this.error.set(errorText(failure)); this.busy.set(false); }
  }
}
