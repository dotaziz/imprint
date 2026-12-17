import { Router, type NextFunction, type Request, type Response } from 'express';
import { z } from 'zod';
import type { OutlineNode } from '../shared/canvas.js';
import type { Learning, TagCount } from '../shared/learnings.js';
import { RouteError, statusOf, uuidPattern } from './library-routes.js';

type Maybe<T> = Promise<T> | T;
export interface LearningsApi {
  learnings(query: unknown): Maybe<Learning[]>;
  learning(id: string): Maybe<Learning & { chunkIds: string[] }>;
  tags(): Maybe<TagCount[]>;
  patchLearning(id: string, body: unknown): Maybe<Learning>;
  retryLearning(id: string): Maybe<Learning>;
}

const empty = z.object({}).strict();

export function learningsRoutes(service: LearningsApi, outline?: (query: unknown) => Maybe<OutlineNode[]>) {
  const router = Router();
  router.use((_req, res, next) => { res.setHeader('Cache-Control', 'private, no-store'); next(); });
  router.param('id', (_req, _res, next, id: string) => next(uuidPattern.test(id) ? undefined : new RouteError(400, 'Invalid ID.')));
  router.get('/', async (req, res) => res.json(await service.learnings(req.query)));
  router.get('/tags', async (_req, res) => res.json(await service.tags()));
  if (outline) router.get('/outline', async (req, res) => res.json(await outline(req.query)));
  router.get('/:id', async (req, res) => res.json(await service.learning(req.params.id)));
  router.patch('/:id', async (req, res) => res.json(await service.patchLearning(req.params.id, req.body)));
  router.post('/:id/retry', async (req, res) => { empty.parse(req.body ?? {}); res.status(202).json(await service.retryLearning(req.params.id)); });
  router.use((error: unknown, _req: Request, res: Response, next: NextFunction) => {
    if (error instanceof z.ZodError) return res.status(400).json({ error: 'Invalid learnings request.' });
    const status = statusOf(error);
    if (status) return res.status(status).json({ error: (error as Error).message });
    next(error);
  });
  return router;
}
