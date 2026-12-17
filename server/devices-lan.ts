import express, { type NextFunction, type Request, type Response } from 'express';
import { createWriteStream, existsSync, readdirSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { networkInterfaces } from 'node:os';
import { join, relative, resolve, sep } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { Transform } from 'node:stream';
import { z } from 'zod';
import { PHONE_MAX_PHOTOS } from '../shared/devices.js';
import { DevicesError, type DevicesService, type PhoneListener } from './devices-service.js';
import { validateImage } from './schema.js';

const COOKIE = 'imprint_phone';
const COOKIE_MAX_AGE = 365 * 86_400;
const MAX_VIDEO_BYTES = 300_000_000;
const securityPolicy = "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; object-src 'none'; base-uri 'self'; frame-ancestors 'none'; form-action 'none'";

const pairSchema = z.object({ token: z.string().min(16).max(200), name: z.string().max(200) }).strict();
const photosSchema = z.object({ images: z.array(z.string().max(7_000_000)).min(1).max(PHONE_MAX_PHOTOS) }).strict();

const privateRanges = [/^192\.168\./, /^10\./, /^172\.(1[6-9]|2\d|3[01])\./];

const virtualInterface = /^(?:docker|br-|veth|virbr|vmnet|vboxnet|utun|tun|tap|wg|tailscale|zt|lo)/i;

/** This computer's address on the home network: a private IPv4 address on a real interface, preferring the usual home ranges. IMPRINT_PHONE_ADDRESS overrides it. */
export function homeAddress(): string | null {
  if (process.env.IMPRINT_PHONE_ADDRESS) return process.env.IMPRINT_PHONE_ADDRESS;
  const addresses = Object.entries(networkInterfaces()).filter(([name]) => !virtualInterface.test(name))
    .flatMap(([, infos]) => infos ?? []).filter(info => info.family === 'IPv4' && !info.internal).map(info => info.address);
  for (const range of privateRanges) { const found = addresses.find(address => range.test(address)); if (found) return found; }
  return null;
}

function cookie(req: Request, name: string) {
  for (const part of (req.headers.cookie ?? '').split(';')) {
    const [key, ...value] = part.trim().split('=');
    if (key === name) return decodeURIComponent(value.join('='));
  }
}

/** The files the phone build emitted (dist/phone): its scripts, CSS, fonts and icon. The page itself is served only at /. */
function phoneAssets(phoneDist: string): Set<string> {
  if (!existsSync(phoneDist)) return new Set();
  const files = readdirSync(phoneDist, { recursive: true, withFileTypes: true })
    .filter(entry => entry.isFile())
    .map(entry => relative(phoneDist, join(entry.parentPath, entry.name)).split(sep).join('/'))
    .filter(file => file !== 'phone.html' && !file.startsWith('.'));
  return new Set(files);
}

/** Everything a phone can reach. It is served on its own listener, so no other route of Imprint exists on the home network. */
export function phoneApp(devices: DevicesService, options: { dist: string; host: () => string | null }) {
  const app = express();
  const phoneDist = join(options.dist, 'phone');
  let assets: Set<string> | undefined;
  app.disable('x-powered-by');
  app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Security-Policy', securityPolicy);
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Cache-Control', 'no-store');
    const address = options.host();
    const hostname = (req.headers.host ?? '').replace(/:\d+$/, '');
    if (!address || hostname !== address) return res.status(403).json({ error: 'Not allowed.' });
    if (req.method !== 'GET') {
      const origin = req.headers.origin;
      if (origin && origin !== `http://${req.headers.host}`) return res.status(403).json({ error: 'Not allowed.' });
    }
    next();
  });
  const paired = (req: Request) => devices.phone(cookie(req, COOKIE));
  const requirePhone = (req: Request, res: Response, next: NextFunction) => paired(req) ? next() : res.status(401).json({ error: 'Pair this phone again from Settings on your computer.' });

  app.get('/', (_req, res) => {
    const page = join(phoneDist, 'phone.html');
    if (!existsSync(page)) return res.status(503).json({ error: 'The phone page is not built.' });
    res.sendFile('phone.html', { root: resolve(phoneDist) });
  });
  app.use((req, res, next) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') return next();
    let file: string;
    try { file = decodeURIComponent(req.path.slice(1)); } catch { return next(); }
    assets ??= phoneAssets(phoneDist);
    if (!assets.has(file)) return next();
    res.sendFile(file, { root: resolve(phoneDist) });
  });

  app.post('/api/pair', express.json({ limit: '4kb' }), (req, res) => {
    const { token, name } = pairSchema.parse(req.body);
    const credential = devices.pair(token, name);
    res.setHeader('Set-Cookie', `${COOKIE}=${encodeURIComponent(credential)}; Max-Age=${COOKIE_MAX_AGE}; Path=/; HttpOnly; SameSite=Strict`);
    res.json({ paired: true });
  });
  app.get('/api/state', (req, res) => res.json({ paired: !!paired(req), waiting: !!paired(req) && !!devices.current() }));
  app.post('/api/photos', requirePhone, express.json({ limit: '30mb' }), (req, res) => {
    const { images } = photosSchema.parse(req.body);
    try { images.forEach(validateImage); } catch { throw new DevicesError(400, 'Send JPEG, PNG or WebP photos under 5 MB each.'); }
    devices.photos(images);
    res.json({ delivered: true });
  });
  app.post('/api/video', requirePhone, async (req, res) => {
    if (!/^video\//.test(req.headers['content-type'] ?? '')) throw new DevicesError(415, 'Send a video.');
    if (Number(req.headers['content-length'] ?? 0) > MAX_VIDEO_BYTES) throw new DevicesError(413, 'Send a shorter video.');
    const key = devices.videoTarget();
    const dir = await devices.videoWorkDir();
    const file = join(dir, 'upload');
    let bytes = 0;
    const limit = new Transform({ transform(chunk: Buffer, _encoding, done) {
      bytes += chunk.length;
      done(bytes > MAX_VIDEO_BYTES ? new DevicesError(413, 'Send a shorter video.') : null, chunk);
    } });
    try { await pipeline(req, limit, createWriteStream(file)); }
    catch (error) { await rm(dir, { recursive: true, force: true }); throw error instanceof DevicesError ? error : new DevicesError(400, 'The video did not arrive. Try again.'); }
    await devices.video(key, file, dir);
    res.json({ delivered: true });
  });
  app.use((_req, res) => res.status(404).json({ error: 'Not found.' }));
  app.use((error: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (res.headersSent) return;
    if (error instanceof DevicesError) return res.status(error.status).json({ error: error.message });
    if (error instanceof z.ZodError) return res.status(400).json({ error: 'Invalid request.' });
    const e = error as { type?: string; status?: number };
    if (e?.type === 'entity.too.large') return res.status(413).json({ error: 'Send fewer or smaller photos.' });
    if (e?.type === 'entity.parse.failed') return res.status(400).json({ error: 'Invalid request.' });
    res.status(500).json({ error: 'Something went wrong. Try again.' });
  });
  return app;
}

/** Binds the phone app to the home-network address only, and only while it is open. */
export class LanPhoneListener implements PhoneListener {
  private server: Server | null = null;
  private bound: string | null = null;
  private app?: express.Express;
  private opening?: Promise<string | null>;

  constructor(private readonly port: number, private readonly findAddress: () => string | null = homeAddress) {}

  attach(app: express.Express) { this.app = app; }

  address() { return this.bound ?? this.findAddress(); }

  async open(): Promise<string | null> {
    this.opening ??= this.bind().finally(() => { this.opening = undefined; });
    return this.opening;
  }

  private async bind(): Promise<string | null> {
    if (this.server && this.bound) return this.base();
    const address = this.findAddress();
    if (!address || !this.app) return null;
    const server = createServer(this.app);
    server.requestTimeout = 10 * 60_000;
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(this.port, address, () => { server.off('error', reject); resolve(); });
    });
    this.server = server; this.bound = address;
    return this.base();
  }

  private base() { return `http://${this.bound}:${(this.server!.address() as AddressInfo).port}`; }

  async close() {
    const server = this.server;
    this.server = null; this.bound = null;
    if (!server) return;
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
}
