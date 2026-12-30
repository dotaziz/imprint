import { ChangeDetectionStrategy, Component, DestroyRef, inject, signal } from '@angular/core';
import type { AboutInfo } from '../../../../shared/data';
import { UiAlertComponent } from '../../../components/ui/alert.component';
import { UiButtonComponent } from '../../../components/ui/button.component';
import { UI_DIALOG } from '../../../components/ui/dialog.component';
import { errorText, requestJson } from '../../../lib/api';
import { SettingsGroupComponent } from '../settings-group.component';
import { ReportProblemComponent } from './report-problem.component';

/** Version, licence and open-source licences, at the end of Your data. */
@Component({
  selector: 'app-about-group',
  imports: [UiAlertComponent, UiButtonComponent, UI_DIALOG, SettingsGroupComponent, ReportProblemComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { style: 'display: contents' },
  template: `@if (about(); as about) {
      <section appSettingsGroup title="About">
        <div class="settings-row"><span class="settings-row-label">Version</span><span class="settings-status">{{ about.version }}</span></div>
        @if (about.licence) { <div class="settings-row"><span class="settings-row-label">Licence</span><span class="settings-status">{{ about.licence }}</span></div> }
        <div class="settings-row settings-row-actions">
          <app-report-problem [version]="about.version" />
          @if (about.dependencies.length > 0) {
            <button appUiButton variant="outline" size="sm" (click)="licences.set(true)">Open-source licences</button>
            <app-ui-dialog [(open)]="licences" panelClass="settings-licences">
              <ng-template appUiDialogContent>
                <div appUiDialogHeader><h2 appUiDialogTitle>Open-source licences</h2></div>
                <dl class="settings-list">
                  @for (dependency of about.dependencies; track dependency.name) {
                    <div class="settings-list-row"><dt>{{ dependency.name }} <span class="settings-status">{{ dependency.version }}</span></dt><dd>{{ dependency.licence }}</dd></div>
                  }
                </dl>
              </ng-template>
            </app-ui-dialog>
          }
        </div>
      </section>
    } @else if (error()) {
      <div appUiAlert variant="destructive">{{ error() }}</div>
    }`,
})
export class AboutGroupComponent {
  protected readonly about = signal<AboutInfo | null>(null);
  protected readonly error = signal('');
  protected readonly licences = signal(false);

  constructor() {
    const controller = new AbortController();
    requestJson<AboutInfo>('/api/data/about', { signal: controller.signal }, { timeoutMs: 15000 })
      .then(about => this.about.set(about))
      .catch(failure => { if (!controller.signal.aborted) this.error.set(errorText(failure)); });
    inject(DestroyRef).onDestroy(() => controller.abort());
  }
}
