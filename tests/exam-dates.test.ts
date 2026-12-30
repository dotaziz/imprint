import assert from 'node:assert/strict';
import { test } from 'node:test';
import { addDays, beforeExam } from '../shared/spacing.js';

const exam = { date: '2027-03-12', setOn: '2027-01-05' };
const at = (dueDay: string, lastDay: string | null) => ({ dueDay, lastDay });

test('ideas due on the exam day or later come back within the two weeks before, spread over the days', () => {
  const days = Array.from({ length: 40 }, (_, index) => beforeExam(at('2027-04-20', '2027-02-01'), exam, `idea-${index}`).dueDay);
  assert.ok(days.every(day => day >= '2027-02-26' && day < exam.date));
  assert.ok(new Set(days).size > 7);
  assert.equal(beforeExam(at('2027-03-12', null), exam, 'x').dueDay < exam.date, true);
});

test('nothing is put off, and an idea already reviewed in the last stretch is left alone', () => {
  assert.equal(beforeExam(at('2027-02-10', '2027-02-01'), exam, 'x').dueDay, '2027-02-10');
  assert.equal(beforeExam(at('2027-04-20', '2027-02-28'), exam, 'x').dueDay, '2027-04-20');
  assert.equal(beforeExam(at('2027-04-20', null), undefined, 'x').dueDay, '2027-04-20');
});

test('an exam entered late uses only the days that are left, and one that has passed changes nothing', () => {
  const late = { date: '2027-03-12', setOn: '2027-03-11' };
  assert.equal(beforeExam(at('2027-04-20', '2027-03-01'), late, 'x').dueDay, '2027-03-11');
  assert.equal(beforeExam(at('2027-04-20', '2027-03-01'), { ...late, setOn: addDays(late.date, 1) }, 'x').dueDay, '2027-04-20');
});
