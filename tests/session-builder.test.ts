import assert from 'node:assert/strict';
import test from 'node:test';
import type { Grade, ItemForm, PracticeAttempt, PracticeConcept, PracticeItem, ScheduleState } from '../shared/practice.js';
import {
  DEFAULT_SECONDS, RELEARN_GAP, USUAL_SITTING_MINUTES, buildSession, chooseItem, formSeconds, insertRelearn, phrasingFor, unlockedForms,
  type BuildInput,
} from '../shared/session-builder.js';
import { addDays, daysBetween, hashUnit, initialSchedule, isDue, step } from '../shared/spacing.js';

const TODAY = '2026-06-01';

function schedule(fields: Partial<ScheduleState> = {}): ScheduleState {
  return { ...initialSchedule('2026-05-01'), box: 2, dueDay: TODAY, lastDay: '2026-05-29', reviews: 3, ...fields };
}

function concept(id: string, fields: Partial<PracticeConcept> = {}): PracticeConcept {
  return {
    id, courseId: 'course', title: id, sourceKind: 'mark', sourceId: `doc-${id}`, markId: `mark-${id}`, importance: 2,
    association: false, grasped: true, status: 'active', schedule: schedule(), createdAt: '2026-05-01T10:00:00Z', ...fields,
  };
}

function item(conceptId: string, form: ItemForm = 'recall', id = `${conceptId}-${form}`): PracticeItem {
  return {
    id, conceptId, form, phrasings: [`${id} one`, `${id} two`, `${id} three`], reference: 'ref', sourceQuote: 'quote',
    citation: { label: 'p. 1', source: 'book' }, revision: 1,
  };
}

function attemptOn(entry: PracticeItem, createdAt: string, durationMs = 30_000): PracticeAttempt {
  return {
    id: `${entry.id}-${createdAt}`, itemId: entry.id, conceptId: entry.conceptId, createdAt, day: createdAt.slice(0, 10), timeZone: 'UTC',
    kind: 'scheduled', confidence: 'sure', answerText: 'x', snapshotIds: [], hintUsed: false, durationMs, requestHash: 'h',
    status: 'complete', evidence: 'readable', grade: 'right',
  };
}

function input(concepts: PracticeConcept[], fields: Partial<BuildInput> = {}): BuildInput {
  return { concepts, items: concepts.map(c => item(c.id)), recentAttempts: [], today: TODAY, minutes: 25, ...fields };
}

const range = (count: number) => Array.from({ length: count }, (_, index) => index);

test('a session fills the minute budget and leaves the rest due', () => {
  const concepts = range(60).map(i => concept(`c${i}`));
  const session = buildSession(input(concepts));
  assert.equal(session.itemIds.length, Math.floor(25 * 60 / DEFAULT_SECONDS.recall));
  assert.equal(session.dropped, 60 - session.itemIds.length);
  assert.equal(new Set(session.itemIds).size, session.itemIds.length);
  assert.deepEqual(buildSession(input(concepts, { minutes: 0 })).itemIds, []);
});

test('an item longer than the budget still gives a one-item session', () => {
  const only = concept('c1', { schedule: schedule({ box: 3 }) });
  const session = buildSession({ ...input([only]), items: [item('c1', 'problem')], minutes: 1 });
  assert.deepEqual(session.itemIds, ['c1-problem']);
});

test('suspended concepts, other courses and concepts not yet due are left out', () => {
  const concepts = [
    concept('due'), concept('suspended', { status: 'suspended', suspendReason: 'course_paused' }),
    concept('other', { courseId: 'other' }), concept('later', { schedule: schedule({ dueDay: '2026-06-02' }) }),
  ];
  assert.deepEqual(buildSession(input(concepts, { courseId: 'course' })).itemIds, ['due-recall']);
  assert.deepEqual(buildSession(input(concepts)).itemIds.sort(), ['due-recall', 'other-recall']);
});

