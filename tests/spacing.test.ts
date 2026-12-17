import assert from 'node:assert/strict';
import test from 'node:test';
import type { PracticeAttempt, ScheduleState } from '../shared/practice.js';
import {
  BOX_DAYS, addDays, cueFor, daysBetween, effectiveGrade, foldAttempts, initialSchedule, isDue, jitteredInterval, localDay, scheduleRecord, schedulerFor, step,
  type ScheduleSettings,
} from '../shared/spacing.js';
import { localDay as appDay } from '../src/app/date.js';

let sequence = 0;
function attempt(day: string, fields: Partial<PracticeAttempt> = {}): PracticeAttempt {
  sequence++;
  return {
    id: `a${String(sequence).padStart(4, '0')}`, itemId: 'i1', conceptId: 'c1', createdAt: `${day}T12:00:00.${String(sequence % 1000).padStart(3, '0')}Z`,
    day, timeZone: 'UTC', kind: 'scheduled', confidence: 'sure', answerText: 'answer', snapshotIds: [], hintUsed: false, durationMs: 30_000,
    requestHash: 'h', status: 'complete', evidence: 'readable', grade: 'right', ...fields,
  };
}

function state(fields: Partial<ScheduleState>): ScheduleState {
  return { ...initialSchedule('2026-01-01'), ...fields };
}

const run = (start: ScheduleState, ...attempts: PracticeAttempt[]) => attempts.reduce((s, a) => step(s, a, 'c1'), start);

test('localDay rolls over at 04:00 local time in every time zone', () => {
  assert.equal(localDay('2026-03-10T03:59:00Z', 'UTC'), '2026-03-09');
  assert.equal(localDay('2026-03-10T04:00:00Z', 'UTC'), '2026-03-10');
  assert.equal(localDay('2026-03-10T10:59:00Z', 'America/Los_Angeles'), '2026-03-09');
  assert.equal(localDay('2026-03-10T11:00:00Z', 'America/Los_Angeles'), '2026-03-10');
  assert.equal(localDay('2026-03-09T18:59:00Z', 'Asia/Tokyo'), '2026-03-09');
  assert.equal(localDay('2026-03-09T19:00:00Z', 'Asia/Tokyo'), '2026-03-10');
  assert.equal(localDay('2026-03-09T14:00:00Z', 'Pacific/Kiritimati'), '2026-03-10');
  assert.equal(localDay('2026-03-10T15:00:00Z', 'Pacific/Pago_Pago'), '2026-03-10');
  assert.equal(localDay('2026-03-09T22:29:00Z', 'Asia/Kolkata'), '2026-03-09');
  assert.equal(localDay('2026-03-09T22:30:00Z', 'Asia/Kolkata'), '2026-03-10');
  assert.equal(localDay('2026-12-31T23:30:00Z', 'Europe/Paris'), '2026-12-31');
  assert.equal(localDay('2027-01-01T03:00:00Z', 'Europe/Paris'), '2027-01-01');
});

test('localDay uses wall-clock time across daylight-saving changes', () => {
  assert.equal(localDay('2026-03-08T07:30:00Z', 'America/New_York'), '2026-03-07');
  assert.equal(localDay('2026-03-08T08:00:00Z', 'America/New_York'), '2026-03-08');
  assert.equal(localDay('2026-11-01T07:59:00Z', 'America/New_York'), '2026-10-31');
  assert.equal(localDay('2026-11-01T09:00:00Z', 'America/New_York'), '2026-11-01');
  assert.throws(() => localDay('2026-03-08T08:00:00Z', 'Not/AZone'), RangeError);
  assert.throws(() => localDay('nonsense', 'UTC'), RangeError);
});

test('the app\'s day is the schedule\'s day in the learner\'s time zone', () => {
  const zone = process.env.TZ;
  process.env.TZ = 'Asia/Tokyo';
  try {
    assert.equal(appDay(new Date('2026-12-12T16:30:00Z')), '2026-12-12', '01:30 on the 13th in Tokyo is still the 12th');
    assert.equal(appDay(new Date('2026-12-12T19:00:00Z')), '2026-12-13');
  } finally {
    if (zone === undefined) delete process.env.TZ; else process.env.TZ = zone;
  }
});

