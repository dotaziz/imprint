import assert from 'node:assert/strict';
import { test } from 'node:test';
import { pauseNotice, resumedNotice } from '../desktop/notices.mjs';

test('a pause names the plan, says the work is saved, and when Imprint continues', () => {
  const now = new Date(2026, 11, 30, 9), today = new Date(2026, 11, 30, 15).toISOString(), later = new Date(2027, 0, 1, 15).toISOString();
  const limit = pauseNotice({ provider: 'claude', kind: 'limit', until: today }, now);
  assert.equal(limit.title, 'Claude limit reached');
  assert.match(limit.body, /^Your work is saved\. Imprint continues at \d/);
  assert.match(pauseNotice({ provider: 'codex', kind: 'limit', until: later }, now).body, /continues on \S+ at \d/);
  assert.equal(pauseNotice({ provider: 'claude', kind: 'limit', until: null }, now).body, 'Your work is saved. Imprint continues when the limit resets.');
  assert.equal(pauseNotice({ provider: 'openai', kind: 'billing', until: null }, now).title, 'OpenAI credits used up');
  assert.equal(pauseNotice({ provider: 'claude', kind: 'billing', until: null }, now).body, 'Your work is saved. Renew your plan to continue.');
});

test('coming back says what is being finished', () => {
  assert.deepEqual([0, 1, 3].map(count => resumedNotice(count).body), ['You can carry on where you left off.', 'Finishing 1 saved task now.', 'Finishing 3 saved tasks now.']);
});
