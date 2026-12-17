import { ChangeDetectionStrategy, Component, input, model, signal } from '@angular/core';
import { UiAlertComponent } from '../../components/ui/alert.component';
import { UiButtonComponent } from '../../components/ui/button.component';
import {
  UiDialogComponent, UiDialogContentDirective, UiDialogDescriptionDirective, UiDialogFooterDirective, UiDialogTitleDirective,
} from '../../components/ui/dialog.component';
import { errorText } from '../../lib/api';

/** Confirms deleting a workspace or an area; `confirm` does the work and the dialog stays open with the error if it fails. */
@Component({
  selector: 'app-delete-workspace-dialog',
  imports: [UiAlertComponent, UiButtonComponent, UiDialogComponent, UiDialogContentDirective, UiDialogDescriptionDirective, UiDialogFooterDirective, UiDialogTitleDirective],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { style: 'display: contents' },
  template: `<app-ui-dialog [open]="open()" (openChange)="change($event)" panelClass="library-dialog">
    <ng-template appUiDialogContent>
      <h2 appUiDialogTitle>Delete “{{ title() }}”?</h2>
      <p appUiDialogDescription>{{ kind() === 'area' ? 'Its workspaces are removed and their resources move to Unsorted.' : 'Its resources move to Unsorted.' }} Its questions and history stay.</p>
      @if (error()) { <div appUiAlert variant="destructive">{{ error() }}</div> }
      <div appUiDialogFooter>
        <button appUiButton variant="ghost" [disabled]="busy()" (click)="open.set(false)">Cancel</button>
        <button appUiButton variant="destructive" [loading]="busy()" (click)="run()">Delete</button>
      </div>
    </ng-template>
  </app-ui-dialog>`,
})
export class DeleteWorkspaceDialogComponent {
  readonly open = model(false);
  readonly title = input.required<string>();
  readonly confirm = input.required<() => Promise<unknown>>();
  readonly kind = input<'workspace' | 'area'>('workspace');
  protected readonly busy = signal(false);
  protected readonly error = signal('');

  protected change(next: boolean) {
    if (this.busy()) return;
    this.error.set('');
    this.open.set(next);
  }

  protected async run() {
    this.busy.set(true); this.error.set('');
    try {
      await this.confirm()();
      this.open.set(false);
    } catch (failure) {
      this.error.set(errorText(failure));
    } finally {
      this.busy.set(false);
    }
  }
}
