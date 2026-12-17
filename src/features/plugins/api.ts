import { api, post, requestJson } from '../../lib/api';
import type { PluginInfo, PluginNoteView, PluginSettings } from '../../../shared/plugins';

const base = '/api/plugins';
const timeZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;

export const pluginsApi = {
  list: () => api<PluginInfo[]>(base, undefined, 15000),
  patch: (id: string, body: { enabled?: boolean; granted?: string[] }) => post<PluginInfo>(`${base}/${id}`, body, 'PATCH'),
  remove: (id: string) => api<{ ok: true }>(`${base}/${id}`, { method: 'DELETE' }, 15000),
  install: (file: File) => api<PluginInfo>(`${base}/install`, { method: 'POST', body: file, headers: { 'Content-Type': 'application/zip' } }, 30000),
  settings: () => api<PluginSettings>(`${base}/settings`, undefined, 15000),
  updateSettings: (askCap: number) => post<PluginSettings>(`${base}/settings`, { askCap }, 'PATCH'),
  openFolder: () => post<{ ok: true }>(`${base}/folder/open`, {}),
  notes: (workspaceId: string) => api<PluginNoteView[]>(`${base}/notes?workspaceId=${encodeURIComponent(workspaceId)}`, undefined, 15000),
  undoNote: (id: string) => api<{ ok: true }>(`${base}/notes/${id}`, { method: 'DELETE' }, 15000),
  rpc: (id: string, method: string, params: unknown, timeoutMs: number) =>
    requestJson<{ value: unknown }>(`${base}/${id}/rpc`, { method: 'POST', body: JSON.stringify({ method, params, timeZone: timeZone() }) }, { timeoutMs }),
};

export const pluginViewPath = (pluginId: string, viewId: string) => `/plugins/${encodeURIComponent(pluginId)}/${encodeURIComponent(viewId)}`;
