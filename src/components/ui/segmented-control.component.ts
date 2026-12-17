import { booleanAttribute, ChangeDetectionStrategy, Component, computed, DestroyRef, ElementRef, inject, input, model } from '@angular/core';
import { isTypingTarget } from './kbd';
import { UiKbdDirective } from './kbd.component';

export type SegmentedOption<Value extends string | number> = { value: Value; label: string; ariaLabel?: string; shortcut?: string; disabled?: boolean };

/**
 * A radio group of buttons. `<app-ui-segmented-control [options]="opts" [(value)]="v" ariaLabel="View" />`.
 * `<app-ui-choice-buttons>` is the same control for Sure / Unsure / Guess style choices: large, with number-key shortcuts and data-variant="choice".
 * Shortcuts: number keys 1–n, or each option's `shortcut`, select an option while focus is outside a text field.
 */
@Component({
  selector: 'app-ui-segmented-control, app-ui-choice-buttons',
  imports: [UiKbdDirective],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    'data-slot': 'segmented-control',
    class: 'ui-segmented-control',
    role: 'radiogroup',
    '[attr.data-size]': 'effectiveSize()',
    '[attr.data-variant]': 'choice ? "choice" : null',
    '[attr.aria-label]': 'ariaLabel() ?? null',
    '[attr.aria-disabled]': 'disabled() || null',
    '[attr.aria-readonly]': 'readOnly() || null',
    '[attr.data-disabled]': 'disabled() ? "" : null',
    '[attr.data-readonly]': 'readOnly() ? "" : null',
    '(keydown)': 'arrows($event)',
  },
  template: `@for (option of options(); track option.value; let index = $index) {
    <button type="button" role="radio" class="ui-segmented-item" [attr.aria-label]="option.ariaLabel ?? null" [attr.aria-checked]="option.value === value()"
      [attr.data-checked]="option.value === value() ? '' : null" [attr.data-unchecked]="option.value !== value() ? '' : null"
      [attr.data-disabled]="isDisabled(option) ? '' : null" [disabled]="isDisabled(option)" [attr.tabindex]="tabStop() === index ? 0 : -1"
      [attr.aria-keyshortcuts]="effectiveShortcuts() ? (keys()[index] ?? null) : null" (click)="choose(option)">
      <span class="ui-segmented-label">{{ option.label }}</span>
      @if (effectiveShortcuts() && keys()[index]) { <kbd appUiKbd aria-hidden="true">{{ keys()[index] }}</kbd> }
    </button>
  }`,
})
export class UiSegmentedControlComponent<Value extends string | number> {
  readonly options = input.required<readonly SegmentedOption<Value>[]>();
  readonly value = model<Value | null>(null);
  /** Defaults: `default` (segmented), `large` (choice buttons). */
  readonly size = input<'default' | 'large'>();
  /** Defaults: off (segmented), on (choice buttons). */
  readonly shortcuts = input<boolean | undefined, unknown>(undefined, { transform: (value: unknown) => value === undefined ? undefined : booleanAttribute(value) });
  readonly disabled = input(false, { transform: booleanAttribute });
  readonly readOnly = input(false, { transform: booleanAttribute });
  readonly ariaLabel = input<string>();
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
  protected readonly choice = this.host.localName === 'app-ui-choice-buttons';
  protected readonly effectiveSize = computed(() => this.size() ?? (this.choice ? 'large' : 'default'));
  protected readonly effectiveShortcuts = computed(() => this.shortcuts() ?? this.choice);
  protected readonly keys = computed(() => this.options().map((option, index) => option.shortcut ?? (this.options().length < 10 ? String(index + 1) : undefined)));
  protected readonly tabStop = computed(() => {
    const options = this.options();
    const selected = options.findIndex(option => option.value === this.value() && !this.isDisabled(option));
    return selected >= 0 ? selected : options.findIndex(option => !this.isDisabled(option));
  });

  constructor() {
    const onKey = (event: KeyboardEvent) => {
      if (!this.effectiveShortcuts() || this.disabled() || this.readOnly()) return;
      if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey || isTypingTarget(event.target)) return;
      const index = this.keys().findIndex(key => key?.toLowerCase() === event.key.toLowerCase());
      const radio = index >= 0 ? this.host.querySelectorAll<HTMLElement>('.ui-segmented-item')[index] : undefined;
      if (!radio || radio.hasAttribute('data-disabled')) return;
      event.preventDefault();
      radio.click();
      radio.focus({ preventScroll: true });
    };
    window.addEventListener('keydown', onKey);
    inject(DestroyRef).onDestroy(() => window.removeEventListener('keydown', onKey));
  }

  protected isDisabled(option: SegmentedOption<Value>) {
    return this.disabled() || !!option.disabled;
  }

  protected choose(option: SegmentedOption<Value>) {
    if (this.isDisabled(option) || this.readOnly()) return;
    this.value.set(option.value);
  }

  /** Radio-group arrow keys: move focus and select, skipping disabled options. */
  protected arrows(event: KeyboardEvent) {
    const step = event.key === 'ArrowRight' || event.key === 'ArrowDown' ? 1 : event.key === 'ArrowLeft' || event.key === 'ArrowUp' ? -1 : 0;
    if (!step) return;
    const buttons = [...this.host.querySelectorAll<HTMLButtonElement>('.ui-segmented-item')];
    const from = buttons.indexOf(document.activeElement as HTMLButtonElement);
    if (from < 0) return;
    event.preventDefault();
    for (let offset = 1; offset <= buttons.length; offset++) {
      const index = (from + step * offset + buttons.length) % buttons.length;
      const option = this.options()[index];
      if (option && !this.isDisabled(option)) {
        buttons[index].focus();
        this.choose(option);
        return;
      }
    }
  }
}
