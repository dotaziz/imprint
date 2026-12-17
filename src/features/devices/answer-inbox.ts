import { computed, effect } from '@angular/core';
import type { Delivery, WaitingAnswer } from '../../../shared/devices';
import { devicesApi } from './devices-api';

const POLL_MS = 2000;
const STATUS_MS = 30_000;
let sources: { at: number; any: Promise<boolean> } | null = null;

/** Whether a phone is paired or a notes folder is set; checked at most every 30 s, so captures without either never poll. */
function hasSources() {
  if (!sources || Date.now() - sources.at > STATUS_MS)
    sources = { at: Date.now(), any: devicesApi.status().then(status => status.phones.length > 0 || !!status.notesFolder.path).catch(() => false) };
  return sources.any;
}
export function forgetSources() { sources = null; }

const sameTarget = (a: WaitingAnswer | null, b: WaitingAnswer | null) => a?.key === b?.key && a?.set === b?.set && a?.number === b?.number;

/**
 * useAnswerInbox: while an answer is open, tells Imprint it is waiting and hands it the photos, video frames and notes
 * pages that arrive for it. `target` is a getter (null: not waiting). Call in an injection context.
 */
export function injectAnswerInbox(target: () => WaitingAnswer | null, receive: (delivery: Delivery) => void) {
  const waiting = computed(() => {
    const current = target();
    return current?.key ? { key: current.key, set: current.set, number: current.number } : null;
  }, { equal: sameTarget });
  effect(onCleanup => {
    const current = waiting();
    if (!current) return;
    let live = true, timer = 0;
    const controller = new AbortController();
    const poll = async () => {
      if (await hasSources() && live && document.visibilityState === 'visible') {
        try {
          const { deliveries } = await devicesApi.collect(current, controller.signal);
          if (live) deliveries.forEach(delivery => receive(delivery));
        } catch { /* The next poll tries again. */ }
      }
      if (live) timer = window.setTimeout(() => void poll(), POLL_MS);
    };
    void poll();
    onCleanup(() => {
      live = false; controller.abort(); window.clearTimeout(timer);
      void hasSources().then(any => { if (any) void devicesApi.release(current.key).catch(() => undefined); });
    });
  });
}
