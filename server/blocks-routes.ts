import { Router } from 'express';
import { frameDocument } from 'imprint-plugin/frame';
import type { BlockSpec } from '../shared/blocks.js';
import { uuidPattern } from './library-routes.js';
import { pluginFrameHeaders } from './plugins-routes.js';
import { CODE_FRAME_CSP, codeFrameDocument, sandboxPluginCode } from './blocks-frame.js';

/** The frame's own headers: the sandbox and the no-network policy hold even if the document is opened outside its iframe. */
export const codeFrameHeaders = {
  ...pluginFrameHeaders,
  'Content-Security-Policy': `${CODE_FRAME_CSP}; sandbox allow-scripts; frame-ancestors 'self'`,
};

export function blocksRoutes(blockOf: (itemId: string) => BlockSpec | undefined) {
  const router = Router();
  const codeFrame = codeFrameDocument();
  router.get('/code-frame', (_req, res) => { res.set(codeFrameHeaders).send(codeFrame); });
  router.get('/sandbox/:itemId', (req, res) => {
    const block = uuidPattern.test(req.params.itemId) ? blockOf(req.params.itemId) : undefined;
    if (block?.kind !== 'sandbox') return res.status(404).json({ error: 'No such block.' });
    res.set(pluginFrameHeaders).send(frameDocument({ code: sandboxPluginCode(block.script), styles: '#root{padding:var(--imprint-space-3)}' }));
  });
  return router;
}
