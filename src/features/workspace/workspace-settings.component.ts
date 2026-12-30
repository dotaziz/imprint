import { ChangeDetectionStrategy, Component, computed, input, model, output } from '@angular/core';
import { LucideTrash2 } from '@lucide/angular';
import { addDays, localDay } from '../../../shared/spacing';
import { learningModeFor, type UsualTime, type WorkspacePatch } from '../../../shared/preferences';
import { UiAlertComponent } from '../../components/ui/alert.component';
import { UiButtonComponent } from '../../components/ui/button.component';
import { UiInputDirective } from '../../components/ui/input.directive';
import { UiSegmentedControlComponent } from '../../components/ui/segmented-control.component';
import { UiSheetComponent, UiSheetContentDirective, UiSheetTitleDirective } from '../../components/ui/sheet.component';
import type { LibraryWorkspaceRow } from '../library/library.store';
import { LearningModeChoiceComponent } from '../settings/learning-mode-choice.component';
import { LongestGapComponent } from '../settings/longest-gap.component';
import { injectPreferences } from '../settings/preferences.store';
import { ScheduleChoiceComponent } from '../settings/schedule-choice.component';
import { defaultLabel, SAME_AS_GENERAL } from '../settings/spacing';
import { firstTime, timesText, UsualTimesComponent } from '../settings/usual-times.component';

/** A workspace's own check-in, spacing and learning choices; each starts as the general default, and choosing that again removes the workspace's own. */
@Component({
  selector: 'app-workspace-settings',
  imports: [
    UiAlertComponent, UiButtonComponent, UiInputDirective, UiSegmentedControlComponent, UiSheetComponent, UiSheetContentDirective, UiSheetTitleDirective,
    LearningModeChoiceComponent, LongestGapComponent, ScheduleChoiceComponent, UsualTimesComponent, LucideTrash2,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { style: 'display: contents' },
  templateUrl: './workspace-settings.component.html',
})
export class WorkspaceSettingsComponent {
  readonly open = model(false);
  readonly workspace = input.required<LibraryWorkspaceRow>();
  /** React's `onDelete`. */
  readonly delete = output<void>();

  private readonly store = injectPreferences();
  protected readonly preferences = this.store.preferences;
  protected readonly error = this.store.error;
  protected readonly own = computed(() => this.preferences().workspaces[this.workspace().id] ?? {});
  protected readonly effective = computed(() => learningModeFor(this.preferences(), this.workspace().id));
  protected readonly timesOptions = computed(() => [
    { value: SAME_AS_GENERAL, label: defaultLabel(timesText(this.preferences().usualTimes)) }, { value: 'own', label: 'Own' },
  ]);
  protected readonly sendOptions = [{ value: 'times', label: 'At my times' }, { value: 'inApp', label: 'Only when I\'m in Imprint' }];
  protected readonly SAME_AS_GENERAL = SAME_AS_GENERAL;

  private readonly today = localDay(new Date().toISOString(), Intl.DateTimeFormat().resolvedOptions().timeZone);
  protected readonly tomorrow = addDays(this.today, 1);
  protected readonly examPast = computed(() => { const exam = this.own().exam; return !!exam && exam.date <= this.today; });

  /** A date typed by hand passes through half-finished years, which the field reports as out of range. */
  protected setExam(field: HTMLInputElement) {
    if (field.value && field.validity.valid) this.change({ exam: { date: field.value, setOn: this.today } });
  }

  protected change(patch: WorkspacePatch) {
    void this.store.update({ workspaces: { [this.workspace().id]: patch } });
  }

  protected setTimesMode(value: string | null) {
    const usual = this.preferences().usualTimes;
    this.change({ times: value === 'own' ? (usual.length ? usual : [firstTime]) : null });
  }

  protected setTimes(times: UsualTime[]) {
    this.change({ times: times.length ? times : null });
  }
}
