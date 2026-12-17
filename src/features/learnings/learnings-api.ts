import { computed, effect, signal, untracked } from '@angular/core';
import type { Learning } from '../../../shared/learnings';
import { errorText, requestJson } from '../../lib/api';

export type LearningFilter = { workspaceId?: string; documentId?: string; courseId?: string };

const POLL_MS = 4000;

function query(filter: LearningFilter) {
  const params = new URLSearchParams(Object.entries(filter).filter((entry): entry is [string, string] => !!entry[1]));
  params.set('timeZone', Intl.DateTimeFormat().resolvedOptions().timeZone);
  return '/api/learnings?' + params;
}

export const saveTags = (id: string, tags: string[]) =>
  requestJson<Learning>('/api/learnings/' + encodeURIComponent(id), { method: 'PATCH', body: JSON.stringify({ tags }) });
export const retryLearning = (id: string) => requestJson<Learning>('/api/learnings/' + encodeURIComponent(id) + '/retry', { method: 'POST' });

/**
 * useLearnings: `filter` is a getter (null loads nothing). Keeps polling while any learning is still being extracted.
 * Call in an injection context; returns signals `learnings`, `error` and the methods `reload`, `put`.
 */
export function injectLearnings(filter: () => LearningFilter | null) {
  const key = computed(() => { const value = filter(); return value ? query(value) : ''; });
  const learnings = signal<Learning[] | null>(null);
  const error = signal('');
  const tick = signal(0);
  effect(onCleanup => {
    const path = key();
    tick();
    if (!path) return;
    let live = true, timer = 0;
    const load = () => requestJson<Learning[]>(path, { cache: 'no-store' }).then(list => {
      if (!live) return;
      learnings.set(list); error.set('');
      if (list.some(learning => learning.status === 'extracting')) timer = window.setTimeout(load, POLL_MS);
    }, failure => { if (live) error.set(errorText(failure)); });
    untracked(() => void load());
    onCleanup(() => { live = false; window.clearTimeout(timer); });
  });
  return {
    learnings: learnings.asReadonly(),
    error: error.asReadonly(),
    reload: () => tick.update(value => value + 1),
    put: (learning: Learning) => learnings.update(current => current?.map(item => item.id === learning.id ? learning : item) ?? null),
  };
}
export type Learnings = ReturnType<typeof injectLearnings>;
