import assert from 'node:assert/strict';
import { test } from 'node:test';
import { plainMath } from '../src/lib/plain-math.js';

test('math in a search row reads as plain characters', () => {
  assert.equal(plainMath('Differentiate $y = (197x - 34x^2) \\times (7 + 22x - 83x^3)$.'), 'Differentiate y = (197x - 34x²) × (7 + 22x - 83x³).');
  assert.equal(plainMath('Find $\\frac{dy}{dx}$ for $y = x^{-\\frac{3}{2}}$'), 'Find dy/dx for y = x^(-3/2)');
  assert.equal(plainMath('$$\\sqrt{x+1}$$ and $\\alpha_{0}$'), '√(x+1) and α0');
  assert.equal(plainMath('No math, $5 only'), 'No math, $5 only');
});
