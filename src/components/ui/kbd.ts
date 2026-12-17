const apple = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.userAgent);
const glyphs: Record<string, [mac: string, other: string]> = {
  mod: ['⌘', 'Ctrl'], shift: ['⇧', 'Shift'], alt: ['⌥', 'Alt'], ctrl: ['⌃', 'Ctrl'],
  enter: ['↵', 'Enter'], escape: ['Esc', 'Esc'], up: ['↑', '↑'], down: ['↓', '↓'], left: ['←', '←'], right: ['→', '→'],
};
const ariaNames: Record<string, string> = { mod: apple ? 'Meta' : 'Control', ctrl: 'Control', escape: 'Escape' };

export const keyLabel = (key: string) => glyphs[key.toLowerCase()]?.[apple ? 0 : 1] ?? key.toUpperCase();

export const ariaKeyShortcuts = (keys: readonly string[]) =>
  keys.map(key => ariaNames[key.toLowerCase()] ?? (key.length === 1 ? key.toUpperCase() : key[0].toUpperCase() + key.slice(1))).join('+');

export function matchesShortcut(event: KeyboardEvent, keys: readonly string[]) {
  const wanted = new Set(keys.map(key => key.toLowerCase()));
  const mod = apple ? event.metaKey : event.ctrlKey;
  if (wanted.has('mod') !== mod || wanted.has('shift') !== event.shiftKey || wanted.has('alt') !== event.altKey) return false;
  const main = [...wanted].find(key => !['mod', 'shift', 'alt', 'ctrl'].includes(key));
  return !!main && event.key.toLowerCase() === main;
}

export function isTypingTarget(target: EventTarget | null) {
  if (!(target instanceof HTMLElement)) return false;
  return target.isContentEditable || target.matches('input:not([type=checkbox]):not([type=radio]):not([type=button]), textarea, select, [role=textbox], [role=combobox]');
}
