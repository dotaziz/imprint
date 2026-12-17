import { Router, type NextFunction, type Request, type Response } from 'express';
import { z } from 'zod';
import { AwayError, type AwayStore } from './away-store.js';

const empty = z.object({}).strict();
const labels: Record<string, string> = { address: 'address', user: 'user name', smtpHost: 'SMTP server', smtpPort: 'SMTP port', imapHost: 'IMAP server',
  imapPort: 'IMAP port', password: 'app password', number: 'number', phoneNumberId: 'phone number ID', accessToken: 'access token', appSecret: 'app secret' };
export type AwayTester = { email(): Promise<void>; whatsapp(): Promise<void> };
const notReady = async () => { throw new AwayError(501, 'Not set up yet.'); };
export const unavailableTester: AwayTester = { email: notReady, whatsapp: notReady };

export function awayRoutes(store: AwayStore, tester: AwayTester = unavailableTester) {
  const router = Router();
  router.use((_req, res, next) => { res.setHeader('Cache-Control', 'private, no-store'); next(); });
  router.get('/', (_req, res) => { res.json(store.view()); });
  router.patch('/email', (req, res) => { res.json(store.patchEmail(req.body ?? {})); });
  router.patch('/whatsapp', (req, res) => { res.json(store.patchWhatsApp(req.body ?? {})); });
  router.post('/email/test', async (req, res) => { empty.parse(req.body ?? {}); await tester.email(); res.json({ ok: true }); });
  router.post('/whatsapp/test', async (req, res) => { empty.parse(req.body ?? {}); await tester.whatsapp(); res.json({ ok: true }); });
  router.use((error: unknown, _req: Request, res: Response, next: NextFunction) => {
    if (error instanceof z.ZodError) {
      const field = labels[String(error.issues[0]?.path[0])];
      return res.status(400).json({ error: field ? `Check the ${field}.` : 'Invalid request.' });
    }
    if (error instanceof AwayError) return res.status(error.status).json({ error: error.message });
    next(error);
  });
  return router;
}
