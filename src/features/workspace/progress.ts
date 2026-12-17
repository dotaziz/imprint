import { computed, effect, signal, untracked, type Signal } from '@angular/core';
import type { LibraryDocument, LibraryMark } from '../../../shared/library';
import { errorText } from '../../lib/api';
import { practiceApi } from '../practice/practice-api';

const count = new Intl.NumberFormat();
const shortDate = new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short' });

export type Progress = { value: number | null; max: number; text: string; started: boolean };

const markPage = ({ anchor }: LibraryMark) => anchor.kind === 'epub' ? undefined : anchor.page;

function latestMark(marks: LibraryMark[] | undefined) {
  return marks?.reduce<LibraryMark | undefined>((latest, mark) => !latest || mark.createdAt > latest.createdAt ? mark : latest, undefined);
}

/** How far through a resource the learner is: the page they were last on, or for a book without pages the share read by their last stop. */
export function readingProgress(document: LibraryDocument, marks?: LibraryMark[]): Progress {
  const last = latestMark(marks);
  if (document.format === 'epub') {
    const fraction = last?.anchor.kind === 'epub' ? last.anchor.fraction : undefined;
    if (fraction !== undefined) return { value: Math.round(fraction * 100), max: 100, text: Math.round(fraction * 100) + '% read', started: true };
    return { value: document.position ? null : 0, max: 100, text: document.position ? 'Started' : 'Not started', started: !!document.position };
  }
  const page = document.position?.page ?? (last && markPage(last));
  const total = document.pageCount;
  if (!page || page <= 1) return { value: 0, max: total || 1, text: total ? `${count.format(total)} pages` : 'Not started', started: !!document.position || !!last };
  return { value: page, max: total || page, text: total ? `p. ${count.format(page)} of ${count.format(total)}` : `p. ${count.format(page)}`, started: true };
}

export function lastOpened(document: LibraryDocument, marks?: LibraryMark[]) {
  const stop = latestMark(marks)?.createdAt ?? '';
  const read = document.position?.updatedAt ?? '';
  return stop > read ? stop : read;
}

export function dayLabel(iso: string) {
  if (!iso) return '';
  const then = new Date(iso), today = new Date();
  const days = Math.round((new Date(today.toDateString()).getTime() - new Date(then.toDateString()).getTime()) / 86_400_000);
  return days === 0 ? 'Today' : days === 1 ? 'Yesterday' : shortDate.format(then);
}

export const sectionsRead = (marks?: LibraryMark[]) => marks?.filter(mark => mark.kind === 'new').length ?? 0;

export const coverUrl = (document: LibraryDocument) => document.format === 'pdf' || document.format === 'epub'
  ? `/api/library/documents/${encodeURIComponent(document.id)}/cover?v=${document.fileSha256}` : undefined;

/** The current resource: the ready one touched most recently. */
export function currentDocument(documents: LibraryDocument[], marksOf: (id: string) => LibraryMark[] | undefined) {
  return documents.filter(document => document.status === 'ready').reduce<LibraryDocument | undefined>((best, document) =>
    !best || lastOpened(document, marksOf(document.id)) > lastOpened(best, marksOf(best.id)) ? document : best, undefined);
}

/** useDueByDocument: questions due today per resource, from the review list. Fetches once per call. */
export function injectDueByDocument(): { due: Signal<Map<string, number>>; error: Signal<string> } {
  const due = signal<Map<string, number>>(new Map());
  const error = signal('');
  practiceApi.ideas().then(({ ideas }) => {
    const counts = new Map<string, number>();
    for (const idea of ideas) if (idea.state === 'due' && idea.documentId) counts.set(idea.documentId, (counts.get(idea.documentId) ?? 0) + 1);
    due.set(counts);
  }, failure => error.set(errorText(failure)));
  return { due: due.asReadonly(), error: error.asReadonly() };
}

const seenKey = (id: string) => 'imprint:reading-seen:' + id;

/**
 * useFillFrom: the position this resource last showed here, when it has moved on since; the reading line fills from it once.
 * Call in an injection context. Like React's `useState` initializer, the answer is fixed by the first id/value seen.
 */
export function injectFillFrom(id: () => string, value: () => number | null): Signal<number | undefined> {
  let initial: { from: number | undefined } | null = null;
  const from = computed(() => {
    if (!initial) {
      const current = value(), seen = Number(sessionStorage.getItem(seenKey(id())));
      initial = { from: current !== null && Number.isFinite(seen) && seen > 0 && seen < current ? seen : undefined };
    }
    return initial.from;
  });
  effect(() => {
    const key = id(), current = value();
    // Read the stored position before this run overwrites it.
    untracked(from);
    if (current !== null) sessionStorage.setItem(seenKey(key), String(current));
  });
  return from;
}
