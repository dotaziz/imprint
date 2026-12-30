import { Router, type NextFunction, type Request, type Response } from 'express';
import { z } from 'zod';
import type { HistoryEntry, PastWorkHit, WorkHistory } from '../shared/past-work.js';
import type { Grade, PracticeAttempt } from '../shared/practice.js';
import { isDue, localDay } from '../shared/spacing.js';
import type { LibraryStore } from './library-contracts.js';
import { statusOf } from './library-routes.js';

type Store = Pick<LibraryStore, 'readLibrary' | 'readConcepts' | 'readItems' | 'readAttempts'>;

const zone = z.string().min(1).max(100).refine(tz => { try { new Intl.DateTimeFormat('en', { timeZone: tz }); return true; } catch { return false; } });
const querySchema = z.object({ q: z.string().trim().min(1).max(200), timeZone: zone.optional(), limit: z.coerce.number().int().min(1).max(20).default(8) }).strict();
const historySchema = z.object({
  courseId: z.string().min(1).max(100).optional(), workspaceId: z.string().min(1).max(100).optional(),
  grade: z.enum(['right', 'partial', 'wrong']).optional(), before: z.string().min(1).max(200).optional(),
  timeZone: zone.optional(), limit: z.coerce.number().int().min(1).max(100).default(40),
}).strict().refine(query => !!query.courseId !== !!query.workspaceId, 'Give one of courseId or workspaceId.');

const words = (text: string) => text.toLocaleLowerCase().normalize('NFKD').replace(/\p{M}/gu, '').split(/[^\p{L}\p{N}]+/u).filter(Boolean);
const today = (timeZone?: string) => localDay(new Date().toISOString(), timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone);

/** Graded attempts whose question, answer, idea or resource holds every word of the query, newest first. */
export function findPastWork(store: Store, q: string, today: string, limit = 8): PastWorkHit[] {
  const wanted = words(q);
  if (!wanted.length) return [];
  const concepts = new Map(store.readConcepts().map(concept => [concept.id, concept]));
  const items = new Map(store.readItems([...concepts.keys()]).map(item => [item.id, item]));
  const titles = new Map(store.readLibrary().documents.map(document => [document.id, document.title]));
  const hits: PastWorkHit[] = [];
  const graded = store.readAttempts({}).filter(attempt => attempt.status === 'complete').sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  for (const attempt of graded) {
    const item = items.get(attempt.itemId), concept = concepts.get(attempt.conceptId);
    if (!item || !concept) continue;
    const prompt = item.phrasings[0] ?? '';
    const haystack = new Set(words([prompt, attempt.answerText ?? '', concept.title, concept.documentId ? titles.get(concept.documentId) ?? '' : ''].join(' ')));
    if (!wanted.every(word => [...haystack].some(found => found.startsWith(word)))) continue;
    const grade = attempt.override?.grade ?? attempt.grade;
    hits.push({
      attemptId: attempt.id, itemId: item.id, prompt, day: attempt.day, courseId: concept.courseId,
      ...(grade ? { grade } : {}), ...(attempt.evidence ? { evidence: attempt.evidence } : {}), ...(concept.documentId ? { documentId: concept.documentId } : {}),
      due: concept.status === 'active' && isDue(concept.schedule, today),
    });
    if (hits.length >= limit) break;
  }
  return hits;
}

/** The grade as the card shows it: none until a readable answer is checked against a source; an override wins. */
const shownGrade = (attempt: PracticeAttempt): Grade | undefined =>
  attempt.status === 'complete' && !attempt.unchecked && attempt.evidence !== 'unreadable' && attempt.evidence !== 'irrelevant' ? attempt.override?.grade ?? attempt.grade : undefined;
// Newest first; the id breaks ties so paging never skips or repeats an answer.
const cursorOf = (attempt: PracticeAttempt) => attempt.createdAt + '|' + attempt.id;

