import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

const DEFAULT = { width: 1400, height: 900 };
const MIN = { width: 480, height: 400 };
/** How much of the title bar must be on a screen for the window to be reachable. */
const REACHABLE = 80;
const SAVE_MS = 500;

/** Where to open: as it was left, unless that place is no longer on any screen or the state is unreadable. */
export function placeWindow(saved, workAreas) {
  const numbers = ['x', 'y', 'width', 'height'].every(key => Number.isFinite(saved?.[key]));
  if (!numbers) return { bounds: { ...DEFAULT }, maximized: Boolean(saved?.maximized) };
  const size = { width: Math.max(MIN.width, Math.round(saved.width)), height: Math.max(MIN.height, Math.round(saved.height)) };
  const x = Math.round(saved.x), y = Math.round(saved.y);
  const area = workAreas.find(a => x + size.width >= a.x + REACHABLE && x <= a.x + a.width - REACHABLE && y >= a.y && y <= a.y + a.height - REACHABLE);
  const bounds = area
    ? { x, y, width: Math.min(size.width, area.width), height: Math.min(size.height, area.height) }
    : size;
  return { bounds, maximized: Boolean(saved.maximized) };
}

export function readWindowState(path) {
  try { return JSON.parse(readFileSync(path, 'utf8')); } catch { return null; }
}

/** Saves the window's place a moment after each change, and when it is hidden or closed. */
export function rememberWindow(window, path) {
  let timer;
  const save = () => {
    clearTimeout(timer);
    if (window.isDestroyed() || window.isMinimized()) return;
    try {
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, JSON.stringify({ ...window.getNormalBounds(), maximized: window.isMaximized() }));
    } catch (error) { console.warn('Imprint window state:', error instanceof Error ? error.message : error); }
  };
  const later = () => { clearTimeout(timer); timer = setTimeout(save, SAVE_MS); };
  for (const event of ['resize', 'move', 'maximize', 'unmaximize']) window.on(event, later);
  window.on('close', save);
  window.on('closed', () => clearTimeout(timer));
}
