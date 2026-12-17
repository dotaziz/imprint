import { booleanAttribute, ChangeDetectionStrategy, Component, computed, Directive, ElementRef, inject, input, model } from '@angular/core';

/**
 * `<app-ui-tabs [(value)]="view"> <app-ui-tabs-list ariaLabel="View"> <button appUiTab value="a">A</button> … </app-ui-tabs-list>
 *  <app-ui-tab-panel value="a">…</app-ui-tab-panel> </app-ui-tabs>`.
 * Arrow keys move focus between tabs; Enter/Space or click activates (Base UI's default, activateOnFocus off).
 * Inactive panels stay in the DOM with `hidden` / `data-hidden` (Base UI unmounted them).
 */
@Component({
  selector: 'app-ui-tabs',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { style: 'display: block', '[attr.data-orientation]': '"horizontal"' },
  template: '<ng-content />',
})
export class UiTabsComponent {
  readonly value = model<string | number | null>(null);
  readonly id = `ui-tabs-${Math.random().toString(36).slice(2, 8)}`;
}

@Component({
  selector: 'app-ui-tabs-list',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { role: 'tablist', class: 'ui-tabs-list', '[attr.aria-label]': 'ariaLabel() ?? null', '(keydown)': 'arrows($event)' },
  template: '<ng-content />',
})
export class UiTabsListComponent {
  readonly ariaLabel = input<string>();
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;

  protected arrows(event: KeyboardEvent) {
    const tabs = [...this.host.querySelectorAll<HTMLButtonElement>('[role="tab"]:not(:disabled)')];
    const index = tabs.indexOf(document.activeElement as HTMLButtonElement);
    if (index < 0) return;
    const next = event.key === 'ArrowRight' ? tabs[(index + 1) % tabs.length] : event.key === 'ArrowLeft' ? tabs[(index - 1 + tabs.length) % tabs.length]
      : event.key === 'Home' ? tabs[0] : event.key === 'End' ? tabs.at(-1) : undefined;
    if (!next) return;
    event.preventDefault();
    next.focus();
  }
}

@Directive({
  selector: 'button[appUiTab]',
  host: {
    type: 'button',
    role: 'tab',
    class: 'ui-tabs-trigger',
    '[id]': 'tabs.id + "-tab-" + value()',
    '[attr.aria-controls]': 'tabs.id + "-panel-" + value()',
    '[attr.aria-selected]': 'active()',
    '[attr.tabindex]': 'active() ? 0 : -1',
    '[attr.data-active]': 'active() ? "" : null',
    '[attr.data-disabled]': 'disabled() ? "" : null',
    '[disabled]': 'disabled()',
    '(click)': 'tabs.value.set(value())',
  },
})
export class UiTabDirective {
  readonly value = input.required<string | number>();
  readonly disabled = input(false, { transform: booleanAttribute });
  protected readonly tabs = inject(UiTabsComponent);
  protected readonly active = computed(() => this.tabs.value() === this.value());
}

@Component({
  selector: 'app-ui-tab-panel',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    role: 'tabpanel',
    class: 'ui-tabs-content',
    tabindex: '0',
    '[style.display]': 'active() ? "block" : "none"',
    '[id]': 'tabs.id + "-panel-" + value()',
    '[attr.aria-labelledby]': 'tabs.id + "-tab-" + value()',
    '[attr.hidden]': 'active() ? null : ""',
    '[attr.data-hidden]': 'active() ? null : ""',
  },
  template: '<ng-content />',
})
export class UiTabPanelComponent {
  readonly value = input.required<string | number>();
  protected readonly tabs = inject(UiTabsComponent);
  protected readonly active = computed(() => this.tabs.value() === this.value());
}

export const UI_TABS = [UiTabsComponent, UiTabsListComponent, UiTabDirective, UiTabPanelComponent] as const;
