import assert from 'node:assert/strict';
import test from 'node:test';
import { describeProblem, MAX_PROBLEMS, ProblemLog, routeShape } from '../shared/problems.js';

test('a route keeps its shape but not its ids, names or query', () => {
  assert.equal(routeShape('/api/library/documents/4f2a-11/marks?q=my+diary'), '/api/library/documents/:id/marks');
  assert.equal(routeShape('/library/My%20Diary'), '/library/:id');
});

test('a message that may quote the learner is left out, and paths keep only the file name', () => {
  const error = new Error('Could not save "my private note"');
  error.stack = 'Error: Could not save "my private note"\n    at save (/home/someone/imprint/server/app.ts:12:3)\n    at file:///home/someone/x.ts:1:2';
  const problem = describeProblem(error, 'POST /api/x');
  assert.equal(problem.message, undefined);
  assert.deepEqual(problem.frames, ['save app.ts:12:3', 'x.ts:1:2']);
  assert.doesNotMatch(JSON.stringify(problem), /private|someone/);
});

test('a multi-line message does not leak through the stack', () => {
  const error = new Error('first\nmy private second line');
  assert.doesNotMatch(JSON.stringify(describeProblem(error, 'x')), /private/);
});

test('the log keeps only the latest problems', () => {
  const log = new ProblemLog();
  for (let i = 0; i < MAX_PROBLEMS + 5; i++) log.record(describeProblem(new TypeError('x'), String(i)));
  assert.equal(log.list().length, MAX_PROBLEMS);
  assert.equal(log.list()[0].where, '5');
});
