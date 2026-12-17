import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';
import { UiSegmentedControlComponent, type SegmentedOption } from '../../../components/ui/segmented-control.component';
import { chooseTheme, storedTheme, type Theme } from '../appearance';
import { SettingsGroupComponent } from '../settings-group.component';
import { SettingsPageService } from '../settings-page.service';

const themes: SegmentedOption<Theme>[] = [
  { value: 'light', label: 'Light' },
  { value: 'dark', label: 'Dark' },
  { value: 'system', label: 'System' },
];

@Component({
  selector: 'app-appearance-section',
  imports: [SettingsGroupComponent, UiSegmentedControlComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'settings-groups' },
  template: `<section appSettingsGroup>
    <div class="settings-row">
      <span class="settings-row-label" id="appearance-theme">Theme</span>
      <app-ui-segmented-control aria-labelledby="appearance-theme" [value]="theme()" [options]="themes" (valueChange)="choose($event)" />
    </div>
  </section>`,
})
export class AppearanceSectionComponent {
  private readonly page = inject(SettingsPageService);
  protected readonly themes = themes;
  protected readonly theme = signal(storedTheme());

  protected choose(value: Theme | null) {
    if (!value) return;
    chooseTheme(value);
    this.theme.set(value);
    void this.page.track(Promise.resolve(true));
  }
}
