import { createHash } from 'node:crypto';
import { watch, type FSWatcher } from 'node:fs';
import { readdir, readFile, stat } from 'node:fs/promises';
import { extname, join } from 'node:path';
import type { NotesFolderState } from '../shared/devices.js';
import type { DevicesStore } from './devices-store.js';
import { renderPdfPages } from './notes-folder-pages.js';

export type NotesPage = { file: string; page: number; image: string; changedAt: string };

const PAGE_TYPES: Record<string, string> = { '.pdf': 'application/pdf', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp' };
/** Learners write on the newest pages of a notebook; older pages are not re-read on every sync. */
const RECENT_PAGES = 20;
const COMPARE_WIDTH = 360;
const PAGE_WIDTH = 1400;
const MAX_IMAGE_BYTES = 5_000_000;
const MAX_FILES = 500;
const MAX_DEPTH = 4;
const SETTLE_MS = 2_000;
const POLL_MS = 30_000;

const digest = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');

/** Watches the folder a notes app backs up to and reports each new or changed page once. */
export class NotesFolderWatcher {
  private path: string | null = null;
  private watcher?: FSWatcher;
  private poll?: ReturnType<typeof setInterval>;
  private settle?: ReturnType<typeof setTimeout>;
  private seen = new Map<string, string>();
  private scanning?: Promise<void>;
  private again = false;
  private baseline = false;
  state: NotesFolderState = 'off';

  constructor(private readonly store: DevicesStore, private readonly onPage: (page: NotesPage) => Promise<void>,
    private readonly options: { pollMs?: number; settleMs?: number; clock?: () => Date } = {}) {}

  /** baseline: record what is already there without reporting it, as when the folder is first chosen. */
  start(path: string, baseline: boolean) {
    this.stop();
    this.path = path; this.baseline = baseline; this.state = 'watching';
    try {
      this.watcher = watch(path, { recursive: true, persistent: false }, () => this.changed());
      this.watcher.on('error', () => { this.watcher?.close(); this.watcher = undefined; });
    } catch { /* The poll still notices changes, and the scan reports a missing folder. */ }
    this.poll = setInterval(() => void this.scan(), this.options.pollMs ?? POLL_MS);
    this.poll.unref();
    return this.scan();
  }

  stop() {
    this.watcher?.close(); this.watcher = undefined;
    clearInterval(this.poll); clearTimeout(this.settle);
    this.path = null; this.seen.clear(); this.state = 'off';
  }

  private changed() {
    clearTimeout(this.settle);
    this.settle = setTimeout(() => void this.scan(), this.options.settleMs ?? SETTLE_MS);
    this.settle.unref();
  }

  scan(): Promise<void> {
    if (this.scanning) { this.again = true; return this.scanning; }
    this.scanning = (async () => {
      do { this.again = false; await this.scanOnce(); } while (this.again && this.path);
    })().finally(() => { this.scanning = undefined; });
    return this.scanning;
  }

  private async scanOnce() {
    const root = this.path;
    if (!root) return;
    let files: string[];
    try {
      if (!(await stat(root)).isDirectory()) throw new Error('not a folder');
      files = await this.list(root, 0);
    } catch { this.state = 'missing'; return; }
    this.state = 'watching';
    for (const file of files) {
      if (this.path !== root) return;
      try {
        const info = await stat(file);
        const version = `${info.mtimeMs}:${info.size}`;
        if (this.seen.get(file) === version) continue;
        await this.read(file, new Date(Math.min(info.mtimeMs, this.now().getTime())).toISOString());
        this.seen.set(file, version);
      } catch { /* A file mid-sync is read again on the next change. */ }
    }
    this.baseline = false;
  }

  private async list(directory: string, depth: number): Promise<string[]> {
    const found: string[] = [];
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      if (found.length >= MAX_FILES || entry.name.startsWith('.')) continue;
      const path = join(directory, entry.name);
      if (entry.isDirectory() && depth < MAX_DEPTH) found.push(...await this.list(path, depth + 1));
      else if (entry.isFile() && PAGE_TYPES[extname(entry.name).toLowerCase()]) found.push(path);
    }
    return found.slice(0, MAX_FILES);
  }

  private async read(file: string, changedAt: string) {
    const bytes = await readFile(file);
    const type = PAGE_TYPES[extname(file).toLowerCase()];
    const known = this.store.pageHashes(file);
    if (type !== 'application/pdf') {
      const hash = digest(bytes);
      if (known.get(1) === hash) return;
      if (!this.baseline && bytes.length <= MAX_IMAGE_BYTES) await this.onPage({ file, page: 1, image: `data:${type};base64,${bytes.toString('base64')}`, changedAt });
      this.store.putPageHash(file, 1, hash, this.now().toISOString());
      return;
    }
    const thumbs = await renderPdfPages(new Uint8Array(bytes), { last: RECENT_PAGES }, COMPARE_WIDTH);
    const changed = thumbs.pages.filter(page => known.get(page.page) !== digest(page.png));
    if (!changed.length) return;
    const full = this.baseline ? [] : (await renderPdfPages(new Uint8Array(bytes), { pages: changed.map(page => page.page) }, PAGE_WIDTH)).pages;
    for (const page of changed) {
      const image = full.find(rendered => rendered.page === page.page);
      if (image && image.png.length <= MAX_IMAGE_BYTES) await this.onPage({ file, page: page.page, image: 'data:image/png;base64,' + image.png.toString('base64'), changedAt });
      this.store.putPageHash(file, page.page, digest(page.png), this.now().toISOString());
    }
  }

  private now() { return this.options.clock?.() ?? new Date(); }
}
