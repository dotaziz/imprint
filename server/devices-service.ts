import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { mkdir, stat } from 'node:fs/promises';
import { isAbsolute, join, resolve } from 'node:path';
import type { Delivery, DevicesStatus, NotesFolderStatus, PairedPhone, PairingOffer, WaitingAnswer } from '../shared/devices.js';
import type { DevicesStore } from './devices-store.js';
import { videoToAnswer, VideoError, type Transcribe } from './devices-video.js';
import type { ReadPage } from './notes-folder-ai.js';
import { NotesFolderWatcher, type NotesPage } from './notes-folder-watcher.js';

export class DevicesError extends Error { constructor(public status: number, message: string) { super(message); } }

/** The home-network listener that serves only the phone page and its routes. */
export interface PhoneListener {
  /** Opens the listener if needed and returns the phone page's base URL, or null when no home network is found. */
  open(): Promise<string | null>;
  close(): Promise<void>;
  address(): string | null;
}

export interface DevicesOptions {
  listener: PhoneListener;
  /** Local data folder; videos are unpacked under it and removed once read. */
  dataDir: string;
  transcribe?: Transcribe;
  readPage?: ReadPage;
  clock?: () => Date;
  watcher?: { pollMs?: number; settleMs?: number };
}

const OFFER_MS = 10 * 60_000;
/** The desktop polls about every 2 s while an answer is open; after this it is no longer waiting. */
const WAITING_MS = 10_000;
/** A notes page counts for an open question set when it changed on the set's day, no earlier than this before the set opened. */
const PAGE_SLACK_MS = 5 * 60_000;
const SEEN_WRITE_MS = 60_000;
const MAX_HELD = 8;

const sha = (value: string) => createHash('sha256').update(value).digest('hex');
const sameHash = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));
const localDay = (at: Date) => `${at.getFullYear()}-${String(at.getMonth() + 1).padStart(2, '0')}-${String(at.getDate()).padStart(2, '0')}`;

type Waiting = WaitingAnswer & { at: number };
type OpenSet = { id: string; openedAt: number };

/** Phones paired over the home network, the synced notes folder, and the answers on the desktop waiting for what they send. */
export class DevicesService {
  private offer: { tokenHash: string; expiresAt: number; url: string } | null = null;
  private waiting = new Map<string, Waiting>();
  private inbox = new Map<string, Delivery[]>();
  /** Notes pages held for a question of the open set until the desktop reaches it, keyed "set#number". */
  private held = new Map<string, Delivery[]>();
  private openSet: OpenSet | null = null;
  private seenWrites = new Map<string, number>();
  private readonly watcher: NotesFolderWatcher;
  private readonly clock: () => Date;

  constructor(private readonly store: DevicesStore, private readonly options: DevicesOptions) {
    this.clock = options.clock ?? (() => new Date());
    this.watcher = new NotesFolderWatcher(store, page => this.notesPage(page), { ...options.watcher, clock: this.clock });
  }

  async recover() {
    if (this.store.phones().length) await this.options.listener.open().catch(() => null);
    const folder = this.store.notesFolder();
    if (folder) await this.watcher.start(folder, false);
  }

  async stop() {
    this.watcher.stop();
    await this.options.listener.close();
  }

  status(): DevicesStatus {
    return { phones: this.store.phones(), pairing: this.liveOffer(), address: this.options.listener.address(), notesFolder: this.folderStatus() };
  }

  // Pairing

  async startPairing(): Promise<PairingOffer> {
    const base = await this.options.listener.open();
    if (!base) { await this.closeIfIdle(); throw new DevicesError(409, 'No home network found. Connect this computer to Wi-Fi and try again.'); }
    const token = randomBytes(24).toString('base64url');
    const expiresAt = this.clock().getTime() + OFFER_MS;
    const url = `${base}/#pair=${token}`;
    this.offer = { tokenHash: sha(token), expiresAt, url };
    return { url, expiresAt: new Date(expiresAt).toISOString() };
  }

  async cancelPairing() {
    this.offer = null;
    await this.closeIfIdle();
    return this.status();
  }

  /** Exchanges the one-time token for the phone's long-lived credential, "id.secret". */
  pair(token: string, name: string): string {
    const offer = this.liveOffer() && this.offer;
    if (!offer || !sameHash(sha(token), offer.tokenHash)) throw new DevicesError(403, 'This pairing code has expired. Show a new one on your computer.');
    this.offer = null;
    const secret = randomBytes(32).toString('base64url');
    const now = this.clock().toISOString();
    const phone: PairedPhone = { id: randomUUID(), name: name.trim().slice(0, 60) || 'Phone', pairedAt: now, lastSeenAt: now };
    this.store.addPhone(phone, sha(secret));
    return `${phone.id}.${secret}`;
  }

  /** The paired phone a credential belongs to, or null once revoked. */
  phone(credential: string | undefined): string | null {
    const [id, secret] = (credential ?? '').split('.');
    if (!id || !secret) return null;
    const hash = this.store.phoneSecret(id);
    if (!hash || !sameHash(sha(secret), hash)) return null;
    const now = this.clock().getTime();
    if (now - (this.seenWrites.get(id) ?? 0) > SEEN_WRITE_MS) { this.seenWrites.set(id, now); this.store.seen(id, new Date(now).toISOString()); }
    return id;
  }

