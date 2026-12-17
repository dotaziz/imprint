import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join, resolve, sep } from 'node:path';
import { z } from 'zod';
import { METHODS, compareVersions, isMethod, parseManifest, type Permission, type PluginLearning, type PluginLibrary, type PluginManifest, type PluginMap, type PluginPassage } from 'imprint-plugin';
import { frameDocument } from 'imprint-plugin/frame';
import { localDay } from '../shared/spacing.js';
import type { Learning } from '../shared/learnings.js';
import type { LibraryCourse, LibraryDocument, LibraryWorkspace } from '../shared/library.js';
import type { PracticeMap } from '../shared/practice.js';
import type { PluginInfo, PluginNoteView, PluginSettings } from '../shared/plugins.js';
import type { PluginsStore } from './plugins-store.js';
import { readZipFiles, ZipError } from './plugins-zip.js';

export class PluginsError extends Error { constructor(public status: number, message: string) { super(message); } }

/** Everything a plugin can reach, read through Imprint's own services. */
export interface PluginSources {
  learnings(filter: { workspaceId?: string }): Learning[];
  library(): { courses: LibraryCourse[]; documents: LibraryDocument[]; workspaces: LibraryWorkspace[] };
  map(timeZone: string): Promise<PracticeMap>;
  search?(query: string, options: { workspaceId?: string; limit: number }): Promise<{ passages: PluginPassage[] }>;
  ask?(prompt: string): Promise<string>;
}

const ID = /^[a-z0-9][a-z0-9-]{1,63}$/;
const FILES = ['manifest.json', 'main.js', 'styles.css'] as const;
const SIZES = { 'manifest.json': 64_000, 'main.js': 1_000_000, 'styles.css': 256_000 };
export const DEFAULT_ASK_CAP = 20;
const RATE = { calls: 120, windowMs: 60_000 };
const DATA_BYTES = 256_000;

const zone = z.string().max(64).refine(value => { try { new Intl.DateTimeFormat('en', { timeZone: value }); return true; } catch { return false; } });
const rpcSchema = z.object({ method: z.string().max(40), params: z.unknown().optional(), timeZone: zone.optional() }).strict();
const patchSchema = z.object({ enabled: z.boolean().optional(), granted: z.array(z.string()).max(20).optional() }).strict();
const settingsSchema = z.object({ askCap: z.number().int().min(0).max(200) }).strict();
const id36 = z.string().max(100);
const params = {
  'learnings.list': z.object({ workspaceId: id36.optional(), tag: z.string().max(40).optional() }).strict(),
  'map.get': z.object({}).strict(),
  'library.list': z.object({}).strict(),
  'search': z.object({ query: z.string().trim().min(1).max(500), workspaceId: id36.optional(), limit: z.number().int().min(1).max(10).optional() }).strict(),
  'ask': z.object({ prompt: z.string().trim().min(1).max(4000) }).strict(),
  'notes.create': z.object({ workspaceId: id36, title: z.string().trim().min(1).max(120), body: z.string().max(10_000) }).strict(),
  'data.load': z.object({}).strict(),
  'data.save': z.object({ value: z.unknown() }).strict(),
};

interface Folder { id: string; path: string; manifest?: PluginManifest; error?: string }

export class PluginsService {
  private readonly calls = new Map<string, number[]>();

  constructor(private readonly store: PluginsStore, readonly folder: string, private readonly sources: PluginSources, private readonly appVersion: string) {}

  list(): PluginInfo[] { return this.folders().map(folder => this.info(folder)); }

  install(zip: Buffer): PluginInfo {
    let files: Map<string, Buffer>;
    try { files = readZipFiles(zip, FILES, SIZES['main.js'] + SIZES['styles.css'] + SIZES['manifest.json']); }
    catch (error) { throw error instanceof ZipError ? new PluginsError(400, error.message) : error; }
    const manifestFile = files.get('manifest.json'), main = files.get('main.js');
    if (!manifestFile || !main) throw new PluginsError(400, 'The .zip needs manifest.json and main.js.');
    for (const [name, data] of files) if (data.length > SIZES[name as keyof typeof SIZES]) throw new PluginsError(400, `${name} is too large.`);
    let raw: unknown;
    try { raw = JSON.parse(manifestFile.toString('utf8')); } catch { throw new PluginsError(400, 'manifest.json is not valid JSON.'); }
    const parsed = parseManifest(raw);
    if ('error' in parsed) throw new PluginsError(400, parsed.error);
    const { manifest } = parsed;
    mkdirSync(this.folder, { recursive: true });
    const target = this.pathOf(manifest.id), staging = this.pathOf(`.install-${randomUUID()}`);
    mkdirSync(staging);
    try {
      for (const [name, data] of files) writeFileSync(join(staging, name), data);
      rmSync(target, { recursive: true, force: true });
      renameSync(staging, target);
    } finally { rmSync(staging, { recursive: true, force: true }); }
    const state = this.store.state(manifest.id);
    // An update that asks for more than was granted is turned off until the learner looks again.
    if (state.enabled && manifest.permissions.some(permission => !state.granted.includes(permission))) this.store.putState(manifest.id, { ...state, enabled: false });
    return this.info(this.read(manifest.id));
  }

