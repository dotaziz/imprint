import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { StateStore } from '../server/state.js';
import { PracticeService, type GradingSource } from '../server/practice-service.js';
import { AgentService, type AgentOptions } from '../server/agent-service.js';
import { AgentStore } from '../server/agent-store.js';
import { cronTimes, DEFAULT_CHECKIN_CRON, checkInNotice, nextReminderAt, planCheckIn, variantKey, zonedTime, type PlanInput } from '../server/agent-planner.js';
import type { GeneratedItem, GradeResult, LibraryAI } from '../server/library-contracts.js';
import { initialSchedule, localDay } from '../shared/spacing.js';
import { defaultPreferences, everyDay, type Preferences } from '../shared/preferences.js';
import type { PracticeConcept } from '../shared/practice.js';

const zone = 'UTC';

const every = (time: string) => [{ time, days: everyDay }];
const at = (iso: string) => Date.parse(iso);

test('usual times: one batch per time, merged within 30 minutes, one catch-up after missed times, held while busy, nothing until set', () => {
  const base: PlanInput = { now: new Date('2026-12-07T08:01:00Z'), timeZone: zone, presence: 'idle',
    timings: new Map([['a', every('08:00')], ['b', every('08:20')], ['c', every('12:00')]]),
    candidates: [{ itemId: '1', workspace: 'a' }, { itemId: '2', workspace: 'b' }, { itemId: '3', workspace: 'c' }],
    deliveredSlotAt: null, lastTickAt: at('2026-12-07T07:59:00Z'), heldSlotAt: null };
  const eight = at('2026-12-07T08:00:00Z');
  assert.deepEqual(planCheckIn({ ...base, timings: new Map() }), { send: false, reason: 'none' }, 'nothing until a usual time is set');
  assert.deepEqual(planCheckIn({ ...base, timings: new Map([['a', [{ time: '08:00', days: [2] }]]]) }), { send: false, reason: 'none' }, 'a Tuesday time on a Monday');
  assert.deepEqual(planCheckIn(base), { send: true, slotAt: eight, itemIds: ['1', '2'], atBreak: false }, '08:00 and 08:20 are one batch');
  assert.deepEqual(planCheckIn({ ...base, now: new Date('2026-12-07T08:20:00Z'), deliveredSlotAt: eight }), { send: false, reason: 'none' });
  assert.deepEqual(planCheckIn({ ...base, now: new Date('2026-12-07T10:00:00Z'), lastTickAt: at('2026-12-07T09:59:00Z') }), { send: false, reason: 'passed' }, 'nothing outside usual times');
  const asleep = { ...base, lastTickAt: at('2026-12-07T07:00:00Z') };
  assert.deepEqual(planCheckIn({ ...asleep, now: new Date('2026-12-07T14:30:00Z') }), { send: true, slotAt: at('2026-12-07T12:00:00Z'), itemIds: ['1', '2', '3'], atBreak: false }, 'one catch-up for every missed time');
  assert.deepEqual(planCheckIn({ ...asleep, now: new Date('2026-12-07T15:01:00Z') }), { send: false, reason: 'missed' }, 'not over 3 hours late');
  assert.deepEqual(planCheckIn({ ...base, presence: 'reading' }), { send: false, reason: 'busy', hold: eight });
  assert.deepEqual(planCheckIn({ ...base, now: new Date('2026-12-07T11:30:00Z'), lastTickAt: at('2026-12-07T11:29:00Z'), heldSlotAt: eight }),
    { send: true, slotAt: eight, itemIds: ['1', '2'], atBreak: true }, 'held for the next break, however long the sitting');
  assert.equal(zonedTime('2026-03-29', 90, 'Europe/London'), at('2026-03-29T01:00:00Z'), 'a skipped time fires at the first minute after it');
  assert.equal(zonedTime('2026-10-25', 90, 'Europe/London'), at('2026-10-25T00:30:00Z'), 'a repeated time fires at its first');
  assert.deepEqual(checkInNotice(0), { title: 'Questions ready', body: 'About 1 minute.' });
  assert.deepEqual([['Cells'], ['Cells', 'Tides'], ['Cells', 'Tides', 'Rome']].map(names => checkInNotice(4, names).body),
    ['About 4 minutes in Cells.', 'About 4 minutes in Cells and Tides.', 'About 4 minutes across 3 workspaces.']);
});

