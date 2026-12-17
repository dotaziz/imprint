import { computed, effect } from '@angular/core';
import { loadPreferences } from '../settings/preferences.store';
import { isStudying } from '../agent/presence';
import { mayNotify, recordSent } from './preferences';

export { setStudying } from '../agent/presence';

export const notificationsSupported = () => typeof window !== 'undefined' && 'Notification' in window;

/** One item from organize's waitingItems(); only organize proposals and connection prompts count. */
type WaitingItem = { kind: string; proposal?: { id: string }; prompt?: { id: string } };

/** Due questions are left out: the agent sends those as check-ins on the schedule. */
export function waitingKeys(items: readonly WaitingItem[], unreadCount: number) {
  return [
    ...items.flatMap(item => item.kind === 'organize' && item.proposal ? ['organize:' + item.proposal.id] : item.kind === 'prompt' && item.prompt ? ['prompt:' + item.prompt.id] : []),
    ...(unreadCount > 0 ? ['unread:' + unreadCount] : []),
  ];
}

async function notify() {
  if (isStudying() || !notificationsSupported() || Notification.permission !== 'granted') return;
  try {
    const preferences = await loadPreferences();
    if (!preferences.notifications || !mayNotify()) return;
    const notification = new Notification('Imprint', { tag: 'imprint-waiting' });
    notification.onclick = () => { window.focus(); notification.close(); };
    recordSent();
  } catch (error) {
    console.warn('Desktop notification failed', error);
  }
}

/**
 * useWaitingNotifications: a desktop notification when something new is waiting while the window is hidden.
 * `keys` returns null until the waiting set is known, so the first load never notifies. Call in an injection context,
 * e.g. in a featureEffects entry: `() => injectWaitingNotifications(() => … waitingKeys(waitingItems(…), unreadCount))`.
 */
export function injectWaitingNotifications(keys: () => readonly string[] | null) {
  const signature = computed(() => keys()?.join('\n') ?? null);
  let seen: Set<string> | null = null;
  effect(() => {
    const current = signature();
    if (current === null) return;
    const list = current ? current.split('\n') : [];
    if (!seen) { seen = new Set(list); return; }
    const known = seen;
    const fresh = list.filter(key => !known.has(key));
    fresh.forEach(key => known.add(key));
    if (fresh.length && document.visibilityState === 'hidden') void notify();
  });
}