test('day arithmetic crosses months, years and leap days', () => {
  assert.equal(addDays('2028-02-28', 1), '2028-02-29');
  assert.equal(addDays('2026-12-31', 1), '2027-01-01');
  assert.equal(addDays('2026-03-01', -1), '2026-02-28');
  assert.equal(addDays('2026-03-01', 30), '2026-03-31');
  assert.equal(daysBetween('2026-03-07', '2026-03-09'), 2);
  assert.equal(daysBetween('2026-03-09', '2026-03-07'), -2);
  assert.equal(daysBetween('2026-10-25', '2026-11-02'), 8);
});

test('a new concept starts in box 0, due the next day', () => {
  const start = initialSchedule('2026-01-01');
  assert.deepEqual({ box: start.box, dueDay: start.dueDay, reviews: start.reviews, lastDay: start.lastDay }, { box: 0, dueDay: '2026-01-02', reviews: 0, lastDay: null });
  assert.equal(isDue(start, '2026-01-01'), false);
  assert.equal(isDue(start, '2026-01-02'), true);
});

test('outcomes: right Sure/Unsure is Good; Guess or a minor detail is Hard; a clue, core missing, wrong or "Don\'t know" is Again', () => {
  assert.equal(effectiveGrade(attempt('2026-01-01')), 'right');
  assert.equal(effectiveGrade(attempt('2026-01-01', { confidence: 'unsure' })), 'right');
  assert.equal(effectiveGrade(attempt('2026-01-01', { confidence: 'guess' })), 'partial');
  assert.equal(effectiveGrade(attempt('2026-01-01', { grade: 'partial', coreMissing: false })), 'partial');
  assert.equal(effectiveGrade(attempt('2026-01-01', { grade: 'partial', coreMissing: true })), 'wrong');
  assert.equal(effectiveGrade(attempt('2026-01-01', { grade: 'partial' })), 'wrong');
  assert.equal(effectiveGrade(attempt('2026-01-01', { hintUsed: true })), 'wrong');
  assert.equal(effectiveGrade(attempt('2026-01-01', { grade: 'partial', coreMissing: false, hintUsed: true })), 'wrong');
  assert.equal(effectiveGrade(attempt('2026-01-01', { confidence: 'guess', grade: 'wrong' })), 'wrong');
  assert.equal(effectiveGrade(attempt('2026-01-01', { confidence: 'dont_know', grade: undefined, answerText: undefined })), 'wrong');
  assert.equal(effectiveGrade(attempt('2026-01-01', { evidence: 'unreadable', grade: undefined })), null);
  assert.equal(effectiveGrade(attempt('2026-01-01', { evidence: 'irrelevant', grade: 'right' })), null);
  assert.equal(effectiveGrade(attempt('2026-01-01', { status: 'pending', grade: undefined })), null);
  assert.equal(effectiveGrade(attempt('2026-01-01', { grade: 'wrong', override: { grade: 'right', reason: 'synonym', at: '2026-01-01T13:00:00Z' } })), 'right');
  assert.equal(effectiveGrade(attempt('2026-01-01', { grade: 'right', hintUsed: true, override: { grade: 'right', reason: 'x', at: 'x' } })), 'wrong');
});

test('right answers climb the ladder 1 → 3 → 7 → 7 → 30 and the monthly pile repeats', () => {
  let s = run(initialSchedule('2026-01-01'), attempt('2026-01-01', { kind: 'markRecall' }));
  assert.deepEqual([s.box, s.dueDay], [1, '2026-01-02']);
  s = run(s, attempt('2026-01-02'));
  assert.deepEqual([s.box, s.dueDay], [2, '2026-01-05']);
  s = run(s, attempt('2026-01-05'));
  assert.equal(s.box, 3);
  assert.ok(Math.abs(daysBetween('2026-01-05', s.dueDay) - BOX_DAYS[3]) <= 1);
  s = run(s, attempt(s.dueDay));
  assert.deepEqual([s.box, s.rightInBox3], [3, 1]);
  s = run(s, attempt(s.dueDay));
  assert.deepEqual([s.box, s.rightInBox3], [4, 0]);
  for (let i = 0; i < 5; i++) {
    const day = s.dueDay;
    s = run(s, attempt(day));
    assert.equal(s.box, 4);
    const gap = daysBetween(day, s.dueDay);
    assert.ok(gap >= 26 && gap <= 34, `monthly gap ${gap}`);
  }
  assert.equal(s.reviews, 10);
  assert.equal(s.lapses, 0);
});