class FakeAI implements Partial<LibraryAI> {
  generated: GeneratedItem[] = [];
  generateCalls: Parameters<LibraryAI['generateItems']>[0][] = [];
  gradeCalls: Parameters<LibraryAI['gradeBatch']>[0][] = [];
  async generateItems(input: Parameters<LibraryAI['generateItems']>[0]) { this.generateCalls.push(input); return this.generated; }
  async gradeBatch(input: Parameters<LibraryAI['gradeBatch']>[0]) {
    this.gradeCalls.push(input);
    return Object.fromEntries(input.items.map(i => [i.attemptId, { evidence: 'readable', grade: 'wrong', missing: ['ATP'], oneFix: 'Name it.', bloomLevel: 'remember', nextLevel: '', restudyQuote: '' } satisfies GradeResult]));
  }
}

const item = (title: string, quote: string, extra: Partial<GeneratedItem> = {}): GeneratedItem => ({
  conceptTitle: title, importance: 2, association: false, form: 'recall', phrasings: [`What is ${title}?`, `Explain ${title}.`], reference: `${title} is explained.`, sourceQuote: quote, selfContained: true, ...extra,
});

async function fixture(options: { start?: string; preferences?: Partial<Preferences>; sources?: GradingSource[]; agent?: Partial<AgentOptions> } = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'imprint-agent-'));
  const state = new StateStore(join(dir, 'state.sqlite'), { legacyPath: join(dir, 'legacy.json') });
  const library = state.library;
  let now = new Date(options.start ?? '2026-12-07T10:00:00Z');
  const clock = () => now;
  const ai = new FakeAI();
  const sourceCalls: { prompt: string; answer?: string }[] = [];
  const practice = new PracticeService(library, ai as unknown as LibraryAI, { clock, sources: async (_item, prompt, answer) => { sourceCalls.push({ prompt, answer }); return options.sources ?? []; } });
  let preferences: Preferences = { ...defaultPreferences, ...options.preferences };
  const agent = new AgentService(new AgentStore(state.db, state.learnerId), library, practice, ai as unknown as LibraryAI, { clock, preferences: () => preferences, timeZone: zone, ...options.agent });
  const courseId = randomUUID(), workspaceId = randomUUID(), documentId = randomUUID();
  const pages = Array.from({ length: 8 }, (_, i) => ({ page: i + 1, text: `Page ${i + 1}. ` + (i + 1 === 4 ? 'The mitochondria make ATP for the cell. ' : '') + 'Filler sentence about cells and their parts. '.repeat(12) }));
  library.update(tx => {
    tx.putCourse({ id: courseId, title: 'Biology', paused: false, createdAt: now.toISOString() });
    tx.putWorkspace({ id: workspaceId, areaId: courseId, title: 'Cells', order: 0, createdAt: now.toISOString() });
    tx.putDocument({ id: documentId, courseId, workspaceId, title: 'Cell book', filename: 'cells.pdf', format: 'pdf', fileSha256: tx.putFile(Buffer.from('pdf'), 'application/pdf'), pageCount: 8, status: 'ready', extractedPages: 8, createdAt: now.toISOString() });
    tx.putPages(documentId, pages);
  });
  const addConcept = (title: string, extra: Partial<PracticeConcept> = {}) => {
    const id = randomUUID(), itemId = randomUUID();
    library.update(tx => {
      tx.putConcept({ id, courseId, title, sourceKind: 'mark', sourceId: 'm', documentId, importance: 2, association: false, grasped: false, status: 'active',
        schedule: { ...initialSchedule(localDay(now.toISOString(), zone)), dueDay: localDay(now.toISOString(), zone) }, createdAt: now.toISOString(), createdDay: localDay(now.toISOString(), zone), ...extra });
      tx.putItem({ id: itemId, conceptId: id, form: 'recall', phrasings: [`Secret question about ${title}?`], reference: `${title} answer`, sourceQuote: 'The mitochondria make ATP for the cell.',
        citation: { label: 'Cell book · p. 4', courseId, documentId, page: 4, source: 'book' }, revision: 1 });
    });
    return { id, itemId };
  };
  const mark = (fromPage: number, toPage: number) => {
    const id = randomUUID();
    library.update(tx => tx.putMark({ id, documentId, createdAt: now.toISOString(), timeZone: zone, anchor: { kind: 'pdf', page: toPage }, section: { fromPage, toPage, offset: 0 }, kind: 'new', recall: 'ready' }));
    return id;
  };
  return { dir, state, library, practice, agent, ai, courseId, workspaceId, documentId, addConcept, mark, sourceCalls,
    advance: (ms: number) => { now = new Date(now.getTime() + ms); }, setPreferences: (change: Partial<Preferences>) => { preferences = { ...preferences, ...change }; },
    close: async () => { agent.stop(); practice.stop(); state.close(); await rm(dir, { recursive: true, force: true }); } };
}

