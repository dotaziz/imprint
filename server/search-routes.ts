import { Router, type NextFunction, type Request, type Response } from 'express';
import { z } from 'zod';
import type { DocumentChunk, DocumentIndexState, SearchHit } from '../shared/search.js';
import { RouteError, statusOf, uuidPattern } from './library-routes.js';
import type { AskResult } from './search-ask.js';

type Maybe<T> = Promise<T> | T;
export interface SearchApi {
  search(query: unknown): Maybe<{ hits: SearchHit[] }>;
  indexState(documentId: string): Maybe<DocumentIndexState>;
  reindex(documentId: string): Maybe<DocumentIndexState>;
  markChunks(markId: string): Maybe<DocumentChunk[]>;
}

const empty = z.object({}).strict();
/** The learnings among ids whose words stay hidden today: not yet asked about, or due again. */
export type Withheld = (learningIds: string[], timeZone?: string) => Set<string>;
const single = (value: unknown) => typeof value === 'string' ? value : undefined;

export interface AskApi { ask(raw: unknown, hidden?: (hits: SearchHit[], timeZone?: string) => SearchHit[]): Promise<AskResult> }

export function searchRoutes(service: SearchApi, options: { withheld?: Withheld; ask?: AskApi } = {}) {
  const router = Router();
  router.use((_req, res, next) => { res.setHeader('Cache-Control', 'private, no-store'); next(); });
  router.param('id', (_req, _res, next, id: string) => next(uuidPattern.test(id) ? undefined : new RouteError(400, 'Invalid ID.')));
  router.get('/', async (req: Request, res) => {
    const { kinds, ...rest } = req.query;
    if (Object.values(rest).some(value => typeof value !== 'string')) throw new RouteError(400, 'Invalid search request.');
    const { hits } = await service.search({ ...rest, ...(single(kinds) ? { kinds: single(kinds)!.split(',').filter(Boolean) } : {}) });
    const hidden = options.withheld?.(hits.flatMap(hit => hit.learningId ? [hit.learningId] : []), single(rest.timeZone)) ?? new Set();
    res.json({ hits: hits.map(hit => hit.learningId && hidden.has(hit.learningId) && (hit.kind === 'learning' || hit.kind === 'point') ? { ...hit, text: '', withheld: true } : hit) });
  });
  /** Learnings and key points the learner has not yet been asked about, or that are due again, never reach Ask. */
  router.post('/ask', async (req, res) => {
    if (!options.ask) throw new RouteError(503, 'Asking your materials is unavailable.');
    res.json(await options.ask.ask(req.body ?? {}, (hits, timeZone) => {
      const hidden = options.withheld?.(hits.flatMap(hit => hit.learningId ? [hit.learningId] : []), timeZone) ?? new Set();
      return hits.filter(hit => !(hit.learningId && hidden.has(hit.learningId) && (hit.kind === 'learning' || hit.kind === 'point')));
    }));
  });
  router.get('/documents/:id', async (req, res) => res.json(await service.indexState(req.params.id)));
  router.post('/documents/:id/reindex', async (req, res) => { empty.parse(req.body ?? {}); res.status(202).json(await service.reindex(req.params.id)); });
  router.get('/marks/:id/chunks', async (req, res) => res.json(await service.markChunks(req.params.id)));
  router.use((error: unknown, _req: Request, res: Response, next: NextFunction) => {
    if (error instanceof z.ZodError) return res.status(400).json({ error: 'Invalid search request.' });
    const status = statusOf(error);
    if (status) return res.status(status).json({ error: (error as Error).message });
    next(error);
  });
  return router;
}
