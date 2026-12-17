import { ChangeDetectionStrategy, Component, input, output } from '@angular/core';
import type { ConnectionPrompt } from '../../../shared/learnings';
import { UiDialogComponent, UiDialogContentDirective, UiDialogTitleDirective } from '../../components/ui/dialog.component';
import { RelateAnswerComponent } from './relate-answer.component';

/** RelateDialog: answer one prompt; open while `prompt` is set. */
@Component({
  selector: 'app-relate-dialog',
  imports: [UiDialogComponent, UiDialogContentDirective, UiDialogTitleDirective, RelateAnswerComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { style: 'display: contents' },
  template: `<app-ui-dialog [open]="!!prompt()" (openChange)="openChange.emit($event)" panelClass="relate-dialog">
    <ng-template appUiDialogContent>
      @if (prompt(); as current) {
        <h2 appUiDialogTitle class="relate-question">{{ current.question }}</h2>
        @for (id of [current.id]; track id) { <app-relate-answer [prompt]="current" (answered)="finish()" /> }
      }
    </ng-template>
  </app-ui-dialog>`,
})
export class RelateDialogComponent {
  readonly prompt = input<ConnectionPrompt | null>(null);
  readonly openChange = output<boolean>();
  readonly answered = output<void>();

  protected finish() {
    this.answered.emit();
    this.openChange.emit(false);
  }
}
