import { createHmac, timingSafeEqual } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';

export interface WhatsAppInbound {
  id: string; from: string; timestamp: Date; contextId?: string; text?: string;
  media?: { id: string; mimeType: string; filename?: string };
}
export interface WebhookSecrets { appSecret?: string; verifyToken?: string; number: string }

const MAX_BODY = 1_000_000;

export function validSignature(appSecret: string, raw: Buffer, header: string | undefined): boolean {
  if (!header?.startsWith('sha256=')) return false;
  const expected = Buffer.from(createHmac('sha256', appSecret).update(raw).digest('hex'));
  const given = Buffer.from(header.slice(7));
  return given.length === expected.length && timingSafeEqual(given, expected);
}

type RawMessage = { id?: string; from?: string; timestamp?: string; type?: string; context?: { id?: string }; text?: { body?: string }; button?: { text?: string }; interactive?: unknown;
  image?: { id?: string; mime_type?: string; caption?: string }; audio?: { id?: string; mime_type?: string }; document?: { id?: string; mime_type?: string; filename?: string; caption?: string } };

/** The learner's messages in a Cloud API webhook payload; anything from another number is dropped. */
export function inboundMessages(payload: unknown, number: string): WhatsAppInbound[] {
  const learner = number.replace(/^\+/, '');
  const entries = (payload as { entry?: { changes?: { value?: { messages?: RawMessage[] } }[] }[] })?.entry ?? [];
  return entries.flatMap(entry => entry.changes ?? []).flatMap(change => change.value?.messages ?? []).flatMap((m): WhatsAppInbound[] => {
    if (!m.id || m.from !== learner) return [];
    const base = { id: m.id, from: m.from, timestamp: new Date(Number(m.timestamp ?? 0) * 1000 || Date.now()), ...(m.context?.id ? { contextId: m.context.id } : {}) };
    const media = m.image ?? m.audio ?? m.document;
    if (media?.id) return [{ ...base, media: { id: media.id, mimeType: media.mime_type ?? 'application/octet-stream', ...(m.document?.filename ? { filename: m.document.filename } : {}) },
      ...((m.image?.caption ?? m.document?.caption) ? { text: m.image?.caption ?? m.document?.caption } : {}) }];
    return [{ ...base, text: m.text?.body ?? m.button?.text ?? '' }];
  });
}

/**
 * A loopback-only listener that serves nothing but the webhook, so a tunnel pointed at it exposes no other part of Imprint.
 * Calls without a valid Meta signature are refused before the body is read as JSON.
 */
export class WhatsAppWebhook {
  private server: Server | null = null;

  constructor(private readonly secrets: () => WebhookSecrets, private readonly onMessage: (message: WhatsAppInbound) => void) {}

  get port() { return (this.server?.address() as AddressInfo | null)?.port; }

  listen(port: number): Promise<void> {
    if (this.server) return Promise.resolve();
    const server = createServer((req, res) => void this.handle(req, res));
    this.server = server;
    return new Promise((resolve, reject) => {
      server.once('error', error => { this.server = null; reject(error); });
      server.listen(port, '127.0.0.1', () => resolve());
    });
  }

  close(): Promise<void> {
    const server = this.server;
    this.server = null;
    return new Promise(resolve => server ? server.close(() => resolve()) : resolve());
  }

  async handle(req: IncomingMessage, res: ServerResponse) {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    const end = (status: number, body = '') => { res.writeHead(status, { 'Content-Type': 'text/plain', 'Cache-Control': 'no-store' }); res.end(body); };
    if (url.pathname !== '/webhook') return end(404);
    const secrets = this.secrets();
    if (req.method === 'GET') {
      const token = url.searchParams.get('hub.verify_token') ?? '';
      const ok = url.searchParams.get('hub.mode') === 'subscribe' && !!secrets.verifyToken && token.length === secrets.verifyToken.length && timingSafeEqual(Buffer.from(token), Buffer.from(secrets.verifyToken));
      return ok ? end(200, url.searchParams.get('hub.challenge') ?? '') : end(403);
    }
    if (req.method !== 'POST') return end(405);
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of req) {
      size += (chunk as Buffer).length;
      if (size > MAX_BODY) return end(413);
      chunks.push(chunk as Buffer);
    }
    const raw = Buffer.concat(chunks);
    if (!secrets.appSecret || !validSignature(secrets.appSecret, raw, req.headers['x-hub-signature-256'] as string | undefined)) return end(401);
    let payload: unknown;
    try { payload = JSON.parse(raw.toString('utf8')); } catch { return end(400); }
    end(200);
    for (const message of inboundMessages(payload, secrets.number)) this.onMessage(message);
  }
}
