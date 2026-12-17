import { ChangeDetectionStrategy, Component, Directive, forwardRef, inject, OnDestroy, OnInit } from '@angular/core';
import { NgTemplateOutlet } from '@angular/common';
import { LucideX } from '@lucide/angular';
import { UiButtonComponent } from './button.component';
import { UI_MODAL, UiModalBase, UiModalContentDirective } from './modal';
import { uniqueId } from './overlay';

export { UiModalContentDirective as UiDialogContentDirective } from './modal';

// Adapted from shadcn/ui's Base UI dialog; Imprint styling replaces registry classes.
// https://ui.shadcn.com/r/styles/base-nova/dialog.json
/**
 * `<app-ui-dialog [(open)]="open" panelClass="name-dialog"> <h2 appUiDialogTitle>…</h2> … </app-ui-dialog>`.
 * Rendered in a CDK overlay with focus trap, Escape and backdrop close. Triggers are ordinary buttons that set `open`.
 * Wrap content in `<ng-template appUiDialogContent>` to create it only while open.
 */
@Component({
  selector: 'app-ui-dialog',
  imports: [NgTemplateOutlet, UiButtonComponent, LucideX],
  changeDetection: ChangeDetectionStrategy.OnPush,
  providers: [{ provide: UI_MODAL, useExisting: forwardRef(() => UiDialogComponent) }],
  host: { style: 'display: contents' },
  template: `<ng-template #panel>
    <div #backdrop class="ui-dialog-overlay" data-slot="dialog-overlay" role="presentation" [attr.data-open]="flag(presence.open())" [attr.data-closed]="flag(!presence.open())"
      [attr.data-starting-style]="flag(presence.starting())" [attr.data-ending-style]="flag(presence.ending())" (click)="close()"></div>
    <div #popup role="dialog" aria-modal="true" tabindex="-1" data-slot="dialog-content" [class]="'ui-dialog-content' + (panelClass() ? ' ' + panelClass() : '')"
      [attr.aria-label]="ariaLabel() ?? null" [attr.aria-labelledby]="ariaLabel() ? null : titleId()" [attr.aria-describedby]="descriptionId()"
      [attr.data-open]="flag(presence.open())" [attr.data-closed]="flag(!presence.open())"
      [attr.data-starting-style]="flag(presence.starting())" [attr.data-ending-style]="flag(presence.ending())">
      @if (lazyContent(); as content) { <ng-container [ngTemplateOutlet]="content.template" /> } @else { <ng-content /> }
      @if (showCloseButton()) {
        <button appUiButton variant="icon" size="icon" class="ui-dialog-close" aria-label="Close dialog" (click)="close()"><svg lucideX [size]="17" /></button>
      }
    </div>
  </ng-template>`,
})
export class UiDialogComponent extends UiModalBase {}

/** Registers its id as the dialog's (or sheet's) accessible name. */
@Directive({
  selector: '[appUiDialogTitle]',
  host: { 'data-slot': 'dialog-title', class: 'ui-dialog-title', '[id]': 'id' },
})
export class UiDialogTitleDirective implements OnInit, OnDestroy {
  protected readonly id = uniqueId('ui-dialog-title');
  private readonly modal = inject(UI_MODAL, { optional: true });
  ngOnInit() { this.modal?.titleId.set(this.id); }
  ngOnDestroy() { if (this.modal?.titleId() === this.id) this.modal.titleId.set(null); }
}

@Directive({
  selector: '[appUiDialogDescription]',
  host: { 'data-slot': 'dialog-description', class: 'ui-dialog-description', '[id]': 'id' },
})
export class UiDialogDescriptionDirective implements OnInit, OnDestroy {
  protected readonly id = uniqueId('ui-dialog-description');
  private readonly modal = inject(UI_MODAL, { optional: true });
  ngOnInit() { this.modal?.descriptionId.set(this.id); }
  ngOnDestroy() { if (this.modal?.descriptionId() === this.id) this.modal.descriptionId.set(null); }
}

@Directive({ selector: '[appUiDialogHeader]', host: { 'data-slot': 'dialog-header', class: 'ui-dialog-header' } })
export class UiDialogHeaderDirective {}

@Directive({ selector: '[appUiDialogFooter]', host: { 'data-slot': 'dialog-footer', class: 'ui-dialog-footer' } })
export class UiDialogFooterDirective {}

/** Any element inside a dialog or sheet that closes it on click (Base UI Dialog.Close / Drawer.Close). */
@Directive({ selector: '[appUiDialogClose], [appUiSheetClose]', host: { '(click)': 'modal?.close()' } })
export class UiDialogCloseDirective {
  protected readonly modal = inject(UI_MODAL, { optional: true });
}

export const UI_DIALOG = [UiDialogComponent, UiModalContentDirective, UiDialogTitleDirective, UiDialogDescriptionDirective, UiDialogHeaderDirective, UiDialogFooterDirective, UiDialogCloseDirective] as const;