const hours = (n: number) => n * 60 * 60 * 1000;

const minutes = (n: number) => n * 60 * 1000;

test('deliveries: one push at the usual time, never repeated; a partial answer keeps it open; its questions join the next; each one recorded', async () => {
  const receipts: [string, string][] = [];
  const f = await fixture({ start: '2026-12-07T09:59:00Z', preferences: { usualTimes: every('10:00') }, agent: { receipt: (id, text) => receipts.push([id, text]) } });
  try {
    f.addConcept('ATP'); f.addConcept('Ribosomes');
    assert.equal(await f.agent.tick(), null, 'not before the usual time');
    f.advance(minutes(1));
    const first = (await f.agent.tick())!;
    assert.deepEqual([first.itemIds.length, first.conceptIds?.length, first.workspaceIds, first.slotAt, first.channel, first.minutes],
      [2, 2, [f.workspaceId], '2026-12-07T10:00:00.000Z', 'desktop', 2]);
    assert.deepEqual(receipts, [[first.id, 'Biology · about 2 min']]);
    const [notice] = f.agent.notifications();
    assert.deepEqual([notice.title, notice.body], ['Questions ready', 'About 2 minutes.']);
    assert.doesNotMatch(JSON.stringify(notice), /Secret|Biology|Cells/);
    assert.deepEqual(f.agent.claim(notice.id), { claimed: true });
    assert.deepEqual(f.agent.notifications(), []);

    const membranes = f.addConcept('Membranes');
    f.advance(hours(3));
    assert.equal(await f.agent.tick(), null, 'nothing outside usual times');
    await f.practice.submitAttempt({ id: randomUUID(), itemId: first.itemIds[0], kind: 'scheduled', confidence: 'dont_know', hintUsed: false, durationMs: 10, timeZone: zone });
    assert.deepEqual(f.agent.current().checkIn?.answeredItemIds, [first.itemIds[0]], 'one answer does not close the batch');
    assert.ok(f.agent.opened(first.id).openedAt);

    f.advance(hours(21));
    const second = (await f.agent.tick())!;
    assert.ok(second.itemIds.includes(first.itemIds[1]) && second.itemIds.includes(membranes.itemId));
    const stored = new AgentStore(f.state.db, f.state.learnerId).checkIns().find(c => c.id === first.id)!;
    assert.deepEqual([stored.status, stored.rolledInto, stored.claimedAt !== undefined, stored.openedAt !== undefined], ['rolled', second.id, true, true]);
  } finally { await f.close(); }
});

