import {
  afterNextRender, booleanAttribute, ChangeDetectionStrategy, Component, DestroyRef, Directive, effect, ElementRef, inject, InjectionToken,
  Injector, input, model, signal, TemplateRef, ViewContainerRef,
} from '@angular/core';
import type { OverlayRef } from '@angular/cdk/overlay';
import { TemplatePortal } from '@angular/cdk/portal';
import { LucideCheck } from '@lucide/angular';
import { connectedOverlay, connectedPositions, flag, Presence, type Align, type Side } from './overlay';

const MENU_TRIGGER = new InjectionToken<UiMenuTriggerDirective>('UiMenuTrigger');
/** Items find their menu through the DOM, so items passed in as templates through other components still work. */
const menus = new WeakMap<Element, UiMenuComponent>();
const menuOf = (element: HTMLElement) => {
  const host = element.closest('app-ui-menu');
  return host ? menus.get(host) : undefined;
};

/**
 * Opens the menu held in an `<ng-template>`:
 * `<button appUiButton [appUiMenuTrigger]="menu">…</button> <ng-template #menu><app-ui-menu side="bottom" align="end">…</app-ui-menu></ng-template>`.
 */
@Directive({
  selector: '[appUiMenuTrigger]',
  host: {
    'aria-haspopup': 'menu',
    '[attr.aria-expanded]': 'isOpen()',
    '[attr.data-popup-open]': 'flag(isOpen())',
    '(click)': 'toggle()',
    '(keydown)': 'keydown($event)',
  },
})
export class UiMenuTriggerDirective {
  readonly appUiMenuTrigger = input.required<TemplateRef<unknown>>();
  readonly isOpen = signal(false);
  protected readonly flag = flag;
  readonly host = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
  private readonly injector = inject(Injector);
  private readonly viewContainer = inject(ViewContainerRef);
  private overlay: OverlayRef | null = null;
  private menu: UiMenuComponent | null = null;
  private run = 0;
  focusOnOpen: 'first' | 'last' | 'menu' = 'menu';

  constructor() {
    inject(DestroyRef).onDestroy(() => this.overlay?.dispose());
  }

  toggle() {
    if (this.isOpen()) this.close();
    else this.open('menu');
  }

  protected keydown(event: KeyboardEvent) {
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
    event.preventDefault();
    this.open(event.key === 'ArrowDown' ? 'first' : 'last');
  }

  open(focus: 'first' | 'last' | 'menu') {
    if ((this.host as HTMLButtonElement).disabled) return;
    this.focusOnOpen = focus;
    if (this.isOpen()) { this.menu?.focusItem(focus); return; }
    this.run++;
    this.isOpen.set(true);
    if (!this.overlay) {
      this.overlay = connectedOverlay(this.injector, this.host, connectedPositions('top', 'start', 6), 'ui-menu-positioner', side => this.menu?.side.set(side));
      this.overlay.keydownEvents().subscribe(event => {
        if (event.key === 'Escape') { event.preventDefault(); this.close(true); }
        else if (event.key === 'Tab') this.close(false);
      });
      this.overlay.outsidePointerEvents().subscribe(event => {
        if (!this.host.contains(event.target as Node)) this.close(false);
      });
    }
    // Reopened while the previous popup was still leaving.
    if (this.overlay.hasAttached()) this.overlay.detach();
    this.overlay.hostElement.style.setProperty('--available-height', `${Math.max(120, window.innerHeight - 16)}px`);
    const injector = Injector.create({ providers: [{ provide: MENU_TRIGGER, useValue: this }], parent: this.injector });
    this.overlay.attach(new TemplatePortal(this.appUiMenuTrigger(), this.viewContainer, undefined, injector));
  }

