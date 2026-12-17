import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { LearningStore } from '../../../learning.store';
import { PersonalizationSettingsComponent } from '../../../personalization.component';
import { SettingsPageService } from '../settings-page.service';

@Component({
  selector: 'app-notes-section',
  imports: [PersonalizationSettingsComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { style: 'display: contents' },
  template: `@if (learning.data(); as data) {
    <app-personalization-settings [data]="data.personalization" [memoryRevision]="page.memoryRevision()" [refresh]="refresh" [discuss]="page.discuss()" />
  }`,
})
export class NotesSectionComponent {
  protected readonly learning = inject(LearningStore);
  protected readonly page = inject(SettingsPageService);
  protected readonly refresh = () => this.learning.refresh();
}
