import {
  ChangeDetectionStrategy, Component, computed, DestroyRef, effect, ElementRef, inject, Injector, input, model, output, signal, TemplateRef,
  untracked, viewChild, ViewContainerRef,
} from '@angular/core';
import { NgTemplateOutlet } from '@angular/common';
import { FocusTrapFactory, type FocusTrap } from '@angular/cdk/a11y';
import type { OverlayRef } from '@angular/cdk/overlay';
import { TemplatePortal } from '@angular/cdk/portal';
import { LucideDynamicIcon, LucideSearch, LucideX, type LucideIconInput } from '@lucide/angular';
import type { CourseTint } from '../../../shared/library';
import { UiCourseDotDirective } from './badge.component';
import { UiImprintIconComponent } from './imprint-mark.component';
import { UiShortcutComponent } from './kbd.component';
import { matchesShortcut } from './kbd';
import { flag, modalOverlay, Presence, uniqueId } from './overlay';

export type CommandText = string | TemplateRef<{ $implicit: Command }>;

export interface Command {
  id: string;
  label: string;
  group?: string;
  keywords?: readonly string[];
  /** A Lucide icon, or 'imprint' for Imprint's own icon. */
  icon?: LucideIconInput | 'imprint';
  /** An area's colour dot as the icon (React passed `<CourseDot tint>` as icon). */
  tint?: CourseTint;
  shortcut?: readonly string[];
  disabled?: boolean;
  /** Already matched elsewhere, such as a search result: shown whatever the query. */
  always?: boolean;
  /** Only while the query is empty, or only once something is typed. */
  when?: 'empty' | 'query';
  /** Shown in place of the label, e.g. with the match marked. The label stays the searchable text. */
  content?: CommandText;
  /** A second, quieter line, e.g. where a passage is. */
  detail?: CommandText;
  onSelect: () => void;
}

/** Narrows the search to a place; Backspace in the empty field or its × removes it. */
export interface CommandScope { label: string; tint?: CourseTint; onClear: () => void }

type CommandGroup = { value: string; items: Command[] };

const searchText = (command: Command) => [command.label, command.group, ...(command.keywords ?? [])].filter(Boolean).join(' ');
// Base UI's useFilter({ sensitivity: 'base' }): case- and accent-insensitive "contains".
const fold = (text: string) => text.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLocaleLowerCase();

/** Toggles the palette on mod+K (or `keys`) anywhere; call in an injection context. */
export function commandPaletteShortcut(toggle: () => void, keys: readonly string[] = ['mod', 'k']) {
  const onKey = (event: KeyboardEvent) => {
    if (event.defaultPrevented || event.repeat || !matchesShortcut(event, keys)) return;
    event.preventDefault();
    toggle();
  };
  window.addEventListener('keydown', onKey);
  inject(DestroyRef).onDestroy(() => window.removeEventListener('keydown', onKey));
}