  /** Called by the menu once its inputs are known. */
  register(menu: UiMenuComponent, side: Side, align: Align) {
    this.menu = menu;
    menu.side.set(side);
    const strategy = this.overlay?.getConfig().positionStrategy as { withPositions?: (positions: ReturnType<typeof connectedPositions>) => unknown } | undefined;
    strategy?.withPositions?.(connectedPositions(side, align, 6));
    // The first call happens inside overlay.attach(), before the CDK attaches the position strategy; positioning then
    // throws and aborts the rest of attach(). Wait until attach() has returned.
    queueMicrotask(() => { if (this.overlay?.hasAttached()) this.overlay.updatePosition(); });
  }

  close(returnFocus = true) {
    if (!this.isOpen()) return;
    this.isOpen.set(false);
    const menu = this.menu;
    const hadFocus = !!menu && menu.element.contains(document.activeElement);
    const run = ++this.run;
    const finish = () => {
      if (run !== this.run) return;
      this.overlay?.detach();
      this.menu = null;
    };
    if (menu) menu.presence.leave(() => [menu.element], finish); else finish();
    if (returnFocus || hadFocus) this.host.focus({ preventScroll: true });
  }
}

/** The menu popup (Base UI Menu.Popup): role=menu, arrow keys and typeahead move between items. */
@Component({
  selector: 'app-ui-menu',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    role: 'menu',
    tabindex: '-1',
    '[class]': '"ui-menu-content" + (menuClass() ? " " + menuClass() : "")',
    style: 'display: block',
    '[attr.data-side]': 'side()',
    '[attr.data-open]': 'flag(presence.open())',
    '[attr.data-starting-style]': 'flag(presence.starting())',
    '[attr.data-ending-style]': 'flag(presence.ending())',
    '(keydown)': 'keydown($event)',
  },
  template: '<ng-content />',
})
export class UiMenuComponent {
  readonly sideInput = input<Side>('top', { alias: 'side' });
  readonly align = input<Align>('start');
  readonly menuClass = input('');
  readonly side = signal<Side>('top');
  readonly presence = new Presence();
  protected readonly flag = flag;
  readonly element = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
  private readonly trigger = inject(MENU_TRIGGER, { optional: true });
  private typed = { text: '', at: 0 };

  constructor() {
    menus.set(this.element, this);
    this.presence.enter();
    effect(() => this.trigger?.register(this, this.sideInput(), this.align()));
    afterNextRender(() => this.focusItem(this.trigger?.focusOnOpen ?? 'menu'));
  }

  private items() {
    return [...this.element.querySelectorAll<HTMLElement>('[role="menuitem"], [role="menuitemcheckbox"]')].filter(item => !item.hasAttribute('data-disabled'));
  }

  focusItem(which: 'first' | 'last' | 'menu') {
    const items = this.items();
    const target = which === 'first' ? items[0] : which === 'last' ? items.at(-1) : undefined;
    (target ?? this.element).focus({ preventScroll: true });
  }

  close(returnFocus = true) {
    this.trigger?.close(returnFocus);
  }

  protected keydown(event: KeyboardEvent) {
    const items = this.items();
    const index = items.indexOf(document.activeElement as HTMLElement);
    let next: HTMLElement | undefined;
    if (event.key === 'ArrowDown') next = items[(index + 1) % items.length];
    else if (event.key === 'ArrowUp') next = items[(index - 1 + items.length) % items.length];
    else if (event.key === 'Home') next = items[0];
    else if (event.key === 'End') next = items.at(-1);
    else if (event.key.length === 1 && /\S/.test(event.key) && !event.metaKey && !event.ctrlKey && !event.altKey) {
      const now = Date.now();
      this.typed = { text: (now - this.typed.at < 700 ? this.typed.text : '') + event.key.toLowerCase(), at: now };
      next = [...items.slice(index + 1), ...items.slice(0, index + 1)].find(item => item.textContent?.trim().toLowerCase().startsWith(this.typed.text));
    }
    if (!next) return;
    event.preventDefault();
    next.focus({ preventScroll: false });
  }
}