test('deliveries: cards with notifications off, a time that falls while reading waits for the break, workspace names only behind their switch', async () => {
  const f = await fixture({ start: '2026-12-07T10:00:00Z', preferences: { usualTimes: every('10:00'), notifications: false } });
  try {
    f.addConcept('ATP');
    assert.equal((await f.agent.tick())?.channel, 'conversation');
    assert.deepEqual(f.agent.notifications(), []);
    f.setPreferences({ notifications: true, notificationWorkspace: true });
    f.advance(hours(24));
    f.agent.presence({ state: 'reading', timeZone: zone });
    assert.equal(await f.agent.tick(), null, 'never while reading');
    f.advance(minutes(40));
    f.agent.presence({ state: 'idle', timeZone: zone });
    assert.equal((await f.agent.tick())?.channel, 'conversation', 'a card at the break, no push');
    assert.deepEqual(f.agent.notifications(), []);
    f.advance(hours(23) + minutes(20));
    assert.equal((await f.agent.tick())?.channel, 'desktop');
    assert.equal(f.agent.notifications()[0].body, 'About 1 minute in Cells.');
  } finally { await f.close(); }
});

test('usual times: a workspace with ideas due is asked once, with the time it is usually read; nothing is pushed until a time is set', async () => {
  const f = await fixture({ start: '2026-12-07T10:10:00Z' });
  try {
    f.mark(1, 2);
    f.addConcept('ATP');
    assert.equal(await f.agent.tick(), null);
    assert.deepEqual(f.agent.current().timeAsks.map(a => [a.workspaceId, a.suggested]), [[f.workspaceId, '10:00']]);
    await f.agent.tick();
    assert.equal(new AgentStore(f.state.db, f.state.learnerId).timeAsks().length, 1);
    f.setPreferences({ workspaces: { [f.workspaceId]: { times: every('10:00') } } });
    assert.deepEqual(f.agent.current().timeAsks, []);
    f.advance(hours(24) - minutes(10));
    assert.equal((await f.agent.tick())?.workspaceIds?.[0], f.workspaceId);
  } finally { await f.close(); }
});

test('check-in schedule: a cron expression becomes usual times; only minute, hour and weekday may vary', () => {
  assert.deepEqual(cronTimes(DEFAULT_CHECKIN_CRON), [every('09:00')[0], every('13:00')[0], every('19:00')[0]]);
  assert.deepEqual(cronTimes('30 8-10/2 * * 1-5'), [{ time: '08:30', days: [1, 2, 3, 4, 5] }, { time: '10:30', days: [1, 2, 3, 4, 5] }]);
  assert.deepEqual(cronTimes('0 7 * * 0,7').map(t => t.days), [[0]]);
  for (const bad of ['0 9 * *', '0 9 1 * *', '0 24 * * *', '0 nine * * *']) assert.throws(() => cronTimes(bad), /Check-in schedule/, bad);
});

test('check-in schedule: with no usual times set, questions come at the fallback times; a workspace kept in Imprint still waits', async () => {
  const f = await fixture({ start: '2026-12-07T10:10:00Z', agent: { fallbackTimes: every('10:00') } });
  try {
    f.mark(1, 2);
    f.addConcept('ATP');
    assert.equal((await f.agent.tick())?.workspaceIds?.[0], f.workspaceId);
    f.setPreferences({ workspaces: { [f.workspaceId]: { send: 'inApp' } } });
    f.advance(hours(24));
    assert.equal(await f.agent.tick(), null);
  } finally { await f.close(); }
});

test('next reminder: the first usual time after now with an idea due by that day; nothing for workspaces without times', () => {
  const dayOf = (at: number) => new Date(at - 4 * 3_600_000).toISOString().slice(0, 10);
  const timings = new Map([['ws', [...every('09:00'), ...every('19:00')]], ['quiet', []]]);
  const now = new Date('2026-12-17T10:00:00Z');
  const next = (due: { workspace: string; dueDay: string }[]) => { const at = nextReminderAt({ now, timeZone: 'UTC', timings, due, dayOf }); return at === null ? null : new Date(at).toISOString(); };
  assert.equal(next([{ workspace: 'ws', dueDay: '2026-12-17' }]), '2026-12-17T19:00:00.000Z');
  assert.equal(next([{ workspace: 'ws', dueDay: '2026-12-20' }]), '2026-12-20T09:00:00.000Z');
  assert.equal(next([{ workspace: 'quiet', dueDay: '2026-12-17' }, { workspace: 'ws', dueDay: '2026-12-22' }]), '2026-12-22T09:00:00.000Z');
  assert.equal(next([{ workspace: 'quiet', dueDay: '2026-12-17' }]), null);
  assert.equal(next([]), null);
  // Before the 04:00 rollover, 01:00 on the 20th still counts as the 19th, so an idea due on the 20th waits for 01:00 on the 21st.
  const weekly = new Map([['ws', [{ time: '01:00', days: everyDay }]]]);
  assert.equal(new Date(nextReminderAt({ now, timeZone: 'UTC', timings: weekly, due: [{ workspace: 'ws', dueDay: '2026-12-20' }], dayOf })!).toISOString(), '2026-12-21T01:00:00.000Z');
});

