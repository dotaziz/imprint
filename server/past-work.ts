import { Router, type NextFunction, type Request, type Response } from 'express';
import { z } from 'zod';
import type { PastWorkHit } from '../shared/past-work.js';
import { isDue, localDay } from '../shared/spacing.js';
import type { LibraryStore } from './library-contracts.js';
import { statusOf } from './library-routes.js';

type Store = Pick<LibraryStore, 'readLibrary' | 'readConcepts' | 'readItems' | 'readAttempts'>;

const zone = z.string().min(1).max(100).refine(tz => { try { new Intl.DateTimeFormat('en', { timeZone: tz }); return true; } catch { return false; } });
const querySchema = z.object({ q: z.string().trim().min(1).max(200), timeZone: zone.optional(), limit: z.coerce.number().int().min(1).max(20).default(8) }).strict();

const words = (text: string) => text.toLocaleLowerCase().normalize('NFKD').replace(/\p{M}/gu, '').split(/[^\p{L}\p{N}]+/u).filter(Boolean);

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

export function pastWorkRoutes(store: Store) {
  const router = Router();
  router.get('/', (req, res) => {
    const { q, timeZone, limit } = querySchema.parse(req.query);
    res.setHeader('Cache-Control', 'private, no-store');
    res.json({ hits: findPastWork(store, q, localDay(new Date().toISOString(), timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone), limit) });
  });
  router.use((error: unknown, _req: Request, res: Response, next: NextFunction) => {
    if (error instanceof z.ZodError) return res.status(400).json({ error: 'Invalid search request.' });
    const status = statusOf(error);
    if (status) return res.status(status).json({ error: (error as Error).message });
    next(error);
  });
  return router;
}
