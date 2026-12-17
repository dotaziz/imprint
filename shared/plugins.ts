import type { Permission, PluginNote } from 'imprint-plugin';

/** A plugin folder in the plugins folder. A plugin with an error (bad manifest, needs a newer Imprint) cannot be turned on. */
export interface PluginInfo {
  id: string; name: string; version: string; author: string; description: string;
  permissions: Permission[]; granted: Permission[]; enabled: boolean; error?: string;
}
export interface PluginSettings { askCap: number; folder: string }
export type PluginNoteView = PluginNote & { pluginId: string; pluginName: string };

export const permissionLabels: Record<Permission, string> = {
  'read:learnings': 'Read your learnings and their tags',
  'read:map': 'Read your map of ideas, without anything still due',
  'read:library': 'See the titles and page counts of your resources',
  'search': 'Search your materials',
  'commands': 'Add commands',
  'views': 'Open its own tab',
  'blocks': 'Draw its own blocks in chat and questions',
  'ask:imprint': 'Ask Imprint, up to your daily limit',
  'write:notes': 'Add notes to a workspace',
};

/** API contract (JSON unless noted)
 * GET    /api/plugins                         → PluginInfo[]  (rescans the plugins folder)
 * POST   /api/plugins/install  (application/zip body) → PluginInfo  (201; manifest.json, main.js and styles.css only; installs off)
 * PATCH  /api/plugins/:id {enabled?, granted?} → PluginInfo  (granted ⊆ manifest permissions; turning on needs no error)
 * DELETE /api/plugins/:id                     → { ok: true }  (removes the folder, its data and its notes)
 * POST   /api/plugins/:id/rpc {method, params, timeZone?} → { value }  (re-checks enabled and granted; 403 not granted, 429 too many calls or ask cap reached)
 * GET    /api/plugins/:id/frame               → text/html  (the sandboxed frame; served with its own CSP; 404 unless on)
 * GET    /api/plugins/settings                → PluginSettings
 * PATCH  /api/plugins/settings {askCap}       → PluginSettings
 * POST   /api/plugins/folder/open             → { ok: true }  (opens the plugins folder on this computer)
 * GET    /api/plugins/notes?workspaceId=      → PluginNoteView[]  (newest first)
 * DELETE /api/plugins/notes/:id               → { ok: true }  (undo)
 */