test('next reminder: the agent reports it for the operating system, and nothing when notifications are off', async () => {
  const f = await fixture({ start: '2026-12-07T10:10:00Z', agent: { fallbackTimes: every('19:00') } });
  try {
    f.mark(1, 2);
    f.addConcept('ATP');
    assert.equal(f.agent.nextReminder().at, '2026-12-07T19:00:00.000Z');
    f.setPreferences({ notifications: false });
    assert.equal(f.agent.nextReminder().at, null);
  } finally { await f.close(); }
});

test('check-ins: email carries the open batch once, with one receipt; desktop notifications can be off', async () => {
  const receipts: [string, string][] = [];
  let away = true;
  const f = await fixture({ preferences: { notifications: false, usualTimes: every('10:00') }, agent: { awayReady: () => away, receipt: (id, text) => receipts.push([id, text]) } });
  try {
    for (const title of ['A', 'B', 'C', 'D', 'E']) f.addConcept(title);
    const checkIn = await f.agent.tick();
    assert.equal(checkIn?.itemIds.length, 5, 'an away channel is enough to plan a batch');
    assert.deepEqual(f.agent.notifications(), [], 'no desktop notification while they are off');
    assert.deepEqual(receipts, [], 'the receipt waits for the message');
    f.agent.presence({ state: 'reviewing', timeZone: zone });
    assert.equal(f.agent.awayBatch({ limit: 4 }), null, 'nothing while a review is open');
    f.agent.presence({ state: 'idle', timeZone: zone });
    const plan = f.agent.awayBatch({ limit: 4 })!;
    assert.equal(plan.checkInId, checkIn!.id);
    assert.equal(plan.area, 'Biology');
    assert.deepEqual(plan.items.map(i => i.itemId), checkIn!.itemIds.slice(0, 4));
    assert.match(plan.items[0].prompt, /Secret question/);
    f.agent.carried({ id: randomUUID(), channel: 'email', createdAt: '', day: '', area: plan.area, questions: plan.items.map((i, n) => ({ number: n + 1, ...i })), status: 'sent', threadIds: [], checkInId: plan.checkInId });
    assert.deepEqual(receipts, [[checkIn!.id, 'Biology · 4 questions by email']]);
    assert.equal(f.agent.awayBatch({ limit: 4 }), null, 'sent once');

    away = false;
    f.setPreferences({ notifications: true });
    f.advance(hours(24));
    f.addConcept('F');
    const next = await f.agent.tick();
    assert.deepEqual(receipts.at(-1), [next!.id, 'Biology · about 5 min'], 'desktop-only batches get their receipt when planned');
  } finally { await f.close(); }
});

