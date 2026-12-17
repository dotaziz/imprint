import { ChangeDetectionStrategy, Component, input, type TemplateRef } from '@angular/core';
import { NgTemplateOutlet } from '@angular/common';
import { LucidePaperclip } from '@lucide/angular';
import { UiButtonComponent } from '../../components/ui/button.component';
import { UiMenuComponent, UiMenuTriggerDirective } from '../../components/ui/menu.component';
import { UiTooltipDirective } from '../../components/ui/tooltip.directive';
import { CaptureActionsComponent } from './capture-actions.component';
import type { ComposerCapture } from './composer-capture';

/** ComposerTools (slot `capture:tools`): the capture actions for a message, and an Attach menu when `attachmentItems` holds menu items. */
@Component({
  selector: 'app-composer-tools',
  imports: [NgTemplateOutlet, UiButtonComponent, UiMenuComponent, UiMenuTriggerDirective, UiTooltipDirective, CaptureActionsComponent, LucidePaperclip],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { style: 'display: contents' },
  template: `<div class="composer-tools">
    <app-capture-actions [capture]="capture()" label="Add to your message" [typing]="false" [disabled]="disabled()" [shortcuts]="capture().shortcuts()" />
    @if (attachmentItems(); as items) {
      <button appUiButton variant="icon" [appUiMenuTrigger]="menu" [disabled]="disabled()" aria-label="Attach" appUiTooltip="Attach"><svg lucidePaperclip [size]="17" /></button>
      <ng-template #menu><app-ui-menu aria-label="Attachments"><ng-container [ngTemplateOutlet]="items" /></app-ui-menu></ng-template>
    }
  </div>`,
})
export class ComposerToolsComponent {
  readonly capture = input.required<ComposerCapture>();
  readonly disabled = input(false);
  readonly attachmentItems = input<TemplateRef<unknown>>();
}
