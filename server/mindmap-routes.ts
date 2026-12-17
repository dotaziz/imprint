import { Router, type NextFunction, type Request, type Response } from 'express';
import { z } from 'zod';
import { RouteError, statusOf, uuidPattern } from './library-routes.js';
import type { MindMapService } from './mindmap-service.js';

/** Mounted under /api/mindmaps. */
export function mindMapRoutes(service: MindMapService) {
  const router = Router();
  router.use((_req, res, next) => { res.setHeader('Cache-Control', 'private, no-store'); next(); });
  for (const name of ['id', 'markId']) router.param(name, (_req, _res, next, id: string) => next(uuidPattern.test(id) ? undefined : new RouteError(400, 'Invalid ID.')));
  router.get('/', (_req, res) => res.json(service.open()));
  router.post('/:id/seen', (req, res) => res.json(service.seen(req.params.id)));
  router.get('/marks/:markId', async (req, res) => res.json(await service.forMark(req.params.markId)));
  router.post('/', async (req, res) => res.status(202).json(await service.create(req.body)));
  router.get('/:id', (req, res) => res.json(service.get(req.params.id)));
  router.post('/:id/retry', (req, res) => res.status(202).json(service.retry(req.params.id)));
  router.use((error: unknown, _req: Request, res: Response, next: NextFunction) => {
    if (error instanceof z.ZodError) return res.status(400).json({ error: 'Invalid sketch request.' });
    const status = statusOf(error);
    if (status) return res.status(status).json({ error: (error as Error).message });
    next(error);
  });
  return router;
}
