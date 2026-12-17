import { effect } from '@angular/core';
import type { Presence } from '../../../shared/agent';
import { agentApi } from './agent-api';

const HEARTBEAT_MS = 60_000;
let studying = false;
const listeners = new Set<() => void>();

/** Study mode keeps Imprint quiet while the learner reads. */
export function setStudying(value: boolean) {
  studying = value;
  listeners.forEach(listener => listener());
}
export const isStudying = () => studying;

/**
 * useAgentPresence: tells the agent what the learner is doing, so it only speaks at a natural break. A hidden window counts as away.
 * Call in an injection context; `state` is read as a signal, and a change restarts the heartbeat like React's `[state]` dependency.
 */
export function injectAgentPresence(state: () => Exclude<Presence, 'studying'>) {
  effect(onCleanup => {
    const current = state();
    const send = () => {
      const presence: Presence = document.visibilityState === 'hidden' ? 'idle' : studying ? 'studying' : current;
      void agentApi.presence(presence).catch(() => undefined);
    };
    send();
    const timer = window.setInterval(send, HEARTBEAT_MS);
    listeners.add(send);
    document.addEventListener('visibilitychange', send);
    onCleanup(() => { window.clearInterval(timer); listeners.delete(send); document.removeEventListener('visibilitychange', send); });
  });
}
