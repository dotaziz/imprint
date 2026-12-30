import { FSRSVersion, Rating, State, createEmptyCard, default_w, fsrs, type FSRS } from 'ts-fsrs';
import type { Cue, Grade, PracticeAttempt, ScheduleState } from './practice.js';

type Box = ScheduleState['box'];
export type SchedulerName = 'book' | 'adaptive';
/** The schedule choice and longest gap in days (002 R2, R24); both are inputs to every replay. */
export interface ScheduleSettings { scheduler: SchedulerName; longestGap?: number; exam?: Exam; }
/** Local days: when the exam is, and when the learner entered it. */
export interface Exam { date: string; setOn: string }
// [design] Everything in the exam's workspace comes back once in the two weeks before it.
export const EXAM_WINDOW_DAYS = 14;
export const THE_BOOK: ScheduleSettings = { scheduler: 'book' };
/** Adaptive's memory estimate after its last update, on a whole local day. */
export interface Memory { stability: number; difficulty: number; day: string; }
export type Schedule = ScheduleState & { scheduler?: 'adaptive'; memory?: Memory };

export const SCHEDULER_VERSION = 2;
// Leitner's four boxes (L1829-1830) on the book's ladder: a day or so, several days (3 is [design]), a week, monthly (L5663-5666).
export const BOX_DAYS = { 1: 1, 2: 3, 3: 7, 4: 30 } as const;
// Box 0 is relearned in session, then comes back "within a day or so" (L5651-5653, L5663); at least a day between sessions (L1823-1825).
export const LEARNING_DAYS = 1;
// [design] The learner's day rolls over at 04:00 local time, so late-night study counts as the same day.
export const DAY_ROLLOVER_HOUR = 4;
// [design] A right answer before half the interval has elapsed is an early review and does not promote.
export const EARLY_FRACTION = 0.5;
// [design] Two partials in a row demote one box, as a miss does (L1836).
export const PARTIALS_TO_DEMOTE = 2;
// Don't stop after a couple of correct answers before the monthly pile (L5668-5674); 2 is [design].
export const RIGHTS_FOR_MONTHLY = 2;
// [design] ±15% jitter, only on intervals of a week or more, never below one day (L1823-1825).
export const JITTER_FRACTION = 0.15;
export const JITTER_MIN_INTERVAL = 7;
// Harder recall helps "provided that you succeed" (L1297, L2788-2795): after 2 misses in a row the cue steps down (§5.6, 2 is [design]).
// A right answer on a stepped-down cue steps it back up one level; only a right answer on the free cue closes the miss (001 R40).
export const MISSES_FOR_CUED = 2;
export const MISSES_FOR_CLOZE = 3;
// Adaptive is FSRS-6 on whole local days: no same-day learning steps and no fuzz, so a replay is exact (002 R10, R48).
export const ADAPTIVE = { model: 'FSRS-6', package: `ts-fsrs ${FSRSVersion}`, retention: 0.9, weights: default_w, maximumInterval: 36_500 } as const;

const DAY_MS = 86_400_000;
const formatters = new Map<string, Intl.DateTimeFormat>();

