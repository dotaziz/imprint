import { Router, type NextFunction, type Request, type Response } from 'express';
import { z } from 'zod';
import type { AttemptView, FreeRecall, PracticeAttempt, PracticeConcept, PracticeItem, PracticeMap, PracticeOverview, PublicItem, ReviewIdeas, SessionView, UndecidedCard, WeeklyEntry } from '../shared/practice.js';
import type { Connection } from '../shared/learnings.js';
import type { BlockSpec } from '../shared/blocks.js';
import { RouteError, statusOf, uuidPattern, zoneQuery } from './library-routes.js';

type Maybe<T> = Promise<T> | T;
export interface PracticeApi {
  overview(timeZone: string): Maybe<PracticeOverview>;
  map(timeZone: string, tag?: string): Maybe<PracticeMap>;
  ideas?(timeZone: string): Maybe<ReviewIdeas>;
  addLinkItem?(connection: Connection): Promise<unknown>;
  itemBlock?(itemId: string): BlockSpec | undefined;
  createSession(body: unknown): Maybe<SessionView>;
  markSession(markId: string, timeZone: string): Maybe<SessionView | null>;
  submitAttempt(body: unknown): Maybe<PracticeAttempt>;
  getAttempts(ids: string[]): Maybe<AttemptView[]>;
  retryAttempt(id: string): Maybe<PracticeAttempt>;
  retryQuestion?(id: string): Maybe<{ item: PublicItem | null }>;
  clue?(itemId: string, body: unknown): Maybe<{ clue: { level: number; text: string } | null }>;
  sendPages?(id: string, body: unknown): Maybe<AttemptView>;
  sayBack?(id: string, body: unknown): Maybe<AttemptView>;
  sittingEffort?(sessionId: string): Maybe<{ line: string | null }>;
  disagree(id: string, body: unknown): Maybe<PracticeAttempt>;
  dispute?(id: string, body: unknown): Maybe<AttemptView>;
  endDispute?(id: string): Maybe<AttemptView>;
  undecided?(courseId?: string): Maybe<UndecidedCard[]>;
  override(id: string, body: unknown): Maybe<AttemptView>;
  patchItem(id: string, body: unknown): Maybe<PracticeItem | PublicItem>;
  regenerateItem(id: string, body: unknown): Maybe<unknown>;
  suspend(conceptId: string, body: unknown): Maybe<PracticeConcept>;
  resume(conceptId: string): Maybe<PracticeConcept>;
  freeRecall(body: unknown): Maybe<FreeRecall>;
  getFreeRecall(id: string): Maybe<FreeRecall>;
  weekly(courseId: string, timeZone: string): Maybe<WeeklyEntry>;
  submitParagraph(courseId: string, body: unknown): Maybe<WeeklyEntry>;
  submitSheet(courseId: string, body: unknown): Maybe<WeeklyEntry>;
}

const attemptIds = z.object({ ids: z.string().transform(ids => ids.split(',').filter(Boolean)).pipe(z.array(z.string().regex(uuidPattern)).min(1).max(100)) }).strict();
const empty = z.object({}).strict();
const noBody = (req: Request) => empty.parse(req.body ?? {});
const zone = (req: Request) => zoneQuery.parse(req.query).timeZone;

async function available<T>(result: Maybe<T> | undefined) {
  const value = await result;
  if (value === undefined) throw new RouteError(404, 'Not available.');
  return value;
}
const typedOff = 'Typed answers are off. Write, photograph or say your answer, or turn on typed answers in Settings.';

/** Answers from the desk: typed words only when typed answers are on; words heard (a phone video or a recording) join the answer's text in field. */
function deskAnswer(body: unknown, field: string, typingAnswers: () => boolean, typedAllowed = false) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return body;
  const { heard, ...answer } = body as Record<string, unknown>;
  if (heard !== undefined && (typeof heard !== 'string' || heard.length > 20_000)) throw new RouteError(400, 'Invalid answer.');
  const typed = typeof answer[field] === 'string' && (answer[field] as string).trim() !== '';
  if (typed && !typedAllowed && !typingAnswers()) throw new RouteError(403, typedOff);
  const text = [typed ? answer[field] as string : '', (heard as string | undefined)?.trim() ?? ''].filter(Boolean).join('\n\n');
  return { ...answer, ...(text ? { [field]: text } : {}) };
}
const deskAttempt = (body: unknown, typingAnswers: () => boolean) =>
  deskAnswer(body, 'answerText', typingAnswers, !!body && typeof body === 'object' && (body as Record<string, unknown>).confidence === 'dont_know');

