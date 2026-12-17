import { booleanAttribute, ChangeDetectionStrategy, Component, computed, input, model } from '@angular/core';
import type { SchedulerName } from '../../../shared/spacing';
import { UiSegmentedControlComponent, type SegmentedOption } from '../../components/ui/segmented-control.component';
import { injectPreferences } from './preferences.store';
import { defaultLabel, generalScheduler, SAME_AS_GENERAL, schedulerLabels, schedulers } from './spacing';

/**
 * `<div appScheduleChoice id="x" [value]="v" (valueChange)="save($event)" general>`. With `general`, a workspace's row
 * also offers "Default (…)", which emits null. `id` names the label (it is not left on the row).
 */
@Component({
  selector: 'div[appScheduleChoice]',
  imports: [UiSegmentedControlComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'settings-row', '[attr.id]': 'null' },
  template: `<span class="settings-row-label" [id]="id()">Schedule</span>
    <app-ui-segmented-control [attr.aria-labelledby]="id()" [value]="current()" [options]="options()" (valueChange)="change($event)" />`,
})
export class ScheduleChoiceComponent {
  readonly id = input.required<string>();
  readonly value = model<SchedulerName | null | undefined>();
  readonly general = input(false, { transform: booleanAttribute });
  private readonly preferences = injectPreferences();
  private readonly inherited = computed(() => generalScheduler(this.preferences.preferences().scheduler));
  protected readonly current = computed<string>(() => this.value() ?? (this.general() ? SAME_AS_GENERAL : this.inherited()));
  protected readonly options = computed<readonly SegmentedOption<string>[]>(() => this.general()
    ? [{ value: SAME_AS_GENERAL, label: defaultLabel(schedulerLabels[this.inherited()]) }, ...schedulers] : schedulers);

  protected change(next: string | null) {
    if (next) this.value.set(next === SAME_AS_GENERAL ? null : next as SchedulerName);
  }
}
