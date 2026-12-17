import { DestroyRef, effect, inject, untracked } from '@angular/core';
import { isTypingTarget } from '../../components/ui/kbd';

export type SittingBindings = Record<string, (() => void) | false | undefined | null | '' | 0>;

const overlayOpen = () => !!document.querySelector('[role="dialog"], [role="alertdialog"], [role="menu"]');

/**
 * useSittingKeys: single-key shortcuts for the sitting, off while typing, with a modifier held, or under a dialog or menu.
 * `bindings` is a getter read on every key press (React kept the latest bindings in a ref); `enabled` a boolean or getter.
 * outer: listen on window, after every inner (document) binding, so a step's Escape (closing the camera) wins over leaving the sitting.
 * Call in an injection context.
 */
export function injectSittingKeys(bindings: () => SittingBindings, enabled: boolean | (() => boolean) = true, outer = false) {
  const isEnabled = typeof enabled === 'function' ? enabled : () => enabled;
  const onKey = (event: KeyboardEvent) => {
    if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey || isTypingTarget(event.target) || overlayOpen()) return;
    const run = untracked(bindings)[event.key.length === 1 ? event.key.toLowerCase() : event.key];
    if (!run) return;
    event.preventDefault();
    run();
  };
  const target: Window | Document = outer ? window : document;
  effect(onCleanup => {
    if (!isEnabled()) return;
    target.addEventListener('keydown', onKey as EventListener);
    onCleanup(() => target.removeEventListener('keydown', onKey as EventListener));
  });
  inject(DestroyRef).onDestroy(() => target.removeEventListener('keydown', onKey as EventListener));
}
