import { computed, resource } from '@angular/core';
import type { OutlineNode } from '../../../shared/canvas';
import { requestJson } from '../../lib/api';
import { timeZone } from '../practice/practice-api';

export type OutlineScope = { workspaceId?: string; courseId?: string };

/** useOutline: the outline roots for a scope, reloaded when the scope changes. Call in an injection context. */
export function injectOutline(scope: () => OutlineScope) {
  const key = computed(() => {
    const current = scope();
    const params = new URLSearchParams({ ...(current.workspaceId ? { workspaceId: current.workspaceId } : current.courseId ? { courseId: current.courseId } : {}), timeZone: timeZone() });
    return '/api/learnings/outline?' + params;
  });
  return resource({
    params: () => ({ key: key() }),
    loader: ({ params, abortSignal }) => requestJson<OutlineNode[]>(params.key, { cache: 'no-store', signal: abortSignal }, { timeoutMs: 30000 }),
  });
}
