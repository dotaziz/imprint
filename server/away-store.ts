import { randomBytes } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import type { AwaySettings, EmailSettings, WhatsAppSettings } from '../shared/away.js';

const host = z.string().trim().max(253).regex(/^$|^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*$/i);
const port = z.number().int().min(1).max(65535);
const secret = z.string().min(1).max(4096).nullable();

export const emailPatchSchema = z.object({
  enabled: z.boolean(), address: z.union([z.literal(''), z.email().max(254)]), user: z.string().trim().max(254),
  smtpHost: host, smtpPort: port, imapHost: host, imapPort: port, password: secret,
}).partial().strict();
export const whatsappPatchSchema = z.object({
  enabled: z.boolean(), number: z.string().transform(value => value.replace(/[\s().-]/g, '')).pipe(z.string().regex(/^$|^\+[1-9]\d{6,14}$/)), phoneNumberId: z.string().trim().regex(/^\d{0,32}$/), accessToken: secret, appSecret: secret,
}).partial().strict();

type StoredEmail = Omit<EmailSettings, 'hasPassword'> & { password?: string };
type StoredWhatsApp = Omit<WhatsAppSettings, 'hasToken' | 'hasAppSecret'> & { accessToken?: string; appSecret?: string };
const emailDefaults: StoredEmail = { enabled: false, address: '', user: '', smtpHost: '', smtpPort: 465, imapHost: '', imapPort: 993 };
const whatsappDefaults: StoredWhatsApp = { enabled: false, number: '', phoneNumberId: '' };

export class AwayError extends Error { constructor(public status: number, message: string) { super(message); } }

/** Email and WhatsApp channel settings, with their credentials, kept in the local database and never returned in full. */
export class AwayStore {
  constructor(private readonly db: DatabaseSync, private readonly learnerId: string) {
    db.exec('CREATE TABLE IF NOT EXISTS away_channels (learner_id TEXT NOT NULL, channel TEXT NOT NULL, payload TEXT NOT NULL, PRIMARY KEY (learner_id, channel))');
  }

  private read<T>(channel: string, defaults: T): T {
    const row = this.db.prepare('SELECT payload FROM away_channels WHERE learner_id = ? AND channel = ?').get(this.learnerId, channel) as { payload: string } | undefined;
    return { ...defaults, ...(row ? JSON.parse(row.payload) as Partial<T> : {}) };
  }
  private write(channel: string, value: object) {
    this.db.prepare(`INSERT INTO away_channels (learner_id, channel, payload) VALUES (?, ?, ?)
      ON CONFLICT (learner_id, channel) DO UPDATE SET payload = excluded.payload`).run(this.learnerId, channel, JSON.stringify(value));
  }

  /** Full email settings with the password, for the sender only. */
  email(): StoredEmail { return this.read('email', emailDefaults); }
  /** Full WhatsApp settings with the token, for the sender only. */
  whatsapp(): StoredWhatsApp {
    const stored = this.read('whatsapp', whatsappDefaults);
    if (stored.verifyToken) return stored;
    const withToken = { ...stored, verifyToken: randomBytes(18).toString('base64url') };
    this.write('whatsapp', withToken);
    return withToken;
  }

  view(): AwaySettings {
    const { password, ...email } = this.email();
    const { accessToken, appSecret, ...whatsapp } = this.whatsapp();
    return { email: { ...email, hasPassword: !!password }, whatsapp: { ...whatsapp, hasToken: !!accessToken, hasAppSecret: !!appSecret } };
  }

  patchEmail(raw: unknown): AwaySettings {
    const { password, ...patch } = emailPatchSchema.parse(raw);
    const next: StoredEmail = { ...this.email(), ...patch };
    if (password === null) delete next.password;
    else if (password !== undefined) next.password = password;
    if (next.enabled && (!next.address || !next.smtpHost || !next.imapHost || !next.password)) throw new AwayError(400, 'Fill in the address, servers and app password first.');
    this.write('email', next);
    return this.view();
  }

  patchWhatsApp(raw: unknown): AwaySettings {
    const { accessToken, appSecret, ...patch } = whatsappPatchSchema.parse(raw);
    const next: StoredWhatsApp = { ...this.whatsapp(), ...patch };
    if (accessToken === null) delete next.accessToken;
    else if (accessToken !== undefined) next.accessToken = accessToken;
    if (appSecret === null) delete next.appSecret;
    else if (appSecret !== undefined) next.appSecret = appSecret;
    if (next.enabled && (!next.number || !next.phoneNumberId || !next.accessToken || !next.appSecret)) throw new AwayError(400, 'Fill in the number, phone number ID, access token and app secret first.');
    this.write('whatsapp', next);
    return this.view();
  }
}
