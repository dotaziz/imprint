import { ChangeDetectionStrategy, Component, computed, effect, inject, input, output, signal, untracked } from '@angular/core';
import { LucideFolderOpen } from '@lucide/angular';
import type { Permission } from 'imprint-plugin';
import { permissionLabels, type PluginInfo } from '../../../../shared/plugins';
import { UiAlertComponent } from '../../../components/ui/alert.component';
import { UiButtonComponent } from '../../../components/ui/button.component';
import { UiCheckboxComponent } from '../../../components/ui/checkbox.component';
import { UI_DIALOG } from '../../../components/ui/dialog.component';
import { UiFileUploadComponent } from '../../../components/ui/file-upload.component';
import { UiInputDirective } from '../../../components/ui/input.directive';
import { errorText } from '../../../lib/api';
import { pluginsApi } from '../../plugins/api';
import { pluginHost, pluginHostState } from '../../plugins/host';
import { SettingsGroupComponent } from '../settings-group.component';
import { SettingsPageService } from '../settings-page.service';

/** Asks which permissions to grant before a plugin is turned on. */
@Component({
  selector: 'app-plugin-enable-dialog',
  imports: [UiButtonComponent, UiCheckboxComponent, UI_DIALOG],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { style: 'display: contents' },
  template: `<app-ui-dialog [open]="!!plugin()" (openChange)="!$event && closed.emit()">
    <ng-template appUiDialogContent>
      <h2 appUiDialogTitle>Turn on {{ plugin()?.name }}?</h2>
      @if (plugin(); as plugin) {
        @if (plugin.permissions.length > 0) {
          <ul class="plugin-permissions" aria-label="Permissions">
            @for (permission of plugin.permissions; track permission) {
              <li><label><app-ui-checkbox [checked]="granted().includes(permission)" (checkedChange)="toggle(permission, $event)" />{{ labels[permission] }}</label></li>
            }
          </ul>
        }
      }
      <div appUiDialogFooter>
        <button appUiButton variant="ghost" (click)="closed.emit()">Cancel</button>
        <button appUiButton variant="primary" (click)="enable()">Turn on</button>
      </div>
    </ng-template>
  </app-ui-dialog>`,
})
export class PluginEnableDialogComponent {
  readonly plugin = input<PluginInfo | null>(null);
  readonly closed = output<void>();
  readonly enabled = output<{ plugin: PluginInfo; granted: Permission[] }>();
  protected readonly labels = permissionLabels;
  protected readonly granted = signal<Permission[]>([]);

  constructor() {
    effect(() => {
      const plugin = this.plugin();
      untracked(() => this.granted.set(plugin?.permissions ?? []));
    });
  }

  protected toggle(permission: Permission, on: boolean) {
    this.granted.update(list => on ? [...list, permission] : list.filter(item => item !== permission));
  }

  protected enable() {
    const plugin = this.plugin();
    if (plugin) this.enabled.emit({ plugin, granted: this.granted() });
  }
}

@Component({
  selector: 'app-plugins-section',
  imports: [UiAlertComponent, UiButtonComponent, UiCheckboxComponent, UI_DIALOG, UiFileUploadComponent, UiInputDirective, SettingsGroupComponent,
    PluginEnableDialogComponent, LucideFolderOpen],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'settings-groups' },
  templateUrl: './plugins-section.component.html',
})
export class PluginsSectionComponent {
  private readonly page = inject(SettingsPageService);
  protected readonly host = pluginHostState;
  protected readonly labels = permissionLabels;
  protected readonly error = signal('');
  protected readonly askCap = signal<number | null>(null);
  protected readonly enabling = signal<PluginInfo | null>(null);
  protected readonly removing = signal<PluginInfo | null>(null);
  protected readonly plugins = computed(() => this.host().plugins ?? []);
  protected readonly asksImprint = computed(() => this.plugins().some(plugin => plugin.permissions.includes('ask:imprint')));

  constructor() {
    void pluginHost.refresh();
    pluginsApi.settings().then(settings => this.askCap.set(settings.askCap)).catch(() => undefined);
  }

  private async run(work: () => Promise<unknown>) {
    this.error.set('');
    try { await work(); } catch (failure) { this.error.set(errorText(failure)); }
  }

  private patch(plugin: PluginInfo, body: { enabled?: boolean; granted?: Permission[] }) {
    return this.run(async () => pluginHost.replace(await this.page.track(pluginsApi.patch(plugin.id, body))));
  }

  protected meta(plugin: PluginInfo) {
    return [plugin.version, plugin.author].filter(Boolean).join(' · ');
  }

  protected turnOff(plugin: PluginInfo) { void this.patch(plugin, { enabled: false }); }
  protected retry(plugin: PluginInfo) { pluginHost.retry(plugin.id); }

  protected grant(plugin: PluginInfo, permission: Permission, on: boolean) {
    void this.patch(plugin, { granted: on ? [...plugin.granted, permission] : plugin.granted.filter(item => item !== permission) });
  }

  protected enable({ plugin, granted }: { plugin: PluginInfo; granted: Permission[] }) {
    void this.patch(plugin, { enabled: true, granted }).then(() => this.enabling.set(null));
  }

  protected typeAskCap(event: Event) {
    this.askCap.set(Math.max(0, Math.min(200, Number((event.target as HTMLInputElement).value) || 0)));
  }

  protected saveAskCap() {
    const askCap = this.askCap();
    if (askCap === null) return;
    void this.run(async () => this.askCap.set((await this.page.track(pluginsApi.updateSettings(askCap))).askCap));
  }

  protected install(file: File) {
    void this.run(async () => pluginHost.replace(await pluginsApi.install(file)));
  }

  protected openFolder() {
    void this.run(() => pluginsApi.openFolder());
  }

  protected removingChange(open: boolean) {
    if (!open) this.removing.set(null);
  }

  protected remove() {
    const removing = this.removing();
    if (removing) void this.run(async () => { await pluginsApi.remove(removing.id); pluginHost.drop(removing.id); this.removing.set(null); });
  }
}
