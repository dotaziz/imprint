import { ChangeDetectionStrategy, Component, signal } from '@angular/core';
import { UiButtonComponent } from '../../components/ui/button.component';
import { UI_DIALOG } from '../../components/ui/dialog.component';
import { learningModeBoth, learningModes, learningModeSources, learningModeWhy } from './learning-mode';

/** What each choice is for and where it comes from, opened only when asked (spec 007 R27). */
@Component({
  selector: 'app-learning-mode-research',
  imports: [UiButtonComponent, UI_DIALOG],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { style: 'display: contents' },
  template: `<button appUiButton variant="ghost" size="sm" class="settings-start settings-quiet-link" (click)="open.set(true)">How the two differ</button>
    <app-ui-dialog [(open)]="open" panelClass="settings-why">
      <ng-template appUiDialogContent>
        <div appUiDialogHeader><h2 appUiDialogTitle>How the two differ</h2></div>
        @for (mode of modes; track mode.value) {
          <section>
            <h3>{{ mode.label }}</h3>
            <ul>@for (line of why[mode.value]; track line) { <li>{{ line }}</li> }</ul>
          </section>
        }
        @for (line of both; track line) { <p>{{ line }}</p> }
        <p>@for (source of sources; track source.href; let index = $index) {<span>{{ index ? ', ' : '' }}<a [href]="source.href" target="_blank" rel="noopener noreferrer">{{ source.label }}</a></span>}</p>
      </ng-template>
    </app-ui-dialog>`,
})
export class LearningModeResearchComponent {
  protected readonly open = signal(false);
  protected readonly modes = learningModes;
  protected readonly why = learningModeWhy;
  protected readonly both = learningModeBoth;
  protected readonly sources = learningModeSources;
}
