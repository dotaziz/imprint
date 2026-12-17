import { booleanAttribute, ChangeDetectionStrategy, Component, computed, input, model } from '@angular/core';
import type { LearningMode } from '../../../shared/preferences';
import { UiSegmentedControlComponent } from '../../components/ui/segmented-control.component';
import { UiSelectComponent, type SelectOption } from '../../components/ui/select.component';
import { learningModeLabels, learningModes } from './learning-mode';
import { injectPreferences } from './preferences.store';
import { defaultLabel, SAME_AS_GENERAL } from './spacing';

export { learningModeLabels } from './learning-mode';

/**
 * `<div appLearningModeChoice id="x" [value]="mode" (valueChange)="save($event)" [general]="true" [label]="false">`.
 * With `general`, a workspace's choice also offers "Default (…)", which emits null, as a select so the long labels fit a side sheet.
 * `label` names the row ("Learning" when true); false leaves it to the surrounding heading. `effective` is no longer shown.
 */
@Component({
  selector: 'div[appLearningModeChoice]',
  imports: [UiSegmentedControlComponent, UiSelectComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'settings-row settings-learning', '[attr.id]': 'null', '[attr.label]': 'null' },
  template: `@if (label()) { <span class="settings-row-label" [id]="id()">{{ text() }}</span> }
    @if (general()) {
      <app-ui-select [ariaLabelledby]="label() ? id() : undefined" [ariaLabel]="label() ? undefined : text()" [value]="value() ?? same"
        [options]="selectOptions()" (valueChange)="change($event)" />
    } @else {
      <app-ui-segmented-control [attr.aria-labelledby]="label() ? id() : null" [ariaLabel]="label() ? undefined : text()" [value]="value() ?? 'memorise'"
        [options]="modes" (valueChange)="$event && change($event)" />
    }`,
})
export class LearningModeChoiceComponent {
  readonly id = input.required<string>();
  readonly value = model<LearningMode | null | undefined>();
  readonly effective = input<LearningMode>();
  readonly general = input(false, { transform: booleanAttribute });
  readonly label = input<boolean | string>(true);
  private readonly preferences = injectPreferences();
  protected readonly same = SAME_AS_GENERAL;
  protected readonly modes = learningModes;
  protected readonly text = computed(() => { const label = this.label(); return typeof label === 'string' ? label : 'Learning'; });
  protected readonly selectOptions = computed<SelectOption[]>(() => [
    { value: SAME_AS_GENERAL, label: defaultLabel(learningModeLabels[this.preferences.preferences().learningMode ?? 'memorise']) }, ...learningModes]);

  protected change(next: string) {
    this.value.set(next === SAME_AS_GENERAL ? null : next as LearningMode);
  }
}
