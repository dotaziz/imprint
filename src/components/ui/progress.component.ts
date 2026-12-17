import { booleanAttribute, ChangeDetectionStrategy, Component, computed, input, numberAttribute } from '@angular/core';
import { uniqueId } from './overlay';

/** `<app-ui-progress [value]="3" [max]="7" label="Questions" valueText="3 / 7" />`. `value` null is indeterminate. */
@Component({
  selector: 'app-ui-progress',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    'data-slot': 'progress',
    class: 'ui-progress',
    role: 'progressbar',
    '[attr.aria-labelledby]': 'labelId',
    '[attr.aria-valuemin]': '0',
    '[attr.aria-valuemax]': 'max()',
    '[attr.aria-valuenow]': 'value() ?? null',
    '[attr.aria-valuetext]': 'valueText() ?? (value() === null ? null : percent() + "%")',
    '[attr.data-indeterminate]': 'value() === null ? "" : null',
    '[attr.data-progressing]': 'value() !== null && !complete() ? "" : null',
    '[attr.data-complete]': 'complete() ? "" : null',
  },
  template: `@if (showLabel() || valueText()) {
      <div class="ui-progress-head">
        <span [id]="labelId" [class]="showLabel() ? 'ui-progress-label' : 'ui-progress-label sr-only'">{{ label() }}</span>
        @if (valueText()) { <span class="ui-progress-value" aria-hidden="true">{{ valueText() }}</span> }
      </div>
    } @else {
      <span [id]="labelId" class="ui-progress-label sr-only">{{ label() }}</span>
    }
    <div class="ui-progress-track">
      <div class="ui-progress-indicator" [style.inset-inline-start.px]="0" [style.height]="'inherit'" [style.width.%]="value() === null ? null : percent()"></div>
    </div>`,
})
export class UiProgressComponent {
  readonly value = input.required<number | null>();
  readonly max = input(100, { transform: numberAttribute });
  readonly label = input.required<string>();
  /** Visible value such as "3 / 7"; also read by screen readers. */
  readonly valueText = input<string>();
  readonly showLabel = input(false, { transform: booleanAttribute });
  protected readonly labelId = uniqueId('ui-progress-label');
  protected readonly percent = computed(() => {
    const value = this.value(), max = this.max();
    return value === null || max <= 0 ? 0 : Math.round(Math.min(100, Math.max(0, value / max * 100)));
  });
  protected readonly complete = computed(() => this.value() !== null && this.value()! >= this.max());
}
