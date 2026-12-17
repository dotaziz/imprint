import {
  ChangeDetectionStrategy, Component, DestroyRef, Directive, ElementRef, inject, Injector, input, numberAttribute, signal, TemplateRef,
  type ComponentRef,
} from '@angular/core';
import { NgTemplateOutlet } from '@angular/common';
import type { OverlayRef } from '@angular/cdk/overlay';
import { ComponentPortal } from '@angular/cdk/portal';
import { connectedOverlay, connectedPositions, flag, Presence, type Align, type Side } from './overlay';

const OPEN_DELAY_MS = 600;
/** Moving between triggers within this window opens the next tooltip at once, like Base UI's tooltip provider. */
const GROUP_WINDOW_MS = 400;
let lastClosedAt = 0;

@Component({
  selector: 'app-ui-tooltip-panel',
  imports: [NgTemplateOutlet],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { style: 'display: contents' },
  template: `<div #popup role="tooltip" [class]="'ui-tooltip-content' + (panelClass() ? ' ' + panelClass() : '')" [attr.data-side]="side()"
    [attr.data-open]="flag(presence.open())" [attr.data-closed]="flag(!presence.open())"
    [attr.data-starting-style]="flag(presence.starting())" [attr.data-ending-style]="flag(presence.ending())">
    @if (template(); as template) { <ng-container [ngTemplateOutlet]="template" /> } @else { {{ text() }} }
  </div>`,
})
export class UiTooltipPanelComponent {
  readonly text = signal('');
  readonly template = signal<TemplateRef<unknown> | null>(null);
  readonly panelClass = signal('');
  readonly side = signal<Side>('top');
  readonly presence = new Presence();
  protected readonly flag = flag;
  readonly element = inject<ElementRef<HTMLElement>>(ElementRef);
}

/**
 * `<button appUiButton [appUiTooltip]="'Send'">` or `[appUiTooltip]="tipTemplate"` for rich content (label + shortcut).
 * Opens on mouse hover after a delay and on keyboard focus; never on touch, matching Base UI.
 */
@Directive({
  selector: '[appUiTooltip]',
  host: {
    '(pointerenter)': 'enter($event)',
    '(pointerleave)': 'hide()',
    '(focusin)': 'focus($event)',
    '(focusout)': 'hide()',
    '(pointerdown)': 'hide()',
    '(keydown.escape)': 'hide()',
  },
})
export class UiTooltipDirective {
  readonly appUiTooltip = input.required<string | TemplateRef<unknown> | null | undefined>();
  readonly tooltipSide = input<Side>('top');
  readonly tooltipAlign = input<Align>('center');
  readonly tooltipOffset = input(6, { transform: numberAttribute });
  readonly tooltipClass = input('');

  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
  private readonly injector = inject(Injector);
  private overlay: OverlayRef | null = null;
  private panel: ComponentRef<UiTooltipPanelComponent> | null = null;
  private timer = 0;

  constructor() {
    inject(DestroyRef).onDestroy(() => {
      window.clearTimeout(this.timer);
      this.overlay?.dispose();
    });
  }

  protected enter(event: PointerEvent) {
    if (event.pointerType !== 'mouse') return;
    window.clearTimeout(this.timer);
    const delay = Date.now() - lastClosedAt < GROUP_WINDOW_MS ? 0 : OPEN_DELAY_MS;
    this.timer = window.setTimeout(() => this.show(), delay);
  }

  protected focus(event: FocusEvent) {
    // Only keyboard focus shows the tooltip; a click focus would flash it.
    if ((event.target as HTMLElement).matches?.(':focus-visible')) this.show();
  }

  show() {
    window.clearTimeout(this.timer);
    const content = this.appUiTooltip();
    if (!content || !this.host.isConnected) return;
    if (!this.overlay) {
      this.overlay = connectedOverlay(this.injector, this.host, connectedPositions(this.tooltipSide(), this.tooltipAlign(), this.tooltipOffset()),
        'ui-tooltip-positioner', side => this.panel?.instance.side.set(side));
    }
    if (!this.overlay.hasAttached()) this.panel = this.overlay.attach(new ComponentPortal(UiTooltipPanelComponent, null, this.injector));
    const panel = this.panel!.instance;
    panel.side.set(this.tooltipSide());
    panel.panelClass.set(this.tooltipClass());
    if (typeof content === 'string') { panel.text.set(content); panel.template.set(null); }
    else panel.template.set(content);
    panel.presence.enter();
    this.overlay.updatePosition();
  }

  hide() {
    window.clearTimeout(this.timer);
    const panel = this.panel?.instance;
    if (!panel || !this.overlay?.hasAttached()) return;
    lastClosedAt = Date.now();
    panel.presence.leave(() => [panel.element.nativeElement.firstElementChild], () => {
      this.overlay?.detach();
      this.panel = null;
    });
  }
}
