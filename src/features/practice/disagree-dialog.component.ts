import { ChangeDetectionStrategy, Component, computed, inject, input, output, signal } from '@angular/core';
import type { AttemptView, Grade } from '../../../shared/practice';
import { errorText } from '../../lib/api';
import { UiAlertComponent } from '../../components/ui/alert.component';
import { UiButtonComponent } from '../../components/ui/button.component';
import { UI_DIALOG } from '../../components/ui/dialog.component';
import { UiTextareaDirective } from '../../components/ui/input.directive';
import { gradeOf, PracticeStore } from './practice.store';

/** canOverride: false for work with no grade to replace (unreadable, irrelevant, or against Imprint's own working); only a re-grade is offered. A blank answer is never counted as right.
 * Against Imprint's own working the argument is a turn in a dispute; with `paperOffered`, the `paper` output hands the reasons in on paper or aloud instead.
 * Shown while it exists (React mounted it open); `closed` asks the owner to remove it. */
@Component({
  selector: 'app-disagree-dialog',
  imports: [UiAlertComponent, UiButtonComponent, UiTextareaDirective, ...UI_DIALOG],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { style: 'display: contents' },
  template: `<app-ui-dialog [open]="open()" (openChange)="openChanged($event)" panelClass="practice-dialog">
    <h2 appUiDialogTitle>Disagree</h2>
    <p appUiDialogDescription class="sr-only">Explain why the grade is wrong. Imprint re-grades with your argument and the source.</p>
    <textarea #field appUiTextarea aria-label="Your argument" placeholder="Why your answer holds" rows="3" [value]="argument()" (input)="argument.set(field.value)"></textarea>
    @if (error()) { <div appUiAlert variant="destructive">{{ error() }}</div> }
    <div appUiDialogFooter class="practice-dialog-actions">
      @if (working() && paperOffered()) { <button appUiButton variant="ghost" [disabled]="!!busy()" (click)="paper.emit()">On paper or aloud</button> }
      @if (canOverride() && !working() && grade() !== 'right' && !blank()) {
        <button appUiButton variant="ghost" [disabled]="!argument().trim() || !!busy()" [loading]="busy() === 'right'" (click)="run('right')">Count as right</button>
      }
      @if (canOverride() && !working() && grade() === 'wrong' && !blank()) {
        <button appUiButton variant="ghost" [disabled]="!argument().trim() || !!busy()" [loading]="busy() === 'partial'" (click)="run('partial')">Count as partly right</button>
      }
      <button appUiButton [disabled]="!argument().trim() || !!busy()" [loading]="busy() === 'regrade'" (click)="run('regrade')">{{ working() ? 'Send' : 'Re-grade' }}</button>
    </div>
  </app-ui-dialog>`,
})
export class DisagreeDialogComponent {
  readonly view = input.required<AttemptView>();
  readonly blank = input.required<boolean>();
  readonly canOverride = input(true);
  readonly paperOffered = input(false);
  readonly paper = output<void>();
  readonly closed = output<void>();
  private readonly practice = inject(PracticeStore);
  protected readonly open = signal(true);
  protected readonly argument = signal('');
  protected readonly busy = signal<'regrade' | Grade | null>(null);
  protected readonly error = signal('');
  protected readonly working = computed(() => !!this.view().asked?.unverified);
  protected readonly grade = computed(() => gradeOf(this.view()));

  /** Closing is refused while a request is out, as in React. */
  protected openChanged(open: boolean) {
    this.open.set(open);
    if (open) return;
    if (this.busy()) queueMicrotask(() => this.open.set(true));
    else this.closed.emit();
  }

  protected async run(kind: 'regrade' | Grade) {
    const argument = this.argument().trim();
    if (!argument) return;
    this.busy.set(kind); this.error.set('');
    try {
      await (kind === 'regrade' ? this.practice.disagree(this.view().id, argument) : this.practice.override(this.view().id, kind, argument));
      this.closed.emit();
    } catch (failure) { this.error.set(errorText(failure)); this.busy.set(null); }
  }
}
