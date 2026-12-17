import { ChangeDetectionStrategy, Component, inject, input, signal } from '@angular/core';
import { errorText } from '../../lib/api';
import { UiAlertComponent } from '../../components/ui/alert.component';
import { UiButtonComponent } from '../../components/ui/button.component';
import { CaptureActionsComponent } from '../capture/capture-actions.component';
import { CapturePageComponent } from '../capture/capture-page.component';
import { injectCapture, injectCheck, spokenWords } from '../review/capture';
import type { WrittenAnswer } from './practice-api';
import { PracticeStore } from './practice.store';

/** An answer on paper, live paper, a notes page or by voice, through the shared capture; typed only when typed answers are on.
 * `deliver` (React's onDone) is a function input so its failure shows here. `done` labels the button, `timer` follows it.
 * Projected content sits before the button (React's actions). Done stays off while `locked`, such as before the sitting's ten minutes are up. */
@Component({
  selector: 'div[appPaperAnswer]',
  imports: [UiAlertComponent, UiButtonComponent, CaptureActionsComponent, CapturePageComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'practice-paper' },
  template: `<app-capture-page [capture]="capture" [label]="label()" [check]="locked() ? undefined : submit" (submitted)="submit()" />
    @if (error()) { <div appUiAlert variant="destructive" dismissible (dismiss)="error.set('')">{{ error() }}</div> }
    <app-capture-actions [capture]="capture">
      <ng-content />
      <button appUiButton [disabled]="!capture.ready() || locked()" [loading]="busy() || checker.checking()" (click)="submit()">{{ done() }}@if (timer()) {<span class="practice-timer">{{ timer() }}</span>}</button>
    </app-capture-actions>`,
})
export class PaperAnswerComponent {
  readonly draft = input.required<string>();
  readonly label = input.required<string>();
  readonly done = input('Submit');
  readonly timer = input<string>();
  readonly locked = input(false);
  readonly deliver = input.required<(answer: WrittenAnswer) => Promise<void> | void>();
  private readonly practice = inject(PracticeStore);
  protected readonly capture = injectCapture(this.practice, () => this.draft());
  protected readonly busy = signal(false);
  protected readonly error = signal('');
  protected readonly checker = injectCheck(this.capture, images => void this.send(images));

  protected readonly submit = () => { if (!this.locked()) void this.checker.check(); };

  private async send(images: string[]) {
    if (this.busy()) return;
    this.busy.set(true); this.error.set('');
    try {
      await this.deliver()({ typed: this.capture.typed(), heard: spokenWords(this.capture), images });
      this.capture.clear();
    } catch (failure) { this.error.set(errorText(failure)); }
    finally { this.busy.set(false); }
  }
}
