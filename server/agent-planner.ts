import type { Presence } from '../shared/agent.js';
import type { ItemForm, ScheduleState } from '../shared/practice.js';
import type { UsualTime } from '../shared/preferences.js';
import { addDays } from '../shared/spacing.js';

/** Usual times this close together are one delivery, at the earliest of them (003 R9). */
export const MERGE_MS = 30 * 60 * 1000;
/** A usual time missed while Imprint could not deliver gets one catch-up push, only this soon after it (003 R11). */
export const CATCH_UP_MS = 3 * 60 * 60 * 1000;
/** [design: the book is silent] Offers (the week, free recall) come at a break, at most this often. */
export const OFFER_GAP_MS = 4 * 60 * 60 * 1000;

export function localMinutes(now: Date, timeZone: string): number {
  const parts = new Intl.DateTimeFormat('en-GB', { timeZone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(now);
  const value = (type: string) => Number(parts.find(part => part.type === type)?.value ?? 0);
  return value('hour') * 60 + value('minute');
}

const minutesOf = (time: string) => { const [hours, minutes] = time.split(':').map(Number); return hours * 60 + minutes; };


/** The calendar date on the learner's clock, without the 04:00 rollover the schedule uses. */
const calendarDay = (at: number, timeZone: string) => new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(at);

function wallClock(at: number, timeZone: string): number {
  const parts = new Intl.DateTimeFormat('en-US', { timeZone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }).formatToParts(at);
  const value = (type: string) => Number(parts.find(part => part.type === type)?.value ?? 0);
  return Date.UTC(value('year'), value('month') - 1, value('day'), value('hour'), value('minute'));
}

/** The instant a local clock time happens on a day. A time a clock change skips fires at the first minute after it; one that happens twice, at its first. */
export function zonedTime(day: string, minutes: number, timeZone: string): number {
  const wall = Date.parse(`${day}T00:00:00Z`) + minutes * 60_000;
  const offsets = [wall - 12 * 3_600_000, wall + 12 * 3_600_000].map(probe => wallClock(probe, timeZone) - Math.floor(probe / 60_000) * 60_000);
  const matches = offsets.map(offset => wall - offset).filter(at => wallClock(at, timeZone) === wall);
  if (matches.length) return Math.min(...matches);
  let at = wall - Math.max(...offsets);
  while (wallClock(at, timeZone) < wall) at += 60_000;
  return at;
}

/** One delivery: the usual times of these workspaces that fall within 30 minutes of each other. '' stands for ideas outside any workspace. */
export interface Slot { at: number; workspaces: string[] }

/** Usual times from two days back to today on the learner's clock, merged, so the latest slot before now is always among them. */
export function slotsAround(now: Date, timeZone: string, timings: ReadonlyMap<string, UsualTime[]>): Slot[] {
  const today = calendarDay(now.getTime(), timeZone);
  return slotsOn([addDays(today, -2), addDays(today, -1), today], timeZone, timings);
}

/** The merged delivery slots on these calendar days, in order. */
function slotsOn(days: string[], timeZone: string, timings: ReadonlyMap<string, UsualTime[]>): Slot[] {
  const times: { at: number; workspace: string }[] = [];
  for (const day of days) {
    const weekday = new Date(`${day}T00:00:00Z`).getUTCDay();
    for (const [workspace, usual] of timings) for (const time of usual)
      if (time.days.includes(weekday as UsualTime['days'][number])) times.push({ at: zonedTime(day, minutesOf(time.time), timeZone), workspace });
  }
  const slots: Slot[] = [];
  for (const time of times.sort((a, b) => a.at - b.at)) {
    const last = slots.at(-1);
    if (last && time.at - last.at <= MERGE_MS) { if (!last.workspaces.includes(time.workspace)) last.workspaces.push(time.workspace); }
    else slots.push({ at: time.at, workspaces: [time.workspace] });
  }
  return slots;
}

export interface PlanInput {
  now: Date; timeZone: string;
  presence: Presence;
  /** The usual times each workspace pushes at; workspaces that only wait as cards are left out. */
  timings: ReadonlyMap<string, UsualTime[]>;
  /** Due items in the order a review would ask them. */
  candidates: { itemId: string; workspace: string }[];
  /** The latest usual time a batch was delivered for. */
  deliveredSlotAt: number | null;
  /** When the agent last looked: a slot it already saw pass is not a missed one. */
  lastTickAt: number | null;
  /** A slot that came while the learner was busy, waiting for a break. */
  heldSlotAt: number | null;
}
export type PlanDecision =
  | { send: false; reason: 'none' | 'passed' | 'missed' | 'nothing' }
  | { send: false; reason: 'busy'; hold: number }
  | { send: true; slotAt: number; itemIds: string[]; atBreak: boolean };

/** At a usual time, everything due in the workspaces on that time, as one batch. Nothing outside usual times except one catch-up covering the times missed while Imprint could not deliver;
 * a slot that comes while the learner reads, studies or answers waits for the next break and is delivered there as a card. */
export function planCheckIn(input: PlanInput): PlanDecision {
  const now = input.now.getTime();
  const passed = slotsAround(input.now, input.timeZone, input.timings).filter(s => s.at <= now && (input.deliveredSlotAt === null || s.at > input.deliveredSlotAt));
  const slot = passed.at(-1);
  if (!slot) return { send: false, reason: 'none' };
  const held = input.heldSlotAt === slot.at;
  if (!held && input.lastTickAt !== null && input.lastTickAt >= slot.at) return { send: false, reason: 'passed' };
  if (input.presence !== 'idle') return { send: false, reason: 'busy', hold: slot.at };
  if (!held && now - slot.at > CATCH_UP_MS) return { send: false, reason: 'missed' };
  const missed = held ? [slot] : passed.filter(s => input.lastTickAt === null || s.at > input.lastTickAt);
  const workspaces = new Set(missed.flatMap(s => s.workspaces));
  const itemIds = input.candidates.filter(c => workspaces.has(c.workspace)).map(c => c.itemId);
  if (!itemIds.length) return { send: false, reason: 'nothing' };
  return { send: true, slotAt: slot.at, itemIds, atBreak: held };
}

export const areasText = (areas: string[]) => areas.length === 1 ? areas[0] : areas.length === 2 ? `${areas[0]} and ${areas[1]}` : `${areas.length} areas`;

/** Fixed, plain text: how long it takes, and the workspace names only when the learner has turned that on. */
export function checkInNotice(minutes: number, workspaces: string[] = []): { title: string; body: string } {
  const time = minutes <= 1 ? 'About 1 minute' : `About ${minutes} minutes`;
  const where = workspaces.length > 2 ? ` across ${workspaces.length} workspaces` : workspaces.length ? ` in ${workspaces.join(' and ')}` : '';
  return { title: 'Questions ready', body: `${time}${where}.` };
}

/** Forms that practise a method: these come back as a new problem of the same type rather than the one already solved (spec §6a). */
const PROCEDURAL_FORMS: ReadonlySet<ItemForm> = new Set(['problem', 'apply']);

/** Which fresh wording, if any, an idea needs before its next review; the key makes each one once.
 * Right after a single miss the same question comes back, so the learner shows the correction on what they got wrong.
 * Missed again: a new angle. A method: a new problem from the second review on. Anything else: a new angle every other review from the third. */
export function variantKey(schedule: Pick<ScheduleState, 'reviews' | 'missStreak' | 'lapses'>, form: ItemForm): string | null {
  if (schedule.missStreak >= 2) return `missed-${schedule.lapses}`;
  if (schedule.missStreak === 1 || schedule.reviews < 1) return null;
  if (PROCEDURAL_FORMS.has(form)) return `seen-${schedule.reviews}`;
  return schedule.reviews >= 2 && schedule.reviews % 2 === 0 ? `seen-${schedule.reviews}` : null;
}

/** Offers come only at a natural break and at most one round per gap. They are pinned in the app and never pushed. */
export function offerTime(input: { now: Date; presence: Presence; lastOfferAt: string | null }): boolean {
  return input.presence === 'idle' && (!input.lastOfferAt || input.now.getTime() - Date.parse(input.lastOfferAt) >= OFFER_GAP_MS);
}

/** The week in a paragraph is asked for on the learner's Friday, and still over the weekend if Friday passed without a break. */
export const weeklyDue = (day: string) => [5, 6, 0].includes(new Date(`${day}T00:00:00Z`).getUTCDay());
export const weekOf = (day: string) => addDays(day, -((new Date(`${day}T00:00:00Z`).getUTCDay() + 6) % 7));

/** [design] Until the learner picks usual times, check-ins come on this schedule: morning, midday and evening. */
export const DEFAULT_CHECKIN_CRON = '0 9,13,19 * * *';

function cronField(field: string, min: number, max: number, name: string): number[] {
  const values = new Set<number>();
  for (const part of field.split(',')) {
    const match = /^(\*|(\d+)(?:-(\d+))?)(?:\/(\d+))?$/.exec(part);
    if (!match) throw new Error(`Check-in schedule: cannot read ${name} "${part}".`);
    const from = match[1] === '*' ? min : Number(match[2]);
    const to = match[1] === '*' ? max : match[3] !== undefined ? Number(match[3]) : match[4] ? max : from;
    const step = match[4] ? Number(match[4]) : 1;
    if (from < min || to > max || from > to || step < 1) throw new Error(`Check-in schedule: ${name} "${part}" is out of range ${min}-${max}.`);
    for (let value = from; value <= to; value += step) values.add(value);
  }
  return [...values].sort((a, b) => a - b);
}

/** A five-field cron expression (minute hour * * weekday) as usual times. Day of month and month must be "*": check-ins follow the week, as usual times do. */
export function cronTimes(expression: string): UsualTime[] {
  const fields = expression.trim().split(/\s+/);
  if (fields.length !== 5) throw new Error(`Check-in schedule "${expression}" needs five fields: minute hour day-of-month month weekday.`);
  const [minute, hour, dayOfMonth, month, weekday] = fields;
  if (dayOfMonth !== '*' || month !== '*') throw new Error('Check-in schedule: day of month and month must be "*".');
  const days = [...new Set(cronField(weekday, 0, 7, 'weekday').map(d => d % 7))].sort() as UsualTime['days'];
  const pad = (n: number) => String(n).padStart(2, '0');
  return cronField(hour, 0, 23, 'hour').flatMap(h => cronField(minute, 0, 59, 'minute').map(m => ({ time: `${pad(h)}:${pad(m)}`, days })));
}

export interface ReminderInput {
  now: Date; timeZone: string;
  /** The usual times each workspace pushes at, as for planCheckIn. */
  timings: ReadonlyMap<string, UsualTime[]>;
  /** Every active idea's workspace and the schedule day it is next due. */
  due: { workspace: string; dueDay: string }[];
  /** The schedule day an instant falls on, with its rollover. */
  dayOf: (at: number) => string;
  /** Days searched after the earliest due day. */
  horizonDays?: number;
}

/** When the next check-in will come: the first usual time after now whose workspaces have an idea due by that day. Deterministic, so the operating system can be told ahead of time and wake Imprint for it. */
export function nextReminderAt(input: ReminderInput): number | null {
  const now = input.now.getTime();
  const due = input.due.filter(d => input.timings.get(d.workspace)?.length);
  if (!due.length) return null;
  const today = calendarDay(now, input.timeZone);
  // From the day before the earliest due day (its schedule day can start before midnight's rollover), two weeks cover every weekly pattern.
  const earliest = due.reduce((min, d) => d.dueDay < min ? d.dueDay : min, due[0].dueDay);
  const start = addDays(earliest, -1) > today ? addDays(earliest, -1) : today;
  const days = Array.from({ length: (input.horizonDays ?? 14) + 1 }, (_, i) => addDays(start, i));
  for (const slot of slotsOn(days, input.timeZone, input.timings)) {
    if (slot.at <= now) continue;
    const day = input.dayOf(slot.at);
    if (due.some(d => slot.workspaces.includes(d.workspace) && d.dueDay <= day)) return slot.at;
  }
  return null;
}