test('priority is overdue days over interval, then lower box, then a daily shuffle', () => {
  const concepts = [
    concept('box4-late', { schedule: schedule({ box: 4, dueDay: addDays(TODAY, -15) }) }),
    concept('box1-late', { schedule: schedule({ box: 1, dueDay: addDays(TODAY, -2) }) }),
    concept('box3-today', { schedule: schedule({ box: 3 }) }),
    concept('box1-today', { schedule: schedule({ box: 1 }) }),
  ];
  const session = buildSession(input(concepts, { minutes: 2 }));
  assert.deepEqual(session.itemIds.slice(0, 2).sort(), ['box1-late-recall', 'box4-late-recall']);
  const one = buildSession(input(concepts, { minutes: 0.75 }));
  assert.deepEqual(one.itemIds, ['box1-late-recall']);
  const ties = range(40).map(i => concept(`t${i}`));
  const day = (today: string) => buildSession(input(ties, { today, minutes: 5 })).itemIds;
  assert.deepEqual(day('2026-06-03'), day('2026-06-03'));
  assert.notDeepEqual(day('2026-06-03'), day('2026-06-04'));
});

test('new material has no daily number and waits only while due reviews outlast the usual sitting', () => {
  const fresh = range(30).map(i => concept(`n${i}`, { grasped: false, schedule: initialSchedule('2026-05-31') }));
  assert.equal(buildSession(input(fresh, { minutes: 60 })).newIntroduced, 30);
  assert.equal(buildSession(input(fresh, { minutes: 10 })).newIntroduced, Math.floor(10 * 60 / DEFAULT_SECONDS.recall));

  const reviewsFor = (seconds: number) => range(Math.floor(seconds / DEFAULT_SECONDS.recall)).map(i => concept(`r${i}`));
  const usual = USUAL_SITTING_MINUTES * 60;
  const caughtUp = buildSession(input([...fresh, ...reviewsFor(usual)], { minutes: 60 }));
  assert.ok(caughtUp.newIntroduced > 0);
  assert.equal(buildSession(input([...fresh, ...reviewsFor(usual + 2 * DEFAULT_SECONDS.recall)], { minutes: 60 })).newIntroduced, 0);
  assert.ok(buildSession(input([...fresh, ...reviewsFor(usual + 2 * DEFAULT_SECONDS.recall)], { minutes: 60, usualMinutes: 45 })).newIntroduced > 0);
  const important = buildSession(input([...fresh, concept('key', { grasped: false, importance: 3, schedule: initialSchedule('2026-05-31') })], { minutes: 5 }));
  assert.equal(important.itemIds[0], 'key-recall');
});

test('concepts not yet grasped lead the session; grasped ones are interleaved', () => {
  const concepts = [concept('a'), concept('b'), concept('shaky', { grasped: false, schedule: schedule({ box: 0 }) }), concept('c')];
  assert.equal(buildSession(input(concepts)).itemIds[0], 'shaky-recall');
});

test('interleaving never puts the same type back to back when it can, and keeps related ideas near each other', () => {
  const concepts = range(12).map(i => concept(`c${i}`, {
    typeKey: i < 6 ? 'derivative' : 'integral', markId: i < 6 ? 'mark-1' : 'mark-2',
    schedule: schedule({ box: 1, dueDay: addDays(TODAY, -(12 - i)) }),
  }));
  const ids = buildSession(input(concepts, { minutes: 60 })).itemIds;
  const typeOf = (id: string) => Number(id.slice(1).split('-')[0]) < 6 ? 'd' : 'i';
  for (let i = 1; i < ids.length; i++) assert.notEqual(typeOf(ids[i]), typeOf(ids[i - 1]), ids.join(','));

  const lopsided = [...range(10).map(i => concept(`a${i}`, { typeKey: 'a', schedule: schedule({ dueDay: addDays(TODAY, -20 + i) }) })), concept('b0', { typeKey: 'b' })];
  const mixed = buildSession(input(lopsided, { minutes: 60 })).itemIds;
  assert.equal(mixed[1], 'b0-recall', 'an alternative beyond the window still breaks the run');

  const near = [
    concept('s1', { typeKey: 't1', markId: 'mark-s' }), concept('far', { typeKey: 't2', courseId: 'other' }),
    concept('s2', { typeKey: 't3', markId: 'mark-s' }),
  ];
  const order = buildSession(input(near)).itemIds;
  assert.equal(Math.abs(order.indexOf('s1-recall') - order.indexOf('s2-recall')), 1, order.join(','));
});