  patch(id: string, raw: unknown): PluginInfo {
    const request = patchSchema.parse(raw);
    const folder = this.read(id);
    const state = this.store.state(id);
    const granted = request.granted === undefined ? state.granted : request.granted;
    if (granted.some(permission => !folder.manifest?.permissions.includes(permission as Permission))) throw new PluginsError(400, 'Only the permissions this plugin asks for can be granted.');
    const enabled = request.enabled ?? state.enabled;
    if (enabled && (folder.error || !folder.manifest)) throw new PluginsError(409, folder.error ?? 'This plugin cannot be turned on.');
    this.store.putState(id, { enabled, granted: granted as Permission[] });
    return this.info(folder);
  }

  remove(id: string) {
    const folder = this.read(id);
    rmSync(folder.path, { recursive: true, force: true });
    this.store.forget(id);
    return { ok: true };
  }

  frame(id: string): string {
    const folder = this.active(id);
    const code = readFileSync(join(folder.path, 'main.js'), 'utf8');
    const stylesPath = join(folder.path, 'styles.css');
    const styles = existsSync(stylesPath) && statSync(stylesPath).size <= SIZES['styles.css'] ? readFileSync(stylesPath, 'utf8') : '';
    return frameDocument({ code, styles });
  }

  settings(): PluginSettings { return { askCap: this.store.askCap(DEFAULT_ASK_CAP), folder: this.folder }; }
  updateSettings(raw: unknown): PluginSettings { this.store.putAskCap(settingsSchema.parse(raw).askCap); return this.settings(); }

  openFolder() {
    mkdirSync(this.folder, { recursive: true });
    const opener = process.platform === 'darwin' ? 'open' : process.platform === 'win32' ? 'explorer' : 'xdg-open';
    const child = spawn(opener, [this.folder], { detached: true, stdio: 'ignore' });
    child.on('error', () => undefined);
    child.unref();
    return { ok: true };
  }

  notes(workspaceId?: string): PluginNoteView[] { return this.store.notes(workspaceId); }
  undoNote(noteId: string) {
    if (!this.store.deleteNote(noteId)) throw new PluginsError(404, 'That note is already gone.');
    return { ok: true };
  }

  /** A call from a plugin, relayed by the app. Permissions are checked again here, whatever the app already checked. */
  async rpc(id: string, raw: unknown): Promise<{ value: unknown }> {
    const request = rpcSchema.parse(raw);
    const folder = this.active(id);
    if (!isMethod(request.method) || request.method === 'views.open') throw new PluginsError(400, 'Unknown plugin call.');
    const method = request.method;
    const needs = METHODS[method];
    if (needs && !this.granted(folder).includes(needs)) throw new PluginsError(403, `This plugin was not given permission to ${needs}.`);
    this.limit(id);
    const timeZone = request.timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
    const value = await this.call(folder, method, params[method].parse(request.params ?? {}), timeZone);
    return { value: value ?? null };
  }

