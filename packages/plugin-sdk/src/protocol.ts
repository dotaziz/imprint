import { PROTOCOL_VERSION, isBlockType, type Permission } from './index.js';

export type FrameMode = 'main' | 'view' | 'block';
export interface Registrations { commands: { id: string; name: string }[]; views: { id: string; title: string }[]; blocks: string[] }

/** Host → frame. */
export type HostMessage =
  | { v: 1; type: 'init'; mode: FrameMode; granted: Permission[]; theme: Record<string, string>; target?: string; source?: string }
  | { v: 1; type: 'theme'; theme: Record<string, string> }
  | { v: 1; type: 'source'; source: string }
  | { v: 1; type: 'result'; id: number; ok: true; value: unknown }
  | { v: 1; type: 'result'; id: number; ok: false; error: string }
  | { v: 1; type: 'invoke'; id: number; command: string };

/** Frame → host. Anything else is a protocol violation. */
export type FrameMessage =
  | { v: 1; type: 'ready'; registrations: Registrations }
  | { v: 1; type: 'call'; id: number; method: string; params: unknown }
  | { v: 1; type: 'done'; id: number; ok: boolean; error?: string }
  | { v: 1; type: 'size'; height: number }
  | { v: 1; type: 'crash'; message: string };

export const LIMITS = { params: 64_000, commands: 20, views: 5, blocks: 5, name: 60, message: 300 };

const obj = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const id = (value: unknown) => typeof value === 'string' && /^[a-z0-9][a-z0-9-]{0,39}$/.test(value);
const name = (value: unknown) => typeof value === 'string' && value.trim().length > 0 && value.length <= LIMITS.name;
const counter = (value: unknown) => Number.isSafeInteger(value) && (value as number) >= 0;
const sized = (value: unknown, max: number) => { try { return JSON.stringify(value ?? null).length <= max; } catch { return false; } };
const exactly = (m: Record<string, unknown>, keys: string[]) => Object.keys(m).every(key => keys.includes(key));

function registrations(raw: unknown): Registrations | null {
  if (!obj(raw) || !exactly(raw, ['commands', 'views', 'blocks'])) return null;
  const { commands, views, blocks } = raw;
  if (!Array.isArray(commands) || commands.length > LIMITS.commands || !commands.every(c => obj(c) && exactly(c, ['id', 'name']) && id(c.id) && name(c.name))) return null;
  if (!Array.isArray(views) || views.length > LIMITS.views || !views.every(v => obj(v) && exactly(v, ['id', 'title']) && id(v.id) && name(v.title))) return null;
  if (!Array.isArray(blocks) || blocks.length > LIMITS.blocks || !blocks.every(b => typeof b === 'string' && b.length <= 32)) return null;
  // Reserved fence names (Imprint's own blocks, code languages) are dropped, not fatal.
  return { commands: commands.map(c => ({ id: c.id, name: c.name.trim() })), views: views.map(v => ({ id: v.id, title: v.title.trim() })), blocks: [...new Set(blocks.filter(isBlockType))] };
}

/** Schema check for everything a frame posts. Returns null for anything malformed, oversized or unknown. */
export function parseFrameMessage(data: unknown): FrameMessage | null {
  if (!obj(data) || data.v !== PROTOCOL_VERSION) return null;
  switch (data.type) {
    case 'ready': { const r = exactly(data, ['v', 'type', 'registrations']) && registrations(data.registrations); return r ? { v: 1, type: 'ready', registrations: r } : null; }
    case 'call': return exactly(data, ['v', 'type', 'id', 'method', 'params']) && counter(data.id) && typeof data.method === 'string' && data.method.length <= 40 && sized(data.params, LIMITS.params)
      ? { v: 1, type: 'call', id: data.id as number, method: data.method, params: data.params } : null;
    case 'done': return exactly(data, ['v', 'type', 'id', 'ok', 'error']) && counter(data.id) && typeof data.ok === 'boolean' && (data.error === undefined || typeof data.error === 'string')
      ? { v: 1, type: 'done', id: data.id as number, ok: data.ok, ...(typeof data.error === 'string' ? { error: data.error.slice(0, LIMITS.message) } : {}) } : null;
    case 'size': return exactly(data, ['v', 'type', 'height']) && typeof data.height === 'number' && Number.isFinite(data.height) && data.height >= 0 ? { v: 1, type: 'size', height: data.height } : null;
    case 'crash': return exactly(data, ['v', 'type', 'message']) && typeof data.message === 'string' ? { v: 1, type: 'crash', message: data.message.slice(0, LIMITS.message) } : null;
    default: return null;
  }
}
