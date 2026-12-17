import { ChangeDetectionStrategy, Component, computed, DestroyRef, effect, inject, signal } from '@angular/core';
import { LucideSmartphone } from '@lucide/angular';
import type { DevicesStatus } from '../../../../shared/devices';
import { UiAlertComponent } from '../../../components/ui/alert.component';
import { UiButtonComponent } from '../../../components/ui/button.component';
import { UiInputDirective } from '../../../components/ui/input.directive';
import { errorText } from '../../../lib/api';
import { devicesApi } from '../../devices/devices-api';
import { forgetSources } from '../../devices/answer-inbox';
import { PairingCodeComponent } from '../../devices/pairing-code.component';
import { dayText } from '../../practice/dates';
import { SettingsGroupComponent } from '../settings-group.component';

const PAIRING_POLL_MS = 2000;
const folderStates = { off: '', watching: 'Watching', missing: 'Folder not found', error: 'Cannot read this folder' } as const;

@Component({
  selector: 'app-connections-section',
  imports: [UiAlertComponent, UiButtonComponent, UiInputDirective, SettingsGroupComponent, PairingCodeComponent, LucideSmartphone],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { '[class.settings-groups]': '!!status()', '[class.devices]': '!!status()' },
  templateUrl: './connections-section.component.html',
})
export class ConnectionsSectionComponent {
  protected readonly status = signal<DevicesStatus | null>(null);
  protected readonly folder = signal('');
  protected readonly busy = signal('');
  protected readonly error = signal('');
  protected readonly dayText = dayText;
  private readonly pairing = computed(() => !!this.status()?.pairing);
  private live = true;

  constructor() {
    devicesApi.status().then(status => { if (this.live) this.status.set(status); }, failure => { if (this.live) this.error.set(errorText(failure)); });
    inject(DestroyRef).onDestroy(() => { this.live = false; });
    effect(onCleanup => {
      if (!this.pairing()) return;
      const timer = window.setInterval(() => devicesApi.status().then(next => {
        this.status.set(next);
        if (!next.pairing) forgetSources();
      }, () => undefined), PAIRING_POLL_MS);
      onCleanup(() => window.clearInterval(timer));
    });
  }

  protected folderStatus(status: DevicesStatus) {
    const { notesFolder } = status;
    return [folderStates[notesFolder.state], notesFolder.lastPageAt && dayText(notesFolder.lastPageAt.slice(0, 10))].filter(Boolean).join(', ');
  }

  protected async run(name: string, action: () => Promise<DevicesStatus>) {
    this.busy.set(name); this.error.set('');
    try { this.status.set(await action()); forgetSources(); }
    catch (failure) { this.error.set(errorText(failure)); }
    finally { this.busy.set(''); }
  }

  protected revoke(id: string) { void this.run(id, () => devicesApi.revoke(id)); }
  protected cancel() { void this.run('cancel', devicesApi.cancelPairing); }
  protected pair(status: DevicesStatus) { void this.run('pair', async () => ({ ...status, pairing: await devicesApi.pair() })); }
  protected removeFolder(status: DevicesStatus) { void this.run('folder', async () => ({ ...status, notesFolder: await devicesApi.notesFolder(null) })); }

  protected chooseFolder(event: Event, status: DevicesStatus) {
    event.preventDefault();
    const folder = this.folder().trim();
    if (folder) void this.run('folder', async () => ({ ...status, notesFolder: await devicesApi.notesFolder(folder) }));
  }
}
