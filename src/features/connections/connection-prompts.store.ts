import { computed, effect, inject, Injectable, signal, untracked } from '@angular/core';
import type { CardState } from '../../app/shell-ports';
import { SHELL_LIBRARY } from '../../app/shell-ports';
import { LearningStore } from '../../learning.store';
import { connectionsApi, type PromptWithConnection } from './connections-api';

/** Still needs the learner: not answered or dismissed, and any revealed suggestion not yet decided. */
export const promptOpen = ({ status, connection }: PromptWithConnection) =>
  status === 'open' || (status === 'revealed' && connection.status === 'suggested');

/** organize/Waiting.tsx pins at most this many items above the home conversation. */
const WAITING_LIMIT = 3;

/**
 * useConnectionPrompts(learning.data?.messages) as a root store: loads the connection prompts posted in the conversation.
 * Reads the messages from LearningStore itself. Registered in featureEffects so it loads from startup, as App.tsx did.
 */
@Injectable({ providedIn: 'root' })
export class ConnectionPromptsStore {
  private readonly learning = inject(LearningStore);
  private readonly library = inject(SHELL_LIBRARY);
  private readonly _prompts = signal<Record<string, PromptWithConnection>>({});
  readonly prompts = this._prompts.asReadonly();

  private readonly signature = computed(() => (this.learning.data()?.messages ?? []).flatMap(message => message.connectionPromptIds ?? []).join('|'));

  /**
   * Prompts pinned in Waiting, so the conversation leaves them out. Same as
   * `waitingItems(library.data, prompts)` in organize/Waiting.tsx: due areas and open proposals come before prompts.
   */
  readonly pinned = computed(() => {
    const data = this.library.data();
    const due = (data?.courses ?? []).filter(course => !course.paused && course.dueCount > 0).length;
    const proposals = (data?.proposals ?? []).filter(proposal => proposal.status === 'proposed').length;
    const room = Math.max(0, WAITING_LIMIT - Math.min(due, 1) - proposals);
    return new Set(Object.values(this._prompts()).filter(promptOpen).sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, room).map(prompt => prompt.id));
  });

  constructor() {
    effect(() => {
      const signature = this.signature();
      const loaded = untracked(this._prompts);
      const missing = signature ? signature.split('|').filter(id => !loaded[id]) : [];
      for (const id of new Set(missing)) this.reload(id).catch(error => console.warn('Connection prompt could not be loaded.', error));
    });
  }

  put(prompt: PromptWithConnection) {
    this._prompts.update(current => ({ ...current, [prompt.id]: prompt }));
  }

  async reload(id: string) {
    this.put(await connectionsApi.prompt(id));
  }

  /** The prompts of one message that the conversation shows (not pinned in Waiting); null while any is not loaded. */
  shown(ids: string[]): PromptWithConnection[] | null {
    const prompts = this._prompts();
    const list = ids.map(id => prompts[id]);
    if (list.some(prompt => !prompt)) return null;
    const pinned = this.pinned();
    return list.filter(prompt => !pinned.has(prompt.id));
  }

  /** For SHELL_CONVERSATION_CARDS.prompts (React's renderPrompts): 'text' until loaded, 'hidden' when all are pinned. */
  cards(ids: string[]): CardState {
    const shown = this.shown(ids);
    return !shown ? 'text' : shown.length ? 'cards' : 'hidden';
  }
}
export type ConnectionPrompts = ConnectionPromptsStore;