function formatter(timeZone: string) {
  let format = formatters.get(timeZone);
  if (!format) {
    format = new Intl.DateTimeFormat('en-US', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23' });
    formatters.set(timeZone, format);
  }
  return format;
}

export function localDay(iso: string, timeZone: string): string {
  const instant = new Date(iso);
  if (Number.isNaN(instant.getTime())) throw new RangeError(`Invalid timestamp: ${iso}`);
  const parts = Object.fromEntries(formatter(timeZone).formatToParts(instant).map(part => [part.type, part.value]));
  const day = `${parts.year}-${parts.month}-${parts.day}`;
  return Number(parts.hour) < DAY_ROLLOVER_HOUR ? addDays(day, -1) : day;
}

function dayMs(day: string) {
  const ms = Date.parse(`${day}T00:00:00Z`);
  if (Number.isNaN(ms)) throw new RangeError(`Invalid day: ${day}`);
  return ms;
}

export function addDays(day: string, days: number): string {
  return new Date(dayMs(day) + days * DAY_MS).toISOString().slice(0, 10);
}

export function daysBetween(from: string, to: string): number {
  return Math.round((dayMs(to) - dayMs(from)) / DAY_MS);
}

/** Deterministic value in [0, 1) from FNV-1a over the parts; used for jitter and tie-breaks. */
export function hashUnit(...parts: (string | number)[]): number {
  let hash = 0x811c9dc5;
  for (const char of parts.join('\u0000')) {
    hash ^= char.codePointAt(0)!;
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0) / 0x1_0000_0000;
}

/**
 * An idea that would next come back on the exam day or later comes back before it instead, unless it was already reviewed in the last stretch.
 * The days are spread by idea, so they do not all land at once. Nothing is ever put off.
 */
export function beforeExam<T extends Pick<ScheduleState, 'dueDay' | 'lastDay'>>(schedule: T, exam: Exam | undefined, conceptId: string): T {
  if (!exam || schedule.dueDay < exam.date) return schedule;
  const window = addDays(exam.date, -EXAM_WINDOW_DAYS), from = window > exam.setOn ? window : exam.setOn;
  if (schedule.lastDay && schedule.lastDay >= from) return schedule;
  const days = daysBetween(from, exam.date);
  return days < 1 ? schedule : { ...schedule, dueDay: addDays(from, Math.floor(hashUnit(conceptId, exam.date) * days)) };
}

export function intervalDays(box: Box): number {
  return box === 0 ? LEARNING_DAYS : BOX_DAYS[box];
}

/** Learners who already have schedules stay on The book until they choose; new learners start on Adaptive (002 R2). */
export function schedulerFor(chosen: SchedulerName | undefined, hasSchedules: boolean): SchedulerName {
  return chosen ?? (hasSchedules ? 'book' : 'adaptive');
}

/** What a replay needs to reproduce a schedule (002 R48). */
export function scheduleRecord(settings: ScheduleSettings) {
  const common = { scheduler: settings.scheduler, version: SCHEDULER_VERSION, dayRollover: DAY_ROLLOVER_HOUR, longestGap: settings.longestGap ?? null };
  return settings.scheduler === 'adaptive'
    ? { ...common, model: ADAPTIVE.model, package: ADAPTIVE.package, retention: ADAPTIVE.retention, weights: [...ADAPTIVE.weights], fuzz: false }
    : { ...common, boxDays: BOX_DAYS, jitter: JITTER_FRACTION };
}

/** Under The book a lower longest gap shortens the last box and clamps the others; a higher one stretches only the last box (002 R26). */
function bookInterval(box: Box, conceptId: string, reviews: number, longestGap?: number): number {
  const gap = longestGap === undefined ? Infinity : Math.max(1, Math.floor(longestGap));
  const base = box === 4 && Number.isFinite(gap) ? gap : Math.min(intervalDays(box), gap);
  return Math.min(jitteredInterval(base, conceptId, reviews), gap);
}

const schedulers = new Map<number, FSRS>();
function adaptiveScheduler(longestGap?: number): FSRS {
  const maximum = longestGap === undefined ? ADAPTIVE.maximumInterval : Math.max(1, Math.floor(longestGap));
  let scheduler = schedulers.get(maximum);
  if (!scheduler) {
    scheduler = fsrs({ request_retention: ADAPTIVE.retention, w: ADAPTIVE.weights, maximum_interval: maximum, enable_fuzz: false, enable_short_term: false });
    schedulers.set(maximum, scheduler);
  }
  return scheduler;
}

const dayDate = (day: string) => new Date(`${day}T00:00:00Z`);

function recall(memory: Memory | undefined, day: string, rating: typeof Rating.Again | typeof Rating.Hard | typeof Rating.Good, settings: ScheduleSettings) {
  const now = dayDate(day);
  const card = memory
    ? { due: now, stability: memory.stability, difficulty: memory.difficulty, scheduled_days: 0, learning_steps: 0, reps: 1, lapses: 0, state: State.Review, last_review: dayDate(memory.day) }
    : createEmptyCard(now);
  const { card: after } = adaptiveScheduler(settings.longestGap).next(card, now, rating);
  return { memory: { stability: after.stability, difficulty: after.difficulty, day }, days: Math.max(1, after.scheduled_days) };
}

/** The book's bookkeeping (boxes, misses, cues) stays as the evidence that unlocks forms; Adaptive owns the due day and the memory estimate. */
function adaptive(book: Schedule, state: Schedule, attempt: PracticeAttempt, grade: Grade, settings: ScheduleSettings): Schedule {
  const next: Schedule = { ...book, scheduler: 'adaptive' };
  if (grade !== 'wrong' && state.missStreak > 0 && book.missStreak > 0) return next;
  const rating = grade === 'wrong' ? Rating.Again : grade === 'partial' ? Rating.Hard : Rating.Good;
  const { memory, days } = recall(state.memory, attempt.day, rating, settings);
  next.memory = memory;
  if (grade === 'wrong' || attempt.kind === 'markRecall') return next;
  const due = addDays(attempt.day, days);
  const early = state.missStreak === 0 && state.reviews > 0 && attempt.day < state.dueDay;
  next.dueDay = early && state.dueDay < due ? state.dueDay : due;
  return next;
}

export function jitteredInterval(interval: number, conceptId: string, reviews: number): number {
  if (interval < JITTER_MIN_INTERVAL) return interval;
  const offset = Math.round((hashUnit(conceptId, reviews) * 2 - 1) * JITTER_FRACTION * interval);
  return Math.max(1, interval + offset);
}

export function initialSchedule(day: string): ScheduleState {
  return { box: 0, dueDay: addDays(day, LEARNING_DAYS), lastDay: null, rightInBox3: 0, partials: 0, lapses: 0, reviews: 0, missStreak: 0, schedulerVersion: SCHEDULER_VERSION };
}

export function cueFor(state: ScheduleState): Cue {
  if (state.missStreak >= MISSES_FOR_CLOZE) return 'cloze';
  return state.missStreak >= MISSES_FOR_CUED ? 'cued' : 'free';
}

/** The checked correctness, override first; "Don't know" is a miss (L5852-5866). Null when nothing can be scored. */
function correctness(attempt: PracticeAttempt): Grade | null {
  const graded = attempt.status === 'complete' && (attempt.evidence ?? 'readable') === 'readable' ? attempt.grade ?? null : null;
  return attempt.override?.grade ?? (attempt.confidence === 'dont_know' ? 'wrong' : graded);
}

/** The outcome as the schedule reads it (001 R20, 002 R6): right = Good, partial = Hard, wrong = Again.
 * Any clue turns the answer into Again; a guessed right answer and a missing minor detail are Hard. */
export function effectiveGrade(attempt: PracticeAttempt): Grade | null {
  const grade = correctness(attempt);
  if (!grade) return null;
  if (attempt.hintUsed || grade === 'wrong') return 'wrong';
  if (grade === 'partial') return attempt.coreMissing === false ? 'partial' : 'wrong';
  return attempt.confidence === 'guess' ? 'partial' : 'right';
}

function largestBoxWithin(elapsed: number): Box {
  return ([4, 3, 2, 1] as const).find(box => BOX_DAYS[box] <= elapsed) ?? 0;
}

function isEarly(state: ScheduleState, attempt: PracticeAttempt, elapsed: number) {
  if (state.box === 0) return false;
  if (elapsed < EARLY_FRACTION * intervalDays(state.box)) return true;
  return (attempt.kind === 'early' || attempt.kind === 'weekly') && attempt.day < state.dueDay;
}

/** A miss leaves the idea stuck (missStreak > 0): due the next local day, one box down, until a later-day right answer on the free cue (002 R19-R21). */
export function step(state: Schedule, attempt: PracticeAttempt, conceptId: string, settings: ScheduleSettings = THE_BOOK): Schedule {
  if (attempt.kind === 'pretest' || attempt.kind === 'relearn') return state;
  const grade = effectiveGrade(attempt);
  // Retrieval from short-term memory doesn't count: only the first scored attempt per local day moves the schedule (L2549-2553).
  if (!grade || (state.lastDay && state.reviews > 0 && attempt.day <= state.lastDay)) return state;
  const book = bookStep(state, attempt, conceptId, grade, settings);
  return settings.scheduler === 'adaptive' ? adaptive(book, state, attempt, grade, settings) : book;
}

function bookStep(state: Schedule, attempt: PracticeAttempt, conceptId: string, grade: Grade, settings: ScheduleSettings): Schedule {
  const elapsed = Math.max(0, daysBetween(state.lastDay ?? attempt.day, attempt.day));
  const next: Schedule = { ...state, reviews: state.reviews + 1, lastDay: attempt.day, schedulerVersion: SCHEDULER_VERSION };
  const tomorrow = addDays(attempt.day, 1);

  if (grade === 'wrong') {
    return { ...next, box: Math.max(state.box - 1, 0) as Box, dueDay: tomorrow, rightInBox3: 0, partials: 0, lapses: state.lapses + 1, missStreak: state.missStreak + 1 };
  }
  if (state.missStreak > 0) {
    if (correctness(attempt) !== 'right') return { ...next, dueDay: tomorrow };
    const cue = cueFor(state);
    if (cue !== 'free') return { ...next, dueDay: tomorrow, missStreak: cue === 'cloze' ? MISSES_FOR_CUED : MISSES_FOR_CUED - 1 };
    Object.assign(next, { box: Math.max(state.box, 1), missStreak: 0, partials: 0 });
  } else if (grade === 'partial') {
    next.partials = state.partials + 1;
    if (next.partials >= PARTIALS_TO_DEMOTE) Object.assign(next, { box: Math.max(state.box - 1, 0), partials: 0 });
    if (next.box === 0 && attempt.kind === 'markRecall') next.box = 1;
  } else {
    next.partials = 0;
    if (isEarly(state, attempt, elapsed)) {
      next.dueDay = state.dueDay > tomorrow ? state.dueDay : tomorrow;
      return next;
    }
    if (state.box >= 3) {
      next.rightInBox3 = state.rightInBox3 + (state.box === 3 ? 1 : 0);
      next.box = state.box === 4 || next.rightInBox3 >= RIGHTS_FOR_MONTHLY ? 4 : 3;
      if (next.box === 4) next.rightInBox3 = 0;
    } else {
      // Overdue catch-up [design]: a right answer after a long gap proves the longer interval, capped below monthly.
      next.box = Math.min(Math.max(state.box + 1, largestBoxWithin(elapsed)), 3) as Box;
    }
  }
  next.dueDay = addDays(attempt.day, bookInterval(next.box, conceptId, next.reviews, settings.longestGap));
  return next;
}

/** The schedule is a fold over the append-only attempt log; replaying it after an override or edit rebuilds the cache. */
export function foldAttempts(attempts: PracticeAttempt[], firstDay: string, conceptId: string, settings: ScheduleSettings = THE_BOOK): Schedule {
  return attempts
    .filter(attempt => attempt.conceptId === conceptId)
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id))
    .reduce<Schedule>((state, attempt) => step(state, attempt, conceptId, settings), initialSchedule(firstDay));
}

export function isDue(state: ScheduleState, today: string): boolean {
  return state.dueDay <= today;
}
