import { ChangeDetectionStrategy, Component, effect, inject, signal } from '@angular/core';
import { LucideDownload } from '@lucide/angular';
import type { BackupResult, ReindexResult, StorageUsage } from '../../../../shared/data';
import { UiAlertComponent } from '../../../components/ui/alert.component';
import { UiButtonComponent } from '../../../components/ui/button.component';
import { errorText, requestJson } from '../../../lib/api';
import { SettingsGroupComponent } from '../settings-group.component';
import { SettingsPageService } from '../settings-page.service';
import { SettingsStore } from '../settings.store';
import { AboutGroupComponent } from './about-group.component';

const units = ['B', 'KB', 'MB', 'GB', 'TB'];
export function formatBytes(bytes: number) {
  let value = bytes, unit = 0;
  while (value >= 1000 && unit < units.length - 1) { value /= 1000; unit++; }
  return `${unit === 0 || value >= 100 ? Math.round(value) : value.toFixed(1)} ${units[unit]}`;
}

const rows: { key: keyof StorageUsage; label: string }[] = [
  { key: 'books', label: 'Books' },
  { key: 'work', label: 'Photos and recordings' },
  { key: 'search', label: 'Search index' },
  { key: 'models', label: 'Local models' },
  { key: 'total', label: 'Total' },
];

type Busy = '' | 'backup' | 'reindex';

@Component({
  selector: 'app-data-section',
  imports: [UiAlertComponent, UiButtonComponent, SettingsGroupComponent, AboutGroupComponent, LucideDownload],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'settings-groups' },
  template: `<section appSettingsGroup title="Storage">
      @if (usage(); as usage) {
        @for (row of rows; track row.key) {
          <div class="settings-row settings-usage" [attr.data-total]="row.key === 'total' || null">
            <span class="settings-row-label">{{ row.label }}</span><span class="settings-status">{{ formatBytes(usage[row.key]) }}</span>
          </div>
        }
      }
      <div class="settings-row settings-row-actions">
        @if (message()) { <span class="settings-status" role="status">{{ message() }}</span> }
        <button appUiButton variant="outline" size="sm" [disabled]="!!busy()" (click)="settings.exportJournal()"><svg lucideDownload [size]="16" />Export everything</button>
        <button appUiButton variant="outline" size="sm" [disabled]="!!busy()" [loading]="busy() === 'backup'" (click)="run('backup')">Back up now</button>
        <button appUiButton variant="outline" size="sm" [disabled]="!!busy()" [loading]="busy() === 'reindex'" (click)="run('reindex')">Rebuild search index</button>
      </div>
      @if (error() || page.actionError()) { <div appUiAlert slot="after" variant="destructive">{{ error() || page.actionError() }}</div> }
    </section>
    <app-about-group />`,
})
export class DataSectionComponent {
  protected readonly settings = inject(SettingsStore);
  protected readonly page = inject(SettingsPageService);
  protected readonly rows = rows;
  protected readonly formatBytes = formatBytes;
  protected readonly usage = signal<StorageUsage | null>(null);
  protected readonly busy = signal<Busy>('');
  protected readonly message = signal('');
  protected readonly error = signal('');
  private readonly revision = signal(0);

  constructor() {
    effect(onCleanup => {
      this.revision();
      const controller = new AbortController();
      requestJson<StorageUsage>('/api/data/storage', { signal: controller.signal }, { timeoutMs: 30000 })
        .then(usage => this.usage.set(usage))
        .catch(failure => { if (!controller.signal.aborted) this.error.set(errorText(failure)); });
      onCleanup(() => controller.abort());
    });
  }

  protected async run(action: Exclude<Busy, ''>) {
    this.busy.set(action); this.error.set(''); this.message.set('');
    try {
      if (action === 'backup') {
        await requestJson<BackupResult>('/api/data/backup', { method: 'POST', body: '{}' }, { timeoutMs: 310000 });
        this.message.set('Backed up');
      } else {
        const result = await requestJson<ReindexResult>('/api/data/reindex', { method: 'POST', body: '{}' }, { timeoutMs: 30000 });
        this.message.set(result.documents === 1 ? 'Rebuilding 1 book' : `Rebuilding ${result.documents} books`);
      }
      this.revision.update(value => value + 1);
    } catch (failure) { this.error.set(errorText(failure)); }
    finally { this.busy.set(''); }
  }
}
