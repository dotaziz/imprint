import { createServer as createNetServer, type Server as NetServer, type Socket } from 'node:net';
import { createServer as createHttpServer, type Server as HttpServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { SMTPServer } from 'smtp-server';
import { simpleParser, type ParsedMail } from 'mailparser';

const listen = (server: NetServer | HttpServer) => new Promise<number>(resolve => server.listen(0, '127.0.0.1', () => resolve((server.address() as AddressInfo).port)));

/** One mailbox reached over plain SMTP and IMAP on loopback: what is sent over SMTP lands in INBOX, as when Imprint mails the learner's own address. */
export class FakeMailbox {
  readonly sent: ParsedMail[] = [];
  private readonly inbox: { uid: number; raw: Buffer }[] = [];
  private nextUid = 1;
  private readonly selected = new Set<Socket>();
  private readonly sockets = new Set<Socket>();
  private smtp!: SMTPServer;
  private imap!: NetServer;
  smtpPort = 0;
  imapPort = 0;
  logins = 0;
  /** Sessions with INBOX open, that is, watching for mail. */
  get watching() { return this.selected.size; }

  constructor(private readonly user: string, private readonly password: string) {}

  async start() {
    this.smtp = new SMTPServer({ secure: false, disabledCommands: ['STARTTLS'], allowInsecureAuth: true, logger: false, authMethods: ['PLAIN', 'LOGIN'],
      onAuth: (auth, _session, done) => auth.username === this.user && auth.password === this.password ? done(null, { user: auth.username }) : done(new Error('Invalid credentials')),
      onData: (stream, _session, done) => {
        const chunks: Buffer[] = [];
        stream.on('data', chunk => chunks.push(chunk));
        stream.on('end', () => { const raw = Buffer.concat(chunks); void simpleParser(raw).then(mail => { this.sent.push(mail); this.deliver(raw); done(); }); });
      } });
    this.smtpPort = await listen(this.smtp.server as unknown as NetServer);
    this.imap = createNetServer(socket => this.session(socket));
    this.imapPort = await listen(this.imap);
  }

  async stop() {
    for (const socket of this.sockets) socket.destroy();
    await new Promise<void>(resolve => this.smtp.close(() => resolve()));
    await new Promise<void>(resolve => this.imap.close(() => resolve()));
  }

  /** A message arriving in INBOX, such as the learner's reply. */
  deliver(raw: Buffer) {
    this.inbox.push({ uid: this.nextUid++, raw });
    for (const socket of this.selected) socket.write(`* ${this.inbox.length} EXISTS\r\n`);
  }

  async waitForSent(count: number, timeoutMs = 20_000) {
    const deadline = Date.now() + timeoutMs;
    while (this.sent.length < count) {
      if (Date.now() > deadline) throw new Error(`Expected ${count} sent messages, got ${this.sent.length}`);
      await new Promise(resolve => setTimeout(resolve, 25));
    }
    return this.sent[count - 1];
  }

  private session(socket: Socket) {
    this.sockets.add(socket);
    socket.on('close', () => { this.sockets.delete(socket); this.selected.delete(socket); });
    socket.on('error', () => undefined);
    socket.write('* OK [CAPABILITY IMAP4rev1 IDLE] fake ready\r\n');
    let buffer = '';
    let idleTag = '';
    let authed = false;
    socket.on('data', chunk => {
      buffer += chunk.toString('utf8');
      let index: number;
      while ((index = buffer.indexOf('\r\n')) >= 0) {
        const line = buffer.slice(0, index);
        buffer = buffer.slice(index + 2);
        if (idleTag) {
          if (line.trim().toUpperCase() === 'DONE') { socket.write(`${idleTag} OK IDLE done\r\n`); idleTag = ''; }
          continue;
        }
        const match = /^(\S+) (?:UID )?(\S+)\s*(.*)$/i.exec(line);
        if (!match) continue;
        const [, tag, rawCommand, args] = match;
        const command = rawCommand.toUpperCase();
        const ok = (text = 'done') => socket.write(`${tag} OK ${text}\r\n`);
        switch (command) {
          case 'CAPABILITY': socket.write('* CAPABILITY IMAP4rev1 IDLE\r\n'); ok(); break;
          case 'ID': socket.write('* ID NIL\r\n'); ok(); break;
          case 'LOGIN': {
            const [user, pass] = [...args.matchAll(/"((?:[^"\\]|\\.)*)"|(\S+)/g)].map(m => (m[1] ?? m[2]).replace(/\\(.)/g, '$1'));
            if (user === this.user && pass === this.password) { authed = true; this.logins++; ok('[CAPABILITY IMAP4rev1 IDLE] logged in'); }
            else socket.write(`${tag} NO [AUTHENTICATIONFAILED] Invalid credentials\r\n`);
            break;
          }
          case 'NAMESPACE': socket.write('* NAMESPACE (("" "/")) NIL NIL\r\n'); ok(); break;
          case 'LIST': case 'LSUB': socket.write('* LIST (\\HasNoChildren) "/" INBOX\r\n'); ok(); break;
          case 'ENABLE': ok(); break;
          case 'NOOP': case 'CHECK': ok(); break;
          case 'SELECT': case 'EXAMINE':
            if (!authed) { socket.write(`${tag} NO not logged in\r\n`); break; }
            socket.write(`* FLAGS (\\Seen)\r\n* ${this.inbox.length} EXISTS\r\n* 0 RECENT\r\n* OK [UIDVALIDITY 7] ok\r\n* OK [UIDNEXT ${this.nextUid}] ok\r\n`);
            this.selected.add(socket);
            ok(command === 'EXAMINE' ? '[READ-ONLY] selected' : '[READ-WRITE] selected');
            break;
          case 'FETCH': this.fetch(socket, args); ok(); break;
          case 'IDLE': idleTag = tag; socket.write('+ idling\r\n'); break;
          case 'LOGOUT': socket.write('* BYE bye\r\n'); ok(); socket.end(); break;
          default: socket.write(`${tag} BAD unknown ${command}\r\n`);
        }
      }
    });
  }

  private fetch(socket: Socket, args: string) {
    const [range, ...rest] = args.split(' ');
    const items = rest.join(' ').toUpperCase();
    const highest = this.inbox.at(-1)?.uid ?? 0;
    const [from, to] = range.includes(':') ? range.split(':') : [range, range];
    const low = from === '*' ? highest : Number(from), high = to === '*' ? highest : Number(to);
    const [a, b] = [Math.min(low, high), Math.max(low, high)];
    this.inbox.forEach((message, index) => {
      if (message.uid < a || message.uid > b) return;
      const header = message.raw.toString('utf8').split(/\r?\n\r?\n/)[0];
      const field = (name: string) => new RegExp(`^${name}:\\s*(.*(?:\\r?\\n[ \\t].*)*)`, 'im').exec(header)?.[1].replace(/\r?\n[ \t]+/g, ' ').trim();
      const parts: string[] = [`UID ${message.uid}`];
      if (items.includes('RFC822.SIZE')) parts.push(`RFC822.SIZE ${message.raw.length}`);
      if (items.includes('ENVELOPE')) {
        const q = (value?: string) => value ? `"${value.replace(/["\\]/g, '\\$&')}"` : 'NIL';
        const fromAddress = /<?([^<>\s]+)@([^<>\s]+?)>?$/.exec(field('From') ?? '');
        const address = fromAddress ? `((NIL NIL ${q(fromAddress[1])} ${q(fromAddress[2])}))` : 'NIL';
        parts.push(`ENVELOPE (${q(field('Date'))} ${q(field('Subject'))} ${address} ${address} ${address} NIL NIL NIL ${q(field('In-Reply-To'))} ${q(field('Message-ID'))})`);
      }
      const literals: Buffer[] = [];
      if (items.includes('HEADER.FIELDS')) {
        const references = field('References');
        const value = Buffer.from(references ? `References: ${references}\r\n\r\n` : '\r\n');
        parts.push(`BODY[HEADER.FIELDS (REFERENCES)] {${value.length}}`);
        literals.push(value);
      }
      if (/BODY(\.PEEK)?\[\]/.test(items)) { parts.push(`BODY[] {${message.raw.length}}`); literals.push(message.raw); }
      // Literals follow their own marker, so the fetch line is written in pieces.
      const pieces = parts.join(' ').split(/(\{\d+\})/);
      socket.write(`* ${index + 1} FETCH (`);
      let literal = 0;
      for (const piece of pieces) {
        socket.write(piece);
        if (/^\{\d+\}$/.test(piece)) { socket.write('\r\n'); socket.write(literals[literal++]); }
      }
      socket.write(')\r\n');
    });
  }
}