  async revoke(id: string) {
    if (!this.store.revoke(id, this.clock().toISOString())) throw new DevicesError(404, 'Phone not found.');
    await this.closeIfIdle();
    return this.status();
  }

  private liveOffer(): PairingOffer | null {
    if (this.offer && this.offer.expiresAt <= this.clock().getTime()) this.offer = null;
    return this.offer && { url: this.offer.url, expiresAt: new Date(this.offer.expiresAt).toISOString() };
  }

  private async closeIfIdle() {
    if (!this.store.phones().length && !this.liveOffer()) await this.options.listener.close();
  }

  // Waiting answers

  /** Marks an answer as waiting and hands over whatever has arrived for it. */
  collect(target: WaitingAnswer): Delivery[] {
    const now = this.clock().getTime();
    this.waiting.set(target.key, { ...target, at: now });
    if (target.set && this.openSet?.id !== target.set) {
      this.openSet = { id: target.set, openedAt: now };
      for (const key of this.held.keys()) if (!key.startsWith(target.set + '#')) this.held.delete(key);
    }
    const delivered = this.inbox.get(target.key) ?? [];
    this.inbox.delete(target.key);
    if (target.set && target.number) {
      const key = `${target.set}#${target.number}`;
      delivered.push(...this.held.get(key) ?? []);
      this.held.delete(key);
    }
    return delivered;
  }

  release(key: string) { this.waiting.delete(key); }

  /** The answer the learner is on right now, if any. */
  current(): Waiting | null {
    const now = this.clock().getTime();
    let latest: Waiting | null = null;
    for (const [key, entry] of this.waiting) {
      if (now - entry.at > WAITING_MS) this.waiting.delete(key);
      else if (!latest || entry.at > latest.at) latest = entry;
    }
    return latest;
  }

  private deliver(key: string, delivery: Delivery) {
    this.inbox.set(key, [...this.inbox.get(key) ?? [], delivery].slice(-MAX_HELD));
  }

  // From the phone

  photos(images: string[]) {
    const target = this.current();
    if (!target) throw new DevicesError(409, 'Nothing is waiting on your computer.');
    this.deliver(target.key, { id: randomUUID(), source: 'phone', images, createdAt: this.clock().toISOString() });
  }

  /** Reserves the waiting answer before the upload is read, so a slow video still lands where it was meant to. */
  videoTarget(): string {
    const target = this.current();
    if (!target) throw new DevicesError(409, 'Nothing is waiting on your computer.');
    return target.key;
  }

  async videoWorkDir() {
    const dir = join(this.options.dataDir, 'phone-uploads', randomUUID());
    await mkdir(dir, { recursive: true });
    return dir;
  }

  async video(key: string, file: string, workDir: string) {
    try {
      const answer = await videoToAnswer(file, workDir, this.options.transcribe);
      this.deliver(key, { id: randomUUID(), source: 'phone', ...answer, createdAt: this.clock().toISOString() });
    } catch (error) {
      throw error instanceof VideoError ? new DevicesError(422, error.message) : error;
    }
  }

  // Notes folder

  async setNotesFolder(path: string | null): Promise<NotesFolderStatus> {
    if (path === null) {
      this.watcher.stop();
      this.store.setNotesFolder(null, this.clock().toISOString());
      return this.folderStatus();
    }
    const folder = resolve(path.trim());
    if (!isAbsolute(path.trim())) throw new DevicesError(400, 'Enter the full path of the folder.');
    const info = await stat(folder).catch(() => null);
    if (!info?.isDirectory()) throw new DevicesError(400, 'That folder was not found.');
    this.store.setNotesFolder(folder, this.clock().toISOString());
    await this.watcher.start(folder, true);
    return this.folderStatus();
  }

  private folderStatus(): NotesFolderStatus {
    const path = this.store.notesFolder();
    return { path, state: path ? this.watcher.state : 'off', lastPageAt: path ? this.store.lastPageAt() : null };
  }

  /** Matches a new or changed notes page to the open question set: by the day it changed, then by the question numbers written on it. */
  async notesPage(page: NotesPage) {
    const now = this.clock();
    const changed = new Date(page.changedAt);
    const set = this.openSet && localDay(changed) === localDay(new Date(this.openSet.openedAt)) && changed.getTime() >= this.openSet.openedAt - PAGE_SLACK_MS ? this.openSet : null;
    const answering = this.current();
    if ((!set && !answering) || !this.options.readPage) return;
    const reading = await this.options.readPage(page.image).catch(() => null);
    if (!reading?.work) return;
    const delivery = (): Delivery => ({ id: randomUUID(), source: 'folder', images: [page.image], createdAt: now.toISOString() });
    if (set && reading.numbers.length) {
      for (const number of reading.numbers) {
        if (answering?.set === set.id && answering.number === number) this.deliver(answering.key, delivery());
        else { const key = `${set.id}#${number}`; this.held.set(key, [...this.held.get(key) ?? [], delivery()].slice(-MAX_HELD)); }
      }
    } else if (answering) this.deliver(answering.key, delivery());
  }
}
