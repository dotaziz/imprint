import { computed, inject, Injectable } from '@angular/core';
import type { OrganizeProposal } from '../../../shared/library';
import type { CardState, ShellConversationCards, ShellWaiting } from '../../app/shell-ports';
import { OffersStore } from '../agent/offers.store';
import { SketchesStore } from '../capture/sketches.store';
import { ConnectionPromptsStore } from '../connections/connection-prompts.store';
import { LibraryStore } from '../library/library.store';
import { waitingItems } from './waiting';

/**
 * What App.tsx derived from waitingItems: the Waiting count for the frame (SHELL_WAITING), which organise proposals and prompts
 * are pinned above the home conversation, and the conversation's cards (SHELL_CONVERSATION_CARDS; prompts are answered by
 * ConnectionPromptsStore). ImprintComponent refreshes the library when the conversation names a proposal it does not have yet.
 */
@Injectable({ providedIn: 'root' })
export class WaitingStore implements ShellWaiting, ShellConversationCards {
  private readonly library = inject(LibraryStore);
  private readonly connectionPrompts = inject(ConnectionPromptsStore);
  private readonly sketches = inject(SketchesStore);
  private readonly offers = inject(OffersStore);

  /** Everything waiting on Home, in order (Waiting renders these). */
  readonly items = computed(() => waitingItems(this.library.data(), this.connectionPrompts.prompts(), this.sketches.sketches(), this.offers.offers(), this.offers.timeAsks()));
  readonly count = computed(() => this.items().length);
  private readonly pinned = computed(() => new Set(waitingItems(this.library.data(), this.connectionPrompts.prompts())
    .flatMap(item => item.kind === 'organize' ? [item.proposal.id] : item.kind === 'prompt' ? [item.prompt.id] : [])));
  /** The proposals of one message the conversation shows (not pinned in Waiting); null while any is not loaded. */
  shownProposals(ids: string[]): OrganizeProposal[] | null {
    const proposals = ids.map(id => this.library.data()?.proposals.find(proposal => proposal.id === id));
    if (proposals.some(proposal => !proposal)) return null;
    const pinned = this.pinned();
    return (proposals as OrganizeProposal[]).filter(proposal => !pinned.has(proposal.id));
  }

  /** React's renderOrganize: 'text' until loaded, 'hidden' when every proposal is pinned in Waiting. */
  organize(ids: string[]): CardState {
    const shown = this.shownProposals(ids);
    return !shown ? 'text' : shown.length ? 'cards' : 'hidden';
  }

  prompts(ids: string[]): CardState { return this.connectionPrompts.cards(ids); }
}
