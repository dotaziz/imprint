import { Router, type NextFunction, type Request, type Response } from 'express';
import { z } from 'zod';
import { DataError, type DataService } from './data-service.js';

const empty = z.object({}).strict();

export function dataRoutes(service: DataService) {
  const router = Router();
  router.use((_req, res, next) => { res.setHeader('Cache-Control', 'private, no-store'); next(); });
  router.get('/storage', (_req, res) => { res.json(service.storage()); });
  router.get('/about', (_req, res) => { res.json(service.about()); });
  router.post('/backup', async (req, res) => { empty.parse(req.body ?? {}); res.status(201).json(await service.backup()); });
  router.post('/reindex', (req, res) => { empty.parse(req.body ?? {}); res.json(service.reindex()); });
  router.use((error: unknown, _req: Request, res: Response, next: NextFunction) => {
    if (error instanceof z.ZodError) return res.status(400).json({ error: 'Invalid request.' });
    if (error instanceof DataError) return res.status(error.status).json({ error: error.message });
    next(error);
  });
  return router;
}