export interface ApiCall { method: string; path: string; body: unknown; auth?: string }

/** The few WhatsApp Cloud API routes Imprint calls, recording each call. */
export class FakeCloudApi {
  readonly calls: ApiCall[] = [];
  readonly media = new Map<string, { mimeType: string; data: Buffer }>();
  private server!: HttpServer;
  private next = 1;
  base = '';

  async start() {
    this.server = createHttpServer(async (req, res) => {
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(chunk as Buffer);
      const raw = Buffer.concat(chunks);
      const url = new URL(req.url ?? '/', 'http://127.0.0.1');
      const auth = req.headers.authorization;
      const json = (status: number, body: unknown) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(body)); };
      const contentType = req.headers['content-type'] ?? '';
      this.calls.push({ method: req.method ?? '', path: url.pathname, body: contentType.includes('json') ? JSON.parse(raw.toString('utf8')) : { bytes: raw.length }, ...(auth ? { auth } : {}) });
      if (auth !== 'Bearer synthetic-token') return json(401, { error: { code: 190 } });
      if (url.pathname.startsWith('/download/')) {
        const media = this.media.get(url.pathname.slice('/download/'.length));
        if (!media) return json(404, {});
        res.writeHead(200, { 'Content-Type': media.mimeType }); return res.end(media.data);
      }
      if (/^\/\d+\/messages$/.test(url.pathname)) return json(200, { messages: [{ id: `wamid.out${this.next++}` }] });
      if (/^\/\d+\/media$/.test(url.pathname)) return json(200, { id: `upload${this.next++}` });
      const media = this.media.get(url.pathname.slice(1));
      if (media) return json(200, { url: `${this.base}/download${url.pathname}`, mime_type: media.mimeType, file_size: media.data.length });
      json(404, { error: { code: 100 } });
    });
    this.base = `http://127.0.0.1:${await listen(this.server)}`;
  }

  stop() { return new Promise<void>(resolve => this.server.close(() => resolve())); }

  messages() { return this.calls.filter(c => /\/messages$/.test(c.path)).map(c => c.body as Record<string, unknown>); }
}
