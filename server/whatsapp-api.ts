import { AwayError } from './away-store.js';

/** The stored WhatsApp settings the sender needs, secrets included. */
export interface WhatsAppConfig { enabled: boolean; number: string; phoneNumberId: string; accessToken?: string; appSecret?: string; verifyToken?: string }

export const whatsappReady = (c: WhatsAppConfig) => c.enabled && !!c.number && !!c.phoneNumberId && !!c.accessToken && !!c.appSecret;

const GRAPH = 'https://graph.facebook.com/v23.0';
/** The approved template that opens a conversation: body "You have {{1}} questions for {{2}}." */
export const OPENING_TEMPLATE = process.env.IMPRINT_WHATSAPP_TEMPLATE || 'imprint_questions';
const TEMPLATE_LANGUAGE = process.env.IMPRINT_WHATSAPP_TEMPLATE_LANGUAGE || 'en';
const MAX_TEXT = 4096;
const MAX_MEDIA_BYTES = 16_000_000;

/** WhatsApp Business Cloud API calls Imprint makes. The base URL can point at a local fake for tests. */
export class WhatsAppApi {
  constructor(private readonly config: () => WhatsAppConfig, private readonly base = process.env.IMPRINT_WHATSAPP_API_BASE || GRAPH, private readonly fetcher: typeof fetch = fetch) {}

  private headers() {
    const token = this.config().accessToken;
    if (!token) throw new AwayError(400, 'Fill in the access token first.');
    return { Authorization: `Bearer ${token}` };
  }

  private async call<T>(path: string, init: RequestInit): Promise<T> {
    let response: Response;
    try { response = await this.fetcher(`${this.base}${path}`, { ...init, headers: { ...this.headers(), ...init.headers }, signal: AbortSignal.timeout(30_000) }); }
    catch { throw new AwayError(502, 'Could not reach WhatsApp.'); }
    const body = await response.json().catch(() => ({})) as T & { error?: { code?: number } };
    if (!response.ok) throw new AwayError(502, failure(response.status, body.error?.code));
    return body;
  }

  private async message(payload: Record<string, unknown>): Promise<string> {
    const { phoneNumberId, number } = this.config();
    const body = await this.call<{ messages?: { id: string }[] }>(`/${phoneNumberId}/messages`, { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ messaging_product: 'whatsapp', recipient_type: 'individual', to: number.replace(/^\+/, ''), ...payload }) });
    const id = body.messages?.[0]?.id;
    if (!id) throw new AwayError(502, 'WhatsApp did not accept the message.');
    return id;
  }

  template(name: string, language: string, parameters: string[] = []) {
    return this.message({ type: 'template', template: { name, language: { code: language },
      ...(parameters.length ? { components: [{ type: 'body', parameters: parameters.map(text => ({ type: 'text', text })) }] } : {}) } });
  }

  opening(count: number, area: string) { return this.template(OPENING_TEMPLATE, TEMPLATE_LANGUAGE, [String(count), area]); }

  /** Long text goes as several messages; returns every id. */
  async text(body: string, replyTo?: string): Promise<string[]> {
    const ids: string[] = [];
    for (const part of chunks(body, MAX_TEXT)) ids.push(await this.message({ type: 'text', text: { body: part, preview_url: false }, ...(replyTo && !ids.length ? { context: { message_id: replyTo } } : {}) }));
    return ids;
  }

  async image(data: Buffer, caption: string, replyTo?: string): Promise<string> {
    const form = new FormData();
    form.set('messaging_product', 'whatsapp');
    form.set('type', 'image/jpeg');
    form.set('file', new Blob([new Uint8Array(data)], { type: 'image/jpeg' }), 'feedback.jpg');
    const { id } = await this.call<{ id?: string }>(`/${this.config().phoneNumberId}/media`, { method: 'POST', body: form });
    if (!id) throw new AwayError(502, 'WhatsApp did not accept the photo.');
    return this.message({ type: 'image', image: { id, caption: caption.slice(0, 1024) }, ...(replyTo ? { context: { message_id: replyTo } } : {}) });
  }

  /** Media the learner sent: look up its short-lived URL, then fetch it with the token. */
  async download(mediaId: string): Promise<{ mimeType: string; data: Buffer }> {
    const meta = await this.call<{ url?: string; mime_type?: string; file_size?: number }>(`/${encodeURIComponent(mediaId)}`, { method: 'GET' });
    if (!meta.url || (meta.file_size ?? 0) > MAX_MEDIA_BYTES) throw new AwayError(502, 'Could not fetch the media from WhatsApp.');
    const response = await this.fetcher(meta.url, { headers: this.headers(), signal: AbortSignal.timeout(60_000) }).catch(() => null);
    if (!response?.ok) throw new AwayError(502, 'Could not fetch the media from WhatsApp.');
    const data = Buffer.from(await response.arrayBuffer());
    if (data.length > MAX_MEDIA_BYTES) throw new AwayError(502, 'The media is too large.');
    return { mimeType: (meta.mime_type ?? response.headers.get('content-type') ?? 'application/octet-stream').split(';')[0].trim().toLowerCase(), data };
  }
}

function failure(status: number, code?: number) {
  if (status === 401 || code === 190) return 'WhatsApp refused the access token.';
  if (code === 131047) return 'The conversation window has closed; questions will open with the template next time.';
  if (code === 132001) return `WhatsApp has no approved template named ${OPENING_TEMPLATE}.`;
  if (code === 131030) return 'This number is not allowed to receive messages from your WhatsApp app yet.';
  return 'WhatsApp did not accept the message.';
}

export function chunks(text: string, size: number): string[] {
  const parts: string[] = [];
  let rest = text;
  while (rest.length > size) {
    const cut = Math.max(rest.lastIndexOf('\n\n', size), rest.lastIndexOf('\n', size), Math.floor(size / 2));
    parts.push(rest.slice(0, cut).trimEnd());
    rest = rest.slice(cut).trimStart();
  }
  return [...parts, rest].filter(Boolean);
}
