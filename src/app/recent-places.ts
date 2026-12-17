import { computed, effect, signal, untracked, type Signal } from '@angular/core';
import { appStorage } from '../storage';

const storageKey = 'imprint:recentWorkspaces';

function stored(): string[] {
  try {
    const value: unknown = JSON.parse(appStorage.getItem(storageKey) ?? '[]');
    return Array.isArray(value) ? value.filter((id): id is string => typeof id === 'string') : [];
  } catch { return []; }
}

/** useRecentWorkspaces: workspaces by last visit, most recent first, without the one you are in. Call in an injection context. */
export function injectRecentWorkspaces<T extends { id: string }>(currentId: Signal<string | undefined>, workspaces: Signal<readonly T[] | undefined>): Signal<T[]> {
  const ids = signal(stored());
  effect(() => {
    const current = currentId();
    if (!current) return;
    const next = [current, ...untracked(ids).filter(id => id !== current)].slice(0, 8);
    appStorage.setItem(storageKey, JSON.stringify(next));
    ids.set(next);
  });
  return computed(() => {
    const current = currentId(), list = workspaces();
    return ids().filter(id => id !== current).flatMap(id => list?.find(workspace => workspace.id === id) ?? []);
  });
}
