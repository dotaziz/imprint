import { Router, type NextFunction, type Request, type Response } from 'express';
import { z } from 'zod';
import { RouteError, statusOf, uuidPattern } from './library-routes.js';
import type { AgentService } from './agent-service.js';

const empty = z.object({}).strict();
const workspaceQuery = z.object({ workspaceId: z.string().min(1).max(200) }).strict();

export function agentRoutes(agent: AgentService) {
  const router = Router();
  router.use((_req, res, next) => { res.setHeader('Cache-Control', 'private, no-store'); next(); });
  router.param('id', (_req, _res, next, id: string) => next(uuidPattern.test(id) ? undefined : new RouteError(400, 'Invalid ID.')));
  router.get('/', (_req, res) => { res.json(agent.current()); });
  router.post('/presence', (req, res) => { agent.presence(req.body); res.sendStatus(204); });
  router.get('/notifications', (_req, res) => { res.json(agent.notifications()); });
  router.get('/next-reminder', (_req, res) => { res.json(agent.nextReminder()); });
  router.post('/notifications/:id/claim', (req, res) => { empty.parse(req.body ?? {}); res.json(agent.claim(req.params.id)); });
  router.post('/check-ins/:id/open', (req, res) => { empty.parse(req.body ?? {}); res.json(agent.opened(req.params.id)); });
  router.get('/pretests', (req, res) => { res.json(agent.pretests(workspaceQuery.parse(req.query).workspaceId)); });
  router.post('/pretests', async (req, res) => {
    const pretest = await agent.pretest(req.body);
    res.status(pretest?.status === 'generating' ? 202 : 200).json(pretest);
  });
  router.post('/pretests/:id/skip', (req, res) => { empty.parse(req.body ?? {}); res.json(agent.skip(req.params.id)); });
  router.use((error: unknown, _req: Request, res: Response, next: NextFunction) => {
    if (error instanceof z.ZodError) return res.status(400).json({ error: 'Invalid request.' });
    const status = statusOf(error);
    if (status) return res.status(status).json({ error: (error as Error).message });
    next(error);
  });
  return router;
}