test('a missed item is re-asked after at least five other items, at the end if fewer remain, never straight away', () => {
  const ids = range(10).map(i => `q${i}`);
  const queue = insertRelearn(ids, 2, 'q2');
  assert.equal(queue.lastIndexOf('q2') - 2 - 1, RELEARN_GAP);
  assert.deepEqual(insertRelearn(['a', 'b', 'c'], 1, 'b'), ['a', 'b', 'c', 'b']);
  assert.deepEqual(insertRelearn(['a', 'b', 'c'], 2, 'c'), ['a', 'b', 'c']);
});

test('forms unlock with the box and items rotate, least recently asked first', () => {
  assert.deepEqual(unlockedForms(1), ['recall', 'define', 'cloze', 'classify']);
  assert.ok(unlockedForms(2).includes('explain') && !unlockedForms(2).includes('apply'));
  assert.ok(unlockedForms(3).includes('teach-back') && unlockedForms(4).includes('defend'));
  assert.ok(unlockedForms(2).includes('compare-two') && unlockedForms(2).includes('sequence') && !unlockedForms(1).includes('sequence'));

  const items = [item('c', 'recall'), item('c', 'apply'), item('c', 'define')];
  const low = concept('c', { schedule: schedule({ box: 1 }) });
  const high = concept('c', { schedule: schedule({ box: 3 }) });
  const asked = [attemptOn(items[0], '2026-05-20T10:00:00Z'), attemptOn(items[2], '2026-05-25T10:00:00Z'), attemptOn(items[1], '2026-05-26T10:00:00Z')];
  assert.equal(chooseItem(low, items, asked)?.form, 'recall');
  assert.equal(chooseItem(high, items, asked)?.form, 'recall');
  assert.equal(chooseItem(high, items, asked.slice(0, 2))?.form, 'apply');
  assert.equal(chooseItem(low, [item('c', 'essay')], [])?.form, 'essay');
  assert.equal(chooseItem(low, [item('other')], []), null);
});

test('the learning mode orders an idea\'s forms: details start with core forms, rebuild asks why and connect at least half the time from a later day', () => {
  const items = [item('c', 'recall'), item('c', 'define'), item('c', 'explain'), item('c', 'relate')];
  const young = concept('c', { schedule: schedule({ box: 1 }), createdDay: '2026-05-31' });
  assert.ok(['recall', 'define'].includes(chooseItem(young, items, [], { today: TODAY })!.form), 'details: box 1 keeps to core forms');
  assert.ok(['recall', 'define'].includes(chooseItem(young, items, [], { mode: 'memorise', today: TODAY })!.form));
  assert.ok(['explain', 'relate'].includes(chooseItem(young, items, [], { mode: 'understand', today: TODAY })!.form), 'rebuild: why and connect from the first later-day review');
  assert.ok(['recall', 'define'].includes(chooseItem({ ...young, createdDay: TODAY }, items, [], { mode: 'understand', today: TODAY })!.form), 'not on the day the idea was made');
  assert.ok(['recall', 'define'].includes(chooseItem({ ...young, schedule: schedule({ box: 1, missStreak: 1 }) }, items, [], { mode: 'understand', today: TODAY })!.form), 'a miss holds them back');

  const grown = concept('c', { schedule: schedule({ box: 2 }) });
  assert.ok(['recall', 'define'].includes(chooseItem(grown, items, [], { today: TODAY })!.form), 'details: never-asked core forms first');
  const asked: PracticeAttempt[] = [];
  for (let day = 1; day <= 8; day++) {
    const next = chooseItem(grown, items, asked, { mode: 'understand', today: TODAY })!;
    asked.push(attemptOn(next, `2026-05-${String(day + 10).padStart(2, '0')}T10:00:00Z`));
  }
  const deep = asked.filter(a => a.itemId.endsWith('explain') || a.itemId.endsWith('relate')).length;
  assert.ok(deep >= asked.length / 2, 'rebuild: at least half why and connect');
  assert.ok(deep < asked.length, 'rebuild still asks the core terms');
  assert.ok(new Set(asked.map(a => a.itemId)).size === items.length, 'every item comes round');

  const own = concept('own', { courseId: 'a', schedule: schedule({ box: 1 }), createdDay: '2026-05-01' });
  const theirs = concept('theirs', { courseId: 'b', schedule: schedule({ box: 1 }), createdDay: '2026-05-01' });
  const session = buildSession({ ...input([own, theirs]), items: ['own', 'theirs'].flatMap(id => [item(id, 'recall'), item(id, 'explain')]),
    learningMode: c => c.courseId === 'a' ? 'understand' : 'memorise' });
  assert.deepEqual([...session.itemIds].sort(), ['own-explain', 'theirs-recall'], 'each idea in its own workspace\'s mode');
});

