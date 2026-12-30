import { ChangeDetectionStrategy, Component, computed, inject, input } from '@angular/core';
import { LucideDownload, LucideMic, LucideX } from '@lucide/angular';
import { UiAlertComponent } from '../../components/ui/alert.component';
import { UiButtonComponent } from '../../components/ui/button.component';
import { UiProgressComponent } from '../../components/ui/progress.component';
import type { Recordings } from './recordings';
import { VoiceModelStore } from './voice-model.store';

const megabytes = (bytes: number) => Math.round(bytes / 1_000_000);

/** The first press on Voice: what it needs, the download with its progress, then the start. */
@Component({
  selector: 'app-voice-setup',
  imports: [UiAlertComponent, UiButtonComponent, UiProgressComponent, LucideDownload, LucideMic, LucideX],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'voice-setup', role: 'group', 'aria-label': 'Set up voice' },
  template: `<div class="voice-setup-row">
      @switch (state()) {
        @case ('ready') {
          <p>Voice is ready.</p>
          <button appUiButton variant="primary" size="sm" (click)="voice().start()"><svg lucideMic [size]="14" />Start speaking</button>
        }
        @case ('downloading') {
          <app-ui-progress [value]="progress()?.received ?? null" [max]="progress()?.total ?? 100" label="Downloading voice" showLabel [valueText]="progressText()" />
        }
        @default {
          <p>Voice turns speech into text on this computer. It needs one download of about 70 MB.</p>
          <button appUiButton variant="primary" size="sm" (click)="model.download()"><svg lucideDownload [size]="14" />{{ model.error() ? 'Try again' : 'Download' }}</button>
        }
      }
      <button appUiButton variant="icon" aria-label="Close voice setup" (click)="voice().closeSetup()"><svg lucideX [size]="14" /></button>
    </div>
    @if (model.error(); as error) { <div appUiAlert variant="destructive">{{ error }}</div> }`,
})
export class VoiceSetupComponent {
  readonly voice = input.required<Recordings>();
  protected readonly model = inject(VoiceModelStore);
  protected readonly state = computed(() => this.model.status()?.state);
  protected readonly progress = computed(() => this.model.status()?.progress);
  protected readonly progressText = computed(() => {
    const progress = this.progress();
    return progress && `${megabytes(progress.received)} of ${megabytes(progress.total)} MB`;
  });
}
