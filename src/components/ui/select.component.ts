import {
  booleanAttribute, ChangeDetectionStrategy, Component, computed, DestroyRef, ElementRef, inject, Injector, input, model, signal,
  TemplateRef, viewChild, ViewContainerRef,
} from '@angular/core';
import type { OverlayRef } from '@angular/cdk/overlay';
import { TemplatePortal } from '@angular/cdk/portal';
import { LucideCheck, LucideChevronDown } from '@lucide/angular';
import { connectedOverlay, connectedPositions, flag, Presence, uniqueId, type Side } from './overlay';

export interface SelectOption { value: string; label: string; disabled?: boolean; badge?: string }
export interface SelectGroup { label?: string; options: SelectOption[] }

// Adapted from shadcn/ui's Base UI Select composition and registry source.
// https://ui.shadcn.com/r/styles/base-nova/select.json
/**
 * `<app-ui-select [(value)]="v" [options]="opts" ariaLabel="Zoom" compact />`, or `[groups]` for labelled groups
 * (was the composed SelectRoot/SelectGroup/SelectItem). The host is `display: contents`; the trigger button is the visible root,
 * so put the React `className` in `triggerClass`. Base UI's scroll arrows are not reproduced (the list scrolls natively).
 */
@Component({
  selector: 'app-ui-select',
  imports: [LucideChevronDown, LucideCheck],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { style: 'display: contents' },
  template: `<button #trigger type="button" role="combobox" data-slot="select-trigger" [attr.data-size]="compact() ? 'sm' : 'default'"
      [class]="'ui-select-trigger' + (triggerClass() ? ' ' + triggerClass() : '')" [attr.id]="id() ?? null" [disabled]="disabled()"
      aria-haspopup="listbox" [attr.aria-expanded]="isOpen()" [attr.aria-controls]="isOpen() ? listId : null"
      [attr.aria-label]="ariaLabel() ?? null" [attr.aria-labelledby]="ariaLabelledby() ?? null"
      [attr.data-popup-open]="flag(isOpen())" [attr.data-disabled]="flag(disabled())" (click)="toggle()" (keydown)="triggerKey($event)">
      <span data-slot="select-value" class="ui-select-value">{{ selected()?.label ?? '' }}</span>
      <span class="ui-select-icon" aria-hidden="true"><svg lucideChevronDown [size]="15" /></span>
    </button>
    @if (name()) { <input type="hidden" [attr.name]="name()" [value]="value()" /> }
    <ng-template #panel>
      <div #popup data-slot="select-content" class="ui-select-content ui-select-popup" role="listbox" tabindex="-1" [id]="listId"
        [attr.aria-labelledby]="ariaLabelledby() ?? null" [attr.aria-label]="ariaLabel() ?? null" [attr.data-side]="side()"
        [attr.data-open]="flag(presence.open())" [attr.data-starting-style]="flag(presence.starting())" [attr.data-ending-style]="flag(presence.ending())"
        (keydown)="listKey($event)">
        <div class="ui-select-list">
          @for (group of allGroups(); track $index; let groupIndex = $index) {
            <div role="group" [attr.aria-labelledby]="group.label ? listId + '-group-' + groupIndex : null">
              @if (group.label) { <div class="ui-select-label" [id]="listId + '-group-' + groupIndex">{{ group.label }}</div> }
              @for (option of group.options; track option.value) {
                <div role="option" data-slot="select-item" class="ui-select-item" tabindex="-1" [attr.data-value]="option.value"
                  [attr.aria-selected]="option.value === value()" [attr.data-selected]="flag(option.value === value())"
                  [attr.aria-disabled]="option.disabled || null" [attr.data-disabled]="flag(option.disabled)"
                  [attr.data-highlighted]="flag(highlighted() === option.value)"
                  (focus)="highlighted.set(option.value)" (pointermove)="hover($event)" (click)="choose(option)">
                  <span class="ui-select-item-text">{{ option.label }}</span>
                  @if (option.badge) { <span class="ui-select-badge">{{ option.badge }}</span> }
                  @if (option.value === value()) { <span class="ui-select-indicator" aria-hidden="true"><svg lucideCheck [size]="15" /></span> }
                </div>
              }
            </div>
          }
        </div>
      </div>
    </ng-template>`,
})
export class UiSelectComponent {
  readonly value = model('');
  readonly options = input<readonly SelectOption[]>([]);
  readonly groups = input<readonly SelectGroup[]>();
  readonly compact = input(false, { transform: booleanAttribute });
  readonly disabled = input(false, { transform: booleanAttribute });
  readonly id = input<string>();
  readonly name = input<string>();
  readonly ariaLabel = input<string>();
  readonly ariaLabelledby = input<string>();
  readonly triggerClass = input('');

