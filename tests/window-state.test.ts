import assert from 'node:assert/strict';
import test from 'node:test';
import { placeWindow } from '../desktop/window-state.mjs';

const screen = [{ x: 0, y: 0, width: 1920, height: 1040 }];

test('reopens where it was left', () => {
  assert.deepEqual(placeWindow({ x: 100, y: 50, width: 900, height: 700, maximized: true }, screen), { bounds: { x: 100, y: 50, width: 900, height: 700 }, maximized: true });
});
test('keeps the size but not the place when that screen is gone', () => {
  assert.deepEqual(placeWindow({ x: 2500, y: 50, width: 900, height: 700 }, screen), { bounds: { width: 900, height: 700 }, maximized: false });
});
test('falls back to the default for missing or damaged state', () => {
  for (const saved of [null, {}, { x: 'a', y: 0, width: 1, height: 1 }]) assert.deepEqual(placeWindow(saved, screen).bounds, { width: 1400, height: 900 });
});
