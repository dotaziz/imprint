import { ImapFlow } from 'imapflow';
import { simpleParser, type AddressObject } from 'mailparser';
import type { InboundReply } from './away-channel.js';
import { mailUser, onThisComputer, type MailConfig } from './mail-transport.js';

export interface InboxCursor { get(): { uidValidity: string; uid: number } | undefined; set(value: { uidValidity: string; uid: number }): void }
export interface InboxOptions { pollMs?: number; retryMs?: number }

const POLL_MS = 2 * 60_000;
const RETRY_MS = 60_000;
const MAX_RETRY_MS = 15 * 60_000;
const MAX_MESSAGE_BYTES = 40_000_000;

/** Port 993 is TLS from the start; other ports must upgrade with STARTTLS, except to a bridge on this computer. */
export const imapClient = (config: MailConfig) => new ImapFlow({
  host: config.imapHost, port: config.imapPort, secure: config.imapPort === 993,
  ...(onThisComputer(config.imapHost) ? { tls: { rejectUnauthorized: false } } : config.imapPort === 993 ? {} : { doSTARTTLS: true }),
  auth: { user: mailUser(config), pass: config.password ?? '' }, logger: false, connectionTimeout: 20_000, greetingTimeout: 20_000,
});

const ids = (value: string | undefined) => (value ?? '').match(/<[^<>\s]+>/g) ?? [];
const addresses = (value: AddressObject | AddressObject[] | undefined) => (Array.isArray(value) ? value : value ? [value] : []).flatMap(a => a.value.map(v => (v.address ?? '').toLowerCase()));

/**
 * Watches INBOX for replies in Imprint's threads: IDLE when the server has it, a regular check either way.
 * Only messages that reply to Imprint's own Message-IDs are downloaded; the rest of the mailbox is never read or marked.
 */
export class MailInbox {
  private client: ImapFlow | null = null;
  private stopped = false;
  private poll: NodeJS.Timeout | null = null;
  private retry: NodeJS.Timeout | null = null;
  private retryMs: number;
  private checking: Promise<void> = Promise.resolve();
  error = '';

  constructor(private readonly config: MailConfig, private readonly known: () => Set<string>, private readonly cursor: InboxCursor,
    private readonly onReply: (reply: InboundReply) => void, private readonly options: InboxOptions = {}) {
    this.retryMs = options.retryMs ?? RETRY_MS;
  }

  start() { this.stopped = false; void this.connect(); }

  stop() {
    this.stopped = true;
    if (this.poll) clearInterval(this.poll);
    if (this.retry) clearTimeout(this.retry);
    this.poll = this.retry = null;
    const client = this.client;
    this.client = null;
    if (client) void client.logout().catch(() => client.close());
  }

  private async connect() {
    if (this.stopped) return;
    const client = imapClient(this.config);
    client.on('error', () => undefined);
    client.on('close', () => { if (this.client === client) { this.client = null; this.reconnect(); } });
    client.on('exists', () => this.check());
    try {
      await client.connect();
      if (this.stopped) { await client.logout().catch(() => undefined); return; }
      this.client = client;
      const mailbox = await client.mailboxOpen('INBOX', { readOnly: true });
      const validity = String(mailbox.uidValidity);
      const saved = this.cursor.get();
      if (!saved || saved.uidValidity !== validity) this.cursor.set({ uidValidity: validity, uid: Math.max(0, mailbox.uidNext - 1) });
      this.error = '';
      this.retryMs = this.options.retryMs ?? RETRY_MS;
      if (this.poll) clearInterval(this.poll);
      this.poll = setInterval(() => this.check(), this.options.pollMs ?? POLL_MS);
      this.poll.unref();
      await this.check();
    } catch (error) {
      this.error = error instanceof Error ? error.name : 'IMAP error';
      client.close();
      if (this.client === client) this.client = null;
      this.reconnect();
    }
  }

  private reconnect() {
    if (this.stopped || this.retry) return;
    this.retry = setTimeout(() => { this.retry = null; void this.connect(); }, this.retryMs);
    this.retry.unref();
    this.retryMs = Math.min(this.retryMs * 2, MAX_RETRY_MS);
  }

  /** Serialised, so IDLE wake-ups and the timer never overlap. */
  check(): Promise<void> {
    this.checking = this.checking.then(() => this.fetchNew()).catch(() => undefined);
    return this.checking;
  }

  private async fetchNew() {
    const client = this.client;
    const saved = this.cursor.get();
    if (!client || !saved) return;
    const known = this.known();
    const fresh: { uid: number; messageId: string; refs: string[] }[] = [];
    for await (const message of client.fetch(`${saved.uid + 1}:*`, { uid: true, envelope: true, headers: ['references'] }, { uid: true })) {
      if (message.uid <= saved.uid) continue;
      const refs = [...ids(message.envelope?.inReplyTo), ...ids(message.headers?.toString('utf8').replace(/\r?\n\s+/g, ' '))];
      fresh.push({ uid: message.uid, messageId: message.envelope?.messageId ?? `uid-${message.uid}`, refs });
    }
    for (const message of fresh.sort((a, b) => a.uid - b.uid)) {
      const ours = known.has(normalise(message.messageId)) || ownMessageId.test(message.messageId);
      if (!ours && message.refs.some(ref => known.has(normalise(ref)))) {
        const full = await client.fetchOne(String(message.uid), { uid: true, source: true, size: true }, { uid: true });
        if (full && full.source && full.source.length <= MAX_MESSAGE_BYTES) await this.deliver(full.source, message.refs);
      }
      this.cursor.set({ uidValidity: saved.uidValidity, uid: message.uid });
    }
  }

  private async deliver(source: Buffer, refs: string[]) {
    const parsed = await simpleParser(source, { skipHtmlToText: false });
    const from = addresses(parsed.from)[0] ?? '';
    const allowed = [this.config.address, mailUser(this.config)].map(a => a.toLowerCase());
    if (!allowed.includes(from)) return;
    this.onReply({ channel: 'email', messageId: parsed.messageId ?? `<${Date.now()}@unknown>`, threadRefs: [...new Set([...refs, ...ids(Array.isArray(parsed.references) ? parsed.references.join(' ') : parsed.references)])],
      from, text: parsed.text ?? '', receivedAt: parsed.date ?? new Date(),
      attachments: parsed.attachments.filter(a => a.contentDisposition !== 'inline' || a.contentType.startsWith('image/')).map(a => ({ ...(a.filename ? { filename: a.filename } : {}), mimeType: a.contentType.toLowerCase(), data: a.content })) });
  }
}

/** Imprint's own messages land in the same INBOX when the learner uses their own mailbox; they are never read as replies. */
export const ownMessageId = /^<?imprint-[0-9a-f-]{36}@/i;

export const normalise = (id: string) => id.trim().replace(/^<|>$/g, '').toLowerCase();
