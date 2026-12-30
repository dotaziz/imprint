import type { Exam, ScheduleSettings, SchedulerName, scheduleRecord } from './spacing.js';

/** 0 is Sunday, as Date.getDay counts. */
export type Weekday = 0 | 1 | 2 | 3 | 4 | 5 | 6;
export const everyDay: Weekday[] = [0, 1, 2, 3, 4, 5, 6];

/** A local clock time ("HH:MM") in the learner's current time zone, on the given days. It picks the hour on a due day, never the due day. */
export interface UsualTime { time: string; days: Weekday[] }

/** memorise is "Remember more details", understand is "Rebuild from key ideas" (007 R18-R26). */
export type LearningMode = 'memorise' | 'understand';

/** A workspace follows the general choices unless it has its own; "inApp" never pushes, its questions wait as cards. */
export interface WorkspacePreferences { times?: UsualTime[]; send?: 'times' | 'inApp'; scheduler?: SchedulerName; longestGap?: number; learningMode?: LearningMode; exam?: Exam }

/** Every schedule choice in force from `at`, so a replay can reproduce the schedule (002 R48). */
export interface ScheduleChange { at: string; workspaceId?: string; record: ReturnType<typeof scheduleRecord> }

/** Learner preferences the server acts on. */
export interface Preferences {
  /** Desktop notifications; cards in the conversation are always on. */
  notifications: boolean;
  /** Name the workspaces in a notification, which otherwise shows only the estimated minutes. */
  notificationWorkspace: boolean;
  /** Nothing is pushed until a usual time is set, here or on a workspace. */
  usualTimes: UsualTime[];
  /** Keyed by workspace id. A workspace is listed once the learner has chosen for it. */
  workspaces: Record<string, WorkspacePreferences>;
  /** Recorded on first run: learners with schedules already keep The book, new ones start on Adaptive (002 R2). */
  scheduler?: SchedulerName;
  /** Days; the longest an idea waits before it comes back (002 R24). */
  longestGap?: number;
  scheduleHistory?: ScheduleChange[];
  /** Unset is memorise. */
  learningMode?: LearningMode;
  launchAtLogin: boolean;
  /** Accessibility: allow typed answers wherever answers are captured. */
  typingAnswers: boolean;
  /** Per device: sample a frame about every 20 s while answering, for live hints. */
  watchWhileWorking: boolean;
  /** The chat tutor may search the web; structured jobs never do. */
  webSearch: boolean;
  updatedAt?: string;
}
export const defaultPreferences: Preferences = {
  notifications: true, notificationWorkspace: false, usualTimes: [], workspaces: {}, launchAtLogin: false,
  typingAnswers: false, watchWhileWorking: false, webSearch: false,
};

/** A patch clears a field with null: a workspace's own choice (back to the general one), a whole workspace, or the general longest gap. */
export type WorkspacePatch = { [K in keyof WorkspacePreferences]?: WorkspacePreferences[K] | null };
export type PreferencesPatch = Partial<Omit<Preferences, 'updatedAt' | 'scheduleHistory' | 'workspaces' | 'longestGap'>>
  & { longestGap?: number | null; workspaces?: Record<string, WorkspacePatch | null> };

export function applyPatch(current: Preferences, { workspaces, longestGap, ...patch }: PreferencesPatch): Preferences {
  const next: Preferences = { ...current, ...patch, workspaces: { ...current.workspaces } };
  if (longestGap === null) delete next.longestGap; else if (longestGap !== undefined) next.longestGap = longestGap;
  for (const [id, change] of Object.entries(workspaces ?? {})) {
    if (!change) { delete next.workspaces[id]; continue; }
    const own: Record<string, unknown> = { ...next.workspaces[id] };
    for (const [key, value] of Object.entries(change)) if (value === null) delete own[key]; else if (value !== undefined) own[key] = value;
    next.workspaces[id] = own as WorkspacePreferences;
  }
  return next;
}

/** The schedule an idea in this workspace follows: the workspace's own choice, else the general one. */
export function scheduleSettingsFor(preferences: Pick<Preferences, 'scheduler' | 'longestGap' | 'workspaces'>, workspaceId?: string): ScheduleSettings {
  const own = workspaceId ? preferences.workspaces[workspaceId] : undefined;
  const longestGap = own?.longestGap ?? preferences.longestGap;
  return { scheduler: own?.scheduler ?? preferences.scheduler ?? 'book', ...(longestGap ? { longestGap } : {}) };
}

/** The mode new questions in this workspace follow: the workspace's own choice, else the general one. */
export function learningModeFor(preferences: Pick<Preferences, 'learningMode' | 'workspaces'>, workspaceId?: string): LearningMode {
  return (workspaceId ? preferences.workspaces[workspaceId]?.learningMode : undefined) ?? preferences.learningMode ?? 'memorise';
}

/** API contract
 * GET   /api/preferences          → Preferences
 * PATCH /api/preferences PreferencesPatch → Preferences
 */