test('phrasings rotate with each attempt on the item', () => {
  const entry = item('c');
  const prompts = range(4).map(n => phrasingFor(entry, range(n).map(i => attemptOn(entry, `2026-05-0${i + 1}T10:00:00Z`))));
  assert.deepEqual(prompts, ['c-recall one', 'c-recall two', 'c-recall three', 'c-recall one']);
});

test('form time estimates become the median of the last 20 attempts', () => {
  const entry = item('c', 'explain');
  const attempts = [...range(20).map(i => attemptOn(entry, `2026-05-${String(i + 10).padStart(2, '0')}T10:00:00Z`, (i + 1) * 1000)),
    attemptOn(entry, '2026-04-01T10:00:00Z', 999_000)];
  const seconds = formSeconds([entry], attempts);
  assert.equal(seconds.explain, 10.5);
  assert.equal(seconds.recall, DEFAULT_SECONDS.recall);
});

// Synthetic learner: deterministic outcomes from a hash, so the simulation is reproducible.
function outcome(conceptId: string, day: string, box: number, matureMiss: number): Grade {
  const roll = hashUnit('learner', conceptId, day);
  const miss = box >= 3 ? matureMiss : 0.15;
  return roll < miss ? 'wrong' : roll < miss * 1.5 ? 'partial' : 'right';
}

function practise(concepts: Map<string, PracticeConcept>, itemIds: string[], day: string, kind: PracticeAttempt['kind'] = 'scheduled', matureMiss = 0.06) {
  for (const id of itemIds) {
    const conceptId = id.replace(/-recall$/, '');
    const current = concepts.get(conceptId)!;
    const grade = outcome(conceptId, day, current.schedule.box, matureMiss);
    const attempt = { ...attemptOn(item(conceptId), `${day}T10:00:00Z`), kind, grade, coreMissing: false };
    const next = step(current.schedule, attempt, conceptId);
    concepts.set(conceptId, { ...current, schedule: next, grasped: current.grasped || grade !== 'wrong' });
  }
}

function matureLoads(matureMiss: number) {
  const start = '2026-01-01';
  const concepts = new Map(range(1000).map(i => {
    const due = addDays(start, i % 30);
    return [`m${i}`, concept(`m${i}`, { schedule: schedule({ box: 4, dueDay: due, lastDay: addDays(due, -30), reviews: 6 }) })];
  }));
  const loads: number[] = [];
  for (let d = 0; d < 120; d++) {
    const day = addDays(start, d);
    const session = buildSession(input([...concepts.values()], { today: day, minutes: 24 * 60 }));
    assert.equal(session.dropped, 0);
    loads.push(session.itemIds.length);
    practise(concepts, session.itemIds, day, 'scheduled', matureMiss);
  }
  assert.ok([...concepts.values()].every(c => daysBetween(c.schedule.lastDay!, addDays(start, 119)) <= 34), 'no concept is starved');
  const steady = loads.slice(30);
  return { mean: steady.reduce((sum, load) => sum + load, 0) / steady.length, peak: Math.max(...steady) };
}

