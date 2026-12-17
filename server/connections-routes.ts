import { Router, type NextFunction, type Request, type Response } from 'express';
import { z } from 'zod';
import { RouteError, statusOf, uuidPattern } from './library-routes.js';
import type { ConnectionsService } from './connections-service.js';

const empty = z.object({}).strict();
const strings = (req: Request) => {
  if (Object.values(req.query).some(value => typeof value !== 'string')) throw new RouteError(400, 'Invalid request.');
  return req.query as Record<string, string>;
};

export function connectionsRoutes(service: ConnectionsService) {
  const router = Router();
  router.use((_req, res, next) => { res.setHeader('Cache-Control', 'private, no-store'); next(); });
  router.param('id', (_req, _res, next, id: string) => next(uuidPattern.test(id) ? undefined : new RouteError(400, 'Invalid ID.')));
  router.get('/', (req, res) => { res.json(service.list(strings(req))); });
  router.post('/', (req, res) => { const { created, connection } = service.create(req.body); res.status(created ? 201 : 200).json(connection); });
  router.get('/ideas', (req, res) => { res.json(service.ideas(strings(req))); });
  router.get('/prompts/:id', (req, res) => { res.json(service.prompt(req.params.id)); });
  router.post('/prompts/:id/answer', async (req, res) => { res.json(await service.answer(req.params.id, req.body)); });
  router.post('/prompts/:id/reveal', (req, res) => { empty.parse(req.body ?? {}); res.json(service.reveal(req.params.id)); });
  router.patch('/:id', (req, res) => { res.json(service.patch(req.params.id, req.body)); });
  router.delete('/:id', (req, res) => { res.json(service.remove(req.params.id)); });
  router.post('/:id/accept', (req, res) => { empty.parse(req.body ?? {}); res.json(service.accept(req.params.id)); });
  router.post('/:id/dismiss', (req, res) => { empty.parse(req.body ?? {}); res.json(service.dismiss(req.params.id)); });
  router.use((error: unknown, _req: Request, res: Response, next: NextFunction) => {
    if (error instanceof z.ZodError) return res.status(400).json({ error: 'Invalid connection request.' });
    const status = statusOf(error);
    if (status) return res.status(status).json({ error: (error as Error).message });
    next(error);
  });
  return router;
}
