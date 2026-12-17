import { ChangeDetectionStrategy, Component, computed, inject, input, linkedSignal, output, signal } from '@angular/core';
import type { PublicItem } from '../../../shared/practice';
import { errorText } from '../../lib/api';
import { UiAlertComponent } from '../../components/ui/alert.component';
import { UiButtonComponent } from '../../components/ui/button.component';
import { UI_DIALOG } from '../../components/ui/dialog.component';
import { UiTextareaDirective } from '../../components/ui/input.directive';
import { PracticeStore } from './practice.store';

/** Edit a question and its reference answer, or ask Imprint to rewrite it. Shown while it exists; `closed` asks the owner to remove it. */
@Component({
  selector: 'app-fix-dialog',
  imports: [UiAlertComponent, UiButtonComponent, UiTextareaDirective, ...UI_DIALOG],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { style: 'display: contents' },
  template: `<app-ui-dialog [open]="open()" (openChange)="openChanged($event)" panelClass="practice-dialog">
    <h2 appUiDialogTitle>Fix question</h2>
    <p appUiDialogDescription class="sr-only">Edit the question and its reference answer, or ask Imprint to rewrite it.</p>
    <label class="practice-field">Question<textarea #promptField appUiTextarea rows="3" [value]="prompt()" (input)="prompt.set(promptField.value)"></textarea></label>
    <label class="practice-field">Reference<textarea #answerField appUiTextarea rows="4" [value]="answer()" (input)="answer.set(answerField.value)"></textarea></label>
    <div class="practice-dialog-actions"><button appUiButton [disabled]="!edited() || !prompt().trim() || !!busy()" [loading]="busy() === 'save'" (click)="run('save')">Save</button></div>
    <label class="practice-field practice-field-split">What's wrong with it<textarea #complaintField appUiTextarea rows="2" [value]="complaint()" (input)="complaint.set(complaintField.value)"></textarea></label>
    @if (error()) { <div appUiAlert variant="destructive">{{ error() }}</div> }
    <div class="practice-dialog-actions"><button appUiButton variant="outline" [disabled]="!complaint().trim() || !!busy()" [loading]="busy() === 'rewrite'" (click)="run('rewrite')">Ask Imprint to rewrite</button></div>
  </app-ui-dialog>`,
})
export class FixDialogComponent {
  readonly item = input.required<PublicItem>();
  readonly attemptId = input.required<string>();
  readonly reference = input.required<string>();
  readonly closed = output<void>();
  private readonly practice = inject(PracticeStore);
  protected readonly open = signal(true);
  // Seeded once from the inputs, like React's useState initialisers.
  protected readonly prompt = linkedSignal({ source: () => this.item().id, computation: () => this.item().prompt });
  protected readonly answer = linkedSignal({ source: () => this.attemptId(), computation: () => this.reference() });
  protected readonly complaint = signal('');
  protected readonly busy = signal<'save' | 'rewrite' | null>(null);
  protected readonly error = signal('');
  protected readonly edited = computed(() => this.prompt().trim() !== this.item().prompt || this.answer().trim() !== this.reference());

  protected openChanged(open: boolean) {
    this.open.set(open);
    if (open) return;
    if (this.busy()) queueMicrotask(() => this.open.set(true));
    else this.closed.emit();
  }

  protected async run(kind: 'save' | 'rewrite') {
    this.busy.set(kind); this.error.set('');
    const item = this.item(), reference = this.reference(), prompt = this.prompt().trim(), answer = this.answer().trim();
    try {
      if (kind === 'save') await this.practice.fixItem(item.id, this.attemptId(), {
        ...(prompt !== item.prompt ? { prompt } : {}), ...(answer !== reference ? { reference: answer } : {}),
      });
      else await this.practice.regenerateItem(item.id, this.complaint().trim());
      this.closed.emit();
    } catch (failure) { this.error.set(errorText(failure)); this.busy.set(null); }
  }
}
