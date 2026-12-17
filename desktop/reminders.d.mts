export interface ReminderPlan { at: string; command: string[]; env?: Record<string, string> }

export const MARKER: string;
export const LAUNCHD_LABEL: string;
export const WINDOWS_TASK: string;
export function wallClock(at: string): { year: number; month: number; day: number; hour: number; minute: number };
export function systemdUnits(plan: ReminderPlan): { service: string; timer: string };
export function crontabLine(plan: ReminderPlan): string;
export function withCrontabLine(current: string, line: string | null): string;
export function launchdPlist(plan: ReminderPlan): string;
export function windowsScript(plan: Omit<ReminderPlan, 'env'>): string;
export function windowsRemoveScript(): string;
export function applyReminder(at: string | null, options: { command: string[]; env?: Record<string, string>; platform?: string }): Promise<string>;
export function followReminders(origin: string, options: { command: string[]; env: Record<string, string>; statePath: string }): ReturnType<typeof setInterval>;
