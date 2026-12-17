import { Directive, computed, input } from '@angular/core';

const nonText = ['range', 'file', 'checkbox', 'radio', 'color', 'hidden', 'button', 'submit', 'reset', 'image'];

// shadcn/ui's native input contract, scoped to Imprint's text-entry controls.
// https://ui.shadcn.com/docs/components/base/input
/** `<input appUiInput>`: text-entry types get `ui-input`. Bind `[value]` + `(input)` or `[(ngModel)]`. */
@Directive({
  selector: 'input[appUiInput]',
  host: { 'data-slot': 'input', '[attr.type]': 'type()', '[class.ui-input]': 'textEntry()' },
})
export class UiInputDirective {
  readonly type = input('text');
  protected readonly textEntry = computed(() => !nonText.includes(this.type()));
}

// https://ui.shadcn.com/docs/components/base/textarea
@Directive({
  selector: 'textarea[appUiTextarea]',
  host: { 'data-slot': 'textarea', class: 'ui-textarea' },
})
export class UiTextareaDirective {}