test('a miss moves the concept one box toward more practice and never removes it', () => {
  let s = run(state({ box: 4, dueDay: '2026-02-01', lastDay: '2026-01-02', reviews: 6 }), attempt('2026-02-01', { grade: 'wrong' }));
  assert.deepEqual([s.box, s.lapses, s.missStreak, s.dueDay.length], [3, 1, 1, 10]);
  s = run(state({ box: 1, dueDay: '2026-01-02', lastDay: '2026-01-01', reviews: 1 }), attempt('2026-01-02', { grade: 'wrong' }));
  assert.deepEqual([s.box, s.dueDay], [0, '2026-01-03']);
  s = run(s, attempt('2026-01-03', { grade: 'wrong' }));
  assert.deepEqual([s.box, s.dueDay, s.lapses], [0, '2026-01-04', 2]);
  s = run(state({ box: 3, rightInBox3: 1, dueDay: '2026-01-08', lastDay: '2026-01-01', reviews: 3 }), attempt('2026-01-08', { grade: 'wrong' }));
  assert.deepEqual([s.box, s.rightInBox3], [2, 0]);
});

test('two partials demote one box; a partial at mark recall still enters box 1', () => {
  const minor = { grade: 'partial', coreMissing: false } as const;
  let s = run(state({ box: 2, dueDay: '2026-01-04', lastDay: '2026-01-01', reviews: 2 }), attempt('2026-01-04', minor));
  assert.deepEqual([s.box, s.partials, s.dueDay], [2, 1, '2026-01-07']);
  s = run(s, attempt('2026-01-07', minor));
  assert.deepEqual([s.box, s.partials, s.dueDay], [1, 0, '2026-01-08']);
  s = run(state({ box: 2, partials: 1, dueDay: '2026-01-04', lastDay: '2026-01-01', reviews: 2 }), attempt('2026-01-04'));
  assert.deepEqual([s.box, s.partials], [3, 0]);
  s = run(initialSchedule('2026-01-01'), attempt('2026-01-01', { kind: 'markRecall', ...minor }));
  assert.deepEqual([s.box, s.dueDay], [1, '2026-01-02']);
  s = run(state({ box: 0, dueDay: '2026-01-02', lastDay: '2026-01-01', reviews: 1 }), attempt('2026-01-02', minor));
  assert.deepEqual([s.box, s.dueDay], [0, '2026-01-03']);
});

test('only the first scored attempt of a local day counts', () => {
  const first = run(initialSchedule('2026-01-01'), attempt('2026-01-01', { kind: 'markRecall', grade: 'wrong' }));
  assert.equal(run(first, attempt('2026-01-01', { kind: 'relearn' })), first);
  assert.equal(run(first, attempt('2025-12-31')), first);
  const ungraded = run(initialSchedule('2026-01-01'), attempt('2026-01-01', { evidence: 'unreadable', grade: undefined }), attempt('2026-01-01', { kind: 'markRecall' }));
  assert.deepEqual([ungraded.box, ungraded.reviews], [1, 1]);
});

test('ungraded attempts leave the schedule untouched', () => {
  const s = state({ box: 2, dueDay: '2026-01-04', lastDay: '2026-01-01', reviews: 2 });
  assert.equal(run(s, attempt('2026-01-04', { evidence: 'irrelevant', grade: undefined })), s);
  assert.equal(run(s, attempt('2026-01-04', { status: 'pending', grade: undefined })), s);
});

test('an early right answer does not promote and never pulls the due day closer', () => {
  const s = state({ box: 3, dueDay: '2026-01-08', lastDay: '2026-01-01', reviews: 3 });
  const early = run(s, attempt('2026-01-03'));
  assert.deepEqual([early.box, early.dueDay, early.rightInBox3, early.reviews], [3, '2026-01-08', 0, 4]);
  const late = run(state({ box: 2, dueDay: '2026-01-04', lastDay: '2026-01-03', reviews: 2 }), attempt('2026-01-04'));
  assert.deepEqual([late.box, late.dueDay], [2, '2026-01-05']);
  const weekly = run(state({ box: 3, dueDay: '2026-01-08', lastDay: '2026-01-01', reviews: 3 }), attempt('2026-01-06', { kind: 'weekly' }));
  assert.deepEqual([weekly.box, weekly.rightInBox3, weekly.dueDay], [3, 0, '2026-01-08']);
  const dueWeekly = run(state({ box: 3, dueDay: '2026-01-08', lastDay: '2026-01-01', reviews: 3 }), attempt('2026-01-08', { kind: 'weekly' }));
  assert.equal(dueWeekly.rightInBox3, 1);
  const earlyMiss = run(s, attempt('2026-01-03', { grade: 'wrong' }));
  assert.equal(earlyMiss.box, 2);
});

