import type { ItemForm, PracticeAttempt, PracticeConcept, PracticeItem, ScheduleState } from './practice.js';
import type { LearningMode } from './preferences.js';
import { daysBetween, hashUnit, intervalDays, isDue } from './spacing.js';

export interface BuildInput {
  concepts: PracticeConcept[]; items: PracticeItem[]; recentAttempts: PracticeAttempt[];
  today: string; minutes: number; courseId?: string;
  /** The learner's usual sitting; new material waits while due reviews would take longer than this. */
  usualMinutes?: number;
  /** @deprecated Ignored: there is no daily number of new ideas (002 R32). */
  introducedToday?: number;
  /** Ideas outside the session's scope that the learner linked to ideas inside it; when due, their reviews may join (§5b). */
  linked?: ReadonlySet<string>;
  /** Each idea's workspace mode, so a session mixing workspaces asks each in its own; unset is memorise. */
  learningMode?: (concept: PracticeConcept) => LearningMode;
}
/** `dropped` counts due concepts that did not fit; they simply stay due. */
export interface BuiltSession { itemIds: string[]; dropped: number; newIntroduced: number; }
// [design] Per-form estimates, replaced by the learner's median over their last MEDIAN_WINDOW attempts per form.
export const DEFAULT_SECONDS: Record<ItemForm, number> = {
  recall: 45, define: 45, cloze: 45, classify: 45, explain: 90, compare: 90, 'compare-two': 90, relate: 90,
  apply: 120, principle: 90, essay: 300, problem: 300, 'teach-back': 180, defend: 120, sequence: 120,
};
export const MEDIAN_WINDOW = 20;
// [design] Until the learner sets a usual sitting (003), it is this long.
export const USUAL_SITTING_MINUTES = 25;
// [design] Greedy interleave window and penalties; switch before a set is complete (L1858-1859, L5747-5754).
// Related ideas stay near each other; another workspace only adds spacing (002 R44).
export const INTERLEAVE_WINDOW = 8;
export const PENALTY = { backToBack: 100, recentConcept: 2, sameForm: 1, otherSection: 1, otherWorkspace: 1 } as const;
export const RECENT_CONCEPTS = 3;
// Restudy after a failed recall, re-asked later (L5651-5653); at least 5 other items between is [design].
export const RELEARN_GAP = 5;
// [design] Linked ideas from other workspaces and areas widen the mix, after the scope's own due reviews and within this share.
export const LINKED_SESSION_SHARE = 0.25;
// Forms follow memory strength (002 R15-R16): the box only climbs on later-day right answers, never on gap length.
const WEAK_FORMS = ['recall', 'define', 'cloze', 'classify'] as const satisfies readonly ItemForm[];
const STRONGER_FORMS = [...WEAK_FORMS, 'explain', 'compare', 'compare-two', 'relate', 'sequence'] as const satisfies readonly ItemForm[];
const STRONG_FORMS = [...STRONGER_FORMS, 'apply', 'problem', 'principle', 'essay', 'teach-back', 'defend'] as const satisfies readonly ItemForm[];
export const FORMS_BY_BOX: Record<ScheduleState['box'], readonly ItemForm[]> = { 0: WEAK_FORMS, 1: WEAK_FORMS, 2: STRONGER_FORMS, 3: STRONG_FORMS, 4: STRONG_FORMS };
// Terms, facts, definitions and steps; every other form asks why, a key step, a connection, a comparison or a use (007 R19).
const CORE_FORMS: ReadonlySet<ItemForm> = new Set([...WEAK_FORMS, 'sequence']);
// "Rebuild from key ideas" asks why, key-step, connect and compare from an idea's first later-day review, unless a miss holds it back (007 R22).
const REBUILD_FORMS = ['explain', 'principle', 'relate', 'compare', 'compare-two'] as const satisfies readonly ItemForm[];
// At least half of an idea's questions in "Rebuild from key ideas" are not core forms (007 R22).
export const REBUILD_SHARE = 0.5;

interface Candidate { concept: PracticeConcept; item: PracticeItem; seconds: number; }

export function formSeconds(items: PracticeItem[], attempts: PracticeAttempt[]): Record<ItemForm, number> {
  const formOf = new Map(items.map(item => [item.id, item.form]));
  const durations = new Map<ItemForm, number[]>();
  for (const attempt of [...attempts].sort((a, b) => b.createdAt.localeCompare(a.createdAt))) {
    const form = formOf.get(attempt.itemId);
    if (!form || attempt.status !== 'complete' || !(attempt.durationMs > 0)) continue;
    const list = durations.get(form) ?? [];
    if (list.length < MEDIAN_WINDOW) durations.set(form, [...list, attempt.durationMs / 1000]);
  }
  const seconds = { ...DEFAULT_SECONDS };
  for (const [form, list] of durations) {
    const sorted = list.sort((a, b) => a - b), mid = sorted.length >> 1;
    seconds[form] = sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
  }
  return seconds;
}

