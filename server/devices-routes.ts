import { Router, type NextFunction, type Request, type Response } from 'express';
import { z } from 'zod';
import { DevicesError, type DevicesService } from './devices-service.js';

const folderSchema = z.object({ path: z.string().trim().min(1).max(4096).nullable() }).strict();
const waitingSchema = z.object({
  key: z.string().min(1).max(300),
  set: z.string().min(1).max(300).optional(),
  number: z.coerce.number().int().min(1).max(999).optional(),
}).strict();
const keySchema = z.object({ key: z.string().min(1).max(300) }).strict();
const idPattern = /^[0-9a-f-]{36}$/;

export function devicesRoutes(devices: DevicesService) {
  const router = Router();
  router.use((_req, res, next) => { res.setHeader('Cache-Control', 'private, no-store'); next(); });
  router.get('/', (_req, res) => res.json(devices.status()));
  router.post('/pairing', async (_req, res) => res.json(await devices.startPairing()));
  router.delete('/pairing', async (_req, res) => res.json(await devices.cancelPairing()));
  router.delete('/phones/:id', async (req, res) => {
    if (!idPattern.test(req.params.id)) throw new DevicesError(400, 'Invalid phone.');
    res.json(await devices.revoke(req.params.id));
  });
  router.put('/notes-folder', async (req, res) => res.json(await devices.setNotesFolder(folderSchema.parse(req.body ?? {}).path)));
  router.get('/inbox', (req, res) => res.json({ deliveries: devices.collect(waitingSchema.parse(req.query)) }));
  router.delete('/inbox', (req, res) => { devices.release(keySchema.parse(req.query).key); res.status(204).end(); });
  router.use((error: unknown, _req: Request, res: Response, next: NextFunction) => {
    if (error instanceof DevicesError) return res.status(error.status).json({ error: error.message });
    if (error instanceof z.ZodError) return res.status(400).json({ error: 'Invalid request.' });
    next(error);
  });
  return router;
}
