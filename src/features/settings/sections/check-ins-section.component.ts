import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import type { PreferencesPatch, UsualTime } from '../../../../shared/preferences';
import { UiAlertComponent } from '../../../components/ui/alert.component';
import { UiButtonComponent } from '../../../components/ui/button.component';
import { UiCheckboxComponent } from '../../../components/ui/checkbox.component';
import { errorText } from '../../../lib/api';
import { inDesktopApp } from '../../agent/agent-api';
import { injectPreferences } from '../preferences.store';
import { SettingsGroupComponent } from '../settings-group.component';
import { SettingsPageService } from '../settings-page.service';
import { UsualTimesComponent } from '../usual-times.component';
import { AwayGroupsComponent } from './away-groups.component';

@Component({
  selector: 'app-check-ins-section',
  imports: [UiAlertComponent, UiButtonComponent, UiCheckboxComponent, SettingsGroupComponent, UsualTimesComponent, AwayGroupsComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { '[class.settings-groups]': 'store.loaded()' },
  template: `@if (!store.loaded()) {
      @if (error()) { <div appUiAlert variant="destructive">{{ error() }}</div> }
    } @else {
      <section appSettingsGroup>
        <div class="settings-row">
          <span class="settings-row-label" id="check-in-notifications">Notifications</span>
          @if (!supported) { <span class="settings-status">Not available in this browser</span> }
          @else if (permission() === 'denied') { <span class="settings-status">Blocked in browser settings</span> }
          @else if (permission() === 'granted') {
            <app-ui-checkbox aria-labelledby="check-in-notifications" [checked]="store.preferences().notifications" (checkedChange)="change({ notifications: $event })" />
          } @else { <button appUiButton variant="outline" size="sm" (click)="allow()">Allow</button> }
        </div>
        <div class="settings-row">
          <span class="settings-row-label" id="check-in-workspace">Name the workspace</span>
          <app-ui-checkbox aria-labelledby="check-in-workspace" [checked]="store.preferences().notificationWorkspace" (checkedChange)="change({ notificationWorkspace: $event })" />
        </div>
        @if (desktop) {
          <div class="settings-row">
            <span class="settings-row-label" id="check-in-login">Open at login</span>
            <app-ui-checkbox aria-labelledby="check-in-login" [checked]="store.preferences().launchAtLogin" (checkedChange)="change({ launchAtLogin: $event })" />
          </div>
        }
        @if (error()) { <div appUiAlert slot="after" variant="destructive" dismissible (dismiss)="failure.set('')">{{ error() }}</div> }
      </section>
      <section appSettingsGroup title="Usual times" id="check-in-times">
        <app-usual-times [value]="store.preferences().usualTimes" (valueChange)="setTimes($event)" labelledBy="check-in-times" />
      </section>
      <app-away-groups />
    }`,
})
export class CheckInsSectionComponent {
  protected readonly store = injectPreferences();
  private readonly page = inject(SettingsPageService);
  protected readonly failure = signal('');
  protected readonly error = computed(() => this.failure() || this.store.error());
  protected readonly desktop = inDesktopApp();
  protected readonly supported = this.desktop || 'Notification' in window;
  protected readonly permission = signal<NotificationPermission>(this.desktop ? 'granted' : this.supported ? Notification.permission : 'denied');

  protected change(patch: PreferencesPatch) {
    this.failure.set('');
    return this.page.track(this.store.update(patch));
  }

  protected setTimes(usualTimes: UsualTime[]) {
    void this.change({ usualTimes });
  }

  protected async allow() {
    this.failure.set('');
    try {
      const result = await Notification.requestPermission();
      this.permission.set(result);
      if (result === 'granted') await this.change({ notifications: true });
    } catch (failure) { this.failure.set(errorText(failure)); }
  }
}
