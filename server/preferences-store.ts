import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import { applyPatch, defaultPreferences, scheduleSettingsFor, type Preferences } from '../shared/preferences.js';
import { scheduleRecord, schedulerFor } from '../shared/spacing.js';

const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);
const usualTimes = z.array(z.object({
  time,
  days: z.array(z.union([z.literal(0), z.literal(1), z.literal(2), z.literal(3), z.literal(4), z.literal(5), z.literal(6)])).min(1).max(7)
    .transform(days => [...new Set(days)].sort()),
}).strict()).max(12);
const longestGap = z.number().int().min(1).max(3650);
const scheduler = z.enum(['book', 'adaptive']);
const send = z.enum(['times', 'inApp']);
const learningMode = z.enum(['memorise', 'understand']);
const exam = z.object({ date: z.iso.date(), setOn: z.iso.date() }).strict();
const workspace = z.object({ times: usualTimes, send, scheduler, longestGap, learningMode, exam }).partial().strict();
const workspacePatch = z.object({ times: usualTimes.nullable(), send: send.nullable(), scheduler: scheduler.nullable(), longestGap: longestGap.nullable(), learningMode: learningMode.nullable(), exam: exam.nullable() }).partial().strict();

const fields = {
  notifications: z.boolean(),
  notificationWorkspace: z.boolean(),
  usualTimes,
  workspaces: z.record(z.string().min(1).max(200), workspace),
  scheduler,
  longestGap,
  learningMode,
  launchAtLogin: z.boolean(),
  typingAnswers: z.boolean(),
  watchWhileWorking: z.boolean(),
  webSearch: z.boolean(),
};
export const preferencesPatchSchema = z.object({ ...fields, workspaces: z.record(z.string().min(1).max(200), workspacePatch.nullable()), longestGap: longestGap.nullable() }).partial().strict();

/** Stored preferences keep only fields that are still valid; anything retired (quiet hours, the daily cap) or malformed falls back to its default. */
function migrate(stored: Record<string, unknown>): Preferences {
  const preferences: Record<string, unknown> = { ...defaultPreferences };
  for (const [key, schema] of Object.entries(fields)) {
    const parsed = schema.safeParse(stored[key]);
    if (parsed.success) preferences[key] = parsed.data;
  }
  if (typeof stored.updatedAt === 'string') preferences.updatedAt = stored.updatedAt;
  if (Array.isArray(stored.scheduleHistory)) preferences.scheduleHistory = stored.scheduleHistory;
  return preferences as unknown as Preferences;
}

export class PreferencesStore {
  /** Called after a change is saved, with what was in force before it. */
  onChange?: (before: Preferences, after: Preferences) => unknown;
  /** hasSchedules: whether the learner already has ideas on a schedule, to record the scheduler on first run. */
  constructor(private readonly db: DatabaseSync, private readonly learnerId: string, private readonly hasSchedules?: () => boolean) {
    db.exec('CREATE TABLE IF NOT EXISTS preferences (learner_id TEXT PRIMARY KEY, payload TEXT NOT NULL)');
  }

  read(): Preferences {
    const row = this.db.prepare('SELECT payload FROM preferences WHERE learner_id = ?').get(this.learnerId) as { payload: string } | undefined;
    const preferences = migrate(row ? JSON.parse(row.payload) : {});
    if (preferences.scheduler || !this.hasSchedules) return preferences;
    return this.write(preferences, { ...preferences, scheduler: schedulerFor(undefined, this.hasSchedules()) });
  }

  update(raw: unknown): Preferences {
    const current = this.read();
    const next = this.write(current, { ...applyPatch(current, preferencesPatchSchema.parse(raw)), updatedAt: new Date().toISOString() });
    this.onChange?.(current, next);
    return next;
  }

  forgetWorkspace(workspaceId: string) {
    if (workspaceId in this.read().workspaces) this.update({ workspaces: { [workspaceId]: null } });
  }

  /** Records the schedule settings whenever the scheduler, the longest gap or a workspace's longest gap changes. */
  private write(before: Preferences, next: Preferences): Preferences {
    const at = new Date().toISOString(), history = [...(before.scheduleHistory ?? [])];
    const record = (workspaceId?: string) => scheduleRecord(scheduleSettingsFor(next, workspaceId));
    if (next.scheduler && (next.scheduler !== before.scheduler || next.longestGap !== before.longestGap || !history.length)) history.push({ at, record: record() });
    for (const id of new Set([...Object.keys(before.workspaces), ...Object.keys(next.workspaces)])) {
      const was = before.workspaces[id], now = next.workspaces[id];
      if (next.scheduler && (was?.scheduler !== now?.scheduler || was?.longestGap !== now?.longestGap)) history.push({ at, workspaceId: id, record: record(id) });
    }
    const saved: Preferences = { ...next, ...(history.length ? { scheduleHistory: history } : {}) };
    this.db.prepare(`INSERT INTO preferences (learner_id, payload) VALUES (?, ?)
      ON CONFLICT (learner_id) DO UPDATE SET payload = excluded.payload`).run(this.learnerId, JSON.stringify(saved));
    return saved;
  }
}
