import { DestroyRef, inject, Injectable } from '@angular/core';
import { sections, type Section } from './routes';

export const sectionKeys: Record<Section, string> = { home: 'h', review: 'r', settings: 's' };
export const placesKeys = ['mod', 'shift', 'e'] as const;

type Handlers = { open: (section: Section) => void; quickSwitch?: () => void; places?: () => void };

function typing(target: EventTarget | null) {
  if (!(target instanceof HTMLElement)) return false;
  return target.isContentEditable || !!target.closest('input, textarea, select, [contenteditable=""], [contenteditable="true"], [role="textbox"], iframe');
}

/**
 * App-wide shortcuts (useShortcuts): mod+1..3 open sections, mod+K quick switch, mod+shift+E Places,
 * and the leader key `g` then h / r / s. The frame registers its handlers; the latest registration wins.
 */
@Injectable({ providedIn: 'root' })
export class ShortcutsService {
  private handlers: Handlers | null = null;
  private leader = 0;

  constructor() {
    const onKey = (event: KeyboardEvent) => this.onKey(event);
    window.addEventListener('keydown', onKey);
    inject(DestroyRef).onDestroy(() => window.removeEventListener('keydown', onKey));
  }

  /** Install handlers until the calling component is destroyed. Call in an injection context. */
  register(handlers: Handlers) {
    this.handlers = handlers;
    inject(DestroyRef).onDestroy(() => { if (this.handlers === handlers) this.handlers = null; });
  }

  private onKey(event: KeyboardEvent) {
    const handlers = this.handlers;
    if (!handlers || event.defaultPrevented || event.isComposing) return;
    const mod = event.metaKey || event.ctrlKey;
    if (mod && event.shiftKey && !event.altKey && event.code === 'KeyE' && handlers.places) {
      event.preventDefault();
      handlers.places();
      return;
    }
    if (mod && !event.altKey && !event.shiftKey) {
      if (event.key.toLowerCase() === 'k' && handlers.quickSwitch) {
        event.preventDefault();
        handlers.quickSwitch();
        return;
      }
      const index = Number(event.key) - 1;
      if (index >= 0 && index < sections.length) {
        event.preventDefault();
        handlers.open(sections[index]);
      }
      return;
    }
    if (event.altKey || mod || typing(event.target)) return;
    const key = event.key.toLowerCase();
    if (this.leader && Date.now() - this.leader < 1200) {
      this.leader = 0;
      const section = sections.find(item => sectionKeys[item] === key);
      if (section) {
        event.preventDefault();
        handlers.open(section);
      }
    } else if (key === 'g' && !event.shiftKey) this.leader = Date.now();
  }
}