/** Every answer in one area or one workspace, newest first, with totals for the whole scope. The client keeps a due idea's answer hidden. */
export function workHistory(store: Store, scope: { courseId: string } | { workspaceId: string }, today: string,
  options: { grade?: Grade; before?: string; limit?: number } = {}): WorkHistory {
  const documents = new Map(store.readLibrary().documents.map(document => [document.id, document]));
  const concepts = new Map(store.readConcepts()
    .filter(concept => 'courseId' in scope ? concept.courseId === scope.courseId : !!concept.documentId && documents.get(concept.documentId)?.workspaceId === scope.workspaceId)
    .map(concept => [concept.id, concept]));
  const items = new Map(store.readItems([...concepts.keys()]).map(item => [item.id, item]));
  const answers = store.readAttempts({}).filter(attempt => concepts.has(attempt.conceptId) && items.has(attempt.itemId))
    .sort((a, b) => cursorOf(b).localeCompare(cursorOf(a)));
  const totals = { answered: answers.length, right: 0, partial: 0, wrong: 0 };
  for (const attempt of answers) { const grade = shownGrade(attempt); if (grade) totals[grade]++; }
  const limit = options.limit ?? 40;
  const shown = answers.filter(attempt => (!options.grade || shownGrade(attempt) === options.grade) && (!options.before || cursorOf(attempt) < options.before)).slice(0, limit + 1);
  const entries = shown.slice(0, limit).map((attempt): HistoryEntry => {
    const concept = concepts.get(attempt.conceptId)!, item = items.get(attempt.itemId)!;
    const asked = attempt.asked ?? item, grade = shownGrade(attempt);
    const document = concept.documentId ? documents.get(concept.documentId) : undefined;
    const page = asked.citation.page;
    const source = document ? document.title + (page !== undefined ? ` · p. ${page}` : '') : asked.citation.label || undefined;
    return {
      attemptId: attempt.id, itemId: item.id, prompt: attempt.asked?.prompt ?? item.phrasings[0] ?? '', day: attempt.day, createdAt: attempt.createdAt,
      kind: attempt.kind, confidence: attempt.confidence, status: attempt.status, courseId: concept.courseId,
      ...(grade ? { grade } : {}), ...(attempt.evidence ? { evidence: attempt.evidence } : {}), ...(attempt.unchecked ? { unchecked: true } : {}),
      ...(attempt.retryOf ? { retry: true } : {}), ...(attempt.sessionId ? { sessionId: attempt.sessionId } : {}),
      ...(concept.documentId ? { documentId: concept.documentId } : {}), ...(document?.workspaceId ? { workspaceId: document.workspaceId } : {}), ...(source ? { source } : {}),
      due: concept.status === 'active' && isDue(concept.schedule, today),
    };
  });
  return { entries, totals, ...(shown.length > limit ? { next: cursorOf(shown[limit - 1]!) } : {}) };
}

export function pastWorkRoutes(store: Store) {
  const router = Router();
  router.get('/', (req, res) => {
    const { q, timeZone, limit } = querySchema.parse(req.query);
    res.setHeader('Cache-Control', 'private, no-store');
    res.json({ hits: findPastWork(store, q, today(timeZone), limit) });
  });
  router.get('/history', (req, res) => {
    const { courseId, workspaceId, grade, before, timeZone, limit } = historySchema.parse(req.query);
    res.setHeader('Cache-Control', 'private, no-store');
    res.json(workHistory(store, courseId ? { courseId } : { workspaceId: workspaceId! }, today(timeZone), { ...(grade ? { grade } : {}), ...(before ? { before } : {}), limit }));
  });
  router.use((error: unknown, req: Request, res: Response, next: NextFunction) => {
    if (error instanceof z.ZodError) return res.status(400).json({ error: req.path.startsWith('/history') ? 'Invalid history request.' : 'Invalid search request.' });
    const status = statusOf(error);
    if (status) return res.status(status).json({ error: (error as Error).message });
    next(error);
  });
  return router;
}
