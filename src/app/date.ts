import { localDay as scheduleDay } from '../../shared/spacing';

export function formatDate(value: string) {
  return new Date(value).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
}
/** The learner's day as the schedule counts it: their own time zone, rolling over at 04:00. */
export function localDay(now = new Date()) {
  return scheduleDay(now.toISOString(), Intl.DateTimeFormat().resolvedOptions().timeZone);
}
