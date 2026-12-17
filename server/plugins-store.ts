import type { DatabaseSync } from 'node:sqlite';
import type { Permission } from 'imprint-plugin';
import type { PluginNoteView } from '../shared/plugins.js';

export interface PluginState { enabled: boolean; granted: Permission[] }

/** What the learner decided about each plugin, each plugin's own saved data, its daily asks and the notes it wrote. */
export class PluginsStore {
  constructor(private readonly db: DatabaseSync, private readonly learnerId: string) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS plugins (learner_id TEXT NOT NULL, id TEXT NOT NULL, enabled INTEGER NOT NULL, granted TEXT NOT NULL, updated_at TEXT NOT NULL, PRIMARY KEY (learner_id, id));
      CREATE TABLE IF NOT EXISTS plugin_data (learner_id TEXT NOT NULL, plugin_id TEXT NOT NULL, payload TEXT NOT NULL, updated_at TEXT NOT NULL, PRIMARY KEY (learner_id, plugin_id));
      CREATE TABLE IF NOT EXISTS plugin_asks (learner_id TEXT NOT NULL, day TEXT NOT NULL, plugin_id TEXT NOT NULL, count INTEGER NOT NULL, PRIMARY KEY (learner_id, day, plugin_id));
      CREATE TABLE IF NOT EXISTS plugin_notes (learner_id TEXT NOT NULL, id TEXT NOT NULL, plugin_id TEXT NOT NULL, workspace_id TEXT NOT NULL, created_at TEXT NOT NULL, payload TEXT NOT NULL,
        PRIMARY KEY (learner_id, id));
      CREATE TABLE IF NOT EXISTS plugin_settings (learner_id TEXT PRIMARY KEY, ask_cap INTEGER NOT NULL);
    `);
  }

  state(id: string): PluginState {
    const row = this.db.prepare('SELECT enabled, granted FROM plugins WHERE learner_id = ? AND id = ?').get(this.learnerId, id) as { enabled: number; granted: string } | undefined;
    return row ? { enabled: row.enabled === 1, granted: JSON.parse(row.granted) } : { enabled: false, granted: [] };
  }
  putState(id: string, state: PluginState) {
    this.db.prepare(`INSERT INTO plugins (learner_id, id, enabled, granted, updated_at) VALUES (?, ?, ?, ?, ?)
      ON CONFLICT (learner_id, id) DO UPDATE SET enabled = excluded.enabled, granted = excluded.granted, updated_at = excluded.updated_at`)
      .run(this.learnerId, id, state.enabled ? 1 : 0, JSON.stringify(state.granted), new Date().toISOString());
  }

  data(id: string): unknown {
    const row = this.db.prepare('SELECT payload FROM plugin_data WHERE learner_id = ? AND plugin_id = ?').get(this.learnerId, id) as { payload: string } | undefined;
    return row ? JSON.parse(row.payload) : null;
  }
  putData(id: string, payload: string) {
    this.db.prepare(`INSERT INTO plugin_data (learner_id, plugin_id, payload, updated_at) VALUES (?, ?, ?, ?)
      ON CONFLICT (learner_id, plugin_id) DO UPDATE SET payload = excluded.payload, updated_at = excluded.updated_at`).run(this.learnerId, id, payload, new Date().toISOString());
  }

  /** Every plugin's asks on that day, counted together against the learner's cap. */
  asks(day: string): number {
    return (this.db.prepare('SELECT COALESCE(SUM(count), 0) AS total FROM plugin_asks WHERE learner_id = ? AND day = ?').get(this.learnerId, day) as { total: number }).total;
  }
  countAsk(day: string, id: string) {
    this.db.prepare(`INSERT INTO plugin_asks (learner_id, day, plugin_id, count) VALUES (?, ?, ?, 1)
      ON CONFLICT (learner_id, day, plugin_id) DO UPDATE SET count = count + 1`).run(this.learnerId, day, id);
  }

  notes(workspaceId?: string): PluginNoteView[] {
    const rows = (workspaceId
      ? this.db.prepare('SELECT payload FROM plugin_notes WHERE learner_id = ? AND workspace_id = ? ORDER BY created_at DESC, rowid DESC').all(this.learnerId, workspaceId)
      : this.db.prepare('SELECT payload FROM plugin_notes WHERE learner_id = ? ORDER BY created_at DESC, rowid DESC').all(this.learnerId)) as { payload: string }[];
    return rows.map(row => JSON.parse(row.payload));
  }
  putNote(note: PluginNoteView) {
    this.db.prepare('INSERT INTO plugin_notes (learner_id, id, plugin_id, workspace_id, created_at, payload) VALUES (?, ?, ?, ?, ?, ?)')
      .run(this.learnerId, note.id, note.pluginId, note.workspaceId, note.createdAt, JSON.stringify(note));
  }
  deleteNote(id: string): boolean {
    return Number(this.db.prepare('DELETE FROM plugin_notes WHERE learner_id = ? AND id = ?').run(this.learnerId, id).changes) > 0;
  }

  askCap(fallback: number): number {
    const row = this.db.prepare('SELECT ask_cap FROM plugin_settings WHERE learner_id = ?').get(this.learnerId) as { ask_cap: number } | undefined;
    return row?.ask_cap ?? fallback;
  }
  putAskCap(cap: number) {
    this.db.prepare('INSERT INTO plugin_settings (learner_id, ask_cap) VALUES (?, ?) ON CONFLICT (learner_id) DO UPDATE SET ask_cap = excluded.ask_cap').run(this.learnerId, cap);
  }

  forget(id: string) {
    for (const table of ['plugins', 'plugin_data', 'plugin_notes'])
      this.db.prepare(`DELETE FROM ${table} WHERE learner_id = ? AND ${table === 'plugins' ? 'id' : 'plugin_id'} = ?`).run(this.learnerId, id);
  }
}
