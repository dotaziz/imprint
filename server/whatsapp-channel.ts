import type { AwayBatch } from '../shared/away.js';
import type { InboundAttachment } from './away-answers.js';
import type { AwayDriver, InboundReply, Outgoing } from './away-channel.js';
import type { AwayBatchStore } from './away-batches.js';
import type { Composed } from './away-message.js';
import { AwayError } from './away-store.js';
import { WhatsAppApi, whatsappReady, type WhatsAppConfig } from './whatsapp-api.js';
import { WhatsAppWebhook, type WhatsAppInbound } from './whatsapp-webhook.js';

const WINDOW_MS = 24 * 3_600_000;
const WINDOW_MARGIN_MS = 15 * 60_000;
/** Each photo is its own WhatsApp message; wait for the rest before reading them as one reply. */
const GATHER_MS = 20_000;

export interface WhatsAppOptions { port?: number; gatherMs?: number; api?: WhatsAppApi; clock?: () => Date }

/**
 * Questions by WhatsApp. Outside the 24-hour window a business may only send an approved template,
 * so a batch opens with one and the questions follow when the learner replies.
 */
export class WhatsAppChannel implements AwayDriver {
  readonly channel = 'whatsapp' as const;
  readonly api: WhatsAppApi;
  private webhook: WhatsAppWebhook | null = null;
  private gathering: { messages: WhatsAppInbound[]; timer: NodeJS.Timeout } | null = null;
  private onReply: (reply: InboundReply) => void = () => undefined;
  error = '';

  constructor(private readonly config: () => WhatsAppConfig, private readonly batches: AwayBatchStore, private readonly options: WhatsAppOptions = {}) {
    this.api = options.api ?? new WhatsAppApi(config);
  }

  ready() { return whatsappReady(this.config()); }

  sync(onReply: (reply: InboundReply) => void) {
    this.onReply = onReply;
    if (!this.ready()) return this.stop();
    if (this.webhook) return;
    const webhook = new WhatsAppWebhook(() => { const c = this.config(); return { number: c.number, ...(c.appSecret ? { appSecret: c.appSecret } : {}), ...(c.verifyToken ? { verifyToken: c.verifyToken } : {}) }; },
      message => this.gather(message));
    this.webhook = webhook;
    webhook.listen(this.options.port ?? Number(process.env.IMPRINT_WHATSAPP_WEBHOOK_PORT || 3011))
      .then(() => { this.error = ''; })
      .catch(() => { this.error = 'The webhook port is in use.'; if (this.webhook === webhook) this.webhook = null; });
  }

  stop() {
    void this.webhook?.close();
    this.webhook = null;
  }

  get webhookPort() { return this.webhook?.port; }

  private now() { return this.options.clock?.() ?? new Date(); }

  private gather(message: WhatsAppInbound) {
    this.batches.setState('whatsapp:lastInbound', message.timestamp.toISOString());
    if (this.gathering) clearTimeout(this.gathering.timer);
    const messages = [...this.gathering?.messages ?? [], message];
    const timer = setTimeout(() => { this.gathering = null; void this.flush(messages); }, this.options.gatherMs ?? GATHER_MS);
    timer.unref();
    this.gathering = { messages, timer };
  }

  private async flush(messages: WhatsAppInbound[]) {
    const attachments: InboundAttachment[] = [];
    for (const m of messages.filter(m => m.media)) {
      const filename = m.media!.filename ? { filename: m.media!.filename } : {};
      // A download that fails still counts, as work that could not be opened.
      try { const media = await this.api.download(m.media!.id); attachments.push({ ...filename, mimeType: media.mimeType, data: media.data }); }
      catch { attachments.push({ ...filename, mimeType: 'image/unknown', data: Buffer.alloc(0) }); }
    }
    const last = messages[messages.length - 1];
    this.onReply({ channel: 'whatsapp', messageId: last.id, threadRefs: [...new Set(messages.flatMap(m => m.contextId ? [m.contextId] : []))], from: last.from,
      text: messages.map(m => m.text ?? '').filter(Boolean).join('\n'), attachments, receivedAt: last.timestamp });
  }

  private windowOpen() {
    const last = this.batches.state('whatsapp:lastInbound');
    return !!last && this.now().getTime() - Date.parse(last) < WINDOW_MS - WINDOW_MARGIN_MS;
  }

  async sendBatch(batch: AwayBatch, message: Composed) {
    if (this.windowOpen()) return { threadIds: await this.api.text(message.text), opened: true };
    return { threadIds: [await this.api.opening(batch.questions.length, batch.area)], opened: false };
  }

  sendQuestions(_batch: AwayBatch, message: Composed, to: InboundReply) { return this.api.text(message.text, to.messageId); }

  async reply(_batch: AwayBatch, to: InboundReply, message: Outgoing) {
    const ids = await this.api.text(message.text, to.messageId);
    for (const image of message.images) ids.push(await this.api.image(image.data, '', to.messageId));
    return ids;
  }

  async test() {
    const c = this.config();
    if (!c.number || !c.phoneNumberId || !c.accessToken) throw new AwayError(400, 'Fill in the number, phone number ID and access token first.');
    await this.api.template('hello_world', 'en_US');
  }
}
