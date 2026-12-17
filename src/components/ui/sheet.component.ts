import { ChangeDetectionStrategy, Component, Directive, forwardRef, inject, input, OnDestroy, OnInit } from '@angular/core';
import { NgTemplateOutlet } from '@angular/common';
import { LucideX } from '@lucide/angular';
import { UiButtonComponent } from './button.component';
import { UI_MODAL, UiModalBase, UiModalContentDirective } from './modal';
import { uniqueId } from './overlay';
import { UiDialogCloseDirective } from './dialog.component';

export { UiModalContentDirective as UiSheetContentDirective } from './modal';
export { UiDialogCloseDirective as UiSheetCloseDirective } from './dialog.component';

/**
 * A drawer from the right, left or bottom: `<app-ui-sheet side="left" [(open)]="open" panelClass="shell-drawer" [showCloseButton]="false">`.
 * Swipe-to-dismiss from Base UI's Drawer is not reproduced; Escape, backdrop and the close button dismiss it.
 */
@Component({
  selector: 'app-ui-sheet',
  imports: [NgTemplateOutlet, UiButtonComponent, LucideX],
  changeDetection: ChangeDetectionStrategy.OnPush,
  providers: [{ provide: UI_MODAL, useExisting: forwardRef(() => UiSheetComponent) }],
  host: { style: 'display: contents' },
  template: `<ng-template #panel>
    <div #backdrop class="ui-sheet-backdrop" role="presentation" [attr.data-open]="flag(presence.open())" [attr.data-closed]="flag(!presence.open())"
      [attr.data-starting-style]="flag(presence.starting())" [attr.data-ending-style]="flag(presence.ending())" (click)="close()"></div>
    <div class="ui-sheet-viewport" [attr.data-side]="side()" (click)="viewportClick($event)">
      <div #popup role="dialog" aria-modal="true" tabindex="-1" data-slot="sheet" [attr.data-side]="side()" [class]="'ui-sheet' + (panelClass() ? ' ' + panelClass() : '')"
        [style.pointer-events]="'auto'" [attr.aria-label]="ariaLabel() ?? null" [attr.aria-labelledby]="ariaLabel() ? null : titleId()" [attr.aria-describedby]="descriptionId()"
        [attr.data-open]="flag(presence.open())" [attr.data-closed]="flag(!presence.open())"
        [attr.data-starting-style]="flag(presence.starting())" [attr.data-ending-style]="flag(presence.ending())">
        @if (side() === 'bottom') { <span class="ui-sheet-handle" aria-hidden="true"></span> }
        <div class="ui-sheet-content">
          @if (lazyContent(); as content) { <ng-container [ngTemplateOutlet]="content.template" /> } @else { <ng-content /> }
        </div>
        @if (showCloseButton()) {
          <button appUiButton variant="icon" size="icon" class="ui-sheet-close" aria-label="Close" (click)="close()"><svg lucideX [size]="17" /></button>
        }
      </div>
    </div>
  </ng-template>`,
})
export class UiSheetComponent extends UiModalBase {
  readonly side = input<'right' | 'left' | 'bottom'>('right');

  protected viewportClick(event: MouseEvent) {
    if (event.target === event.currentTarget) this.close();
  }
}

@Directive({
  selector: '[appUiSheetTitle]',
  host: { class: 'ui-sheet-title', '[id]': 'id' },
})
export class UiSheetTitleDirective implements OnInit, OnDestroy {
  protected readonly id = uniqueId('ui-sheet-title');
  private readonly modal = inject(UI_MODAL, { optional: true });
  ngOnInit() { this.modal?.titleId.set(this.id); }
  ngOnDestroy() { if (this.modal?.titleId() === this.id) this.modal.titleId.set(null); }
}

export const UI_SHEET = [UiSheetComponent, UiModalContentDirective, UiSheetTitleDirective, UiDialogCloseDirective] as const;