function overdueRatio(concept: PracticeConcept, today: string) {
  return daysBetween(concept.schedule.dueDay, today) / intervalDays(concept.schedule.box);
}

function byPriority(today: string) {
  return (a: PracticeConcept, b: PracticeConcept) =>
    overdueRatio(b, today) - overdueRatio(a, today) || a.schedule.box - b.schedule.box || hashUnit(a.id, today) - hashUnit(b.id, today);
}

function byIntake(today: string) {
  return (a: PracticeConcept, b: PracticeConcept) =>
    b.importance - a.importance || a.createdAt.localeCompare(b.createdAt) || hashUnit(a.id, today) - hashUnit(b.id, today);
}

export function buildSession(input: BuildInput): BuiltSession {
  const { today } = input;
  const budget = Math.max(0, input.minutes) * 60;
  const seconds = formSeconds(input.items, input.recentAttempts);
  const itemsByConcept = new Map<string, PracticeItem[]>();
  for (const item of input.items) itemsByConcept.set(item.conceptId, [...itemsByConcept.get(item.conceptId) ?? [], item]);
  const inScope = (concept: PracticeConcept) => !input.linked?.has(concept.id) && (!input.courseId || concept.courseId === input.courseId);
  const due = input.concepts.filter(concept => concept.status === 'active' && (inScope(concept) || input.linked?.has(concept.id)) && isDue(concept.schedule, today));
  const candidate = (concept: PracticeConcept): Candidate[] => {
    const item = chooseItem(concept, itemsByConcept.get(concept.id) ?? [], input.recentAttempts, { mode: input.learningMode?.(concept), today });
    return item ? [{ concept, item, seconds: seconds[item.form] }] : [];
  };
  const reviews = due.filter(concept => inScope(concept) && concept.schedule.reviews > 0).sort(byPriority(today)).flatMap(candidate);
  const fresh = due.filter(concept => inScope(concept) && concept.schedule.reviews === 0).sort(byIntake(today)).flatMap(candidate);
  const linked = due.filter(concept => !inScope(concept) && concept.schedule.reviews > 0).sort(byPriority(today)).flatMap(candidate);

  const backlog = reviews.reduce((sum, entry) => sum + entry.seconds, 0);
  const caughtUp = backlog <= (input.usualMinutes ?? USUAL_SITTING_MINUTES) * 60;
  const taken: Candidate[] = [];
  let used = 0;
  const fill = (pool: Candidate[], limit: number) => {
    for (const entry of pool) {
      if (used + entry.seconds > limit) continue;
      taken.push(entry); used += entry.seconds;
    }
  };
  fill(reviews, budget);
  if (caughtUp) fill(fresh, budget);
  const first = reviews[0] ?? (caughtUp ? fresh[0] : undefined);
  if (!taken.length && first && budget > 0) { taken.push(first); used += first.seconds; }
  if (taken.length) fill(linked, Math.min(budget, used + LINKED_SESSION_SHARE * budget));

  const ordered = [...taken.filter(entry => !entry.concept.grasped), ...interleave(taken.filter(entry => entry.concept.grasped))];
  return {
    itemIds: ordered.map(entry => entry.item.id),
    dropped: reviews.length + fresh.length - taken.filter(entry => inScope(entry.concept)).length,
    newIntroduced: taken.filter(entry => entry.concept.schedule.reviews === 0).length,
  };
}

function sectionOf(concept: PracticeConcept) {
  return concept.markId ?? `${concept.sourceKind}:${concept.sourceId}`;
}

export function interleavePenalty(next: Candidate, placed: Candidate[]): number {
  const previous = placed.at(-1);
  if (!previous) return 0;
  const sameType = next.concept.typeKey !== undefined && next.concept.typeKey === previous.concept.typeKey;
  const recent = placed.slice(-RECENT_CONCEPTS).some(entry => entry.concept.id === next.concept.id);
  return (sameType || next.concept.id === previous.concept.id ? PENALTY.backToBack : 0)
    + (recent ? PENALTY.recentConcept : 0)
    + (next.item.form === previous.item.form ? PENALTY.sameForm : 0)
    + (next.concept.courseId !== previous.concept.courseId ? PENALTY.otherWorkspace : sectionOf(next.concept) !== sectionOf(previous.concept) ? PENALTY.otherSection : 0);
}

