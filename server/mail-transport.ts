import { randomUUID } from 'node:crypto';
import nodemailer from 'nodemailer';

/** The stored email settings the sender needs, password included. */
export interface MailConfig { enabled: boolean; address: string; user: string; password?: string; smtpHost: string; smtpPort: number; imapHost: string; imapPort: number }

export const mailReady = (c: MailConfig) => c.enabled && !!c.address && !!c.smtpHost && !!c.imapHost && !!c.password;
export const mailUser = (c: MailConfig) => c.user || c.address;
/** Sends from the mailbox it logs in to, so providers accept it; to the learner's address. */
export const mailFrom = (c: MailConfig) => mailUser(c).includes('@') ? mailUser(c) : c.address;

export interface MailMessage {
  subject: string; text: string; html: string; inReplyTo?: string; references?: string[];
  attachments?: { filename: string; content: Buffer; contentType: string }[];
}

/** A mail bridge on this computer, such as Proton Mail Bridge, may use a self-signed certificate or none; its traffic never leaves the machine. */
export const onThisComputer = (host: string) => ['127.0.0.1', 'localhost', '::1'].includes(host.toLowerCase());

/** Port 465 is TLS from the start; other ports must upgrade with STARTTLS, except to a bridge on this computer. */
export function smtpTransport(config: MailConfig) {
  const secure = config.smtpPort === 465;
  const local = onThisComputer(config.smtpHost);
  return nodemailer.createTransport({ host: config.smtpHost, port: config.smtpPort, secure, requireTLS: !secure && !local, ...(local ? { tls: { rejectUnauthorized: false } } : {}),
    auth: { user: mailUser(config), pass: config.password }, connectionTimeout: 20_000, greetingTimeout: 20_000, socketTimeout: 60_000, logger: false, debug: false });
}

/** Returns the new message's Message-ID. */
export async function sendMail(config: MailConfig, message: MailMessage): Promise<string> {
  const domain = mailFrom(config).split('@')[1] || 'localhost';
  const messageId = `<imprint-${randomUUID()}@${domain}>`;
  const sender = smtpTransport(config);
  try {
    await sender.sendMail({ from: { name: 'Imprint', address: mailFrom(config) }, to: config.address, subject: message.subject, text: message.text, html: message.html, messageId,
      ...(message.inReplyTo ? { inReplyTo: message.inReplyTo } : {}), ...(message.references?.length ? { references: message.references } : {}),
      ...(message.attachments?.length ? { attachments: message.attachments } : {}) });
    return messageId;
  } finally { sender.close(); }
}

/** A failure the learner can act on, without echoing server responses that may carry account details. */
export function mailFailure(error: unknown, server: 'SMTP' | 'IMAP'): string {
  const e = error as { code?: string; responseCode?: number; authenticationFailed?: boolean };
  if (e?.code === 'EAUTH' || e?.authenticationFailed || e?.responseCode === 535) return `The ${server} server refused the user name or app password.`;
  if (e?.code === 'ENOTFOUND' || e?.code === 'EDNS') return `The ${server} server name was not found.`;
  if (e?.code === 'ECONNREFUSED' || e?.code === 'ETIMEDOUT' || e?.code === 'ESOCKET' || e?.code === 'ECONNECTION') return `Could not reach the ${server} server. Check the server and port.`;
  return `The ${server} server did not accept the connection.`;
}
