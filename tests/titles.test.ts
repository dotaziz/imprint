import assert from 'node:assert/strict';
import { test } from 'node:test';
import { displayTitle } from '../src/lib/titles.js';

test('displayTitle drops the extension, underscores and download-site tags', () => {
  assert.equal(displayTitle('Intro_to_Algorithms.pdf'), 'Intro to Algorithms');
  assert.equal(displayTitle('Quick Calculus (Daniel Kleppner, Norman Ramsey) (z-library.sk, 1lib.sk, z-lib.sk).pdf'), 'Quick Calculus (Daniel Kleppner, Norman Ramsey)');
  assert.equal(displayTitle('Thinking Physics [z-lib.org].epub'), 'Thinking Physics');
  assert.equal(displayTitle('Linear Algebra Done Right - libgen.li.pdf'), 'Linear Algebra Done Right');
});

test('displayTitle keeps real brackets and version numbers', () => {
  assert.equal(displayTitle('Calculus (2nd edition)'), 'Calculus (2nd edition)');
  assert.equal(displayTitle('LeetCode.Cookbook en.v1.7.97'), 'LeetCode.Cookbook en.v1.7.97');
  assert.equal(displayTitle('Node.js Design Patterns (3rd ed.)'), 'Node.js Design Patterns (3rd ed.)');
  assert.equal(displayTitle('(z-lib.org).pdf'), '(z-lib.org).pdf');
  assert.equal(displayTitle('Release Notes - v1.2'), 'Release Notes - v1.2');
  assert.equal(displayTitle('Notes (v2.0)'), 'Notes (v2.0)');
});