test('pretests: asked before reading, graded for feedback only, back in the first recall after the mark', async () => {
  const f = await fixture();
  try {
    f.mark(1, 2);
    f.ai.generated = [item('ATP', 'The mitochondria make ATP for the cell.'), item('ATP', 'The mitochondria make ATP for the cell.', { phrasings: ['Duplicate?', 'Again?'] }), item('Ghost', 'Not in the book.')];
    const started = await f.agent.pretest({ workspaceId: f.workspaceId, timeZone: zone });
    assert.equal(started?.status, 'generating');
    assert.deepEqual([started?.fromPage, started?.toPage], [3, 4]);
    await f.agent.settle();
    const [ready] = f.agent.pretests(f.workspaceId);
    assert.equal(ready.status, 'ready');
    assert.equal(ready.count, 1, 'one question per idea, quote-checked');
    assert.equal(f.ai.generateCalls[0].maxConcepts, 3);
    assert.equal((await f.agent.pretest({ workspaceId: f.workspaceId, timeZone: zone }))?.id, ready.id, 'one pretest per section');

    const due = (await f.practice.overview(zone)).due;
    assert.equal(due, 0, 'pretest questions are not due before reading');
    const session = await f.practice.createSession({ id: ready.sessionId, courseId: f.courseId, timeZone: zone, kind: 'pretest' });
    assert.equal(session.kind, 'pretest');
    await assert.rejects(f.practice.createSession({ id: randomUUID(), courseId: f.courseId, timeZone: zone, kind: 'pretest' }), /Session not found/);
    const attempt = await f.practice.submitAttempt({ id: randomUUID(), itemId: session.itemIds[0], sessionId: session.id, kind: 'scheduled', confidence: 'guess', answerText: 'energy?', hintUsed: false, durationMs: 10, timeZone: zone });
    assert.equal(attempt.kind, 'pretest');
    await f.practice.settle();
    const [graded] = await f.practice.getAttempts([attempt.id]);
    assert.equal(graded.grade, 'wrong');
    assert.equal(graded.nextDueDay, undefined);
    const concept = f.library.readConcepts({ documentId: f.documentId }).find(c => c.sourceKind === 'pretest')!;
    assert.equal(concept.schedule.reviews, 0, 'the schedule did not move');
    assert.equal(concept.status, 'suspended');
    assert.deepEqual(f.agent.pretests(f.workspaceId), [], 'answered pretests leave the card');

    const markId = f.mark(3, 4);
    const extra = item('ATP', 'The mitochondria make ATP for the cell.', { existingConceptId: concept.id, phrasings: ['A newer wording?', 'Another?'] });
    await f.practice.addGeneratedItems(markId, f.courseId, f.documentId, [extra], [{ label: 'Cell book · p. 4', courseId: f.courseId, documentId: f.documentId, page: 4, source: 'book' }], { learningId: randomUUID(), chunkIds: [[]] });
    assert.equal(f.library.readItems([concept.id]).length, 2, 'the mark added a wording to the pretested idea');
    const recall = await f.practice.markSession(markId, zone);
    assert.deepEqual(recall?.itemIds, session.itemIds, 'the same question comes back');
    const adopted = f.library.readConcepts({ documentId: f.documentId }).find(c => c.id === concept.id)!;
    assert.equal(adopted.status, 'active');
    assert.equal(adopted.markId, markId);
    assert.equal(await f.agent.pretest({ workspaceId: f.workspaceId, timeZone: zone }).then(p => p?.fromPage), 5, 'the next pretest starts after the new mark');
  } finally { await f.close(); }
});

test('grading uses the learner\'s own passages, and repeated misses get a quote-checked variant', async () => {
  const passage = 'Mitochondria turn glucose into ATP through respiration.';
  const f = await fixture({ sources: [{ text: passage, fromPage: 6, toPage: 6 }] });
  try {
    const { id, itemId } = f.addConcept('ATP');
    await f.practice.submitAttempt({ id: randomUUID(), itemId, kind: 'scheduled', confidence: 'sure', answerText: 'ribosomes', hintUsed: false, durationMs: 10, timeZone: zone });
    await f.practice.settle();
    assert.deepEqual(f.ai.gradeCalls[0].items[0].sources, [{ text: passage, fromPage: 6, toPage: 6 }]);
    assert.deepEqual(f.sourceCalls[0], { prompt: 'Secret question about ATP?', answer: 'ribosomes' });

    f.ai.generated = [item('ATP', 'Something the passages never say.')];
    assert.equal(await f.practice.addVariant(id, 'missed-2'), null, 'an ungrounded variant is dropped');
    f.ai.generated = [item('ATP', passage, { phrasings: ['Where does the cell get ATP from glucose?', 'How is glucose turned into ATP?'] })];
    const variant = await f.practice.addVariant(id, 'missed-2');
    assert.equal(variant?.citation.page, 6);
    assert.equal(variant?.citation.label, 'Cell book · p. 6');
    assert.match(f.ai.generateCalls.at(-1)!.previousPrompt!, /Secret question about ATP/);
    assert.equal(await f.practice.addVariant(id, 'missed-2'), null, 'one variant per key');
    assert.equal(f.library.readItems([id]).length, 2);
  } finally { await f.close(); }
});

