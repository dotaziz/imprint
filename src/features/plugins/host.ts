import { signal } from '@angular/core';
import { METHODS, isMethod, type Permission } from 'imprint-plugin';
import type { Registrations } from 'imprint-plugin/protocol';
import type { PluginInfo, PluginNoteView } from '../../../shared/plugins';
import { errorText } from '../../lib/api';
import { pluginsApi, pluginViewPath } from './api';

/** One app session of a plugin: what it registered, and why it stopped, if it did. Failures last until the learner retries or reloads. */
export interface PluginSession { registrations?: Registrations; failed?: string; issues: string[] }
export interface HostState { plugins: PluginInfo[] | null; error: string; sessions: Record<string, PluginSession>; notes: PluginNoteView[]; theme: number }

// Module-level so plugin frames, blocks and the sandbox block share one host, as React's useSyncExternalStore store did.
const state = signal<HostState>({ plugins: null, error: '', sessions: {}, notes: [], theme: 0 });
const set = (next: Partial<HostState>) => state.update(current => ({ ...current, ...next }));
const session = (id: string): PluginSession => state().sessions[id] ?? { issues: [] };
const setSession = (id: string, next: Partial<PluginSession>) => set({ sessions: { ...state().sessions, [id]: { ...session(id), ...next } } });

/** The host's state as a signal (was usePluginHost). */
export const pluginHostState = state.asReadonly();

/** Running plugins, minus any that stopped this session. */
export const isRunning = (plugin: PluginInfo, sessions: Record<string, PluginSession>) => plugin.enabled && !plugin.error && !sessions[plugin.id]?.failed;

export const pluginHost = {
  async refresh() {
    try { set({ plugins: await pluginsApi.list(), error: '' }); }
    catch (error) { set({ error: errorText(error) }); }
  },
  replace(info: PluginInfo) {
    const plugins = state().plugins ?? [];
    set({ plugins: plugins.some(p => p.id === info.id) ? plugins.map(p => p.id === info.id ? info : p) : [...plugins, info].sort((a, b) => a.id.localeCompare(b.id)) });
    if (!info.enabled) setSession(info.id, { registrations: undefined });
  },
  drop(id: string) {
    const { [id]: _gone, ...sessions } = state().sessions;
    set({ plugins: (state().plugins ?? []).filter(p => p.id !== id), sessions });
  },
  ready(id: string, registrations: Registrations) { setSession(id, { registrations }); },
  fail(id: string, reason: string) {
    if (session(id).failed) return;
    mains.delete(id);
    setSession(id, { failed: reason, registrations: undefined });
  },
  retry(id: string) { setSession(id, { failed: undefined, issues: [] }); },
  issue(id: string, text: string) { if (!session(id).issues.includes(text)) setSession(id, { issues: [...session(id).issues, text].slice(-5) }); },
  dismissNote(id: string) { set({ notes: state().notes.filter(note => note.id !== id) }); },
  async undoNote(id: string) { await pluginsApi.undoNote(id); pluginHost.dismissNote(id); },
  themeChanged() { set({ theme: state().theme + 1 }); },
};

type Invoker = (commandId: string) => void;
const mains = new Map<string, Invoker>();
export const registerMain = (id: string, invoker: Invoker | null) => { if (invoker) mains.set(id, invoker); else mains.delete(id); };
let navigateTo: (href: string) => void = () => undefined;
export const setNavigate = (navigate: (href: string) => void) => { navigateTo = navigate; };
export const openView = (pluginId: string, viewId: string) => navigateTo(pluginViewPath(pluginId, viewId));

const buckets = new Map<string, { tokens: number; at: number }>();
const BUCKET = { size: 30, perSecond: 10 };
function take(id: string) {
  const now = performance.now(), bucket = buckets.get(id) ?? { tokens: BUCKET.size, at: now };
  bucket.tokens = Math.min(BUCKET.size, bucket.tokens + (now - bucket.at) / 1000 * BUCKET.perSecond);
  bucket.at = now;
  buckets.set(id, bucket);
  if (bucket.tokens < 1) return false;
  bucket.tokens -= 1;
  return true;
}

/** A call from a plugin frame: checked against what the learner granted, rate-limited, then relayed to the server, which checks again. */
export async function handleCall(plugin: PluginInfo, method: string, params: unknown): Promise<unknown> {
  if (!isMethod(method)) { pluginHost.issue(plugin.id, 'Called an API that does not exist.'); throw new Error('Unknown plugin call.'); }
  const needs: Permission | null = METHODS[method];
  if (needs && !plugin.granted.includes(needs)) { pluginHost.issue(plugin.id, `Tried to use ${needs} without permission.`); throw new Error(`Not permitted: ${needs}.`); }
  if (!take(plugin.id)) { pluginHost.issue(plugin.id, 'Made too many calls.'); throw new Error('Too many calls.'); }
  if (method === 'views.open') {
    const viewId = (params as { id?: unknown } | null)?.id;
    if (typeof viewId !== 'string' || !session(plugin.id).registrations?.views.some(view => view.id === viewId)) throw new Error('No such view.');
    openView(plugin.id, viewId);
    return null;
  }
  const { value } = await pluginsApi.rpc(plugin.id, method, params, method === 'ask' ? 120_000 : 15_000);
  if (method === 'notes.create') set({ notes: [...state().notes, value as PluginNoteView].slice(-3) });
  return value;
}

export function invokeCommand(pluginId: string, commandId: string) { mains.get(pluginId)?.(commandId); }

/** Imprint's tokens, read from the page, so plugin frames match the theme. */
const tokenNames = ['text', 'muted', 'bg', 'surface', 'subtle', 'border', 'control-border', 'accent', 'accent-soft', 'accent-hover', 'on-accent', 'action', 'action-hover',
  'danger', 'danger-soft', 'success', 'success-soft', 'highlight', 'focus', 'focus-width', 'focus-offset', 'font-ui', 'font-mono', 'font-reading', 'text-xs', 'text-sm', 'text-md',
  'text-lg', 'text-xl', 'leading-ui', 'radius-control', 'radius-small', 'radius-surface', 'control-height', 'space-1', 'space-2', 'space-3', 'space-4', 'space-6', 'space-8'];
export function themeTokens(): Record<string, string> {
  const style = getComputedStyle(document.documentElement);
  const tokens: Record<string, string> = Object.fromEntries(tokenNames.map(name => [`--imprint-${name}`, style.getPropertyValue(`--imprint-${name}`).trim()]).filter(([, value]) => value));
  tokens['color-scheme'] = style.colorScheme === 'dark' ? 'dark' : 'light';
  return tokens;
}

/** Which running plugin draws a fenced block type; the first plugin by id wins a shared name. Reads the host signal, so call it in a reactive context. */
export function pluginBlockOwner(type: string | undefined): PluginInfo | undefined {
  if (!type) return undefined;
  const host = state();
  return host.plugins?.find(plugin => isRunning(plugin, host.sessions) && plugin.granted.includes('blocks')
    && host.sessions[plugin.id]?.registrations?.blocks.includes(type));
}
