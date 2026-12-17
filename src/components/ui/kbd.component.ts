import { ChangeDetectionStrategy, Component, Directive, input } from '@angular/core';
import { keyLabel } from './kbd';

export { ariaKeyShortcuts, isTypingTarget, keyLabel, matchesShortcut } from './kbd';

@Directive({
  selector: 'kbd[appUiKbd]',
  host: { 'data-slot': 'kbd', class: 'ui-kbd' },
})
export class UiKbdDirective {}

/** `<app-ui-shortcut [keys]="['mod', 'k']" />`: the key caps, hidden from screen readers (use aria-keyshortcuts on the control). */
@Component({
  selector: 'app-ui-shortcut',
  imports: [UiKbdDirective],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { 'data-slot': 'shortcut', class: 'ui-shortcut', 'aria-hidden': 'true' },
  template: `@for (key of keys(); track key) { <kbd appUiKbd>{{ label(key) }}</kbd> }`,
})
export class UiShortcutComponent {
  readonly keys = input.required<readonly string[]>();
  protected readonly label = keyLabel;
}
