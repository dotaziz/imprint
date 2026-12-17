import express, { Router, type NextFunction, type Request, type Response } from 'express';
import { z } from 'zod';
import { FRAME_CSP } from 'imprint-plugin/frame';
import { statusOf, uuidPattern } from './library-routes.js';
import type { PluginsService } from './plugins-service.js';

/** The frame's own headers: the sandbox holds even if the document is opened outside its iframe. */
export const pluginFrameHeaders = {
  'Content-Security-Policy': `${FRAME_CSP}; sandbox allow-scripts; frame-ancestors 'self'`,
  'Content-Type': 'text/html; charset=utf-8',
  'Cache-Control': 'no-store',
  'Referrer-Policy': 'no-referrer',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), display-capture=(), clipboard-read=(), clipboard-write=(), usb=(), serial=(), hid=()',
};

const zip = express.raw({ type: ['application/zip', 'application/x-zip-compressed', 'application/octet-stream'], limit: '3mb' });

export function pluginsRoutes(service: PluginsService) {
  const router = Router();
  router.use((_req, res, next) => { res.setHeader('Cache-Control', 'private, no-store'); next(); });
  router.param('id', (_req, _res, next, id: string) => next(/^[a-z0-9][a-z0-9-]{1,63}$/.test(id) ? undefined : Object.assign(new Error('Invalid plugin.'), { status: 400 })));
  router.param('noteId', (_req, _res, next, id: string) => next(uuidPattern.test(id) ? undefined : Object.assign(new Error('Invalid note.'), { status: 400 })));
  router.get('/', (_req, res) => { res.json(service.list()); });
  router.post('/install', zip, (req, res) => {
    if (!Buffer.isBuffer(req.body) || !req.body.length) return res.status(415).json({ error: 'Choose a .zip file.' });
    res.status(201).json(service.install(req.body));
  });
  router.get('/settings', (_req, res) => { res.json(service.settings()); });
  router.patch('/settings', (req, res) => { res.json(service.updateSettings(req.body)); });
  router.post('/folder/open', (_req, res) => { res.json(service.openFolder()); });
  router.get('/notes', (req, res) => {
    const { workspaceId } = z.object({ workspaceId: z.string().max(100).optional() }).strict().parse(req.query);
    res.json(service.notes(workspaceId));
  });
  router.delete('/notes/:noteId', (req, res) => { res.json(service.undoNote(req.params.noteId)); });
  router.patch('/:id', (req, res) => { res.json(service.patch(req.params.id, req.body)); });
  router.delete('/:id', (req, res) => { res.json(service.remove(req.params.id)); });
  router.post('/:id/rpc', async (req, res) => { res.json(await service.rpc(req.params.id, req.body)); });
  router.get('/:id/frame', (req, res) => {
    const html = service.frame(req.params.id);
    res.set(pluginFrameHeaders).send(html);
  });
  router.use((error: unknown, _req: Request, res: Response, next: NextFunction) => {
    if (error instanceof z.ZodError) return res.status(400).json({ error: 'Invalid plugin request.' });
    const status = statusOf(error) ?? ((error as { type?: string })?.type === 'entity.too.large' ? 413 : null);
    if (status) return res.status(status).json({ error: status === 413 ? 'The plugin is too large.' : (error as Error).message });
    next(error);
  });
  return router;
}
