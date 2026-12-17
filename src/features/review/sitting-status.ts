import type { AttemptKind, AttemptView, Grade } from '../../../shared/practice';
import { effectiveGrade } from '../../../shared/spacing';
import { localDay } from '../../app/date';
import { gradeOf, type AttemptRecord } from '../practice/practice.store';

/** unchecked: answered against Imprint's own working, so no grade until a source or a person checks it. */
export type Status = Grade | 'unreadable' | 'irrelevant' | 'unchecked' | 'pending' | 'failed';

export function statusOf(record?: AttemptRecord): Status {
  const view = record?.view;
  if (record?.error || view?.status === 'failed') return 'failed';
  if (!view || view.status === 'pending') return 'pending';
  if (view.evidence === 'unreadable' || view.evidence === 'irrelevant') return view.evidence;
  return gradeOf(view) ?? 'unchecked';
}

export const gradeWord: Record<Grade, string> = { right: 'Got it', partial: 'Partly', wrong: 'Not yet' };

export function notGradedWord(status: 'unreadable' | 'irrelevant', spokenOnly: boolean) {
  if (status === 'irrelevant') return 'Not about this question';
  return spokenOnly ? "Couldn't hear it" : "Couldn't read it";
}

/** A short word for a status, read out where only its icon is shown. */
export function statusWord(status: Status) {
  if (status === 'pending') return 'Checking';
  if (status === 'failed') return 'Not checked yet';
  if (status === 'unchecked') return "Imprint's working";
  if (status === 'unreadable' || status === 'irrelevant') return notGradedWord(status, false);
  return gradeWord[status];
}

const dayNumber = (day: string) => Date.UTC(+day.slice(0, 4), +day.slice(5, 7) - 1, +day.slice(8, 10)) / 86400000;
const span = (days: number) => days === 7 ? 'a week' : days >= 28 ? 'a month' : `${days} days`;

/** Days until the idea comes back, for scored answers only. */
function daysBack(view: AttemptView, kind: AttemptKind) {
  if (kind === 'relearn' || kind === 'weekly' || kind === 'pretest' || !view.nextDueDay || !gradeOf(view)) return null;
  return Math.max(0, dayNumber(view.nextDueDay) - dayNumber(localDay()));
}

export function whenBack(view: AttemptView, kind: AttemptKind) {
  if (kind === 'pretest') return gradeOf(view) ? 'Back once you have read it' : '';
  const days = daysBack(view, kind);
  if (days === null) return '';
  if (days === 0) return 'Back today';
  if (days === 1) return effectiveGrade(view) === 'wrong' ? 'Again tomorrow' : 'Back tomorrow';
  return 'Back in ' + span(days);
}

/** The end-of-sitting group a card belongs to; order sorts the groups. */
export function backGroup(record: AttemptRecord | undefined, kind: AttemptKind): { label: string; order: number } {
  const status = statusOf(record);
  if (status === 'pending') return { label: 'Checking', order: -2 };
  if (status === 'failed') return { label: 'Not checked yet', order: -1 };
  if (status === 'unreadable' || status === 'irrelevant' || status === 'unchecked') return { label: 'Not graded', order: 10000 };
  if (kind === 'pretest') return { label: "Once you've read it", order: 9000 };
  const days = daysBack(record!.view!, kind);
  if (days === null) return { label: 'Checked', order: 9500 };
  return { label: days === 0 ? 'Today' : days === 1 ? 'Tomorrow' : 'In ' + span(days), order: days };
}
