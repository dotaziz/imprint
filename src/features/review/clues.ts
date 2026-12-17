import { computed, signal, untracked } from '@angular/core';
import { errorText } from '../../lib/api';
import { practiceApi, type Clue } from '../practice/practice-api';

const LAST_LEVEL = 3;

/**
 * useClues: clues for the card on screen, weakest first, each asked for on its own; the strongest shown is sent with the commit.
 * Getters for the item and session; create one per card (the step is recreated per card). Call in an injection context.
 */
export function injectClues(itemId: () => string, sessionId: () => string | undefined) {
  const shown = signal<Clue[]>([]);
  const exhausted = signal(false);
  const asking = signal(false);
  const error = signal('');
  const level = computed(() => shown().at(-1)?.level ?? 0);
  const more = computed(() => !exhausted() && level() < LAST_LEVEL);
  async function ask() {
    if (!untracked(more) || untracked(asking)) return;
    asking.set(true); error.set('');
    try {
      const { clue } = await practiceApi.clue(untracked(itemId), untracked(level) + 1, untracked(sessionId));
      if (clue) shown.update(current => [...current, clue]);
      if (!clue || clue.level >= LAST_LEVEL) exhausted.set(true);
    } catch (failure) { error.set(errorText(failure)); }
    finally { asking.set(false); }
  }
  return { shown: shown.asReadonly(), level, more, asking: asking.asReadonly(), error: error.asReadonly(), dismissError: () => error.set(''), ask };
}
export type Clues = ReturnType<typeof injectClues>;
