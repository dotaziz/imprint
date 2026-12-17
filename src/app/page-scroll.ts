import { DestroyRef, effect, inject, untracked, type Signal } from '@angular/core';
import { RouteState } from './route-state.service';

/**
 * usePageScroll: manual scroll restoration. Back/forward restores the entry's last position, a new place starts
 * at the top, and query-only changes keep the scroll. Waits until the page is `ready` so the content exists.
 * Call in an injection context.
 */
export function injectPageScroll(ready: Signal<boolean>) {
  const routeState = inject(RouteState);
  const positions = new Map<number, number>();
  let previous = '';
  const original = history.scrollRestoration;
  history.scrollRestoration = 'manual';
  inject(DestroyRef).onDestroy(() => { history.scrollRestoration = original; });

  effect(onCleanup => {
    const location = routeState.location();
    if (!ready()) return;
    const pop = untracked(routeState.navigationType) === 'pop';
    const top = pop ? positions.get(location.index) ?? 0 : previous === location.pathname ? window.scrollY : 0;
    previous = location.pathname;
    let cancelled = false;
    let lastTop = top;
    const record = () => { lastTop = window.scrollY; };
    window.addEventListener('scroll', record, { passive: true });
    const restore = () => { if (!cancelled) window.scrollTo({ top, behavior: 'instant' }); };
    // Effects run before the new view is painted; restore after it renders, then again once fonts settle.
    requestAnimationFrame(restore);
    void document.fonts.ready.then(restore);
    onCleanup(() => { cancelled = true; window.removeEventListener('scroll', record); positions.set(location.index, lastTop); });
  });
}
