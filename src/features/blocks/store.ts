import { computed, signal, type Signal } from '@angular/core';
import type { BlockResult } from '../../../shared/blocks';

/** What the learner did in each open question's block, keyed like answer drafts, until the answer is committed. */
const results = new Map<string, BlockResult>();
// Bumped on every change so signal readers of the map re-run (the map itself is not reactive).
const version = signal(0);
const changed = () => version.update(value => value + 1);

export const blockResults = {
  set(key: string, result: BlockResult) { results.set(key, result); changed(); },
  /** Hands the result to the attempt and forgets it. */
  take(key: string) {
    const result = results.get(key);
    if (results.delete(key)) changed();
    return result;
  },
  /** Reads the result for `key`; tracked when called in a reactive context. */
  get(key: string) {
    version();
    return results.get(key);
  },
};

/** useBlockResult: the block result for a draft key, as a signal. */
export const injectBlockResult = (key: () => string): Signal<BlockResult | undefined> => computed(() => blockResults.get(key()));
