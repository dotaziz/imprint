import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import type { LearningMode } from '../../../../shared/preferences';
import type { SchedulerName } from '../../../../shared/spacing';
import { UiAlertComponent } from '../../../components/ui/alert.component';
import { LearningModeChoiceComponent } from '../learning-mode-choice.component';
import { LearningModeResearchComponent } from '../learning-mode-research.component';
import { LongestGapComponent } from '../longest-gap.component';
import { injectPreferences } from '../preferences.store';
import { ScheduleChoiceComponent } from '../schedule-choice.component';
import { SettingsGroupComponent } from '../settings-group.component';
import { SettingsPageService } from '../settings-page.service';

@Component({
  selector: 'app-learning-section',
  imports: [UiAlertComponent, LearningModeChoiceComponent, LearningModeResearchComponent, LongestGapComponent, ScheduleChoiceComponent, SettingsGroupComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { '[class.settings-groups]': 'store.loaded()' },
  template: `@if (!store.loaded()) {
      @if (store.error()) { <div appUiAlert variant="destructive">{{ store.error() }}</div> }
    } @else {
      <section appSettingsGroup>
        <div appLearningModeChoice id="learning-mode" label="How ideas are kept" [value]="store.preferences().learningMode" (valueChange)="setMode($event)"></div>
        <div appScheduleChoice id="learning-schedule" [value]="store.preferences().scheduler" (valueChange)="setScheduler($event)"></div>
        <div appLongestGap id="learning-gap" [value]="store.preferences().longestGap" (valueChange)="setGap($event)"></div>
        <ng-container ngProjectAs="[slot=after]">
          @if (store.error()) { <div appUiAlert variant="destructive">{{ store.error() }}</div> }
          <app-learning-mode-research />
        </ng-container>
      </section>
    }`,
})
export class LearningSectionComponent {
  protected readonly store = injectPreferences();
  private readonly page = inject(SettingsPageService);

  protected setMode(learningMode: LearningMode | null | undefined) {
    if (learningMode) void this.page.track(this.store.update({ learningMode }));
  }

  protected setScheduler(scheduler: SchedulerName | null | undefined) {
    if (scheduler) void this.page.track(this.store.update({ scheduler }));
  }

  protected setGap(longestGap: number | null | undefined) {
    void this.page.track(this.store.update({ longestGap: longestGap ?? null }));
  }
}
