import type { AwayBatchPlan } from '../shared/away.js';
import type { PracticeConcept } from '../shared/practice.js';
import * as spacing from '../shared/spacing.js';
import { chooseItem } from '../shared/session-builder.js';
import type { LibraryStore } from './library-contracts.js';
import { learningModeFor, type Preferences } from '../shared/preferences.js';
import { alternate, publicItem } from './practice-service.js';

/** The book's batch: a handful of questions, never one message per question. */
export const MAX_BATCH = 4;

export type NextBatch = (request: { limit: number; today: string; timeZone: string }) => Promise<AwayBatchPlan | null>;

/** Due ideas from one area, most important first, alternating sources; used when the app runs without the check-in planner. */
export function dueItemsBatch(store: LibraryStore, preferences?: () => Pick<Preferences, 'learningMode' | 'workspaces'>): NextBatch {
  return async ({ limit, today }) => {
    const due = store.readConcepts({ status: 'active' }).filter(c => spacing.isDue(c.schedule, today));
    const attemptedToday = new Set(store.readAttempts({ sinceDay: today }).map(a => a.conceptId));
    const waiting = due.filter(c => !attemptedToday.has(c.id));
    if (!waiting.length) return null;
    const byArea = new Map<string, PracticeConcept[]>();
    for (const concept of waiting) byArea.set(concept.courseId, [...byArea.get(concept.courseId) ?? [], concept]);
    const [courseId, concepts] = [...byArea].sort((a, b) => b[1].length - a[1].length || earliest(a[1]).localeCompare(earliest(b[1])))[0];
    const course = store.readLibrary().courses.find(c => c.id === courseId);
    const ranked = [...concepts].sort((a, b) => b.importance - a.importance || a.schedule.dueDay.localeCompare(b.schedule.dueDay) || a.id.localeCompare(b.id)).slice(0, limit);
    // A question with a block needs the screen, so it waits for the desk.
    const items = store.readItems(ranked.map(c => c.id)).filter(item => !item.block);
    const chosen = alternate(ranked, c => c.documentId ?? c.courseId).flatMap(concept => {
      const workspaceId = store.readLibrary().documents.find(d => d.id === concept.documentId)?.workspaceId;
      const item = chooseItem(concept, items, store.readAttempts({ conceptId: concept.id }), { mode: learningModeFor(preferences?.() ?? { workspaces: {} }, workspaceId), today });
      return item ? [{ itemId: item.id, prompt: publicItem(item, concept, course?.title ?? '').prompt }] : [];
    });
    return chosen.length ? { area: course?.title ?? 'Your questions', items: chosen } : null;
  };
}

const earliest = (concepts: PracticeConcept[]) => concepts.map(c => c.schedule.dueDay).sort()[0];
