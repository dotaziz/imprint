import { booleanAttribute, ChangeDetectionStrategy, Component, input, model } from '@angular/core';
import { LucideCheck } from '@lucide/angular';

// https://ui.shadcn.com/docs/components/base/checkbox
/** `<app-ui-checkbox [(checked)]="x" ariaLabel="...">`: the host is the checkbox (role=checkbox), like Base UI's root span. */
@Component({
  selector: 'app-ui-checkbox',
  imports: [LucideCheck],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    'data-slot': 'checkbox',
    class: 'ui-checkbox',
    role: 'checkbox',
    '[attr.tabindex]': 'disabled() ? -1 : 0',
    '[attr.aria-checked]': 'indeterminate() ? "mixed" : checked()',
    '[attr.aria-disabled]': 'disabled() || null',
    '[attr.aria-label]': 'ariaLabel() ?? null',
    '[attr.data-checked]': 'checked() && !indeterminate() ? "" : null',
    '[attr.data-unchecked]': '!checked() && !indeterminate() ? "" : null',
    '[attr.data-indeterminate]': 'indeterminate() ? "" : null',
    '[attr.data-disabled]': 'disabled() ? "" : null',
    '(click)': 'toggle($event)',
    '(keydown.space)': 'toggle($event)',
  },
  template: `@if (checked() || indeterminate()) { <span class="ui-checkbox-indicator"><svg lucideCheck [size]="12" aria-hidden="true" /></span> }`,
})
export class UiCheckboxComponent {
  readonly checked = model(false);
  readonly indeterminate = input(false, { transform: booleanAttribute });
  readonly disabled = input(false, { transform: booleanAttribute });
  readonly ariaLabel = input<string>();

  protected toggle(event: Event) {
    event.preventDefault();
    if (this.disabled()) return;
    this.checked.set(!this.checked());
  }
}