test('an overdue right answer catches up to the box its gap proves, capped below monthly', () => {
  const s = state({ box: 1, dueDay: '2026-01-02', lastDay: '2026-01-01', reviews: 1 });
  assert.equal(run(s, attempt('2026-01-05')).box, 2);
  assert.equal(run(s, attempt('2026-01-11')).box, 3);
  assert.equal(run(s, attempt('2026-03-01')).box, 3);
  assert.equal(run(state({ box: 0, dueDay: '2026-01-02', lastDay: '2026-01-01', reviews: 1 }), attempt('2026-01-20')).box, 3);
});

test('jitter is deterministic, ±15%, only on intervals of a week or more, and never below a day', () => {
  assert.equal(jitteredInterval(1, 'c', 1), 1);
  assert.equal(jitteredInterval(3, 'c', 1), 3);
  const values = new Set<number>();
  for (let reviews = 0; reviews < 400; reviews++) {
    const value = jitteredInterval(30, `concept-${reviews}`, reviews);
    assert.equal(value, jitteredInterval(30, `concept-${reviews}`, reviews));
    assert.ok(value >= 26 && value <= 34, String(value));
    values.add(value);
    const week = jitteredInterval(7, `concept-${reviews}`, reviews);
    assert.ok(week >= 6 && week <= 8, String(week));
  }
  assert.ok(values.size >= 7, 'jitter spreads the monthly pile');
});

test('Again is due the next day one box down, returns daily, and continues from the dropped box on a later-day right', () => {
  let s = run(state({ box: 4, dueDay: '2026-02-01', lastDay: '2026-01-02', reviews: 6 }), attempt('2026-02-01', { grade: 'wrong' }));
  assert.deepEqual([s.box, s.dueDay], [3, '2026-02-02']);
  assert.equal(run(s, attempt('2026-02-01', { kind: 'scheduled' })), s, 'no second scored try the same day');
  s = run(s, attempt('2026-02-02', { grade: 'partial', coreMissing: false }));
  assert.deepEqual([s.box, s.dueDay, s.missStreak], [3, '2026-02-03', 1], 'a minor-detail answer does not close it');
  s = run(s, attempt('2026-02-03', { hintUsed: true }));
  assert.deepEqual([s.box, s.dueDay, s.missStreak], [2, '2026-02-04', 2], 'a clued right answer is Again');
  assert.equal(cueFor(s), 'cued');
  s = run(s, attempt('2026-02-04'));
  assert.deepEqual([s.box, s.dueDay, cueFor(s)], [2, '2026-02-05', 'free'], 'a right answer on the easier cue steps back up');
  s = run(s, attempt('2026-02-05'));
  assert.deepEqual([s.box, s.dueDay, s.missStreak], [2, '2026-02-08', 0], 'closed: three days from the dropped box');
});

test('same-sitting retries never move the schedule, even across the 04:00 rollover', () => {
  const tz = 'Europe/Paris';
  const missed = run(state({ box: 3, dueDay: '2026-01-08', lastDay: '2026-01-01', reviews: 3 }),
    attempt('2026-01-08', { grade: 'wrong', createdAt: '2026-01-09T02:58:00Z', day: localDay('2026-01-09T02:58:00Z', tz), timeZone: tz }));
  const retryAt = '2026-01-09T03:05:00Z';
  assert.equal(localDay(retryAt, tz), '2026-01-09');
  assert.equal(run(missed, attempt('2026-01-09', { kind: 'relearn', createdAt: retryAt, timeZone: tz })), missed);
});

test('folding the log is order-independent and replays overrides', () => {
  const log = [
    attempt('2026-01-01', { kind: 'markRecall' }),
    attempt('2026-01-02', { grade: 'wrong' }),
    attempt('2026-01-03'),
    attempt('2026-01-04'),
    attempt('2026-01-07', { conceptId: 'other' }),
  ];
  const forward = foldAttempts(log, '2026-01-01', 'c1');
  assert.deepEqual(foldAttempts([...log].reverse(), '2026-01-01', 'c1'), forward);
  assert.deepEqual([forward.box, forward.lapses, forward.reviews], [2, 1, 4]);
  const overridden = log.map((a, index) => index === 1 ? { ...a, override: { grade: 'right' as const, reason: 'synonym', at: '2026-01-02T13:00:00Z' } } : a);
  const replayed = foldAttempts(overridden, '2026-01-01', 'c1');
  assert.deepEqual([replayed.box, replayed.lapses, replayed.reviews], [2, 0, 4]);
  assert.deepEqual(foldAttempts([], '2026-01-01', 'c1'), initialSchedule('2026-01-01'));
});

