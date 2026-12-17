import { ChangeDetectionStrategy, Component, computed, DestroyRef, inject, input, model, signal } from '@angular/core';
import { LucideDownload } from '@lucide/angular';
import type { VoiceModelStatus } from '../../../../shared/answers';
import { UiAlertComponent } from '../../../components/ui/alert.component';
import { UiButtonComponent } from '../../../components/ui/button.component';
import { UiCheckboxComponent } from '../../../components/ui/checkbox.component';
import { UiImprintLoaderComponent } from '../../../components/ui/imprint-mark.component';
import { errorText, requestJson } from '../../../lib/api';
import { AutoCheckStore } from '../../capture/auto-check.store';
import { injectPreferences } from '../preferences.store';
import { SettingsGroupComponent } from '../settings-group.component';
import { SettingsPageService } from '../settings-page.service';

const DOWNLOAD_POLL_MS = 2000;

/** The local voice model's status, polled while it downloads. */
function injectVoiceModel() {
  const status = signal<VoiceModelStatus | null>(null);
  const error = signal('');
  let live = true, timer = 0;
  const load = () => requestJson<VoiceModelStatus>('/api/voice/model', { cache: 'no-store' }, { timeoutMs: 15_000 }).then(next => {
    if (!live) return;
    status.set(next);
    window.clearTimeout(timer);
    if (next.state === 'downloading') timer = window.setTimeout(load, DOWNLOAD_POLL_MS);
  }, failure => { if (live) error.set(errorText(failure)); });
  void load();
  inject(DestroyRef).onDestroy(() => { live = false; window.clearTimeout(timer); });
  async function download() {
    error.set('');
    try {
      const next = await requestJson<VoiceModelStatus>('/api/voice/model', { method: 'POST', body: '{}' }, { timeoutMs: 15_000 });
      status.set(next);
      window.clearTimeout(timer);
      if (next.state === 'downloading') void load();
    } catch (failure) { error.set(errorText(failure)); }
  }
  return { status: status.asReadonly(), error: error.asReadonly(), download };
}

@Component({
  selector: 'div[appAnsweringToggle]',
  imports: [UiCheckboxComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'settings-row', '[attr.id]': 'null', '[attr.label]': 'null' },
  template: `<span class="settings-row-label" [id]="id()">{{ label() }}</span>
    <app-ui-checkbox [attr.aria-labelledby]="id()" [(checked)]="checked" />`,
})
export class AnsweringToggleComponent {
  readonly id = input.required<string>();
  readonly label = input.required<string>();
  readonly checked = model(false);
}

@Component({
  selector: 'app-answering-section',
  imports: [UiAlertComponent, UiButtonComponent, UiImprintLoaderComponent, SettingsGroupComponent, AnsweringToggleComponent, LucideDownload],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'settings-groups' },
  template: `<section appSettingsGroup>
    <div class="settings-row">
      <span class="settings-row-label">Voice</span>
      @switch (state()) {
        @case ('ready') { <span class="settings-status">Ready</span> }
        @case ('downloading') { <span class="settings-status"><app-ui-imprint-loader [size]="18" label="Downloading" /></span> }
        @case (undefined) {}
        @default { <button appUiButton variant="outline" size="sm" (click)="voice.download()"><svg lucideDownload [size]="14" />Download</button> }
      }
    </div>
    <div appAnsweringToggle id="answering-auto-check" label="Check when the page is still" [checked]="autoCheck()" (checkedChange)="setAutoCheck($event)"></div>
    <div appAnsweringToggle id="answering-watch" label="Watch while I work" [checked]="store.preferences().watchWhileWorking" (checkedChange)="save({ watchWhileWorking: $event })"></div>
    <div appAnsweringToggle id="answering-typing" label="Typed answers" [checked]="store.preferences().typingAnswers" (checkedChange)="save({ typingAnswers: $event })"></div>
    <ng-container ngProjectAs="[slot=after]">
      @if (voiceError()) { <div appUiAlert variant="destructive">{{ voiceError() }}</div> }
      @if (store.error()) { <div appUiAlert variant="destructive">{{ store.error() }}</div> }
    </ng-container>
  </section>`,
})
export class AnsweringSectionComponent {
  protected readonly store = injectPreferences();
  private readonly page = inject(SettingsPageService);
  protected readonly voice = injectVoiceModel();
  protected readonly state = computed(() => this.voice.status()?.state);
  protected readonly voiceError = computed(() => this.voice.error() || this.voice.status()?.error);
  private readonly autoCheckStore = inject(AutoCheckStore);
  protected readonly autoCheck = this.autoCheckStore.value;

  protected setAutoCheck(on: boolean) {
    this.autoCheckStore.update(on);
    void this.page.track(Promise.resolve(true));
  }

  protected save(patch: { watchWhileWorking?: boolean; typingAnswers?: boolean }) {
    void this.page.track(this.store.update(patch));
  }
}
