import { booleanAttribute, ChangeDetectionStrategy, Component, input, output } from '@angular/core';
import { LucideX } from '@lucide/angular';
import { UiButtonComponent } from './button.component';

/** `<div appUiAlert variant="destructive" dismissible (dismiss)="...">`. React showed the dismiss button when onDismiss was set; here set `dismissible`. */
@Component({
  selector: 'div[appUiAlert]',
  imports: [UiButtonComponent, LucideX],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    'data-slot': 'alert',
    '[attr.role]': 'variant() === "destructive" ? "alert" : "status"',
    '[class]': '"ui-alert ui-alert-" + variant()',
  },
  template: `<div class="ui-alert-description"><ng-content /></div>
    @if (dismissible()) {
      <button appUiButton variant="plain" class="ui-alert-dismiss" [attr.aria-label]="dismissLabel()" (click)="dismiss.emit()"><svg lucideX [size]="16" aria-hidden="true" /></button>
    }`,
})
export class UiAlertComponent {
  readonly variant = input<'default' | 'destructive'>('default');
  readonly dismissible = input(false, { transform: booleanAttribute });
  readonly dismissLabel = input('Dismiss alert');
  readonly dismiss = output<void>();
}
