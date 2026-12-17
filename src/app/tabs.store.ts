import { computed, effect, inject, Injectable, signal, untracked } from '@angular/core';
import { appStorage } from '../storage';
import { NavigationService } from './navigation.service';
import { withoutPreview } from './routes';

export type Tab = { id: string; href: string };
type Tabs = { tabs: Tab[]; active: string };

const storageKey = 'imprint:tabs';
const newId = () => crypto.randomUUID();
const pathOf = (href: string) => href.split(/[?#]/)[0];
const insertAfterActive = ({ tabs, active }: Tabs, href: string): Tabs => {
  const id = newId(), index = tabs.findIndex(tab => tab.id === active) + 1;
  return { tabs: [...tabs.slice(0, index), { id, href }, ...tabs.slice(index)], active: id };
};

function stored(href: string): Tabs {
  try {
    const value = JSON.parse(appStorage.getItem(storageKey) ?? 'null') as Tabs | null;
    if (value && Array.isArray(value.tabs) && value.tabs.length && value.tabs.every(tab => typeof tab.id === 'string' && typeof tab.href === 'string' && tab.href.startsWith('/'))
      && value.tabs.some(tab => tab.id === value.active)) return value;
  } catch { /* fall through to a single tab */ }
  const id = newId();
  return { tabs: [{ id, href }], active: id };
}

/**
 * useTabs: open places as tabs. Navigating changes the active tab, unless the place is already open in another tab
 * or a new tab was asked for. Provided by the frame component.
 */
@Injectable()
export class TabsStore {
  private readonly navigation = inject(NavigationService);
  private readonly href = computed(() => {
    const { pathname, search } = this.navigation.location();
    return withoutPreview(pathname, search);
  });
  private readonly state = signal<Tabs>(stored(untracked(this.href)));
  private openNext = false;
  readonly tabs = computed(() => this.state().tabs);
  readonly active = computed(() => this.state().active);

  constructor() {
    effect(() => {
      const href = this.href();
      const inNewTab = this.openNext;
      this.openNext = false;
      untracked(() => this.state.update(previous => {
        if (inNewTab) return insertAfterActive(previous, href);
        const active = previous.tabs.find(tab => tab.id === previous.active);
        if (active && pathOf(active.href) === pathOf(href))
          return active.href === href ? previous : { ...previous, tabs: previous.tabs.map(tab => tab.id === active.id ? { ...tab, href } : tab) };
        const open = previous.tabs.find(tab => pathOf(tab.href) === pathOf(href));
        if (open) return { tabs: previous.tabs.map(tab => tab.id === open.id ? { ...tab, href } : tab), active: open.id };
        return { ...previous, tabs: previous.tabs.map(tab => tab.id === previous.active ? { ...tab, href } : tab) };
      }));
    });
    effect(() => appStorage.setItem(storageKey, JSON.stringify(this.state())));
  }

  select(id: string) {
    const tab = this.state().tabs.find(item => item.id === id);
    if (tab) { this.state.update(previous => ({ ...previous, active: id })); this.navigation.go(tab.href); }
  }

  openInNewTab(target: string) {
    const href = this.href();
    if (pathOf(target) === pathOf(href)) { this.state.update(previous => insertAfterActive(previous, href)); return; }
    this.openNext = true;
    this.navigation.go(target);
  }

  close(id: string) {
    const state = this.state();
    const index = state.tabs.findIndex(tab => tab.id === id);
    if (index < 0) return;
    const rest = state.tabs.filter(tab => tab.id !== id);
    if (!rest.length) {
      const fresh = newId();
      this.state.set({ tabs: [{ id: fresh, href: '/' }], active: fresh });
      this.navigation.go('/');
      return;
    }
    if (id !== state.active) { this.state.set({ ...state, tabs: rest }); return; }
    const next = rest[Math.min(index, rest.length - 1)];
    this.state.set({ tabs: rest, active: next.id });
    this.navigation.go(next.href);
  }

  closeOthers() {
    this.state.update(previous => ({ ...previous, tabs: previous.tabs.filter(tab => tab.id === previous.active) }));
  }
}
