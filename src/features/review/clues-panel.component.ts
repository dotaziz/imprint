import { ChangeDetectionStrategy, Component, input } from '@angular/core';
import { LucideLightbulb } from '@lucide/angular';
import { UiAlertComponent } from '../../components/ui/alert.component';
import { UiButtonComponent } from '../../components/ui/button.component';
import { UiShortcutComponent } from '../../components/ui/kbd.component';
import { UiTooltipDirective } from '../../components/ui/tooltip.directive';
import type { Clues } from './clues';
import { injectSittingKeys } from './sitting-keys';

/** C asks for the next clue. */
@Component({
  selector: 'app-clues-panel',
  imports: [UiAlertComponent, UiButtonComponent, UiShortcutComponent, UiTooltipDirective, LucideLightbulb],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { style: 'display: contents' },
  template: `<ol class="sitting-clues" aria-label="Clues" aria-live="polite">@for (clue of clues().shown(); track clue.level) { <li>{{ clue.text }}</li> }</ol>
    @if (clues().error()) { <div appUiAlert variant="destructive" dismissible (dismiss)="clues().dismissError()">{{ clues().error() }}</div> }
    @if (clues().more()) {
      <button appUiButton variant="ghost" size="sm" class="sitting-clue" aria-keyshortcuts="C" [loading]="clues().asking()" [appUiTooltip]="tip" (click)="clues().ask()">
        <svg lucideLightbulb [size]="14" />Clue</button>
      <ng-template #tip>Clue<app-ui-shortcut [keys]="['c']" /></ng-template>
    }`,
})
export class CluesPanelComponent {
  readonly clues = input.required<Clues>();

  constructor() {
    injectSittingKeys(() => ({ c: this.clues().more() && (() => void this.clues().ask()) }));
  }
}