  private async call(folder: Folder, method: keyof typeof params, input: unknown, timeZone: string): Promise<unknown> {
    switch (method) {
      case 'learnings.list': {
        const filter = input as z.infer<typeof params['learnings.list']>;
        return this.sources.learnings({ workspaceId: filter.workspaceId }).filter(l => l.status === 'ready' && (!filter.tag || l.tags.includes(filter.tag.trim().toLowerCase())))
          .map((l): PluginLearning => ({ id: l.id, ...(l.workspaceId ? { workspaceId: l.workspaceId } : {}), documentId: l.documentId, number: l.number, title: l.title, summary: l.summary,
            points: l.points.map(p => ({ text: p.text, page: p.page })), tags: l.tags, day: l.day, fromPage: l.fromPage, toPage: l.toPage }));
      }
      case 'map.get': {
        const map = await this.sources.map(timeZone);
        const ideas = map.ideas.filter(idea => idea.state !== 'due' && idea.title);
        const kept = new Set(ideas.map(idea => idea.id));
        return { ideas: ideas.map(idea => ({ id: idea.id, areaId: idea.courseId, ...(idea.workspaceId ? { workspaceId: idea.workspaceId } : {}), ...(idea.learningId ? { learningId: idea.learningId } : {}), title: idea.title! })),
          links: (map.links ?? []).filter(link => kept.has(link.a) && kept.has(link.b)).map(link => ({ a: link.a, b: link.b, status: link.status })) } satisfies PluginMap;
      }
      case 'library.list': {
        const { courses, documents, workspaces } = this.sources.library();
        return { areas: courses.map(c => ({ id: c.id, title: c.title })), workspaces: workspaces.map(w => ({ id: w.id, areaId: w.areaId, title: w.title })),
          resources: documents.map(d => ({ id: d.id, ...(d.workspaceId ? { workspaceId: d.workspaceId } : {}), title: d.title, pageCount: d.pageCount })) } satisfies PluginLibrary;
      }
      case 'search': {
        if (!this.sources.search) throw new PluginsError(503, 'Search is not available right now.');
        const query = input as z.infer<typeof params['search']>;
        const { passages } = await this.sources.search(query.query, { workspaceId: query.workspaceId, limit: query.limit ?? 6 });
        return passages.map(({ documentId, documentTitle, pages, kind, text }) => ({ documentId, documentTitle, pages, kind, text }));
      }
      case 'ask': {
        if (!this.sources.ask) throw new PluginsError(503, 'Imprint is not connected.');
        const day = localDay(new Date().toISOString(), timeZone);
        if (this.store.asks(day) >= this.store.askCap(DEFAULT_ASK_CAP)) throw new PluginsError(429, 'Plugins have asked Imprint as often as you allow today.');
        this.store.countAsk(day, folder.id);
        return this.sources.ask((input as z.infer<typeof params['ask']>).prompt);
      }
      case 'notes.create': {
        const note = input as z.infer<typeof params['notes.create']>;
        if (!this.sources.library().workspaces.some(w => w.id === note.workspaceId)) throw new PluginsError(404, 'That workspace does not exist.');
        const view: PluginNoteView = { id: randomUUID(), workspaceId: note.workspaceId, title: note.title, body: note.body, createdAt: new Date().toISOString(),
          pluginId: folder.id, pluginName: folder.manifest!.name };
        this.store.putNote(view);
        return view;
      }
      case 'data.load': return this.store.data(folder.id);
      case 'data.save': {
        const payload = JSON.stringify((input as { value: unknown }).value ?? null);
        if (payload.length > DATA_BYTES) throw new PluginsError(413, 'Plugin data is limited to 256 KB.');
        this.store.putData(folder.id, payload);
        return null;
      }
    }
  }

  private limit(id: string) {
    const now = Date.now(), recent = (this.calls.get(id) ?? []).filter(at => now - at < RATE.windowMs);
    if (recent.length >= RATE.calls) { this.calls.set(id, recent); throw new PluginsError(429, 'This plugin is making too many calls.'); }
    recent.push(now);
    this.calls.set(id, recent);
  }

  private granted(folder: Folder): Permission[] {
    const state = this.store.state(folder.id);
    return folder.manifest ? state.granted.filter(permission => folder.manifest!.permissions.includes(permission)) : [];
  }

  private info(folder: Folder): PluginInfo {
    const state = this.store.state(folder.id);
    const m = folder.manifest;
    return { id: folder.id, name: m?.name ?? folder.id, version: m?.version ?? '', author: m?.author ?? '', description: m?.description ?? '',
      permissions: m?.permissions ?? [], granted: this.granted(folder), enabled: state.enabled && !folder.error, ...(folder.error ? { error: folder.error } : {}) };
  }

  private active(id: string): Folder {
    const folder = this.read(id);
    if (folder.error || !this.store.state(id).enabled) throw new PluginsError(404, 'This plugin is not turned on.');
    return folder;
  }

  private pathOf(name: string) {
    const root = resolve(this.folder), path = resolve(root, name);
    if (!path.startsWith(root + sep)) throw new PluginsError(400, 'Invalid plugin.');
    return path;
  }

  private read(id: string): Folder {
    if (!ID.test(id)) throw new PluginsError(400, 'Invalid plugin.');
    const path = this.pathOf(id);
    if (!existsSync(join(path, 'manifest.json'))) throw new PluginsError(404, 'No such plugin.');
    const fail = (error: string): Folder => ({ id, path, error });
    try {
      if (statSync(join(path, 'manifest.json')).size > SIZES['manifest.json']) return fail('manifest.json is too large.');
      const parsed = parseManifest(JSON.parse(readFileSync(join(path, 'manifest.json'), 'utf8')));
      if ('error' in parsed) return fail(parsed.error);
      if (parsed.manifest.id !== id) return fail('The folder name must match the plugin id.');
      if (!existsSync(join(path, 'main.js')) || statSync(join(path, 'main.js')).size > SIZES['main.js']) return fail('main.js is missing or too large.');
      if (compareVersions(parsed.manifest.minAppVersion, this.appVersion) > 0) return { id, path, manifest: parsed.manifest, error: `Needs Imprint ${parsed.manifest.minAppVersion} or later.` };
      return { id, path, manifest: parsed.manifest };
    } catch { return fail('manifest.json is not valid JSON.'); }
  }

  private folders(): Folder[] {
    if (!existsSync(this.folder)) return [];
    return readdirSync(this.folder).filter(name => ID.test(name) && existsSync(join(this.folder, name, 'manifest.json'))).sort().map(name => this.read(name));
  }
}
