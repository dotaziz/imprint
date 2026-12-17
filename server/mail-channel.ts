import type { AwayBatch } from '../shared/away.js';
import type { AwayDriver, InboundReply, Outgoing } from './away-channel.js';
import type { AwayBatchStore } from './away-batches.js';
import type { Composed } from './away-message.js';
import { AwayError } from './away-store.js';
import { imapClient, MailInbox, type InboxOptions } from './mail-inbox.js';
import { mailFailure, mailReady, sendMail, smtpTransport, type MailConfig } from './mail-transport.js';

const signature = (c: MailConfig) => JSON.stringify([c.address, c.user, c.password, c.imapHost, c.imapPort]);

/** Questions by email over SMTP; replies read from the same mailbox over IMAP. */
export class MailChannel implements AwayDriver {
  readonly channel = 'email' as const;
  private inbox: MailInbox | null = null;
  private inboxFor = '';

  constructor(private readonly config: () => MailConfig, private readonly batches: AwayBatchStore, private readonly options: InboxOptions = {}) {}

  ready() { return mailReady(this.config()); }

  sync(onReply: (reply: InboundReply) => void) {
    const config = this.config();
    if (!mailReady(config)) return this.stop();
    if (this.inbox && this.inboxFor === signature(config)) return;
    this.stop();
    this.inboxFor = signature(config);
    this.inbox = new MailInbox(config, () => this.batches.threadIds('email'), {
      get: () => { const raw = this.batches.state('email:cursor'); return raw ? JSON.parse(raw) : undefined; },
      set: value => this.batches.setState('email:cursor', JSON.stringify(value)),
    }, onReply, this.options);
    this.inbox.start();
  }

  stop() { this.inbox?.stop(); this.inbox = null; this.inboxFor = ''; }

  /** Checks for replies now, for tests and a manual refresh. */
  check() { return this.inbox?.check() ?? Promise.resolve(); }

  async sendBatch(_batch: AwayBatch, message: Composed) {
    return { threadIds: [await this.send(message)], opened: true };
  }

  async sendQuestions(_batch: AwayBatch, message: Composed) { return [await this.send(message)]; }

  async reply(batch: AwayBatch, to: InboundReply, message: Outgoing) {
    const references = [...new Set([...batch.threadIds, ...to.threadRefs, to.messageId])].slice(-20);
    return [await this.send({ ...message, subject: `Re: ${message.subject}` }, to.messageId, references, message.images)];
  }

  private async send(message: Composed, inReplyTo?: string, references?: string[], images: Outgoing['images'] = []) {
    try {
      return await sendMail(this.config(), { subject: message.subject, text: message.text, html: message.html, ...(inReplyTo ? { inReplyTo } : {}), ...(references ? { references } : {}),
        attachments: images.map(image => ({ filename: image.filename, content: image.data, contentType: 'image/jpeg' })) });
    } catch (error) { throw new AwayError(502, mailFailure(error, 'SMTP')); }
  }

  /** Logs in to IMAP, then sends a short message over SMTP. */
  async test() {
    const config = this.config();
    if (!config.address || !config.smtpHost || !config.imapHost || !config.password) throw new AwayError(400, 'Fill in the address, servers and app password first.');
    const client = imapClient(config);
    client.on('error', () => undefined);
    try { await client.connect(); await client.logout(); }
    catch (error) { client.close(); throw new AwayError(502, mailFailure(error, 'IMAP')); }
    const smtp = smtpTransport(config);
    try { await smtp.verify(); } catch (error) { throw new AwayError(502, mailFailure(error, 'SMTP')); } finally { smtp.close(); }
    await this.send({ subject: 'Imprint is set up', text: 'Questions will arrive here. Reply in the thread with a photo of your answers, or a voice note.',
      html: '<p>Questions will arrive here. Reply in the thread with a photo of your answers, or a voice note.</p>' });
  }
}
