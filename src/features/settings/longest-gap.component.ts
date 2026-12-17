import { booleanAttribute, ChangeDetectionStrategy, Component, computed, input, linkedSignal, model } from '@angular/core';
import { UiInputDirective } from '../../components/ui/input.directive';
import { injectPreferences } from './preferences.store';
import { defaultLabel, gapText } from './spacing';

/**
 * Days; an empty field is no longest gap, or for a workspace the general one.
 * `<div appLongestGap id="x" [value]="days" (valueChange)="save($event)" general>`; emits null for none.
 */
@Component({
  selector: 'div[appLongestGap]',
  imports: [UiInputDirective],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'settings-row', '[attr.id]': 'null' },
  template: `<label class="settings-row-label" [for]="id()">Longest gap</label>
    <span class="settings-unit">
      <input appUiInput [id]="id()" [class]="general() ? 'settings-gap-general' : 'settings-compact'" type="number" inputmode="numeric" min="1" max="3650"
        [placeholder]="placeholder()" [value]="value() ?? ''" (input)="filled.set(!!$any($event.target).value)"
        (keydown.enter)="$any($event.target).blur()" (blur)="commit($event)" />
      @if (filled()) { <span aria-hidden="true">days</span> }
    </span>`,
})
export class LongestGapComponent {
  readonly id = input.required<string>();
  readonly value = model<number | null | undefined>();
  readonly general = input(false, { transform: booleanAttribute });
  private readonly preferences = injectPreferences();
  protected readonly filled = linkedSignal(() => this.value() !== undefined && this.value() !== null);
  protected readonly placeholder = computed(() => this.general() ? defaultLabel(gapText(this.preferences.preferences().longestGap)) : 'No limit');

  protected commit(event: Event) {
    const days = (event.target as HTMLInputElement).valueAsNumber;
    const next = Number.isInteger(days) && days >= 1 ? days : null;
    if (next !== (this.value() ?? null)) this.value.set(next);
  }
}
