import { Router, type NextFunction, type Request, type Response } from 'express';
import { z } from 'zod';
import type { Preferences } from '../shared/preferences.js';
import type { AnswersAI } from './answers-ai.js';
import type { LibraryStore } from './library-contracts.js';
import { RouteError, statusOf } from './library-routes.js';
import { shownPrompt } from './practice-service.js';

/** "Watch while I work" samples about one frame every 20 s; anything faster is refused. */
export const WATCH_INTERVAL_MS = 15_000;

const watchSchema = z.object({ itemId: z.string().min(1).max(200), image: z.string().regex(/^data:image\/(jpeg|png|webp);base64,/).max(7_000_000) }).strict();

/** Mounted under /api/answers. The frame is used for one hint and never stored. */
export function answersRoutes(options: { library: LibraryStore; ai: AnswersAI | null; preferences: () => Preferences; clock?: () => number }) {
  const router = Router();
  const clock = options.clock ?? Date.now;
  let last = -Infinity;
  router.use((_req, res, next) => { res.setHeader('Cache-Control', 'private, no-store'); next(); });
  router.post('/watch', async (req, res) => {
    const { itemId, image } = watchSchema.parse(req.body);
    if (!options.preferences().watchWhileWorking) throw new RouteError(403, 'Turn on "watch while I work" in Settings first.');
    if (clock() - last < WATCH_INTERVAL_MS) return res.json({ hint: null });
    const concepts = options.library.readConcepts({ status: 'active' });
    const item = options.library.readItems(concepts.map(concept => concept.id)).find(candidate => candidate.id === itemId);
    const concept = concepts.find(candidate => candidate.id === item?.conceptId);
    if (!item || !concept) throw new RouteError(404, 'Question not found.');
    if (!options.ai) throw new RouteError(503, 'The main tutor is not connected. Connect it and retry.');
    last = clock();
    const hint = await options.ai.watchHint({ prompt: shownPrompt(item, concept), reference: item.reference, sourceQuote: item.sourceQuote, image });
    res.json({ hint });
  });
  router.use((error: unknown, _req: Request, res: Response, next: NextFunction) => {
    if (error instanceof z.ZodError) return res.status(400).json({ error: 'Invalid request.' });
    const status = statusOf(error);
    if (status) return res.status(status).json({ error: (error as Error).message });
    next(error);
  });
  return router;
}
