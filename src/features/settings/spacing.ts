import type { SchedulerName } from '../../../shared/spacing';

export const SAME_AS_GENERAL = 'general';
/** Labels only: the stored values stay 'adaptive' and 'book'. */
export const schedulerLabels: Record<SchedulerName, string> = { adaptive: 'Adaptive', book: 'Fixed' };
export const schedulers = [{ value: 'adaptive', label: schedulerLabels.adaptive }, { value: 'book', label: schedulerLabels.book }] as const;
/** Unset means the fixed steps, as on the server (shared/preferences scheduleSettingsFor). */
export const generalScheduler = (scheduler?: SchedulerName): SchedulerName => scheduler ?? 'book';

export const defaultLabel = (value: string) => `Default (${value})`;
export const gapText = (days?: number) => days ? (days === 1 ? '1 day' : `${days} days`) : 'No limit';
