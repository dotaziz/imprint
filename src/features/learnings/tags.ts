import { DestroyRef, inject, signal, type Signal } from '@angular/core';
import type { TagCount } from '../../../shared/learnings';
import { requestJson } from '../../lib/api';

export const normalTag = (tag: string) => tag.trim().toLowerCase().replace(/\s+/g, ' ');

let known: Promise<TagCount[]> | null = null;
/** useKnownTags: every tag in use, fetched once and shared until a save forgets it. Call in an injection context. */
export function injectKnownTags(): Signal<string[]> {
  const tags = signal<string[]>([]);
  let live = true;
  inject(DestroyRef).onDestroy(() => { live = false; });
  known ??= requestJson<TagCount[]>('/api/learnings/tags', { cache: 'no-store' }).catch(error => { known = null; throw error; });
  known.then(list => { if (live) tags.set(list.map(entry => entry.tag)); }, () => undefined);
  return tags.asReadonly();
}
export function forgetKnownTags() { known = null; }