/** Greedy pass over the priority-ordered queue: within a window, take the lowest penalty; ties go to priority.
 * When the window holds only back-to-back repeats, the rest of the queue is searched for an alternative. */
function interleave(queue: Candidate[]): Candidate[] {
  const remaining = [...queue], placed: Candidate[] = [];
  const lowest = (count: number) => {
    let index = 0, penalty = Infinity;
    remaining.slice(0, count).forEach((entry, at) => {
      const cost = interleavePenalty(entry, placed);
      if (cost < penalty) { index = at; penalty = cost; }
    });
    return { index, penalty };
  };
  while (remaining.length) {
    const windowed = lowest(INTERLEAVE_WINDOW);
    const best = windowed.penalty < PENALTY.backToBack ? windowed.index : lowest(remaining.length).index;
    placed.push(...remaining.splice(best, 1));
  }
  return placed;
}

/** The same-sitting retry after a miss: after at least RELEARN_GAP other entries, or at the end of the sitting.
 * With nothing left after the miss there is no retry, and the queue comes back unchanged. */
export function insertRelearn<T>(queue: readonly T[], missedIndex: number, retry: T): T[] {
  if (missedIndex >= queue.length - 1) return [...queue];
  const at = Math.min(missedIndex + RELEARN_GAP + 1, queue.length);
  return [...queue.slice(0, at), retry, ...queue.slice(at)];
}

/** laterDay: the idea is being asked on a day after it was made; only then does "Rebuild from key ideas" add its forms early. */
export function unlockedForms(box: ScheduleState['box'], mode: LearningMode = 'memorise', laterDay = false, stuck = false): readonly ItemForm[] {
  if (mode === 'memorise' || !laterDay || stuck) return FORMS_BY_BOX[box];
  return [...new Set([...FORMS_BY_BOX[box], ...REBUILD_FORMS])];
}

export interface ChooseOptions { mode?: LearningMode; today?: string }

/** One item per review, rotating through the concept's unlocked forms; least recently asked first.
 * "Remember more details" puts core forms first among items never asked; "Rebuild from key ideas" asks the other kind until it is at least REBUILD_SHARE of the idea's questions. */
export function chooseItem(concept: PracticeConcept, items: PracticeItem[], attempts: PracticeAttempt[], { mode = 'memorise', today }: ChooseOptions = {}): PracticeItem | null {
  const own = items.filter(item => item.conceptId === concept.id);
  const madeOn = concept.createdDay ?? concept.createdAt.slice(0, 10);
  const laterDay = today ? today > madeOn : concept.schedule.reviews > 0;
  const forms = unlockedForms(concept.schedule.box, mode, laterDay, concept.schedule.missStreak > 0);
  const unlocked = own.filter(item => forms.includes(item.form));
  const unlockedPool = unlocked.length ? unlocked : own;
  if (!unlockedPool.length) return null;
  const lastAsked = new Map<string, string>();
  let asked = 0, askedDeep = 0;
  const formOf = new Map(own.map(item => [item.id, item.form]));
  for (const attempt of attempts) {
    const form = formOf.get(attempt.itemId);
    if (attempt.conceptId !== concept.id || !form) continue;
    asked++; if (!CORE_FORMS.has(form)) askedDeep++;
    const seen = lastAsked.get(attempt.itemId);
    if (!seen || attempt.createdAt > seen) lastAsked.set(attempt.itemId, attempt.createdAt);
  }
  const deepFirst = mode === 'understand';
  const wantDeep = deepFirst && askedDeep < REBUILD_SHARE * (asked + 1);
  const preferred = deepFirst ? unlockedPool.filter(item => CORE_FORMS.has(item.form) !== wantDeep) : [];
  const pool = preferred.length ? preferred : unlockedPool;
  const kindRank = (item: PracticeItem) => CORE_FORMS.has(item.form) === deepFirst ? 1 : 0;
  return [...pool].sort((a, b) =>
    (lastAsked.get(a.id) ?? '').localeCompare(lastAsked.get(b.id) ?? '')
    || kindRank(a) - kindRank(b)
    || hashUnit(a.id, concept.schedule.reviews) - hashUnit(b.id, concept.schedule.reviews))[0];
}

/** Each item has 2-3 phrasings, rotated so a question-answer pair can't be memorised (§5.3). */
export function phrasingFor(item: PracticeItem, attempts: PracticeAttempt[]): string {
  if (!item.phrasings.length) return '';
  const asked = attempts.filter(attempt => attempt.itemId === item.id).length;
  return item.phrasings[asked % item.phrasings.length];
}
