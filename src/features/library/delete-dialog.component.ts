import { ChangeDetectionStrategy, Component, input, model, signal, viewChild } from '@angular/core';
import { errorText } from '../../lib/api';
import { UiAlertComponent } from '../../components/ui/alert.component';
import { UiButtonComponent } from '../../components/ui/button.component';
import { UiCheckboxComponent } from '../../components/ui/checkbox.component';
import { UI_DIALOG, UiDialogComponent } from '../../components/ui/dialog.component';

/** DeleteDialog: `<app-delete-dialog [(open)]="deleting" [title]="title" [confirm]="remove" />`; confirm receives "keep its practice questions". */
@Component({
  selector: 'app-delete-dialog',
  imports: [...UI_DIALOG, UiAlertComponent, UiButtonComponent, UiCheckboxComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { style: 'display: contents' },
  template: `<app-ui-dialog #dialog [open]="open()" (openChange)="change($event)" panelClass="library-dialog">
    <h2 appUiDialogTitle>Delete “{{ title() }}”?</h2>
    <label class="library-check" (click)="labelClick($event)">
      <app-ui-checkbox [(checked)]="keep" [disabled]="busy()" />
      Keep its practice questions
    </label>
    @if (error()) { <div appUiAlert variant="destructive">{{ error() }}</div> }
    <div appUiDialogFooter>
      <button appUiButton variant="ghost" [disabled]="busy()" (click)="open.set(false)">Cancel</button>
      <button appUiButton variant="destructive" [loading]="busy()" (click)="run()">Delete</button>
    </div>
  </app-ui-dialog>`,
})
export class DeleteDialogComponent {
  readonly open = model(false);
  readonly title = input.required<string>();
  readonly confirm = input.required<(keepItems: boolean) => Promise<unknown>>();

  protected readonly keep = signal(true);
  protected readonly busy = signal(false);
  protected readonly error = signal('');
  private readonly dialog = viewChild.required<UiDialogComponent>('dialog');

  /** Base UI's checkbox had a native input, so clicking the label text toggled it. */
  protected labelClick(event: MouseEvent) {
    if (this.busy() || (event.target as HTMLElement).closest('app-ui-checkbox')) return;
    this.keep.update(value => !value);
  }

  protected change(next: boolean) {
    if (this.busy()) { this.dialog().open.set(this.open()); return; }
    this.open.set(next);
  }

  protected async run() {
    this.busy.set(true); this.error.set('');
    try {
      await this.confirm()(this.keep());
      this.open.set(false);
    } catch (failure) {
      this.error.set(errorText(failure));
    } finally {
      this.busy.set(false);
    }
  }
}
