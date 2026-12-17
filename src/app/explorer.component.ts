import { ChangeDetectionStrategy, Component, computed, effect, ElementRef, inject, input, output, signal, untracked, viewChild } from '@angular/core';
import { LucideChevronRight, LucideInbox, LucidePlus } from '@lucide/angular';
import { courseTint, type LibraryCourse } from '../../shared/library';
import { AppLinkComponent } from '../components/app-link.component';
import { UiCourseDotDirective } from '../components/ui/badge.component';
import { UiButtonComponent } from '../components/ui/button.component';
import { appStorage } from '../storage';
import { areaPath, unsortedPath, workspacePath } from './routes';
import type { ShellLibrary } from './shell-ports';

export type RevealTarget = { documentId?: string; workspaceId?: string; areaId?: string };
export const revealEvent = 'imprint:reveal';

/** Opens Places and selects the target in the tree. Content anywhere can call it, e.g. a reader's "Reveal in Places". */
export function revealInPlaces(target: RevealTarget = {}) {
  window.dispatchEvent(new CustomEvent<RevealTarget>(revealEvent, { detail: target }));
}

export function unsortedCount(library: Pick<ShellLibrary, 'data' | 'uploads'>) {
  const documents = library.data()?.documents ?? [];
  return documents.filter(document => !document.workspaceId).length
    + Object.values(library.uploads()).filter(upload => !upload.workspaceId && !documents.some(document => document.id === upload.id)).length;
}

type Row = { key: string; parent?: string; level: number; label: string; href: string; expandable: boolean; area?: LibraryCourse; count?: number };
const expandedKey = 'imprint:explorer:expanded';

function storedExpanded(): Set<string> | null {
  try {
    const value: unknown = JSON.parse(appStorage.getItem(expandedKey) ?? 'null');
    return Array.isArray(value) ? new Set(value.filter((key): key is string => typeof key === 'string')) : null;
  } catch { return null; }
}

/** Areas and their workspaces as a tree, then Unsorted. Arrow keys follow the WAI-ARIA tree pattern; typing jumps to a name. */
@Component({
  selector: 'app-explorer',
  imports: [AppLinkComponent, UiCourseDotDirective, UiButtonComponent, LucideChevronRight, LucideInbox, LucidePlus],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'explorer' },
  template: `<div #tree role="tree" aria-label="Places" class="explorer-tree" (keydown)="keydown($event)">
      @for (row of visible(); track row.key) {
        <a [appLink]="row.href" variant="plain" role="treeitem" [attr.data-key]="row.key" class="explorer-row"
          [attr.aria-level]="row.level" [attr.aria-expanded]="row.expandable ? expanded().has(row.key) : null" [attr.aria-selected]="row.key === selected()"
          [attr.aria-current]="row.key === selected() ? 'page' : null" [attr.tabindex]="row.key === tabStop() ? 0 : -1"
          [attr.aria-label]="row.count ? row.label + ', ' + row.count + ' ' + (row.key === 'unsorted' ? 'waiting' : 'due') : null"
          [style.--level]="row.level"
          (focus)="focused.set(row.key)" (click)="rowClick($event, row)" (auxclick)="auxClick($event, row)">
          <span class="explorer-twisty" aria-hidden="true" [attr.data-open]="expanded().has(row.key) || null" (click)="twisty($event, row)">
            @if (row.expandable) { <svg lucideChevronRight [size]="14" /> }
          </span>
          @if (row.area && row.level === 1) { <span appUiCourseDot [tint]="tint(row.area)"></span> }
          @else if (row.key === 'unsorted') { <svg lucideInbox [size]="14" class="explorer-glyph" aria-hidden="true" /> }
          <span class="explorer-label">{{ row.label }}</span>
          @if (row.level === 1 && row.area) {
            <span class="explorer-add" role="presentation" [title]="'New workspace in ' + row.label" (click)="add($event, row.area)"><svg lucidePlus [size]="14" /></span>
          }
          @if (row.count) { <span class="explorer-count" aria-hidden="true">{{ row.count > 99 ? '99+' : row.count }}</span> }
        </a>
      }
    </div>
    <button appUiButton variant="plain" class="explorer-new" (click)="newArea.emit()"><svg lucidePlus [size]="14" aria-hidden="true" />New area</button>`,
})
export class ExplorerComponent {
  readonly library = input.required<ShellLibrary>();
  readonly current = input.required<RevealTarget & { unsorted?: boolean }>();
  readonly reveal = input<{ target: RevealTarget; at: number } | null>(null);
  readonly opened = output<void>();
  readonly openInNewTab = output<string>();
  readonly newArea = output<void>();
  readonly newWorkspace = output<LibraryCourse>();