// A miss comes back daily until a later-day right answer, so a learner who misses often pays for it in daily reviews.
test('simulation: 1,000 mature concepts cost about 33 reviews a day over 120 days', () => {
  const perfect = matureLoads(0);
  assert.ok(perfect.mean >= 31 && perfect.mean <= 36, `mean ${perfect.mean.toFixed(1)}`);
  assert.ok(perfect.peak <= 55, `peak ${perfect.peak}`);
  const realistic = matureLoads(0.06);
  assert.ok(realistic.mean <= 65, `mean ${realistic.mean.toFixed(1)}`);
  assert.ok(realistic.peak <= 95, `peak ${realistic.peak}`);
});

test('simulation: daily study with a 25-minute budget never starves a concept and drains a three-week break', () => {
  const start = '2026-01-01';
  const concepts = new Map<string, PracticeConcept>();
  const away = (d: number) => d >= 60 && d < 81;
  const overdue: number[] = [];
  let frozenDays = 0;
  for (let d = 0; d < 120; d++) {
    const day = addDays(start, d);
    if (away(d)) continue;
    if (d < 100) {
      for (let k = 0; k < 3; k++) {
        const id = `d${d}-${k}`;
        const fresh = concept(id, { schedule: initialSchedule(day), markId: `mark-${d}`, typeKey: `type-${k % 3}`, createdAt: `${day}T09:00:00Z`, grasped: false });
        concepts.set(id, fresh);
        if (k < 2) practise(concepts, [`${id}-recall`], day, 'markRecall');
      }
    }
    const session = buildSession(input([...concepts.values()], { today: day, minutes: 25 }));
    const seconds = session.itemIds.length * DEFAULT_SECONDS.recall;
    assert.ok(seconds <= 25 * 60, `day ${d}: ${seconds}s`);
    if (session.newIntroduced === 0 && [...concepts.values()].some(c => c.schedule.reviews === 0 && isDue(c.schedule, day))) frozenDays++;
    practise(concepts, session.itemIds, day);
    overdue[d] = Math.max(0, ...[...concepts.values()].filter(c => c.schedule.reviews > 0).map(c => daysBetween(c.schedule.dueDay, day)));
  }
  const all = [...concepts.values()];
  assert.ok(frozenDays > 0, 'intake froze during the backlog');
  assert.ok(all.every(c => c.schedule.reviews > 0), 'every concept was eventually practised');
  const steady = overdue.filter((_, d) => d < 60 || d >= 88);
  assert.ok(Math.max(...steady) <= 1, `overdue outside the return week: ${Math.max(...steady)}`);
  assert.ok(Math.max(...overdue.slice(81, 88)) <= 23, 'the break backlog drains within a week');
  assert.ok(all.filter(c => isDue(c.schedule, addDays(start, 119))).length <= 33);
});

test('linked ideas from other areas join an area session after its own reviews, within their share and only when due', () => {
  const own = range(3).map(i => concept(`own${i}`));
  const linked = range(20).map(i => concept(`far${i}`, { courseId: 'other' }));
  const notDue = concept('later', { courseId: 'other', schedule: schedule({ dueDay: '2026-06-09' }) });
  const fresh = concept('new', { courseId: 'other', schedule: schedule({ reviews: 0 }) });
  const unlinked = concept('stranger', { courseId: 'other' });
  const all = [...own, ...linked, notDue, fresh, unlinked];
  const session = buildSession(input(all, { courseId: 'course', minutes: 10, linked: new Set([...linked, notDue, fresh].map(c => c.id)) }));
  const ids = new Set(session.itemIds);
  assert.ok(own.every(c => ids.has(`${c.id}-recall`)));
  const far = session.itemIds.filter(id => id.startsWith('far'));
  assert.equal(far.length, Math.floor(0.25 * 10 * 60 / DEFAULT_SECONDS.recall));
  assert.ok(!ids.has('later-recall') && !ids.has('new-recall') && !ids.has('stranger-recall'));
  assert.equal(session.dropped, 0, 'linked ideas never count as dropped from this area');
  assert.deepEqual(buildSession(input(linked, { courseId: 'course', linked: new Set(linked.map(c => c.id)) })).itemIds, [], 'nothing of its own due: no session');
});
