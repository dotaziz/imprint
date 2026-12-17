import { booleanAttribute, ChangeDetectionStrategy, Component, effect, input, model, numberAttribute, signal, untracked, viewChild } from '@angular/core';
import { errorText } from '../../lib/api';
import { UiAlertComponent } from '../../components/ui/alert.component';
import { UiButtonComponent } from '../../components/ui/button.component';
import { UI_DIALOG, UiDialogComponent } from '../../components/ui/dialog.component';
import { UiInputDirective } from '../../components/ui/input.directive';

/** NameDialog: `<app-name-dialog [(open)]="renaming" heading="Rename" label="Title" [initial]="title" action="Save" [submit]="rename" />`. */
@Component({
  selector: 'app-name-dialog',
  imports: [...UI_DIALOG, UiAlertComponent, UiButtonComponent, UiInputDirective],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { style: 'display: contents' },
  template: `<app-ui-dialog #dialog [open]="open()" (openChange)="change($event)" panelClass="library-dialog">
    <h2 appUiDialogTitle>{{ heading() }}</h2>
    <form class="library-dialog-form" (submit)="save($event)">
      <input appUiInput [attr.aria-label]="label()" [placeholder]="label()" [value]="title()" [maxLength]="maxLength()"
        (input)="title.set($any($event.target).value)" />
      @if (error()) { <div appUiAlert variant="destructive">{{ error() }}</div> }
      <div appUiDialogFooter><button appUiButton type="submit" [loading]="busy()" [disabled]="blocked()">{{ action() }}</button></div>
    </form>
  </app-ui-dialog>`,
})
export class NameDialogComponent {
  readonly open = model(false);
  readonly heading = input.required<string>();
  readonly label = input.required<string>();
  readonly initial = input('');
  readonly submit = input.required<(title: string) => Promise<unknown>>();
  readonly action = input('Create');
  readonly optional = input(false, { transform: booleanAttribute });
  readonly maxLength = input(160, { transform: numberAttribute });

  protected readonly title = signal('');
  protected readonly busy = signal(false);
  protected readonly error = signal('');
  private readonly dialog = viewChild.required<UiDialogComponent>('dialog');

  constructor() {
    effect(() => {
      const initial = this.initial();
      if (this.open()) untracked(() => this.title.set(initial));
    });
  }

  protected blocked() {
    const title = this.title().trim();
    return (!this.optional() && !title) || title === this.initial();
  }

  /** Escape and the backdrop cannot close it while saving. */
  protected change(next: boolean) {
    if (this.busy()) { this.dialog().open.set(this.open()); return; }
    this.open.set(next);
  }

  protected async save(event: Event) {
    event.preventDefault();
    if (this.blocked() || this.busy()) return;
    this.busy.set(true); this.error.set('');
    try {
      await this.submit()(this.title().trim());
      this.title.set('');
      this.open.set(false);
    } catch (failure) {
      this.error.set(errorText(failure));
    } finally {
      this.busy.set(false);
    }
  }
}
