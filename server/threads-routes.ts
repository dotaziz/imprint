import { Router, type NextFunction, type Request, type Response } from 'express';
import { RouteError, statusOf, uuidPattern } from './library-routes.js';
import type { ThreadsService } from './threads-service.js';

/** Mounted under /api/library. */
export function threadsRoutes(service: ThreadsService) {
  const router = Router();
  router.param('id', (_req, _res, next, id: string) => next(uuidPattern.test(id) ? undefined : new RouteError(400, 'Invalid ID.')));
  const send = (res: Response, body: unknown) => { res.setHeader('Cache-Control', 'private, no-store'); res.json(body); };
  router.get('/documents/:id/threads', (req, res) => send(res, service.list(req.params.id)));
  router.get('/threads/:id', (req, res) => send(res, service.get(req.params.id)));
  router.delete('/threads/:id', (req, res) => send(res, service.remove(req.params.id)));
  router.use((error: unknown, _req: Request, res: Response, next: NextFunction) => {
    const status = statusOf(error);
    if (status) return res.status(status).json({ error: (error as Error).message });
    next(error);
  });
  return router;
}
