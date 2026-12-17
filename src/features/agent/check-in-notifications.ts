import { DestroyRef, inject } from '@angular/core';
import { agentApi, inDesktopApp } from './agent-api';

const POLL_MS = 60_000;

/**
 * useCheckInNotifications: in a browser tab, a check-in no other surface has shown becomes one notification naming only the area
 * and the count; clicking it opens the review. Call in an injection context.
 */
export function injectCheckInNotifications(open: (path: string) => void) {
  if (inDesktopApp() || !('Notification' in window)) return;
  let live = true;
  const poll = async () => {
    if (Notification.permission !== 'granted' || document.visibilityState === 'visible') return;
    try {
      for (const notice of await agentApi.notifications()) {
        if (!live || !(await agentApi.claim(notice.id)).claimed) continue;
        const notification = new Notification(notice.title, { body: notice.body, tag: 'imprint-check-in' });
        notification.onclick = () => { window.focus(); open(notice.path); notification.close(); };
      }
    } catch (error) {
      console.warn('Check-in notification failed', error);
    }
  };
  const onVisibility = () => void poll();
  const timer = window.setInterval(onVisibility, POLL_MS);
  document.addEventListener('visibilitychange', onVisibility);
  inject(DestroyRef).onDestroy(() => { live = false; window.clearInterval(timer); document.removeEventListener('visibilitychange', onVisibility); });
}