  protected readonly flag = flag;
  protected readonly listId = uniqueId('ui-select-list');
  protected readonly isOpen = signal(false);
  protected readonly highlighted = signal<string | null>(null);
  protected readonly side = signal<Side>('bottom');
  protected readonly presence = new Presence();
  protected readonly allGroups = computed<readonly SelectGroup[]>(() => this.groups() ?? [{ options: [...this.options()] }]);
  private readonly flat = computed(() => this.allGroups().flatMap(group => group.options));
  protected readonly selected = computed(() => this.flat().find(option => option.value === this.value()));

  private readonly trigger = viewChild.required<ElementRef<HTMLButtonElement>>('trigger');
  private readonly panel = viewChild.required<TemplateRef<unknown>>('panel');
  private readonly popup = viewChild<ElementRef<HTMLElement>>('popup');
  private readonly injector = inject(Injector);
  private readonly viewContainer = inject(ViewContainerRef);
  private overlay: OverlayRef | null = null;
  private typed = { text: '', at: 0 };
  private run = 0;

  constructor() {
    inject(DestroyRef).onDestroy(() => this.overlay?.dispose());
  }

  protected toggle() {
    if (this.isOpen()) this.close();
    else this.open();
  }

  protected triggerKey(event: KeyboardEvent) {
    if (!['ArrowDown', 'ArrowUp', 'Enter', ' '].includes(event.key) || this.isOpen()) return;
    event.preventDefault();
    this.open();
  }

  private open() {
    if (this.disabled()) return;
    const trigger = this.trigger().nativeElement;
    this.overlay ??= this.createOverlay(trigger);
    if (this.overlay.hasAttached()) this.overlay.detach();
    this.run++;
    const host = this.overlay.hostElement;
    host.style.setProperty('--anchor-width', `${trigger.offsetWidth}px`);
    host.style.setProperty('--available-height', `${Math.max(120, window.innerHeight - trigger.getBoundingClientRect().bottom - 16)}px`);
    this.isOpen.set(true);
    this.overlay.attach(new TemplatePortal(this.panel(), this.viewContainer));
    this.presence.enter();
    requestAnimationFrame(() => {
      const items = this.items();
      const target = items.find(item => item.dataset['value'] === this.value()) ?? items[0];
      if (target) { target.focus({ preventScroll: true }); target.scrollIntoView({ block: 'nearest' }); }
      else this.popup()?.nativeElement.focus({ preventScroll: true });
    });
  }

  private createOverlay(trigger: HTMLElement) {
    const overlay = connectedOverlay(this.injector, trigger, connectedPositions('bottom', 'start', 5), 'ui-select-positioner', side => this.side.set(side));
    overlay.keydownEvents().subscribe(event => {
      if (event.key === 'Escape') { event.preventDefault(); this.close(); }
      else if (event.key === 'Tab') this.close(false);
    });
    overlay.outsidePointerEvents().subscribe(event => {
      if (!trigger.contains(event.target as Node)) this.close(false);
    });
    return overlay;
  }

  private close(returnFocus = true) {
    if (!this.isOpen()) return;
    this.isOpen.set(false);
    this.highlighted.set(null);
    const run = ++this.run;
    this.presence.leave(() => [this.popup()?.nativeElement], () => { if (run === this.run) this.overlay?.detach(); });
    if (returnFocus) this.trigger().nativeElement.focus({ preventScroll: true });
  }

  protected choose(option: SelectOption) {
    if (option.disabled) return;
    this.value.set(option.value);
    this.close();
  }

  protected hover(event: PointerEvent) {
    const item = event.currentTarget as HTMLElement;
    if (!item.hasAttribute('data-disabled') && document.activeElement !== item) item.focus({ preventScroll: true });
  }

  private items() {
    return [...(this.popup()?.nativeElement.querySelectorAll<HTMLElement>('[role="option"]') ?? [])].filter(item => !item.hasAttribute('data-disabled'));
  }

  protected listKey(event: KeyboardEvent) {
    const items = this.items();
    const index = items.indexOf(document.activeElement as HTMLElement);
    let next: HTMLElement | undefined;
    if (event.key === 'ArrowDown') next = items[Math.min(items.length - 1, index + 1)];
    else if (event.key === 'ArrowUp') next = items[Math.max(0, index - 1)];
    else if (event.key === 'Home') next = items[0];
    else if (event.key === 'End') next = items.at(-1);
    else if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      const option = this.flat().find(item => item.value === items[index]?.dataset['value']);
      if (option) this.choose(option);
      return;
    } else if (event.key.length === 1 && /\S/.test(event.key) && !event.metaKey && !event.ctrlKey && !event.altKey) {
      const now = Date.now();
      this.typed = { text: (now - this.typed.at < 700 ? this.typed.text : '') + event.key.toLowerCase(), at: now };
      next = [...items.slice(index + 1), ...items.slice(0, index + 1)].find(item => item.textContent?.trim().toLowerCase().startsWith(this.typed.text));
    }
    if (!next) return;
    event.preventDefault();
    next.focus({ preventScroll: true });
    next.scrollIntoView({ block: 'nearest' });
  }
}