const ADAPTIVE: ScheduleSettings = { scheduler: 'adaptive' };
const adapt = (start: ScheduleState, ...attempts: PracticeAttempt[]) => attempts.reduce((s, a) => step(s, a, 'c1', ADAPTIVE), start);

test('Adaptive works in whole local days: Good and Hard follow the model, Again is tomorrow, early never moves later', () => {
  const fresh = initialSchedule('2026-01-01');
  const good = adapt(fresh, attempt('2026-01-01', { createdAt: '2026-01-01T23:50:00Z' }));
  assert.deepEqual(adapt(fresh, attempt('2026-01-01', { createdAt: '2026-01-01T05:00:00Z' })), good, 'time of day never matters');
  assert.equal(good.dueDay, '2026-01-04');
  assert.equal(adapt(fresh, attempt('2026-01-01', { confidence: 'guess' })).dueDay, '2026-01-03');
  assert.equal(adapt(fresh, attempt('2026-01-01', { kind: 'markRecall' })).dueDay, '2026-01-02');
  const longer = adapt(good, attempt('2026-01-04'));
  assert.ok(daysBetween('2026-01-04', longer.dueDay) > 3, longer.dueDay);
  assert.equal(adapt(good, attempt('2026-01-02', { kind: 'early' })).dueDay, '2026-01-04');
  const missed = adapt(longer, attempt(longer.dueDay, { grade: 'wrong' }));
  assert.equal(missed.dueDay, addDays(longer.dueDay, 1));
  assert.equal(adapt(missed, attempt(longer.dueDay, { kind: 'relearn' })), missed);
  const closed = adapt(missed, attempt(missed.dueDay));
  assert.equal(closed.missStreak, 0);
  assert.ok(daysBetween(missed.dueDay, closed.dueDay) < daysBetween('2026-01-04', longer.dueDay), 'continues from the post-miss estimate');
  const capped = [attempt('2026-01-01'), attempt('2026-01-04'), attempt('2026-01-20')].reduce((s, a) => step(s, a, 'c1', { scheduler: 'adaptive', longestGap: 5 }), fresh);
  assert.equal(daysBetween('2026-01-20', capped.dueDay), 5);
  const book = foldAttempts([attempt('2026-01-01', { kind: 'markRecall' }), attempt('2026-01-02'), attempt('2026-01-05'), attempt('2026-01-12'), attempt('2026-01-19')], '2026-01-01', 'c1', { scheduler: 'book', longestGap: 10 });
  assert.equal(book.box, 4);
  assert.ok(daysBetween('2026-01-19', book.dueDay) <= 10);
});

test('replaying a history gives the same schedule every time and through a switch of schedules', () => {
  const log = [
    attempt('2026-01-01', { kind: 'markRecall' }), attempt('2026-01-02', { confidence: 'guess' }), attempt('2026-01-04'),
    attempt('2026-01-12', { grade: 'wrong' }), attempt('2026-01-12', { kind: 'relearn' }), attempt('2026-01-13'), attempt('2026-01-20', { kind: 'weekly' }),
  ];
  const adaptive = foldAttempts(log, '2026-01-01', 'c1', ADAPTIVE);
  assert.deepEqual(foldAttempts([...log].reverse(), '2026-01-01', 'c1', ADAPTIVE), adaptive);
  const book = foldAttempts(log, '2026-01-01', 'c1');
  assert.deepEqual(foldAttempts(log, '2026-01-01', 'c1', { scheduler: 'book' }), book);
  assert.equal(adaptive.scheduler, 'adaptive');
  assert.deepEqual(scheduleRecord(ADAPTIVE), scheduleRecord(ADAPTIVE));
});

test('learners who already have schedules stay on The book until they choose; new learners start on Adaptive', () => {
  assert.equal(schedulerFor(undefined, true), 'book');
  assert.equal(schedulerFor(undefined, false), 'adaptive');
  assert.equal(schedulerFor('adaptive', true), 'adaptive');
  assert.equal(schedulerFor('book', false), 'book');
  const kept = foldAttempts([attempt('2026-01-01', { kind: 'markRecall' }), attempt('2026-01-02')], '2026-01-01', 'c1');
  assert.deepEqual(Object.keys(kept).sort(), Object.keys(initialSchedule('2026-01-01')).sort(), 'a book schedule keeps its stored shape');
});