export function practiceRoutes(service: PracticeApi, options: { typingAnswers?: () => boolean } = {}) {
  const typingAnswers = options.typingAnswers ?? (() => true);
  const router = Router();
  router.use((_req, res, next) => { res.setHeader('Cache-Control', 'private, no-store'); next(); });
  for (const name of ['id', 'markId', 'courseId'])
    router.param(name, (_req, _res, next, id: string) => next(uuidPattern.test(id) ? undefined : new RouteError(400, 'Invalid practice ID.')));
  router.get('/', async (req, res) => res.json(await service.overview(zone(req))));
  router.get('/map', async (req, res) => {
    const { timeZone, tag } = zoneQuery.extend({ tag: z.string().trim().min(1).max(40).optional() }).parse(req.query);
    res.json(await service.map(timeZone, tag));
  });
  router.get('/ideas', async (req, res) => res.json(await available(service.ideas?.(zone(req)))));
  router.post('/sessions', async (req, res) => res.json(await service.createSession(req.body)));
  router.get('/marks/:markId/session', async (req, res) => {
    const session = await service.markSession(req.params.markId, zone(req));
    if (session) res.json(session); else res.status(202).json({ status: 'generating' });
  });
  router.post('/attempts', async (req, res) => res.status(202).json(await service.submitAttempt(deskAttempt(req.body, typingAnswers))));
  router.get('/attempts', async (req, res) => res.json(await service.getAttempts(attemptIds.parse(req.query).ids)));
  router.post('/attempts/:id/retry', async (req, res) => { noBody(req); res.status(202).json(await service.retryAttempt(req.params.id)); });
  router.post('/attempts/:id/retry-question', async (req, res) => { noBody(req); res.json(await service.retryQuestion?.(req.params.id) ?? { item: null }); });
  router.post('/attempts/:id/pages', async (req, res) => res.status(202).json(await available(service.sendPages?.(req.params.id, req.body))));
  router.post('/attempts/:id/say-back', async (req, res) => res.status(202).json(await available(service.sayBack?.(req.params.id, deskAnswer(req.body, 'answerText', typingAnswers)))));
  router.post('/items/:id/clue', async (req, res) => res.json(await service.clue?.(req.params.id, req.body) ?? { clue: null }));
  router.get('/sessions/:id/effort', async (req, res) => res.json(await service.sittingEffort?.(req.params.id) ?? { line: null }));
  router.post('/attempts/:id/disagree', async (req, res) => res.status(202).json(await service.disagree(req.params.id, req.body)));
  router.post('/attempts/:id/dispute', async (req, res) => res.status(202).json(await available(service.dispute?.(req.params.id, deskAnswer(req.body, 'argument', typingAnswers, true)))));
  router.post('/attempts/:id/dispute/end', async (req, res) => { noBody(req); res.json(await available(service.endDispute?.(req.params.id))); });
  router.get('/undecided', async (req, res) => {
    const { courseId } = z.object({ courseId: z.string().min(1).max(120).optional() }).strict().parse(req.query);
    res.json(await service.undecided?.(courseId) ?? []);
  });
  router.post('/attempts/:id/override', async (req, res) => res.json(await service.override(req.params.id, req.body)));
  router.patch('/items/:id', async (req, res) => res.json(await service.patchItem(req.params.id, req.body)));
  router.post('/items/:id/regenerate', async (req, res) => res.status(202).json(await service.regenerateItem(req.params.id, req.body) ?? { ok: true }));
  router.post('/concepts/:id/suspend', async (req, res) => res.json(await service.suspend(req.params.id, req.body)));
  router.post('/concepts/:id/resume', async (req, res) => { noBody(req); res.json(await service.resume(req.params.id)); });
  router.post('/free-recall', async (req, res) => res.status(202).json(await service.freeRecall(deskAnswer(req.body, 'answerText', typingAnswers))));
  router.get('/free-recall/:id', async (req, res) => res.json(await service.getFreeRecall(req.params.id)));
  router.get('/weekly/:courseId', async (req, res) => res.json(await service.weekly(req.params.courseId, zone(req))));
  router.post('/weekly/:courseId/paragraph', async (req, res) => res.status(202).json(await service.submitParagraph(req.params.courseId, deskAnswer(req.body, 'answer', typingAnswers))));
  router.post('/weekly/:courseId/sheet', async (req, res) => res.status(202).json(await service.submitSheet(req.params.courseId, deskAnswer(req.body, 'text', typingAnswers))));
  router.use((error: unknown, _req: Request, res: Response, next: NextFunction) => {
    if (error instanceof z.ZodError) return res.status(400).json({ error: 'Invalid practice request.' });
    const status = statusOf(error);
    if (status && status !== 413) return res.status(status).json({ error: (error as Error).message });
    next(error);
  });
  return router;
}
