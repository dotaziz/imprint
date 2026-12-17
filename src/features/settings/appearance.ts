import { appStorage } from '../../storage';

export type Theme = 'light' | 'dark' | 'system';
const themeKey = 'imprint:theme';

export function storedTheme(): Theme {
  const value = appStorage.getItem(themeKey);
  return value === 'dark' || value === 'system' ? value : 'light';
}

function applyTheme(theme: Theme) {
  if (theme === 'light') delete document.documentElement.dataset['theme'];
  else document.documentElement.dataset['theme'] = theme;
}

export function restoreTheme() {
  applyTheme(storedTheme());
}

/** Stores and applies a theme (was useTheme's setter); keep the chosen value in a signal at the call site. */
export function chooseTheme(next: Theme) {
  appStorage.setItem(themeKey, next);
  applyTheme(next);
}
