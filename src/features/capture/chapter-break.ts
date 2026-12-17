import { effect, signal } from '@angular/core';
import type { Chapter, MindMap } from '../../../shared/mindmaps';
import { requestJson } from '../../lib/api';

export type ChapterBreak = { chapter: Chapter | null; mindMap: MindMap | null };

/** useChapterBreak: whether this mark finished a chapter that has not been sketched yet. null while asking. Call in an injection context. */
export function injectChapterBreak(markId: () => string) {
  const found = signal<ChapterBreak | null>(null);
  effect(onCleanup => {
    let live = true;
    requestJson<ChapterBreak>('/api/mindmaps/marks/' + encodeURIComponent(markId()), { cache: 'no-store' }, { timeoutMs: 60_000 })
      .then(value => { if (live) found.set(value); }, () => { if (live) found.set({ chapter: null, mindMap: null }); });
    onCleanup(() => { live = false; });
  });
  return found.asReadonly();
}
