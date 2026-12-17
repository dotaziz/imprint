import { booleanAttribute, ChangeDetectionStrategy, Component, computed, Directive, ElementRef, inject, input, signal } from '@angular/core';
import { buttonVariants, type ButtonSize, type ButtonVariant } from './button-variants';
import { UiImprintLoaderComponent } from './imprint-mark.component';

const itemSelector = '[data-toolbar-item]:not(:disabled):not([data-disabled])';

/**
 * `<div appUiToolbar ariaLabel="Reader">`: one tab stop for the whole toolbar; arrow keys, Home and End move between items
 * (WAI-ARIA toolbar, as Base UI Toolbar). Items are `button[appUiToolbarButton]` and `input[appUiToolbarInput]`.
 */
@Directive({
  selector: '[appUiToolbar]',
  host: {
    'data-slot': 'toolbar',
    class: 'ui-toolbar',
    role: 'toolbar',
    '[attr.aria-orientation]': '"horizontal"',
    '(keydown)': 'arrows($event)',
    '(focusin)': 'track($event)',
  },
})
export class UiToolbarDirective {
  readonly active = signal<HTMLElement | null>(null);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;

  items() {
    return [...this.host.querySelectorAll<HTMLElement>(itemSelector)];
  }

  /** The item that holds the tab stop: the last focused one, else the first. */
  isTabStop(item: HTMLElement) {
    const active = this.active();
    return active && active.isConnected && this.host.contains(active) ? active === item : this.items()[0] === item;
  }

  protected track(event: FocusEvent) {
    const item = (event.target as HTMLElement).closest<HTMLElement>('[data-toolbar-item]');
    if (item) this.active.set(item);
  }

  protected arrows(event: KeyboardEvent) {
    const target = event.target as HTMLElement;
    // Text inputs keep their own left/right caret movement.
    if (target instanceof HTMLInputElement && (event.key === 'ArrowLeft' || event.key === 'ArrowRight')) return;
    const items = this.items();
    const index = items.indexOf(target);
    if (index < 0) return;
    const next = event.key === 'ArrowRight' ? items[(index + 1) % items.length] : event.key === 'ArrowLeft' ? items[(index - 1 + items.length) % items.length]
      : event.key === 'Home' ? items[0] : event.key === 'End' ? items.at(-1) : undefined;
    if (!next) return;
    event.preventDefault();
    next.focus();
  }
}

@Directive({ selector: '[appUiToolbarGroup]', host: { class: 'ui-toolbar-group', role: 'group' } })
export class UiToolbarGroupDirective {}

@Component({
  selector: 'app-ui-toolbar-separator',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'ui-toolbar-separator', role: 'separator', 'aria-orientation': 'vertical', style: 'display: block' },
  template: '',
})
export class UiToolbarSeparatorComponent {}

@Component({
  selector: 'app-ui-toolbar-spacer',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'ui-toolbar-spacer', 'aria-hidden': 'true', style: 'display: block' },
  template: '',
})
export class UiToolbarSpacerComponent {}

/** A button inside the toolbar: same variants as `appUiButton`, ghost by default. */
@Component({
  selector: 'button[appUiToolbarButton]',
  imports: [UiImprintLoaderComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    'data-slot': 'button',
    'data-toolbar-item': '',
    '[class]': 'variantClass()',
    '[attr.data-variant]': 'variant()',
    '[attr.data-size]': 'size()',
    '[attr.type]': 'type()',
    '[attr.disabled]': 'inert() ? "" : null',
    '[attr.data-disabled]': 'inert() ? "" : null',
    '[attr.aria-busy]': 'loading() || null',
    '[attr.tabindex]': 'toolbar?.isTabStop(host) ? 0 : -1',
  },
  template: `@if (loading()) { <app-ui-imprint-loader [size]="24" /> }<ng-content />`,
})
export class UiToolbarButtonComponent {
  readonly variant = input<ButtonVariant>('ghost');
  readonly size = input<ButtonSize>('default');
  readonly loading = input(false, { transform: booleanAttribute });
  readonly disabled = input(false, { transform: booleanAttribute });
  readonly type = input<'button' | 'submit' | 'reset'>('button');
  protected readonly toolbar = inject(UiToolbarDirective, { optional: true });
  protected readonly host = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
  protected readonly inert = computed(() => this.disabled() || this.loading());
  protected readonly variantClass = computed(() => buttonVariants({ variant: this.variant(), size: this.size() }));
}

@Directive({
  selector: 'input[appUiToolbarInput]',
  host: { class: 'ui-input ui-toolbar-input', 'data-toolbar-item': '', '[attr.tabindex]': 'toolbar?.isTabStop(host) ? 0 : -1' },
})
export class UiToolbarInputDirective {
  protected readonly toolbar = inject(UiToolbarDirective, { optional: true });
  protected readonly host = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
}

export const UI_TOOLBAR = [UiToolbarDirective, UiToolbarGroupDirective, UiToolbarSeparatorComponent, UiToolbarSpacerComponent, UiToolbarButtonComponent, UiToolbarInputDirective] as const;
