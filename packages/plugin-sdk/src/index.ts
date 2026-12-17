export const PROTOCOL_VERSION = 1;

export const PERMISSIONS = ['read:learnings', 'read:map', 'read:library', 'search', 'commands', 'views', 'blocks', 'ask:imprint', 'write:notes'] as const;
export type Permission = typeof PERMISSIONS[number];

/** Every API a plugin can call, and the permission it needs (null: the plugin's own data). */
export const METHODS = {
  'learnings.list': 'read:learnings',
  'map.get': 'read:map',
  'library.list': 'read:library',
  'search': 'search',
  'ask': 'ask:imprint',
  'notes.create': 'write:notes',
  'data.load': null,
  'data.save': null,
  'views.open': 'views',
} as const satisfies Record<string, Permission | null>;
export type Method = keyof typeof METHODS;
export const isMethod = (value: unknown): value is Method => typeof value === 'string' && Object.hasOwn(METHODS, value);

export interface PluginManifest {
  id: string; name: string; version: string; minAppVersion: string; author: string; description: string;
  permissions: Permission[];
}

export interface PluginLearning {
  id: string; workspaceId?: string; documentId: string; number: number; title: string; summary: string;
  points: { text: string; page: number }[]; tags: string[]; day: string; fromPage: number; toPage: number;
}
/** Ideas the learner has not got to yet are left out, so nothing gives an answer away. */
export interface PluginMap {
  ideas: { id: string; areaId: string; workspaceId?: string; learningId?: string; title: string }[];
  links: { a: string; b: string; status: 'confirmed' | 'suggested' }[];
}
export interface PluginLibrary {
  areas: { id: string; title: string }[];
  workspaces: { id: string; areaId: string; title: string }[];
  resources: { id: string; workspaceId?: string; title: string; pageCount: number }[];
}
export interface PluginPassage { documentId: string; documentTitle: string; pages: string; kind: string; text: string }
export interface PluginNote { id: string; workspaceId: string; title: string; body: string; createdAt: string }

export type PluginNode = string | number | boolean | null | undefined | PluginElement | PluginNode[];
export interface PluginElement { tag: string; props: Record<string, unknown>; children: PluginNode[] }

/** Build a node for view.show / block.show. Event props (onClick, onInput, onChange, onKeyDown) take functions. */
export function h(tag: string, props?: Record<string, unknown> | null, ...children: PluginNode[]): PluginElement {
  return { tag, props: props ?? {}, children };
}

export interface ViewHandle { show(node: PluginNode): void }
export interface BlockHandle { show(node: PluginNode): void }
export interface Command { id: string; name: string; run(): unknown }
export interface View { id: string; title: string; render(view: ViewHandle): unknown }

export interface ImprintApi {
  /** What the learner granted this plugin. */
  readonly permissions: readonly Permission[];
  commands: { add(command: Command): void };
  views: { add(view: View): void; open(id: string): Promise<void> };
  blocks: { add(type: string, render: (source: string, block: BlockHandle) => unknown): void };
  learnings: { list(filter?: { workspaceId?: string; tag?: string }): Promise<PluginLearning[]> };
  map: { get(): Promise<PluginMap> };
  library: { list(): Promise<PluginLibrary> };
  search(query: string, options?: { workspaceId?: string; limit?: number }): Promise<PluginPassage[]>;
  ask(prompt: string): Promise<string>;
  notes: { create(note: { workspaceId: string; title: string; body: string }): Promise<PluginNote> };
  data: { load<T = unknown>(): Promise<T | null>; save(value: unknown): Promise<void> };
}

export interface Plugin { activate(imprint: ImprintApi): unknown }
export const definePlugin = (plugin: Plugin) => plugin;

const ID = /^[a-z0-9][a-z0-9-]{1,63}$/;
const VERSION = /^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/;
/** Fence names a plugin may not take over: Imprint's own blocks and common code languages. */
export const RESERVED_BLOCKS = new Set(['plot', 'math', 'latex', 'tex', 'text', 'txt', 'markdown', 'md', 'json', 'yaml', 'xml', 'html', 'css', 'js', 'javascript', 'jsx', 'ts', 'typescript', 'tsx',
  'python', 'py', 'sh', 'bash', 'zsh', 'shell', 'sql', 'c', 'cpp', 'java', 'go', 'rust', 'ruby', 'php', 'swift', 'kotlin', 'diff', 'mermaid']);
export const isBlockType = (value: unknown): value is string => typeof value === 'string' && /^[a-z][a-z0-9-]{1,31}$/.test(value) && !RESERVED_BLOCKS.has(value);

const text = (value: unknown, max: number, min = 1) => typeof value === 'string' && value.trim().length >= min && value.length <= max;

export function parseManifest(raw: unknown): { manifest: PluginManifest } | { error: string } {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { error: 'manifest.json must be an object.' };
  const m = raw as Record<string, unknown>;
  if (typeof m.id !== 'string' || !ID.test(m.id)) return { error: 'id must be lowercase letters, digits and dashes.' };
  if (!text(m.name, 60)) return { error: 'name is required (60 characters at most).' };
  if (typeof m.version !== 'string' || !VERSION.test(m.version)) return { error: 'version must look like 1.0.0.' };
  if (typeof m.minAppVersion !== 'string' || !VERSION.test(m.minAppVersion)) return { error: 'minAppVersion must look like 0.1.0.' };
  if (!text(m.author ?? '', 60, 0) || !text(m.description ?? '', 300, 0)) return { error: 'author or description is too long.' };
  if (!Array.isArray(m.permissions) || !m.permissions.every(p => (PERMISSIONS as readonly unknown[]).includes(p))) return { error: 'permissions must come from the fixed list.' };
  return { manifest: { id: m.id, name: (m.name as string).trim(), version: m.version, minAppVersion: m.minAppVersion, author: ((m.author as string | undefined) ?? '').trim(),
    description: ((m.description as string | undefined) ?? '').trim(), permissions: PERMISSIONS.filter(p => (m.permissions as unknown[]).includes(p)) } };
}

/** -1, 0 or 1, comparing major.minor.patch only. */
export function compareVersions(a: string, b: string): number {
  const parts = (v: string) => v.split(/[-+]/)[0].split('.').map(Number);
  const [x, y] = [parts(a), parts(b)];
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] < y[i] ? -1 : 1;
  return 0;
}