test('a fresh wording before the next review: a method from its second review, other forms every other review, never right after a single miss', () => {
  const s = (reviews: number, missStreak = 0, lapses = 0) => ({ reviews, missStreak, lapses });
  assert.equal(variantKey(s(0), 'problem'), null, 'the first answer is to the question as written');
  assert.equal(variantKey(s(1), 'problem'), 'seen-1');
  assert.equal(variantKey(s(1), 'apply'), 'seen-1');
  assert.equal(variantKey(s(1), 'recall'), null);
  assert.equal(variantKey(s(2), 'recall'), 'seen-2');
  assert.equal(variantKey(s(3), 'recall'), null);
  assert.equal(variantKey(s(4, 1, 1), 'problem'), null, 'the missed question comes back as it was');
  assert.equal(variantKey(s(5, 2, 2), 'recall'), 'missed-2');
});

test('variants are made ahead of the review for ideas due by tomorrow', async () => {
  const f = await fixture();
  try {
    const tomorrow = '2026-12-08';
    const procedure = f.addConcept('Respiration', { schedule: { ...initialSchedule('2026-12-01'), reviews: 1, lastDay: '2026-12-01', dueDay: tomorrow } });
    f.library.update(tx => tx.putItem({ ...f.library.readItems([procedure.id])[0], form: 'problem' }));
    f.addConcept('Missed once', { schedule: { ...initialSchedule('2026-12-01'), reviews: 3, missStreak: 1, lapses: 1, lastDay: '2026-12-06', dueDay: tomorrow } });
    f.addConcept('Far off', { schedule: { ...initialSchedule('2026-12-01'), reviews: 1, lastDay: '2026-12-01', dueDay: '2026-12-20' } });
    f.ai.generated = [item('Respiration', 'The mitochondria make ATP for the cell.', { form: 'problem' })];
    await f.agent.tick();
    await new Promise(resolve => setTimeout(resolve, 50));
    assert.equal(f.ai.generateCalls.length, 1);
    assert.equal(f.ai.generateCalls[0].existingConcepts[0].id, procedure.id);
    assert.equal(f.library.readItems([procedure.id]).length, 2);
  } finally { await f.close(); }
});

test('offers: the week on the learner\'s Friday and what you remember when a workspace\'s ideas first come back, each once, at a break', async () => {
  const f = await fixture({ start: '2026-12-12T09:00:00Z' });
  try {
    f.mark(1, 2);
    f.addConcept('Read yesterday', { createdDay: '2026-12-10', schedule: { ...initialSchedule('2026-12-10'), dueDay: '2026-12-11' } });
    f.addConcept('Read today');
    f.agent.presence({ state: 'reading', timeZone: zone });
    await f.agent.tick();
    assert.deepEqual(f.agent.current().offers, [], 'not while reading');
    f.agent.presence({ state: 'idle', timeZone: zone });
    await f.agent.tick();
    const offers = f.agent.current().offers;
    assert.deepEqual(offers.map(o => o.kind).sort(), ['recall', 'weekly']);
    assert.equal(offers.find(o => o.kind === 'recall')?.workspaceId, f.workspaceId);
    assert.deepEqual(f.agent.notifications(), [], 'offers are never pushed');

    await f.practice.freeRecall({ id: randomUUID(), courseId: f.courseId, minimumMinutes: 10 });
    assert.deepEqual(f.agent.current().offers.map(o => o.kind), ['weekly'], 'a sitting closes the recall offer');
    f.advance(hours(5));
    await f.agent.tick();
    assert.deepEqual(f.agent.current().offers.map(o => o.kind), ['weekly'], 'offered once');
    f.advance(hours(48));
    assert.deepEqual(f.agent.current().offers, [], 'the week is over');
  } finally { await f.close(); }
});
