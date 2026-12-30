import { ChangeDetectionStrategy, Component, computed, inject, input, model } from '@angular/core';
import { LucideDownload } from '@lucide/angular';
import { UiAlertComponent } from '../../../components/ui/alert.component';
import { UiButtonComponent } from '../../../components/ui/button.component';
import { UiCheckboxComponent } from '../../../components/ui/checkbox.component';
import { UiProgressComponent } from '../../../components/ui/progress.component';
import { AutoCheckStore } from '../../capture/auto-check.store';
import { VoiceModelStore } from '../../capture/voice-model.store';
import { injectPreferences } from '../preferences.store';
import { SettingsGroupComponent } from '../settings-group.component';
import { SettingsPageService } from '../settings-page.service';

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
  imports: [UiAlertComponent, UiButtonComponent, UiProgressComponent, SettingsGroupComponent, AnsweringToggleComponent, LucideDownload],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'settings-groups' },
  template: `<section appSettingsGroup>
    <div class="settings-row">
      <span class="settings-row-label">Voice</span>
      @switch (state()) {
        @case ('ready') { <span class="settings-status">Ready</span> }
        @case ('downloading') { <app-ui-progress class="settings-voice-progress" [value]="voice.status()?.progress?.received ?? null" [max]="voice.status()?.progress?.total ?? 100" label="Downloading voice" /> }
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
  protected readonly voice = inject(VoiceModelStore);
  protected readonly state = computed(() => this.voice.status()?.state);
  protected readonly voiceError = this.voice.error;
  private readonly autoCheckStore = inject(AutoCheckStore);
  protected readonly autoCheck = this.autoCheckStore.value;

  constructor() { void this.voice.load(); }

  protected setAutoCheck(on: boolean) {
    this.autoCheckStore.update(on);
    void this.page.track(Promise.resolve(true));
  }

  protected save(patch: { watchWhileWorking?: boolean; typingAnswers?: boolean }) {
    void this.page.track(this.store.update(patch));
  }
}
