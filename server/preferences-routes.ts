import { Router, type NextFunction, type Request, type Response } from 'express';
import { z } from 'zod';
import type { PreferencesStore } from './preferences-store.js';

export function preferencesRoutes(store: PreferencesStore) {
  const router = Router();
  router.use((_req, res, next) => { res.setHeader('Cache-Control', 'private, no-store'); next(); });
  router.get('/', (_req, res) => { res.json(store.read()); });
  router.patch('/', (req, res) => { res.json(store.update(req.body ?? {})); });
  router.use((error: unknown, _req: Request, res: Response, next: NextFunction) => {
    if (error instanceof z.ZodError) return res.status(400).json({ error: 'Invalid preferences.' });
    next(error);
  });
  return router;
}