/** Shared item behaviour: highlight follows focus and hover, like Base UI. */
@Directive()
abstract class MenuItemBase {
  readonly disabled = input(false, { transform: booleanAttribute });
  protected readonly highlighted = signal(false);
  protected readonly host = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
  protected hover() {
    if (!this.disabled() && document.activeElement !== this.host) this.host.focus({ preventScroll: true });
  }
  protected leave() {
    if (document.activeElement === this.host) menuOf(this.host)?.element.focus({ preventScroll: true });
  }
}

/** `<button appUiMenuItem (click)="...">`: closes the menu after the click handlers run. */
@Directive({
  selector: 'button[appUiMenuItem]',
  host: {
    type: 'button',
    role: 'menuitem',
    tabindex: '-1',
    class: 'ui-menu-item',
    '[attr.aria-disabled]': 'disabled() || null',
    '[attr.data-disabled]': 'disabled() ? "" : null',
    '[attr.data-highlighted]': 'highlighted() ? "" : null',
    '(focus)': 'highlighted.set(true)',
    '(blur)': 'highlighted.set(false)',
    '(pointermove)': 'hover()',
    '(pointerleave)': 'leave()',
    '(click)': 'activate($event)',
    '(keydown.enter)': 'enter($event)',
    '(keydown.space)': 'enter($event)',
  },
})
export class UiMenuItemDirective extends MenuItemBase {
  protected activate(event: MouseEvent) {
    if (this.disabled()) { event.preventDefault(); event.stopImmediatePropagation(); return; }
    // Host listeners run before the element's own (click); close afterwards so that handler still runs.
    const menu = menuOf(this.host);
    setTimeout(() => menu?.close());
  }
  protected enter(event: Event) {
    event.preventDefault();
    this.host.click();
  }
}

/** `<button appUiMenuCheckboxItem [(checked)]="on">Label</button>`: toggles without closing. */
@Component({
  selector: 'button[appUiMenuCheckboxItem]',
  imports: [LucideCheck],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    type: 'button',
    role: 'menuitemcheckbox',
    tabindex: '-1',
    class: 'ui-menu-item',
    '[attr.aria-checked]': 'checked()',
    '[attr.data-checked]': 'checked() ? "" : null',
    '[attr.aria-disabled]': 'disabled() || null',
    '[attr.data-disabled]': 'disabled() ? "" : null',
    '[attr.data-highlighted]': 'highlighted() ? "" : null',
    '(focus)': 'highlighted.set(true)',
    '(blur)': 'highlighted.set(false)',
    '(pointermove)': 'hover()',
    '(pointerleave)': 'leave()',
    '(click)': 'toggle()',
    '(keydown.enter)': 'enter($event)',
    '(keydown.space)': 'enter($event)',
  },
  template: `<span class="ui-menu-check">@if (checked()) { <svg lucideCheck [size]="14" /> }</span><span class="ui-menu-item-text"><ng-content /></span>`,
})
export class UiMenuCheckboxItemComponent extends MenuItemBase {
  readonly checked = model(false);
  protected toggle() {
    if (!this.disabled()) this.checked.set(!this.checked());
  }
  protected enter(event: Event) {
    event.preventDefault();
    this.toggle();
  }
}

@Directive({ selector: '[appUiMenuLabel]', host: { class: 'ui-menu-label', role: 'presentation' } })
export class UiMenuLabelDirective {}

@Directive({ selector: '[appUiMenuGroup]', host: { role: 'group' } })
export class UiMenuGroupDirective {}

@Component({
  selector: 'app-ui-menu-separator',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'ui-menu-separator', role: 'separator', style: 'display: block' },
  template: '',
})
export class UiMenuSeparatorComponent {}

export const UI_MENU = [UiMenuTriggerDirective, UiMenuComponent, UiMenuItemDirective, UiMenuCheckboxItemComponent, UiMenuLabelDirective, UiMenuGroupDirective, UiMenuSeparatorComponent] as const;
