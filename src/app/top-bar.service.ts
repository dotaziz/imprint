import { computed, DestroyRef, effect, inject, Injectable, signal, type TemplateRef } from '@angular/core';

/** What a page shows in the mobile top bar. Omitted fields fall back to the frame's own title and parent place. */
export type TopBarConfig = {
  title?: string;
  /** The parent place the up button opens. */
  up?: string;
  /** At most two compact page actions. */
  actions?: TemplateRef<unknown>;
};

type Entry = { id: number; config: TopBarConfig };

/** Dispatched on window to ask a workspace or reader page to show its conversation margin, e.g. after Ask from the palette. */
export const showConversationEvent = 'imprint:show-conversation';

const narrowQuery = '(max-width: 760px)';

/** The frame's mobile top bar slot (most recently mounted page wins) and the narrow-layout flag. */
@Injectable({ providedIn: 'root' })
export class TopBarService {
  private readonly entries = signal<Entry[]>([]);
  private readonly query = window.matchMedia(narrowQuery);
  private readonly isNarrow = signal(this.query.matches);
  /** True below the frame's mobile breakpoint, where the rail is a drawer and the top bar replaces tabs (useNarrow). */
  readonly narrow = this.isNarrow.asReadonly();
  readonly config = computed(() => this.entries().at(-1)?.config);

  constructor() {
    const change = () => this.isNarrow.set(this.query.matches);
    this.query.addEventListener('change', change);
    inject(DestroyRef).onDestroy(() => this.query.removeEventListener('change', change));
  }

  register(id: number, config: TopBarConfig | null) {
    this.entries.update(previous => {
      if (!config) return previous.filter(entry => entry.id !== id);
      return previous.some(entry => entry.id === id)
        ? previous.map(entry => entry.id === id ? { id, config } : entry)
        : [...previous, { id, config }];
    });
  }
}

let nextId = 0;

/** useTopBar: fills the mobile top bar while the calling component lives. Call in an injection context. */
export function injectTopBar(config: () => TopBarConfig) {
  const service = inject(TopBarService);
  const id = ++nextId;
  effect(() => service.register(id, { ...config() }));
  inject(DestroyRef).onDestroy(() => service.register(id, null));
}

/** useNarrow as a function: the narrow-layout signal. */
export const injectNarrow = () => inject(TopBarService).narrow;
