import { Router, type NextFunction, type Request, type Response } from 'express';
import { z } from 'zod';
import { RouteError, statusOf, uuidPattern } from './library-routes.js';
import type { EpubService } from './epub-service.js';

/** Mounted under /api/library. */
export function epubRoutes(service: EpubService) {
  const router = Router();
  const valid = (_req: Request, _res: Response, next: NextFunction, id: string) => next(uuidPattern.test(id) ? undefined : new RouteError(400, 'Invalid ID.'));
  router.param('id', valid);
  router.param('annotationId', valid);
  const send = (res: Response, body: unknown) => { res.setHeader('Cache-Control', 'private, no-store'); res.json(body); };
  router.get('/documents/:id/epub', (req, res) => send(res, service.layout(req.params.id)));
  router.put('/documents/:id/epub/annotations/:annotationId', (req, res) => send(res, service.putAnnotation(req.params.id, req.params.annotationId, req.body)));
  router.delete('/documents/:id/epub/annotations/:annotationId', (req, res) => send(res, service.deleteAnnotation(req.params.id, req.params.annotationId)));
  router.put('/documents/:id/text/annotations/:annotationId', (req, res) => send(res, service.putTextAnnotation(req.params.id, req.params.annotationId, req.body)));
  router.delete('/documents/:id/text/annotations/:annotationId', (req, res) => send(res, service.deleteAnnotation(req.params.id, req.params.annotationId)));
  router.use((error: unknown, _req: Request, res: Response, next: NextFunction) => {
    if (error instanceof z.ZodError) return res.status(400).json({ error: 'Invalid request.' });
    const status = statusOf(error);
    if (status) return res.status(status).json({ error: (error as Error).message });
    next(error);
  });
  return router;
}