  protected readonly tint = courseTint;
  protected readonly expanded = signal(storedExpanded() ?? new Set<string>());
  protected readonly focused = signal('');
  private firstAreas = storedExpanded() === null;
  private typed = { text: '', at: 0 };
  private readonly tree = viewChild.required<ElementRef<HTMLDivElement>>('tree');
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);

  private readonly areas = computed(() => this.library().data()?.courses ?? []);
  private readonly documents = computed(() => this.library().data()?.documents ?? []);
  private readonly all = computed(() => {
    const rows: Row[] = [];
    const workspaces = this.library().data()?.workspaces ?? [];
    for (const area of this.areas()) {
      const own = workspaces.filter(workspace => workspace.areaId === area.id).sort((a, b) => a.order - b.order);
      rows.push({ key: 'a:' + area.id, level: 1, label: area.title, href: areaPath(area.id), expandable: own.length > 0, area });
      for (const workspace of own) rows.push({ key: 'w:' + workspace.id, parent: 'a:' + area.id, level: 2, label: workspace.title,
        href: workspacePath(workspace.id), expandable: false, area, count: area.paused ? 0 : workspace.dueCount });
    }
    const unsorted = unsortedCount(this.library());
    if (unsorted) rows.push({ key: 'unsorted', level: 1, label: 'Unsorted', href: unsortedPath, expandable: false, count: unsorted });
    return rows;
  });
  private readonly byKey = computed(() => new Map(this.all().map(row => [row.key, row])));
  protected readonly visible = computed(() => {
    const expanded = this.expanded(), byKey = this.byKey();
    return this.all().filter(row => {
      for (let parent = row.parent; parent; parent = byKey.get(parent)?.parent) if (!expanded.has(parent)) return false;
      return true;
    });
  });
  protected readonly selected = computed(() => this.keyOf(this.current()));
  protected readonly tabStop = computed(() => {
    const visible = this.visible(), focused = this.focused(), selected = this.selected();
    return visible.some(row => row.key === focused) ? focused : visible.some(row => row.key === selected) ? selected : visible[0]?.key;
  });

  constructor() {
    effect(() => {
      const areas = this.areas();
      if (!this.firstAreas || !areas.length) return;
      this.firstAreas = false;
      untracked(() => this.expanded.update(previous => new Set([...previous, ...areas.map(area => 'a:' + area.id)])));
    });
    effect(() => appStorage.setItem(expandedKey, JSON.stringify([...this.expanded()])));
    effect(() => {
      const selected = this.selected();
      this.byKey();
      if (selected) untracked(() => this.expandTo(selected));
    });
    effect(() => {
      const reveal = this.reveal();
      if (!reveal) return;
      untracked(() => {
        const key = this.keyOf(reveal.target) || this.selected();
        if (!key) { this.tree().nativeElement.querySelector<HTMLElement>('[role="treeitem"]')?.focus(); return; }
        this.expandTo(key);
        this.focused.set(key);
        requestAnimationFrame(() => {
          const row = this.host.nativeElement.querySelector<HTMLElement>(`[data-key="${CSS.escape(key)}"]`);
          row?.focus();
          row?.scrollIntoView({ block: 'nearest' });
        });
      });
    });
  }

  private keyOf(target: RevealTarget & { unsorted?: boolean }) {
    const documents = this.documents();
    const workspaceId = target.workspaceId ?? (target.documentId ? documents.find(document => document.id === target.documentId)?.workspaceId : undefined);
    return workspaceId ? 'w:' + workspaceId : target.areaId ? 'a:' + target.areaId
      : target.unsorted || (target.documentId && documents.some(document => document.id === target.documentId)) ? 'unsorted' : '';
  }

  private expandTo(key: string) {
    const byKey = this.byKey();
    this.expanded.update(previous => {
      const next = new Set(previous);
      for (let parent = byKey.get(key)?.parent; parent; parent = byKey.get(parent)?.parent) next.add(parent);
      return next.size === previous.size ? previous : next;
    });
  }

  private toggle(key: string, open?: boolean) {
    this.expanded.update(previous => {
      const next = new Set(previous);
      if (open ?? !next.has(key)) next.add(key); else next.delete(key);
      return next;
    });
  }

  private focusRow(key: string | undefined) {
    if (!key) return;
    this.focused.set(key);
    this.tree().nativeElement.querySelector<HTMLElement>(`[data-key="${CSS.escape(key)}"]`)?.focus();
  }

  protected keydown(event: KeyboardEvent) {
    const visible = this.visible();
    const key = (event.target as HTMLElement).closest<HTMLElement>('[role="treeitem"]')?.dataset['key'];
    const index = visible.findIndex(row => row.key === key);
    const row = visible[index];
    if (!row || event.altKey || event.ctrlKey || event.metaKey) return;
    const handled = () => event.preventDefault();
    const expanded = this.expanded();
    if (event.key === 'ArrowDown') { handled(); this.focusRow(visible[index + 1]?.key); }
    else if (event.key === 'ArrowUp') { handled(); this.focusRow(visible[index - 1]?.key); }
    else if (event.key === 'Home') { handled(); this.focusRow(visible[0]?.key); }
    else if (event.key === 'End') { handled(); this.focusRow(visible.at(-1)?.key); }
    else if (event.key === 'ArrowRight') {
      handled();
      if (row.expandable && !expanded.has(row.key)) this.toggle(row.key, true);
      else if (row.expandable) this.focusRow(visible[index + 1]?.key);
    } else if (event.key === 'ArrowLeft') {
      handled();
      if (row.expandable && expanded.has(row.key)) this.toggle(row.key, false);
      else this.focusRow(row.parent);
    } else if (event.key.length === 1 && /\S/.test(event.key)) {
      const now = Date.now();
      this.typed = { text: (now - this.typed.at < 700 ? this.typed.text : '') + event.key.toLowerCase(), at: now };
      const text = this.typed.text;
      const start = text.length === 1 ? index + 1 : index;
      const match = [...visible.slice(start), ...visible.slice(0, start)].find(item => item.label.toLowerCase().startsWith(text));
      if (match) { handled(); this.focusRow(match.key); }
    }
  }

  protected rowClick(event: MouseEvent, row: Row) {
    if (event.metaKey || event.ctrlKey) { event.preventDefault(); this.openInNewTab.emit(row.href); return; }
    this.focused.set(row.key);
    this.opened.emit();
  }

  protected auxClick(event: MouseEvent, row: Row) {
    if (event.button === 1) { event.preventDefault(); this.openInNewTab.emit(row.href); }
  }

  protected twisty(event: MouseEvent, row: Row) {
    // The twisty and add button sit inside the row link; the link's own navigation must not run.
    if (!row.expandable) return;
    event.preventDefault();
    event.stopPropagation();
    this.toggle(row.key);
  }

  protected add(event: MouseEvent, area: LibraryCourse) {
    event.preventDefault();
    event.stopPropagation();
    this.newWorkspace.emit(area);
  }
}
