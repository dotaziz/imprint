import { ChangeDetectionStrategy, Component, inject, input, output, signal } from '@angular/core';
import { errorText } from '../../lib/api';
import { UiAlertComponent } from '../../components/ui/alert.component';
import { UiButtonComponent } from '../../components/ui/button.component';
import { PracticeStore } from '../practice/practice.store';
import { CaptureActionsComponent } from '../capture/capture-actions.component';
import { CapturePageComponent } from '../capture/capture-page.component';
import { injectCapture, injectCheck } from './capture';

export type SentPage = { images: string[]; recordingIds: string[]; text: string; heard: string };

/** A page handed in after the reveal, in place of the learner's page: a clearer copy, or the idea said back.
 * `send` is a function input so its failure shows here; `cancelled` leaves it. Recreate it per draft (React keyed it). */
@Component({
  selector: 'section[appSendPage]',
  imports: [UiAlertComponent, UiButtonComponent, CaptureActionsComponent, CapturePageComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'sitting-work', '[attr.aria-label]': 'label()' },
  template: `<app-capture-page [capture]="capture" [label]="label()" (submitted)="check()" />
    @if (error()) { <div appUiAlert variant="destructive" dismissible (dismiss)="error.set('')">{{ error() }}</div> }
    <div class="sitting-tray">
      <app-capture-actions [capture]="capture">
        <button appUiButton variant="ghost" [disabled]="sending()" (click)="cancelled.emit()">Cancel</button>
        <button appUiButton [disabled]="!capture.ready()" [loading]="sending() || checker.checking()" (click)="check()">Send</button>
      </app-capture-actions>
    </div>`,
})
export class SendPageComponent {
  readonly draft = input.required<string>();
  readonly label = input.required<string>();
  readonly send = input.required<(page: SentPage) => Promise<void>>();
  readonly cancelled = output<void>();
  private readonly practice = inject(PracticeStore);
  protected readonly capture = injectCapture(this.practice, () => this.draft(), () => null);
  protected readonly sending = signal(false);
  protected readonly error = signal('');
  protected readonly checker = injectCheck(this.capture, images => void this.deliver(images));

  protected check() { void this.checker.check(); }

  private async deliver(images: string[]) {
    this.sending.set(true); this.error.set('');
    try {
      await this.send()({ images, recordingIds: this.capture.voice.recordings().map(recording => recording.id), text: this.capture.typed(), heard: this.capture.heard().join('\n\n') });
      this.capture.clear();
      this.practice.setDraft(this.draft(), '');
    } catch (failure) { this.error.set(errorText(failure)); }
    finally { this.sending.set(false); }
  }
}
