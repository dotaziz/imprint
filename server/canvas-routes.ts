import { Router, type NextFunction, type Request, type Response } from 'express';
import { z } from 'zod';
import { RouteError, statusOf, uuidPattern } from './library-routes.js';
import { CanvasError, type CanvasService } from './canvas-service.js';

export function canvasRoutes(service: CanvasService) {
  const router = Router();
  router.use((_req, res, next) => { res.setHeader('Cache-Control', 'private, no-store'); next(); });
  router.param('workspaceId', (_req, _res, next, id: string) => next(uuidPattern.test(id) ? undefined : new RouteError(400, 'Invalid ID.')));
  router.get('/:workspaceId', (req, res) => { res.json(service.get(req.params.workspaceId, req.query)); });
  router.put('/:workspaceId', (req, res) => { res.json(service.put(req.params.workspaceId, req.query, req.body)); });
  router.post('/:workspaceId/photo', (req, res) => { res.status(201).json(service.photo(req.params.workspaceId, req.body)); });
  router.use((error: unknown, _req: Request, res: Response, next: NextFunction) => {
    if (error instanceof z.ZodError) return res.status(400).json({ error: 'Invalid canvas request.' });
    if (error instanceof CanvasError && error.current) return res.status(error.status).json({ error: error.message, canvas: error.current });
    const status = statusOf(error);
    if (status) return res.status(status).json({ error: (error as Error).message });
    next(error);
  });
  return router;
}