@Component({
  selector: 'app-ui-command-palette',
  imports: [NgTemplateOutlet, LucideDynamicIcon, LucideSearch, LucideX, UiCourseDotDirective, UiImprintIconComponent, UiShortcutComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { style: 'display: contents' },
  templateUrl: './command-palette.component.html',
})
export class UiCommandPaletteComponent {
  readonly open = model(false);
  readonly commands = input.required<readonly Command[]>();
  readonly label = input('Go to');
  readonly placeholder = input('Go to…');
  readonly scope = input<CommandScope>();
  readonly queryChange = output<string>();

  protected readonly flag = flag;
  protected readonly presence = new Presence();
  protected readonly listId = uniqueId('ui-command-list');
  protected readonly query = signal('');
  private readonly typed = computed(() => !!this.query().trim());
  protected readonly highlighted = signal<string | null>(null);
  protected readonly groups = computed(() => {
    const typed = this.typed(), query = fold(this.query().trim());
    return this.commands()
      .filter(command => command.when === 'empty' ? !typed : command.when === 'query' ? typed : true)
      .filter(command => !query || !!command.always || fold(searchText(command)).includes(query))
      .reduce<CommandGroup[]>((list, command) => {
        const name = command.group ?? '';
        const group = list.find(entry => entry.value === name);
        if (group) group.items.push(command); else list.push({ value: name, items: [command] });
        return list;
      }, []);
  });
  private readonly visible = computed(() => this.groups().flatMap(group => group.items));
  /** autoHighlight="always" + keepHighlight: the highlight stays on a visible item, the first by default. */
  protected readonly active = computed(() => {
    const items = this.visible(), current = this.highlighted();
    return items.find(item => item.id === current)?.id ?? items.find(item => !item.disabled)?.id ?? null;
  });

  private readonly panel = viewChild.required<TemplateRef<unknown>>('panel');
  private readonly popup = viewChild<ElementRef<HTMLElement>>('popup');
  private readonly backdrop = viewChild<ElementRef<HTMLElement>>('backdrop');
  private readonly input = viewChild<ElementRef<HTMLInputElement>>('input');
  private readonly injector = inject(Injector);
  private readonly viewContainer = inject(ViewContainerRef);
  private readonly focusTraps = inject(FocusTrapFactory);
  private overlay: OverlayRef | null = null;
  private trap: FocusTrap | null = null;
  private returnFocus: HTMLElement | null = null;

  constructor() {
    effect(() => {
      const open = this.open();
      untracked(() => open ? this.show() : this.hide());
    });
    inject(DestroyRef).onDestroy(() => { this.trap?.destroy(); this.overlay?.dispose(); });
  }

  protected optionId(command: Command) {
    return this.listId + '-' + command.id;
  }

  protected isTemplate(value: CommandText | undefined): value is TemplateRef<{ $implicit: Command }> {
    return value instanceof TemplateRef;
  }

  protected isLucide(icon: Command['icon']): icon is LucideIconInput {
    return !!icon && icon !== 'imprint';
  }

  private show() {
    if (!this.overlay?.hasAttached()) {
      this.returnFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      this.query.set('');
      this.highlighted.set(null);
      this.overlay ??= modalOverlay(this.injector);
      this.overlay.attach(new TemplatePortal(this.panel(), this.viewContainer));
      this.overlay.keydownEvents().subscribe(event => {
        if (event.key !== 'Escape' || event.defaultPrevented) return;
        event.preventDefault();
        this.close();
      });
      requestAnimationFrame(() => {
        const popup = this.popup()?.nativeElement;
        if (popup) this.trap = this.focusTraps.create(popup);
        this.input()?.nativeElement.focus({ preventScroll: true });
      });
    }
    this.presence.enter();
  }

  private hide() {
    if (!this.overlay?.hasAttached()) return;
    this.presence.leave(() => [this.popup()?.nativeElement, this.backdrop()?.nativeElement], () => {
      this.trap?.destroy();
      this.trap = null;
      this.overlay?.detach();
      if (this.returnFocus?.isConnected) this.returnFocus.focus({ preventScroll: true });
      this.returnFocus = null;
    });
  }

  close() {
    this.open.set(false);
  }

  protected run(command: Command) {
    if (command.disabled) return;
    this.close();
    command.onSelect();
  }

  protected typing(value: string) {
    this.query.set(value);
    this.highlighted.set(null);
    this.queryChange.emit(value);
  }

  protected keydown(event: KeyboardEvent) {
    const scope = this.scope();
    if (scope && event.key === 'Backspace' && !(event.target as HTMLInputElement).value) {
      event.preventDefault();
      scope.onClear();
      return;
    }
    const items = this.visible().filter(item => !item.disabled);
    const index = items.findIndex(item => item.id === this.active());
    let next: Command | undefined;
    if (event.key === 'ArrowDown') next = items[(index + 1) % items.length];
    else if (event.key === 'ArrowUp') next = items[(index - 1 + items.length) % items.length];
    else if (event.key === 'Enter' && !event.isComposing) {
      event.preventDefault();
      const command = items[index];
      if (command) this.run(command);
      return;
    }
    if (!next) return;
    event.preventDefault();
    this.highlighted.set(next.id);
    requestAnimationFrame(() => document.getElementById(this.optionId(next))?.scrollIntoView({ block: 'nearest' }));
  }
}
